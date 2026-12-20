// Proxy mode: t.racks Studio as the permanent relay of a DSP that is already installed. It reads
// everything the DSP holds when it connects (DeviceSession.scan, the sound untouched), keeps that
// state as a reference in the library, follows the changes made elsewhere (DeviceSession.verify) and
// can put the reference back. Shared by the bridge (Node) and the app's in-browser devices.

import { defaultConfig, type DeviceConfig } from './config.ts';
import { NATIVE_FORMAT, NATIVE_VERSION, normalizeConfig, normalizeUnit, type NativeUnitFile } from './files.ts';
import type { ModelId } from './models.ts';
import type { DeviceSession, ExternalChange, FoundState, RestoreReport, RestoreTarget, ScanSummary } from './session.ts';
import { countChanges } from './state.ts';

/** A proxy device checks for changes made elsewhere this often. */
export const PROXY_WATCH_MS = 20_000;
/** Changes made elsewhere kept in the log of a device. */
export const PROXY_LOG_MAX = 30;
/** Tag of the library entries made by the proxy mode (the screens show it as « État trouvé »). */
export const PROXY_TAG = 'etat-trouve';

/** The reference: the state found when the proxy mode took the device over, kept in the library. */
export interface ProxyReference {
  /** library entry */
  id: string;
  name: string;
  savedAt: string;
}

/** What the device held at the latest scan, as the screens show it. */
export interface ProxyFound {
  at: number;
  activePreset: number;
  presetsRead: boolean;
  /** user presets (names); their content was read when presetsRead */
  presets: { slot: number; name: string }[];
  /**
   * parameters of the live settings that differ from the stored active preset (the factory preset for
   * F00); null when unknown
   */
  liveDiffers: number | null;
  system: { deviceId: number; locked: boolean; ptsOn: boolean };
}

export interface ProxyState {
  /** proxy mode on: watched, reconnected when the bridge starts, reference kept */
  on: boolean;
  /** the device is connected */
  online: boolean;
  scan: ScanSummary | null;
  found: ProxyFound | null;
  reference: ProxyReference | null;
  /** changes made elsewhere, newest first */
  log: ExternalChange[];
}

export type ProxyOp = 'state' | 'set' | 'reference' | 'restore' | 'rescan';

/** Where a proxy keeps its reference (the shared library of the bridge, or the browser's). */
export interface ProxyHost {
  save(entry: { kind: 'unit'; model: ModelId; name: string; notes: string; tags: string[]; data: NativeUnitFile }): Promise<ProxyReference>;
  load(id: string): Promise<unknown>;
  /** the flag or the reference changed: remember them */
  persist(): void;
}

/** The library content of a state found. */
export function foundToNative(f: FoundState, name: string): NativeUnitFile {
  return {
    format: NATIVE_FORMAT, version: NATIVE_VERSION, kind: 'unit', model: f.model, name, savedAt: new Date(f.at).toISOString(),
    system: null, // passwords stay on the device; restoring the state never touches the system settings
    live: f.live, presets: f.unit.presets, activePreset: f.activePreset, presetsRead: f.presetsRead,
  };
}

/** What to restore from a library entry (checked: it may come from an old or edited file). */
export function restoreTargetOf(data: unknown, model: ModelId): RestoreTarget {
  const f = data as Partial<NativeUnitFile> | null;
  if (!f || typeof f !== 'object' || f.kind !== 'unit' || !f.live) throw new Error('cette sauvegarde ne contient pas de réglages en cours');
  if (f.model !== model) throw new Error('cette sauvegarde est pour un autre modèle');
  const live = normalizeConfig(f.live, model);
  const presets = f.presetsRead === false ? undefined : normalizeUnit({ model, system: null, presets: f.presets }, model).presets;
  const ap = Number.isInteger(f.activePreset) ? f.activePreset : undefined;
  return { live, presets, activePreset: ap };
}

