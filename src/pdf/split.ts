import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFObject, PDFStream } from 'pdf-lib';

export type RejectReason = 'not_pdf' | 'encrypted' | 'damaged' | 'empty' | 'active_content';

export class PdfRejected extends Error {
  constructor(public reason: RejectReason) {
    super(reason);
  }
}

export const originalKey = (roomId: string, docId: string, n: number) =>
  `rooms/${roomId}/docs/${docId}/v${n}/original.pdf`;

export const pageKey = (roomId: string, docId: string, n: number, page: number) =>
  `rooms/${roomId}/docs/${docId}/v${n}/pages/${page}.pdf`;

export function looksLikePdf(bytes: Uint8Array): boolean {
  // The header may sit a little way in; readers accept it within the first kilobyte.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

/** Opens a PDF for reading, turning every way it can be unusable into a PdfRejected. */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocument> {
  if (!looksLikePdf(bytes)) throw new PdfRejected('not_pdf');
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { throwOnInvalidObject: true });
  } catch (err) {
    throw new PdfRejected(/encrypt/i.test(String(err)) ? 'encrypted' : 'damaged');
  }
  let count: number;
  try {
    count = doc.getPageCount();
  } catch {
    throw new PdfRejected('damaged');
  }
  if (count === 0) throw new PdfRejected('empty');
  return doc;
}

const name = (text: string) => PDFName.of(text);

/**
 * True when the file carries something that runs or unpacks on the reader's
 * computer: JavaScript, a command to launch a program, or files attached
 * inside it. Ordinary documents have none of these, and they are how a PDF
 * delivers malware, so such a file is refused at upload.
 */
export function hasActiveContent(doc: PDFDocument): boolean {
  const risky = (object: PDFObject | undefined, depth: number): boolean => {
    if (!object || depth > 40) return false;
    if (object instanceof PDFArray) return object.asArray().some((item) => risky(item, depth + 1));
    const dict = object instanceof PDFDict ? object : object instanceof PDFStream ? object.dict : null;
    if (!dict) return false;
    if (dict.has(name('JS')) || dict.has(name('JavaScript')) || dict.has(name('EF')) || dict.has(name('EmbeddedFiles')))
      return true;
    const action = dict.get(name('S'));
    if (action === name('JavaScript') || action === name('Launch') || action === name('ImportData')) return true;
    if (dict.get(name('Type')) === name('EmbeddedFile')) return true;
    // Values written in place are checked here; values stored by reference are
    // separate objects, which the loop below reaches on its own.
    return dict.entries().some(([, value]) => risky(value, depth + 1));
  };
  return doc.context.enumerateIndirectObjects().some(([, object]) => risky(object, 0));
}

/** Validates a PDF and returns one single-page PDF per page. */
export async function splitPdf(bytes: Uint8Array): Promise<Uint8Array[]> {
  const doc = await openPdf(bytes);
  if (hasActiveContent(doc)) throw new PdfRejected('active_content');
  const pages: Uint8Array[] = [];
  try {
    for (let i = 0; i < doc.getPageCount(); i++) {
      const single = await PDFDocument.create();
      const [page] = await single.copyPages(doc, [i]);
      single.addPage(page);
      pages.push(await single.save());
    }
  } catch {
    throw new PdfRejected('damaged');
  }
  return pages;
}
