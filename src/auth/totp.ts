// Time-based one-time codes (RFC 6238): six digits, 30 second steps, HMAC-SHA1.
// These are the settings every authenticator app supports.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
      value &= (1 << bits) - 1;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase().replace(/[\s=]/g, '')) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export const totpStep = (timeMs: number) => Math.floor(timeMs / 1000 / STEP_SECONDS);

export async function totpCode(secret: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new ArrayBuffer(8);
  new DataView(counter).setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = mac[mac.length - 1] & 15;
  const number =
    ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Returns the time step the code is valid for, or null. Accepts the current
 * step and one either side, to allow for a phone clock that is slightly off,
 * and never a step at or before `lastStep`, so a code works only once.
 */
export async function matchTotp(secret: string, code: unknown, lastStep: number, timeMs = Date.now()): Promise<number | null> {
  if (typeof code !== 'string') return null;
  const clean = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const current = totpStep(timeMs);
  let found: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    // Every candidate is computed, so timing does not show which one matched.
    if (sameText(await totpCode(secret, step), clean) && step > lastStep) found = step;
  }
  return found;
}

export function totpUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Hornburg:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=Hornburg&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