/** "DSP salle · 2026-12-20 17:05": the name of a reference (the screens add « État trouvé »). */
export function referenceName(label: string, at: number): string {
  const d = new Date(at);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${label.slice(0, 50)} · ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function liveDiffers(f: FoundState, live: DeviceConfig | null, active: number): number | null {
  if (!live || live.model !== f.model) return null;
  if (active === 0) return countChanges({ ...defaultConfig(f.model), delayUnit: live.delayUnit, presetName: live.presetName }, live);
  const p = f.presetsRead ? f.unit.presets[active - 1] : null;
  return p ? countChanges({ ...p.config, delayUnit: live.delayUnit, presetName: live.presetName }, live) : null;
}

export function summarizeFound(f: FoundState | null, s: DeviceSession | null): ProxyFound | null {
  if (!f) return null;
  const snap = s?.snap;
  const active = snap?.activePreset ?? f.activePreset;
  return {
    at: f.at, activePreset: active, presetsRead: f.presetsRead,
    presets: (snap?.presets ?? []).filter((p) => p.user).map((p) => ({ slot: p.slot, name: p.name.trim() })),
    liveDiffers: liveDiffers(f, snap?.config ?? null, active),
    system: { deviceId: f.unit.system.deviceId, locked: f.unit.system.locked, ptsOn: f.unit.system.ptsOn },
  };
}

/**
 * The proxy mode of one device: follows its session while it is connected, keeps the reference
 * (made from the first full read once the mode is on) and the log of the changes made elsewhere.
 */
export class DeviceProxy {
  on: boolean;
  reference: ProxyReference | null;
  log: ExternalChange[] = [];
  private session: DeviceSession | null = null;
  private offs: (() => void)[] = [];
  private listeners = new Set<(s: ProxyState) => void>();
  private externals = new Set<(c: ExternalChange) => void>();
  private saving: Promise<ProxyReference> | null = null;
  private readonly host: ProxyHost;
  private readonly label: () => string;

  constructor(o: { on?: boolean; reference?: ProxyReference | null; host: ProxyHost; label: () => string }) {
    this.on = !!o.on;
    this.reference = o.reference ?? null;
    this.host = o.host;
    this.label = o.label;
  }

  onState(f: (s: ProxyState) => void): () => void { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  onExternal(f: (c: ExternalChange) => void): () => void { this.externals.add(f); return () => { this.externals.delete(f); }; }
  private emit(): void { const st = this.state(); this.listeners.forEach((f) => { try { f(st); } catch (e) { console.error(e); } }); }

  attach(s: DeviceSession): void {
    if (this.session === s) return;
    this.detach();
    this.session = s;
    s.setWatch(this.on ? PROXY_WATCH_MS : 0);
    this.offs.push(
      s.on('found', (f) => { void this.onFound(f); }),
      s.on('external', (c) => {
        this.log.unshift(c);
        if (this.log.length > PROXY_LOG_MAX) this.log.length = PROXY_LOG_MAX;
        this.externals.forEach((f) => { try { f(c); } catch (e) { console.error(e); } });
        this.emit();
      }),
      s.on('status', (st) => { if (st === 'closed' && this.session === s) this.detach(); }),
    );
    if (s.found) void this.onFound(s.found);
    this.emit();
  }

  detach(): void {
    for (const off of this.offs) off();
    this.offs = [];
    const had = !!this.session;
    this.session = null;
    if (had) this.emit();
  }

  get attached(): DeviceSession | null { return this.session; }

  state(): ProxyState {
    const s = this.session;
    return {
      on: this.on, online: !!s, scan: s?.snap.scan ?? null, found: summarizeFound(s?.found ?? null, s),
      reference: this.reference, log: this.log.slice(),
    };
  }

  /** Turns the mode on or off (the reference stays). */
  set(on: boolean): ProxyState {
    this.on = on;
    this.session?.setWatch(on ? PROXY_WATCH_MS : 0);
    if (on && this.session?.found && !this.reference) void this.onFound(this.session.found);
    this.host.persist();
    this.emit();
    return this.state();
  }

  private async onFound(f: FoundState): Promise<void> {
    this.emit();
    if (!this.on || this.reference || this.saving) return;
    try { await this.keep(f); } catch (e) { console.error(e); }
  }

  private async keep(f: FoundState): Promise<ProxyReference> {
    while (this.saving) await this.saving.catch(() => null);
    const name = referenceName(this.label(), f.at);
    this.saving = this.host.save({ kind: 'unit', model: f.model, name, notes: '', tags: [PROXY_TAG], data: foundToNative(f, name) });
    try {
      this.reference = await this.saving;
      this.host.persist();
      this.emit();
      return this.reference;
    } finally { this.saving = null; }
  }

  private need(): DeviceSession {
    if (!this.session) throw new Error("l'appareil n'est pas connecté");
    return this.session;
  }

  /** Reads the whole device again (silently). */
  async rescan(): Promise<ProxyState> {
    await this.need().scan();
    return this.state();
  }

  /** The state of the device now becomes the reference (read afresh first). */
  async takeReference(): Promise<ProxyState> {
    const f = await this.need().scan();
    if (!f) throw new Error('lecture de l’appareil impossible');
    await this.keep(f);
    return this.state();
  }

  /** Puts the reference back on the device. */
  async restore(): Promise<RestoreReport> {
    const s = this.need();
    if (!this.reference) throw new Error('aucun état de référence');
    if (!s.snap.model) throw new Error("l'appareil n'est pas prêt");
    let data: unknown;
    try { data = await this.host.load(this.reference.id); } catch {
      // deleted from the library: the next full read in proxy mode makes a new one
      this.reference = null;
      this.host.persist();
      this.emit();
      throw new Error('l’état de référence a été supprimé de la bibliothèque');
    }
    const target = restoreTargetOf(data, s.snap.model);
    const r = await s.restoreState(target);
    this.emit();
    return r;
  }
}
