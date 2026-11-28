export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

type Cell = string | number | null | undefined;

/** Builds CSV text. Cells that a spreadsheet would run as a formula are neutralised. */
export function toCsv(rows: Cell[][]): string {
  const cell = (v: Cell) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function csvResponse(filename: string, rows: Cell[][]): Response {
  return new Response(toCsv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}

/** Trims a display name and strips control characters. */
export function cleanName(value: unknown, max = 255): string {
  if (typeof value !== 'string') throw new HttpError(422, 'invalid_name');
  let s = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (code >= 32 && code !== 127) s += ch;
  }
  s = s.trim();
  if (!s || s.length > max) throw new HttpError(422, 'invalid_name');
  return s;
}

export function encodeActor(actor: object): string {
  return b64url(new TextEncoder().encode(JSON.stringify(actor)));
}

export function decodeActor<T>(header: string): T {
  const bin = atob(header.replace(/-/g, '+').replace(/_/g, '/'));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as T;
}
