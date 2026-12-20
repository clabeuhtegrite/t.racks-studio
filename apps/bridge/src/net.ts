// Addresses of this computer on the local network, where phones and tablets open the interface
// (printed at start, and shown as a QR code by the app).

import os from 'node:os';

/** http(s)://address:port/ for every IPv4 address of the computer (localhost first when `withLocal`). */
export function lanUrls(port: number, host: string, secure: boolean, withLocal = true): string[] {
  const scheme = secure ? 'https' : 'http';
  if (host !== '0.0.0.0' && host !== '::') return [`${scheme}://${host.includes(':') ? `[${host}]` : host}:${port}/`];
  const out = withLocal ? [`${scheme}://localhost:${port}/`] : [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(`${scheme}://${i.address}:${port}/`);
  }
  return out;
}
