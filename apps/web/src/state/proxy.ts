// Proxy mode of a device (see packages/protocol/src/proxy.ts): its state for the Mode proxy page,
// the Connexion page and the remote screen, its requests, and how a change made elsewhere is told.

import { useSyncExternalStore } from 'react';
import type { ExternalChange, ProxyOp, ProxyState } from '@dsp-studio/protocol';
import type { DeviceMirror } from '../client/mirror.ts';
import { errorText, toast, useMirror } from './store.ts';
import { presetLabel } from '../ui/format.ts';
import { t, tn } from '../i18n.tsx';

const noop = (): (() => void) => () => {};

/** State of the proxy mode of a device (the selected one when no mirror is given). */
export function useProxy(m?: DeviceMirror | null): ProxyState | null {
  const selected = useMirror();
  const mirror = m === undefined ? selected : m;
  useSyncExternalStore(mirror ? mirror.subscribeProxy : noop, () => mirror?.proxyRev ?? -1);
  return mirror?.proxy ?? null;
}

/** Sends a request to the proxy mode; the new state is shown at once, an error becomes a message. */
export async function proxyRequest<T = ProxyState>(mirror: DeviceMirror, op: ProxyOp, value?: unknown): Promise<T | undefined> {
  try {
    const r = await mirror.backend.proxy<T>(mirror.key, op, value);
    if (op !== 'restore' && r && typeof r === 'object' && 'log' in (r as object)) mirror.setProxy(r as unknown as ProxyState);
    return r;
  } catch (e) {
    toast(errorText(e), 'error');
    return undefined;
  }
}

/** « preset U07 rappelé, 2 réglages changés » */
export function externalText(c: ExternalChange): string {
  const parts: string[] = [];
  if (c.preset) parts.push(t('preset {0} rappelé', presetLabel(c.preset.to)));
  if (c.changes) parts.push(tn(c.changes, '{0} réglage changé', '{0} réglages changés', c.changes));
  if (c.presets.length) parts.push(tn(c.presets.length, 'preset {0} enregistré', 'presets {0} enregistrés', c.presets.map(presetLabel).join(', ')));
  return parts.join(', ');
}
