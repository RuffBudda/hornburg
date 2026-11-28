import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, degrees, rgb } from 'pdf-lib';
import { openPdf } from './split';

export interface WatermarkSettings {
  template: string;
  opacity: number;
  /** Red, green, blue, each 0 to 1. */
  color: number[];
}

export const DEFAULT_WATERMARK: WatermarkSettings = {
  template: '{name} · {email} · {datetime} UTC · {ip}',
  opacity: 0.18,
  color: [0.5, 0.5, 0.5],
};

export interface WatermarkContext {
  name: string;
  email: string;
  ip: string;
  room: string;
  at: Date;
}

export function renderWatermarkText(settings: WatermarkSettings, ctx: WatermarkContext): string {
  const datetime = ctx.at.toISOString().slice(0, 16).replace('T', ' ');
  const values: Record<string, string> = { name: ctx.name, email: ctx.email, ip: ctx.ip, room: ctx.room, datetime };
  const text = settings.template.replace(/\{(name|email|datetime|ip|room)\}/g, (_, key: string) => values[key]);
  // The viewer's email is always present, whatever the room's template says.
  return text.includes(ctx.email) ? text : `${text} · ${ctx.email}`;
}

/** Replaces characters the font has no glyph for, so drawing never throws. */
function encodable(text: string, font: PDFFont): string {
  const known = new Set(font.getCharacterSet());
  let out = '';
  for (const ch of text) out += known.has(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Draws the watermark on every page of `doc`: the text repeated diagonally
 * across the visible area, plus one footer line along the visible bottom edge.
 * Positions follow the page's rotation so the text reads the right way up.
 */
export async function stampDocument(
  doc: PDFDocument,
  text: string,
  settings: WatermarkSettings,
  fontBytes: ArrayBuffer | Uint8Array,
): Promise<number> {
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: true });
  const line = encodable(text, font);
  const [r = 0.5, g = 0.5, b = 0.5] = settings.color;
  const color = rgb(r, g, b);
  const opacity = clamp(settings.opacity, 0.05, 0.6);
  let draws = 0;

  for (const page of doc.getPages()) {
    const box = page.getCropBox();
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const short = Math.min(box.width, box.height);
    const size = clamp(short / 40, 9, 60);
    const textWidth = font.widthOfTextAtSize(line, size);
    const angle = ((45 + rotation) * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const reach = Math.hypot(box.width, box.height) / 2;
    const stepU = textWidth + size * 4;
    const stepV = size * 7;
    const pad = textWidth;

    for (let v = -reach; v <= reach; v += stepV) {
      // Alternate rows are offset so the repeats do not line up into empty channels.
      const shift = Math.round(v / stepV) % 2 === 0 ? 0 : stepU / 2;
      for (let u = -reach - stepU + shift; u <= reach; u += stepU) {
        const x = cx + u * cos - v * sin;
        const y = cy + u * sin + v * cos;
        if (x < box.x - pad || x > box.x + box.width + pad || y < box.y - pad || y > box.y + box.height + pad)
          continue;
        page.drawText(line, { x, y, size, font, color, opacity, rotate: degrees(45 + rotation) });
        draws++;
      }
    }

    const footer = clamp(short / 75, 8, 24);
    const m = footer * 1.5;
    const at = {
      0: { x: box.x + m, y: box.y + m },
      90: { x: box.x + box.width - m, y: box.y + m },
      180: { x: box.x + box.width - m, y: box.y + box.height - m },
      270: { x: box.x + m, y: box.y + box.height - m },
    }[rotation as 0 | 90 | 180 | 270] ?? { x: box.x + m, y: box.y + m };
    page.drawText(line, {
      ...at,
      size: footer,
      font,
      color,
      opacity: Math.min(1, opacity * 3),
      rotate: degrees(rotation),
    });
    draws++;
  }
  return draws;
}

export async function stampPdf(
  bytes: Uint8Array,
  text: string,
  settings: WatermarkSettings,
  fontBytes: ArrayBuffer | Uint8Array,
): Promise<Uint8Array> {
  const doc = await openPdf(bytes);
  await stampDocument(doc, text, settings, fontBytes);
  return doc.save();
}
