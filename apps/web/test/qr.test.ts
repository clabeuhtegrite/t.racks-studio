// The QR code of the app's address, checked module by module against another encoder.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeQr, qrPath } from '../src/ui/qr.ts';

const ref = JSON.parse(readFileSync(new URL('./fixtures/qr-reference.json', import.meta.url), 'utf8')) as {
  codes: { text: string; mask: number; version: number; rows: string[] }[];
};
const rows = (dark: boolean[][]): string[] => dark.map((r) => r.map((b) => (b ? '1' : '0')).join(''));

describe('QR code', () => {
  it('draws exactly what a reference encoder draws (versions 2, 3 and 9, version blocks included)', () => {
    for (const c of ref.codes) {
      const q = encodeQr(c.text, c.mask);
      expect(q.version).toBe(c.version);
      expect(rows(q.dark)).toEqual(c.rows);
    }
  });

  it('chooses a mask by itself and keeps the smallest version', () => {
    const q = encodeQr('http://192.168.1.20:8080/');
    expect(q.version).toBe(2);
    expect(q.size).toBe(25);
    expect(q.mask).toBeGreaterThanOrEqual(0);
    expect(q.mask).toBeLessThan(8);
    expect(qrPath(q)).toMatch(/^M4 4h1v1h-1z/); // finder pattern corner, after the quiet zone
  });

  it('refuses a text too long for version 10', () => {
    expect(() => encodeQr('x'.repeat(300))).toThrow(RangeError);
  });
});
