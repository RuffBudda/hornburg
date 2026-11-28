import type { Env, UploadMessage } from '../env';
import { PdfRejected, originalKey, pageKey, splitPdf } from './split';

const MAX_ATTEMPTS = 3;

/** Validates each uploaded PDF and splits it into single pages for viewing. */
export async function handleUploadBatch(batch: MessageBatch<UploadMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const { roomId, docId, n } = message.body;
    const room = env.ROOM.get(env.ROOM.idFromName(roomId));
    try {
      const object = await env.FILES.get(originalKey(roomId, docId, n));
      if (!object) {
        await room.finishProcessing(docId, n, { error: 'missing' });
        message.ack();
        continue;
      }
      const pages = await splitPdf(new Uint8Array(await object.arrayBuffer()));
      for (let i = 0; i < pages.length; i++) {
        await env.FILES.put(pageKey(roomId, docId, n, i + 1), pages[i], {
          httpMetadata: { contentType: 'application/pdf' },
        });
      }
      await room.finishProcessing(docId, n, { pageCount: pages.length });
      message.ack();
    } catch (err) {
      if (err instanceof PdfRejected) {
        // The file itself is the problem; trying again cannot help.
        await room.finishProcessing(docId, n, { error: err.reason });
        message.ack();
      } else if (message.attempts >= MAX_ATTEMPTS) {
        console.error('upload processing failed', roomId, docId, n, err);
        await room.finishProcessing(docId, n, { error: 'processing_failed' });
        message.ack();
      } else {
        message.retry();
      }
    }
  }
}
