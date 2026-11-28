import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import font from '../src/assets/NotoSans-Regular.ttf';
import type { Right } from '../src/env';
import { base32Decode, base32Encode, matchTotp, totpCode, totpStep } from '../src/auth/totp';
import { PdfRejected, splitPdf } from '../src/pdf/split';
import { DEFAULT_WATERMARK, renderWatermarkText, stampDocument, stampPdf } from '../src/pdf/stamp';
import { indexNumbers } from '../src/room/numbering';
import { atLeast, resolveRight } from '../src/room/rights';
import { toCsv } from '../src/util';
import { makePdf } from './helpers';

describe('rights', () => {
  it('lets the nearest grant win', () => {
    const g = new Map<string, Right>([
      ['root', 'view'],
      ['sub', 'none'],
      ['doc', 'download'],
    ]);
    expect(resolveRight(['root'], g)).toBe('view');
    expect(resolveRight(['root', 'sub'], g)).toBe('none');
    expect(resolveRight(['root', 'sub', 'doc'], g)).toBe('download');
    expect(resolveRight(['root', 'other'], g)).toBe('view');
    expect(resolveRight(['elsewhere'], g)).toBe('none');
  });

  it('orders rights', () => {
    expect(atLeast('download', 'view')).toBe(true);
    expect(atLeast('view', 'download')).toBe(false);
    expect(atLeast('original', 'original')).toBe(true);
    expect(atLeast('none', 'view')).toBe(false);
  });
});

describe('index numbers', () => {
  it('numbers siblings by position', () => {
    const m = indexNumbers([
      { id: 'b', parentId: null, position: 1 },
      { id: 'a', parentId: null, position: 0 },
      { id: 'c', parentId: 'a', position: 0 },
      { id: 'd', parentId: 'c', position: 2 },
    ]);
    expect([m.get('a'), m.get('b'), m.get('c'), m.get('d')]).toEqual(['1', '2', '1.1', '1.1.1']);
  });
});

describe('csv', () => {
  it('neutralises cells a spreadsheet would run as formulas', () => {
    expect(toCsv([['=SUM(A1)', '+1', 'plain', 'a,b', 5]])).toBe(`'=SUM(A1),'+1,plain,"a,b",5\r\n`);
  });
});

describe('watermark', () => {
  const ctx = { name: 'Ada Lovelace', email: 'ada@example.com', ip: '203.0.113.7', room: 'Basalt', at: new Date('2026-11-28T09:05:00Z') };

  it('renders the template', () => {
    expect(renderWatermarkText(DEFAULT_WATERMARK, ctx)).toBe('Ada Lovelace · ada@example.com · 2026-11-28 09:05 UTC · 203.0.113.7');
  });

  it('always includes the email, whatever the template says', () => {
    expect(renderWatermarkText({ ...DEFAULT_WATERMARK, template: 'Confidential' }, ctx)).toBe('Confidential · ada@example.com');
  });

  it('does not fail on names the font cannot draw', async () => {
    const text = renderWatermarkText(DEFAULT_WATERMARK, { ...ctx, name: 'علي 王小明' });
    const out = await stampPdf(await makePdf(1), text, DEFAULT_WATERMARK, font);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
  });

  it('stamps rotated and very large pages', async () => {
    for (const opts of [{ rotate: 90 as const }, { rotate: 270 as const }, { size: [2384, 3370] as [number, number] }, { size: [200, 100] as [number, number] }]) {
      const doc = await PDFDocument.load(await makePdf(2, opts));
      const draws = await stampDocument(doc, 'Ada · ada@example.com', DEFAULT_WATERMARK, font);
      // At least a footer and several diagonal repeats on each page.
      expect(draws).toBeGreaterThanOrEqual(2 * 4);
    }
  });

  it('refuses to stamp something that is not a PDF', async () => {
    await expect(stampPdf(new TextEncoder().encode('nope'), 'x', DEFAULT_WATERMARK, font)).rejects.toBeInstanceOf(PdfRejected);
  });
});

describe('splitting', () => {
  it('returns one valid PDF per page', async () => {
    const pages = await splitPdf(await makePdf(4));
    expect(pages).toHaveLength(4);
    for (const page of pages) expect((await PDFDocument.load(page)).getPageCount()).toBe(1);
  });

  it('rejects a truncated PDF', async () => {
    const whole = await makePdf(3);
    await expect(splitPdf(whole.subarray(0, 300))).rejects.toBeInstanceOf(PdfRejected);
  });
});

describe('two-step codes', () => {
  // The published test secret from RFC 6238, in base32.
  const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));

  it('matches the RFC 6238 test values', async () => {
    expect(await totpCode(secret, totpStep(59_000))).toBe('287082');
    expect(await totpCode(secret, totpStep(1111111109_000))).toBe('081804');
    expect(await totpCode(secret, totpStep(2000000000_000))).toBe('279037');
  });

  it('round-trips base32', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect([...base32Decode(base32Encode(bytes))]).toEqual([...bytes]);
  });

  it('accepts a code once, allows one step of clock drift, and rejects anything else', async () => {
    const at = 1_800_000_000_000;
    const step = totpStep(at);
    const code = await totpCode(secret, step);
    expect(await matchTotp(secret, code, 0, at)).toBe(step);
    expect(await matchTotp(secret, code, step, at)).toBeNull();
    expect(await matchTotp(secret, await totpCode(secret, step - 1), 0, at)).toBe(step - 1);
    expect(await matchTotp(secret, await totpCode(secret, step - 2), 0, at)).toBeNull();
    expect(await matchTotp(secret, '12345', 0, at)).toBeNull();
    expect(await matchTotp(secret, undefined, 0, at)).toBeNull();
  });
});

describe('active content', () => {
  it('refuses a PDF that carries JavaScript', async () => {
    const doc = await PDFDocument.load(await makePdf(1));
    doc.addJavaScript('boot', 'app.alert("hi")');
    await expect(splitPdf(await doc.save())).rejects.toMatchObject({ reason: 'active_content' });
  });

  it('refuses a PDF with a file attached inside it', async () => {
    const doc = await PDFDocument.load(await makePdf(1));
    await doc.attach(new Uint8Array([1, 2, 3]), 'payload.bin');
    await expect(splitPdf(await doc.save())).rejects.toMatchObject({ reason: 'active_content' });
  });

  it('accepts an ordinary PDF saved with compressed objects', async () => {
    const doc = await PDFDocument.load(await makePdf(2));
    expect(await splitPdf(await doc.save({ useObjectStreams: true }))).toHaveLength(2);
  });
});
