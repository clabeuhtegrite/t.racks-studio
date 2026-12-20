// DeviceSession: everything needed to drive one DSP over any byte transport (USB HID, TCP through
// the Ethernet module, RS-232/RS-485, the virtual DSP or the firmware emulator). Isomorphic: runs
// in Node (bridge) and in the browser (WebHID / Web Serial / demo mode).

import { CMD, cmd, decodeAscii, decodeLockStatus, FORBIDDEN, REPLY_PAGE, type Command, type LockStatus } from './commands.ts';
import { decodeMeters, type Meters } from './meters.ts';
import { cloneConfig, parseConfig, serializeConfig, type DeviceConfig } from './config.ts';
import { configFromRecord, EEPROM_READ_MAX, presetRecordAddress, sameStoredSettings, storedConfigBytes } from './eeprom.ts';
import { decodeUnitSystem, UNIT_SYSTEM_BYTES, type UnitFile, type UnitPreset } from './files.ts';
import { encodeFrame, FrameParser, toHex, type Frame } from './frame.ts';
import { MODELS, modelFromVersion, type ModelId, type ModelSpec } from './models.ts';
import { actionCommands, actionKey, applyAction, configToActions, countChanges, diffActions, type Action } from './state.ts';
import { EEPROM } from './commands.ts';

export interface Transport {
  readonly kind: string;
  send(bytes: Uint8Array): void | Promise<void>;
  onData(cb: (chunk: Uint8Array) => void): void;
  onClose(cb: (err?: Error) => void): void;
  close(): void | Promise<void>;
}

export interface PresetSlot { slot: number; name: string; user: boolean }
export interface SystemInfo { deviceId: number; ip: [number, number, number, number]; raw: number[] }
export type SessionStatus = 'idle' | 'connecting' | 'locked' | 'syncing' | 'ready' | 'busy' | 'closed' | 'error';

export interface SessionSnapshot {
  status: SessionStatus;
  model: ModelSpec['id'] | null;
  version: string;
  versionExt: string;
  deviceId: number;
  config: DeviceConfig | null;
  activePreset: number;
  presets: PresetSlot[];
  lock: LockStatus | null;
  system: SystemInfo | null;
  progress: { label: string; done: number; total: number } | null;
  /** the background read of everything the device holds (see DeviceSession.scan) */
  scan: ScanSummary | null;
}

/** Progress and outcome of DeviceSession.scan(). */
export interface ScanSummary {
  /**
   * reading: in progress; done: everything read, presets included; partial: the live settings and the
   * preset names only (this firmware does not keep its presets where expected, see eeprom.ts);
   * failed: the read stopped (link lost, device busy)
   */
  state: 'reading' | 'done' | 'partial' | 'failed';
  done: number;
  total: number;
  /** start, then end of the read (ms since 1970) */
  at: number;
  /** user presets whose content was read */
  presets: number;
  error?: string;
}

/** Everything the device held at the latest scan: what t.racks Studio found when it took over. */
export interface FoundState {
  at: number;
  model: ModelId;
  version: string;
  activePreset: number;
  /** live settings */
  live: DeviceConfig;
  /** system settings and user presets (null: factory content); the presets only when presetsRead */
  unit: UnitFile;
  presetsRead: boolean;
}

/** A change made by someone else (another editor, a control system...), seen by verify(). */
export interface ExternalChange {
  at: number;
  /** preset recalled elsewhere */
  preset: { from: number; to: number } | null;
  /** parameters of the live settings that changed */
  changes: number;
  /** user presets stored, renamed or cleared elsewhere */
  presets: number[];
}

/** A state to go back to (see restoreState): presets left alone when absent, no recall without activePreset. */
export interface RestoreTarget {
  live: DeviceConfig;
  activePreset?: number;
  /** one entry per user slot, null: factory content */
  presets?: (UnitPreset | null)[];
}

/** What restoreState() did. */
export interface RestoreReport {
  /** user presets rewritten */
  written: number[];
  /** presets added since (only a reset of every preset could clear them) */
  kept: number[];
  /** the preset that was active then was recalled */
  recalled: boolean;
  /** parameters of the live settings set back */
  changes: number;
}

type Listener<T> = (v: T) => void;
class Emitter<E extends Record<string, unknown>> {
  private l: { [K in keyof E]?: Set<Listener<E[K]>> } = {};
  on<K extends keyof E>(k: K, f: Listener<E[K]>): () => void {
    (this.l[k] ??= new Set()).add(f);
    return () => this.l[k]?.delete(f);
  }
  emit<K extends keyof E>(k: K, v: E[K]): void { this.l[k]?.forEach((f) => { try { f(v); } catch (e) { console.error(e); } }); }
}

export interface SessionEvents extends Record<string, unknown> {
  status: SessionStatus;
  snapshot: SessionSnapshot;
  action: { action: Action; channels: number[] };
  config: DeviceConfig;
  meters: Meters;
  frame: { dir: 'tx' | 'rx'; hex: string; t: number };
  error: string;
  /** a scan read the whole device */
  found: FoundState;
  /** verify() saw a change made elsewhere and took it over */
  external: ExternalChange;
}

interface Pending {
  c: Command;
  key?: string;
  expect: number[]; // acceptable reply opcodes
  resolve: (f: Frame) => void;
  reject: (e: Error) => void;
  tries: number;
  low?: boolean;
  timeoutMs?: number;
}

export interface RequestOptions {
  /** coalesces repeated edits of the same parameter (only the last queued value is sent) */
  key?: string;
  /** low priority (meters): dropped when one is already queued */
  low?: boolean;
  /** reply timeout for slow commands (EEPROM writes) */
  timeoutMs?: number;
}

export interface SessionOptions {
  deviceId?: number;
  meterIntervalMs?: number;
  timeoutMs?: number;
  retries?: number;
  /** skip the config download at connect (used by tools) */
  lazy?: boolean;
  /** read the whole device, presets included, in the background after each full read-back (default: unless lazy) */
  scan?: boolean;
  /** checks the device for changes made elsewhere every `watchMs` (0: never; see verify) */
  watchMs?: number;
  /** verify() waits this long after an edit of this session (3 s) */
  quietMs?: number;
}

/** Commands that change nothing on the device; any other one is an edit (see verify). */
const READS: ReadonlySet<number> = new Set([
  CMD.LOGIN, CMD.LOGOUT, CMD.PING, CMD.VERSION, CMD.VERSION_EXT, CMD.ACTIVE_PRESET, CMD.EEPROM_READ, CMD.PRESET_INFO,
  CMD.GET_PRESET_NAME, CMD.READ_PAGE, CMD.READ_PAGE_ALT, CMD.LOCK_STATUS, CMD.METERS,
]);
/** the preset names are read again every that many rounds of verify() */
const VERIFY_NAMES_EVERY = 6;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Preset names compared loosely (padding and unprintable bytes aside). */
const nameKey = (s: string): string => s.replace(/[^\x20-\x7e]/g, ' ').trim();

export class DeviceSession extends Emitter<SessionEvents> {
  readonly transport: Transport;
  private parser = new FrameParser();
  private queue: Pending[] = [];
  private inflight: Pending | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private opts: Required<SessionOptions>;
  snap: SessionSnapshot;
  /** what the latest scan read (null before the first one) */
  found: FoundState | null = null;
  private edits = 0;
  private lastEditAt = 0;
  private scanning: Promise<FoundState | null> | null = null;
  private rescan = false;
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private verifying = false;
  private rounds = 0;

  constructor(transport: Transport, opts: SessionOptions = {}) {
    super();
    this.transport = transport;
    this.opts = { deviceId: 1, meterIntervalMs: 250, timeoutMs: 800, retries: 2, lazy: false, scan: !opts.lazy, watchMs: 0, quietMs: 3000, ...opts };
    this.snap = {
      status: 'idle', model: null, version: '', versionExt: '', deviceId: this.opts.deviceId, config: null,
      activePreset: 0, presets: [], lock: null, system: null, progress: null, scan: null,
    };
    transport.onData((chunk) => { for (const f of this.parser.push(chunk)) this.onFrame(f); });
    transport.onClose((err) => {
      this.stopMeters();
      this.stopWatch();
      this.failAll(new Error(err?.message ?? 'liaison fermée'));
      this.setStatus('closed');
    });
  }

  get model(): ModelSpec | null { return this.snap.model ? MODELS[this.snap.model] : null; }
  get config(): DeviceConfig | null { return this.snap.config; }

  private setStatus(s: SessionStatus): void {
    if (this.snap.status === s) return;
    this.snap.status = s;
    this.emit('status', s);
    this.emit('snapshot', this.snap);
  }
  private changed(): void { this.emit('snapshot', this.snap); }
  /** (a method: the status changes while an async step waits, which TypeScript cannot see) */
  private isClosed(): boolean { return this.snap.status === 'closed'; }

  // ------------------------------------------------------------------ low level
  private onFrame(f: Frame): void {
    this.emit('frame', { dir: 'rx', hex: toHex([f.cmd, ...f.data]), t: Date.now() });
    if (f.dst !== 0) return; // not for the host
    // Frames nobody waits for are dropped, among them 0xb8 / 0xbe, which the firmware sends to
    // its Ethernet module (with dst 0 too) at power on.
    const p = this.inflight;
    if (!p) return;
    if (p.expect.includes(f.cmd) || f.cmd === CMD.NAK) {
      this.clearTimer();
      this.inflight = null;
      if (f.cmd === CMD.NAK && !p.expect.includes(CMD.NAK)) p.reject(new Error(`commande 0x${p.c.cmd.toString(16)} refusée par l’appareil (NAK)`));
      else p.resolve(f);
      this.pump();
    }
  }
  private clearTimer(): void { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  private failAll(e: Error): void {
    this.clearTimer();
    const all = [...(this.inflight ? [this.inflight] : []), ...this.queue];
    this.inflight = null; this.queue = [];
    all.forEach((p) => p.reject(e));
  }
  private pump(): void {
    if (this.inflight || !this.queue.length) return;
    const p = this.queue.shift()!;
    this.inflight = p;
    if (FORBIDDEN.has(p.c.cmd)) { this.inflight = null; p.reject(new Error(`commande 0x${p.c.cmd.toString(16)} interdite`)); this.pump(); return; }
    const bytes = encodeFrame(p.c.cmd, p.c.data, 0, this.snap.deviceId);
    this.emit('frame', { dir: 'tx', hex: toHex([p.c.cmd, ...p.c.data]), t: Date.now() });
    // arm the timeout before sending: a transport may answer synchronously
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.inflight !== p) return;
      this.inflight = null;
      if (p.tries < this.opts.retries) { p.tries++; this.queue.unshift(p); }
      else p.reject(new Error(`pas de réponse à la commande 0x${p.c.cmd.toString(16)}`));
      this.pump();
    }, p.timeoutMs ?? this.opts.timeoutMs);
    try {
      const r = this.transport.send(bytes);
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch((e) => this.onSendError(p, e));
    } catch (e) { this.onSendError(p, e); }
  }
  private onSendError(p: Pending, e: unknown): void {
    if (this.inflight !== p) { p.reject(e instanceof Error ? e : new Error(String(e))); return; }
    this.clearTimer();
    this.inflight = null;
    p.reject(e instanceof Error ? e : new Error(String(e)));
    this.pump();
  }

  /** Send a command and wait for its reply. */
  request(c: Command, expect: number[] = [CMD.ACK], o: RequestOptions = {}): Promise<Frame> {
    const { key, low, timeoutMs } = o;
    if (!READS.has(c.cmd)) { this.edits++; this.lastEditAt = Date.now(); }
    return new Promise<Frame>((resolve, reject) => {
      if (key) {
        const i = this.queue.findIndex((q) => q.key === key);
        if (i >= 0) {
          const old = this.queue[i];
          this.queue[i] = { c, key, expect, timeoutMs, resolve: (f) => { old.resolve(f); resolve(f); }, reject: (e) => { old.reject(e); reject(e); }, tries: 0 };
          return;
        }
      }
      const p: Pending = { c, key, expect, resolve, reject, tries: 0, low, timeoutMs };
      if (low && this.queue.some((q) => q.low)) { reject(new Error('dropped')); return; }
      this.queue.push(p);
      this.pump();
    });
  }
  get queueLength(): number { return this.queue.length + (this.inflight ? 1 : 0); }

  // ------------------------------------------------------------------ connection
  async connect(): Promise<void> {
    this.setStatus('connecting');
    await this.request(cmd.login(), [CMD.LOGIN]);
    const v = await this.request(cmd.version(), [CMD.VERSION]);
    this.snap.version = decodeAscii(v.data);
    const model = modelFromVersion(this.snap.version);
    if (!model) throw new Error(`appareil non reconnu : "${this.snap.version}"`);
    this.snap.model = model.id;
    try { this.snap.versionExt = decodeAscii((await this.request(cmd.versionExt(), [CMD.VERSION_EXT])).data); } catch { /* optional */ }
    await this.refreshLock();
    if (this.snap.lock?.locked) { this.setStatus('locked'); return; }
    if (!this.opts.lazy) await this.sync();
    this.startMeters();
    this.setWatch(this.opts.watchMs);
  }

  async refreshLock(): Promise<LockStatus> {
    const f = await this.request(cmd.lockStatus(), [CMD.LOCK_STATUS]);
    this.snap.lock = decodeLockStatus(f.data);
    this.changed();
    return this.snap.lock;
  }

  /** Full read-back: presets list, active preset and the live configuration. */
  async sync(): Promise<void> {
    const m = this.model!;
    this.setStatus('syncing');
    const total = m.userPresets + m.pages + 2;
    let done = 0;
    const prog = (label: string): void => { this.snap.progress = { label, done: ++done, total }; this.changed(); };
    const info = await this.request(cmd.presetInfo(), [CMD.PRESET_INFO]); prog('Presets');
    this.snap.presets = await this.readNames(info.data, () => prog('Presets'));
    const ap = await this.request(cmd.activePreset(), [CMD.ACTIVE_PRESET]); prog('Preset actif');
    this.snap.activePreset = ap.data[0] ?? 0;
    await this.readConfig((d) => prog(`Configuration ${d}/${m.pages}`));
    try { await this.readSystem(); } catch { /* old firmware */ }
    this.snap.progress = null;
    this.setStatus('ready');
    this.changed();
    if (this.opts.scan) void this.scan();
  }

  /** The user preset list (names, and which slots hold a preset of the user) for the flags of 0x22. */
  private async readNames(flags: ArrayLike<number>, onName?: () => void): Promise<PresetSlot[]> {
    const presets: PresetSlot[] = [];
    for (let s = 1; s <= this.model!.userPresets; s++) {
      const f = await this.request(cmd.presetName(s), [CMD.GET_PRESET_NAME]);
      presets.push({ slot: s, name: decodeAscii(f.data, 1), user: flags[s - 1] === 0xff });
      onName?.();
    }
    return presets;
  }

  /** The live configuration, read page by page (nothing is changed in the session). */
  private async readPages(onPage?: (n: number) => void): Promise<DeviceConfig> {
    const m = this.model!;
    const buf = new Uint8Array(m.pages * m.pageSize);
    for (let p = 0; p < m.pages; p++) {
      const f = await this.request(cmd.readPage(p), [REPLY_PAGE]);
      if (f.data[0] !== p) throw new Error(`page ${p} attendue, ${f.data[0]} reçue`);
      buf.set(f.data.subarray(1), p * m.pageSize);
      onPage?.(p + 1);
    }
    return parseConfig(m, buf.subarray(0, m.configSize));
  }

  async readConfig(onPage?: (n: number) => void): Promise<DeviceConfig> {
    this.snap.config = await this.readPages(onPage);
    this.emit('config', this.snap.config);
    this.changed();
    return this.snap.config;
  }

  /** Reads `len` bytes of the settings memory, EEPROM_READ_MAX at a time (see eeprom.ts). */
  async readEeprom(addr: number, len: number, onChunk?: () => void): Promise<Uint8Array> {
    const out = new Uint8Array(len);
    for (let o = 0; o < len; o += EEPROM_READ_MAX) {
      const n = Math.min(EEPROM_READ_MAX, len - o);
      const f = await this.request(cmd.eepromRead(addr + o, n), [CMD.EEPROM_READ]);
      if (f.data.length < n) throw new Error(`mémoire 0x${(addr + o).toString(16)} : ${f.data.length} octets reçus au lieu de ${n}`);
      out.set(f.data.subarray(0, n), o);
      onChunk?.();
    }
    return out;
  }

  // ------------------------------------------------------------------ scan / verify / restore
  /**
   * Reads everything the device holds without changing anything (the sound is untouched): system
   * settings and the content of every user preset, straight from the settings memory (eeprom.ts).
   * Runs in the background after each full read-back: the status stays 'ready' and edits go on
   * meanwhile. Before the memory layout is trusted, the live settings it keeps are compared with the
   * configuration read from the pages; when they differ (another firmware), only the names are known
   * (state 'partial'). A call during a scan reads everything again once it is over, and so does a
   * preset that this session stores or writes meanwhile (the read may have passed its slot, or not know
   * it holds a preset now): a read overtaken that way is never published, the next one is.
   */
  scan(): Promise<FoundState | null> {
    if (this.scanning) { this.rescan = true; return this.scanning; }
    const run = async (): Promise<FoundState | null> => {
      let r: FoundState | null = null;
      try {
        do { this.rescan = false; r = await this.scanOnce(); } while (this.rescan && !this.isClosed());
      } finally { this.scanning = null; }
      return r;
    };
    this.scanning = run();
    return this.scanning;
  }

  private async scanOnce(): Promise<FoundState | null> {
    const m = this.model;
    if (!m || !this.snap.config || this.snap.status === 'closed' || this.snap.status === 'locked') return null;
    // the state found: what the device plays now and the preset list read with it
    const at = Date.now();
    const live = cloneConfig(this.snap.config);
    const activePreset = this.snap.activePreset;
    const slots = this.snap.presets.map((p) => ({ ...p }));
    const users = slots.filter((p) => p.user);
    const recordBytes = storedConfigBytes(m);
    const chunks = Math.ceil(recordBytes / EEPROM_READ_MAX);
    const sum: ScanSummary = { state: 'reading', done: 0, total: 1 + chunks * (1 + users.length), at, presets: 0 };
    this.snap.scan = sum; this.changed();
    const step = (): void => { sum.done = Math.min(sum.done + 1, sum.total); if (sum.done % 5 === 0) this.changed(); };
    try {
      const system = decodeUnitSystem(await this.readEeprom(0, UNIT_SYSTEM_BYTES)); step();
      const layoutOk = await this.checkLiveRecord(m, recordBytes, step);
      const presets: (UnitPreset | null)[] = Array.from({ length: m.userPresets }, () => null);
      let read = 0, trusted = layoutOk;
      if (layoutOk) {
        for (const p of users) {
          const rec = await this.readEeprom(presetRecordAddress(m, p.slot), recordBytes, step);
          const cfg = configFromRecord(m, rec, live.delayUnit);
          let name = p.name;
          // the first byte marks a preset of the user, and the record holds its name too
          if (rec[0] !== 0xff || nameKey(cfg.presetName) !== nameKey(name)) {
            // stored elsewhere since the list was read? the name the device gives now tells
            name = decodeAscii((await this.request(cmd.presetName(p.slot), [CMD.GET_PRESET_NAME])).data, 1);
            if (rec[0] !== 0xff || nameKey(cfg.presetName) !== nameKey(name)) { trusted = false; break; }
            const sp = this.snap.presets.find((x) => x.slot === p.slot);
            if (sp) sp.name = name;
          }
          presets[p.slot - 1] = { slot: p.slot, name: name.trim(), config: cfg };
          read++;
        }
      }
      if (!trusted) presets.fill(null);
      if (this.rescan) return null; // out of date already: the next read is published
      const found: FoundState = {
        at: Date.now(), model: m.id, version: this.snap.version, activePreset, live, unit: { model: m.id, system, presets }, presetsRead: trusted,
      };
      this.found = found;
      Object.assign(sum, { state: trusted ? 'done' : 'partial', done: sum.total, at: found.at, presets: trusted ? read : 0 });
      this.changed();
      this.emit('found', found);
      return found;
    } catch (e) {
      if (!this.isClosed()) {
        Object.assign(sum, { state: 'failed', at: Date.now(), error: (e as Error).message });
        this.changed();
      }
      return null;
    }
  }

  /**
   * Whether the live settings kept in the memory are those read from the pages, which proves the
   * layout of eeprom.ts on this firmware. A read during which this session edited something does not
   * count (the memory may lag behind by a few milliseconds): three clean reads at most.
   */
  private async checkLiveRecord(m: ModelSpec, recordBytes: number, step: () => void): Promise<boolean> {
    let clean = 0;
    for (let tries = 0; clean < 3 && tries < 40; tries++) {
      if (tries) await sleep(250);
      if (this.isClosed()) throw new Error('liaison fermée');
      if (this.snap.status !== 'ready') continue; // a recall or an upload in progress
      const edits = this.edits;
      const rec = await this.readEeprom(presetRecordAddress(m, 0), recordBytes, tries ? undefined : step);
      const cur = this.snap.config;
      if (!cur) throw new Error('pas de configuration');
      if (sameStoredSettings(configFromRecord(m, rec, cur.delayUnit), cur)) return true;
      if (this.edits === edits && this.snap.status === 'ready') clean++;
    }
    if (clean < 3) throw new Error('appareil occupé : relecture impossible');
    return false;
  }

  /**
   * What was found, with user preset `slot` as this session just stored it (a new object: one handed
   * out stays as it was). A read in progress is done again once it is over (see scan).
   */
  private foundSlot(slot: number, p: UnitPreset): void {
    if (this.scanning) this.rescan = true;
    const f = this.found;
    if (!f?.presetsRead) return;
    const presets = f.unit.presets.slice();
    presets[slot - 1] = p;
    this.found = { ...f, unit: { ...f.unit, presets } };
  }

  /** Checks the device every `ms` milliseconds (0: stops) for changes made elsewhere (see verify). */
  setWatch(ms: number): void {
    this.opts.watchMs = ms > 0 ? ms : 0;
    this.stopWatch();
    if (this.opts.watchMs && this.snap.status !== 'closed' && this.snap.status !== 'idle') {
      this.watchTimer = setInterval(() => { this.verify().catch(() => { /* next round */ }); }, this.opts.watchMs);
    }
  }
  private stopWatch(): void { if (this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null; } }
  get watchMs(): number { return this.opts.watchMs; }

  /**
   * Compares the device with what the session holds: active preset, preset list (the names every few
   * rounds) and live settings. A change made elsewhere (another editor on the other link, a control
   * system) is taken over: 'config' and 'external' events, presets read again. Does nothing while this
   * session edits (or edited less than 3 s ago), so its own edits are never mistaken for someone
   * else's. Returns the change seen, or null.
   */
  async verify(): Promise<ExternalChange | null> {
    const m = this.model;
    if (!m || this.verifying || this.scanning || this.snap.status !== 'ready' || !this.snap.config) return null;
    if (Date.now() - this.lastEditAt < this.opts.quietMs || this.queue.length > 1) return null;
    this.verifying = true;
    const edits = this.edits;
    try {
      const ap = (await this.request(cmd.activePreset(), [CMD.ACTIVE_PRESET])).data[0] ?? 0;
      const info = await this.request(cmd.presetInfo(), [CMD.PRESET_INFO]);
      const flagsMoved = this.snap.presets.some((p) => p.user !== (info.data[p.slot - 1] === 0xff));
      const names = flagsMoved || ++this.rounds % VERIFY_NAMES_EVERY === 0 ? await this.readNames(info.data) : null;
      const cfg = await this.readPages();
      // an edit of this session went in meanwhile: what was read may predate it
      if (this.edits !== edits || this.snap.status !== 'ready' || !this.snap.config) return null;
      const cur = this.snap.config;
      const presets = names
        ? names.filter((p) => { const o = this.snap.presets.find((x) => x.slot === p.slot); return !o || o.user !== p.user || nameKey(o.name) !== nameKey(p.name); }).map((p) => p.slot)
        : [];
      const a = serializeConfig(cur), b = serializeConfig(cfg);
      const liveMoved = a.length !== b.length || a.some((x, i) => x !== b[i]);
      if (!liveMoved && ap === this.snap.activePreset && !presets.length) {
        if (this.opts.scan && (!this.found || this.snap.scan?.state === 'failed')) void this.scan();
        return null;
      }
      const change: ExternalChange = {
        at: Date.now(), preset: ap !== this.snap.activePreset ? { from: this.snap.activePreset, to: ap } : null,
        changes: liveMoved ? countChanges(cur, cfg) : 0, presets,
      };
      this.snap.activePreset = ap;
      if (names) this.snap.presets = names;
      if (liveMoved) { this.snap.config = cfg; this.emit('config', cfg); }
      this.changed();
      // a difference the edits do not show (header bytes...) is taken over without a word
      if (change.preset || change.changes || change.presets.length) this.emit('external', change);
      if (presets.length && this.opts.scan) void this.scan();
      return change;
    } finally { this.verifying = false; }
  }

  /**
   * Puts back a state found earlier: the user presets that differ are rewritten (silently, page by
   * page, only those), then the preset that was active then is recalled if another one is, and the
   * live settings are made equal to those found. Presets stored since in slots that held the factory
   * content then are kept (only a reset of every preset could clear them).
   */
  async restoreState(target: RestoreTarget): Promise<RestoreReport> {
    const m = this.model!;
    if (target.live.model !== m.id) throw new Error(`cet état est celui d’un ${MODELS[target.live.model].name}`);
    const ap = target.activePreset;
    if (ap !== undefined && !(Number.isInteger(ap) && ap >= 0 && ap <= m.userPresets)) throw new RangeError(`preset ${ap} hors limites`);
    const now = target.presets && this.opts.scan ? await this.scan() : null; // what the device holds now
    const toWrite: { slot: number; name: string; config: DeviceConfig }[] = [];
    const kept: number[] = [];
    for (let s = 1; target.presets && s <= m.userPresets; s++) {
      const want = target.presets[s - 1] ?? null;
      const have = now?.presetsRead ? now.unit.presets[s - 1] : undefined; // undefined: unknown
      if (!want) {
        if (have || (have === undefined && this.snap.presets.find((p) => p.slot === s)?.user)) kept.push(s);
        continue;
      }
      if (want.config.model !== m.id) throw new Error(`preset U${String(s).padStart(2, '0')} : mauvais modèle`);
      if (have && nameKey(have.name) === nameKey(want.name) && sameStoredSettings(have.config, want.config)) continue;
      toWrite.push({ slot: s, name: want.name, config: want.config });
    }
    if (toWrite.length) {
      this.setStatus('busy');
      try {
        for (const [i, p] of toWrite.entries()) {
          this.snap.progress = { label: `Écriture du preset U${String(p.slot).padStart(2, '0')}`, done: i, total: toWrite.length }; this.changed();
          await this.writePresetSlot(p.slot, p.config, p.name);
        }
      } finally { this.snap.progress = null; this.setStatus('ready'); }
    }
    const recalled = ap !== undefined && ap !== this.snap.activePreset;
    if (recalled) await this.loadPreset(ap);
    const changes = this.snap.config ? countChanges(this.snap.config, target.live) : 0;
    await this.pushConfig(target.live, 'Retour à l’état trouvé');
    if (toWrite.length) {
      const info = await this.request(cmd.presetInfo(), [CMD.PRESET_INFO]);
      this.snap.presets = await this.readNames(info.data);
      this.changed();
    }
    return { written: toWrite.map((p) => p.slot), kept, recalled, changes };
  }

  async readSystem(): Promise<SystemInfo> {
    const f = await this.request(cmd.eepromRead(0, EEPROM.SYSTEM_SIZE), [CMD.EEPROM_READ]);
    const raw = Array.from(f.data);
    const id = raw[EEPROM.DEVICE_ID];
    const ip = raw.slice(EEPROM.IP, EEPROM.IP + 4) as [number, number, number, number];
    this.snap.system = { deviceId: id === 0xff || id === 0 ? 1 : id, ip, raw };
    this.changed();
    return this.snap.system;
  }

  // ------------------------------------------------------------------ meters / keepalive
  startMeters(): void {
    this.stopMeters();
    this.meterTimer = setInterval(() => {
      if (!this.model || this.queue.length > 2) return; // edits first, the keepalive can wait
      this.request(cmd.meters(), [CMD.METERS], { low: true })
        .then((f) => this.emit('meters', decodeMeters(f.data, this.model!.inputs, this.model!.outputs)))
        .catch(() => { /* dropped or timeout: next tick */ });
    }, this.opts.meterIntervalMs);
  }
  stopMeters(): void { if (this.meterTimer) { clearInterval(this.meterTimer); this.meterTimer = null; } }

  // ------------------------------------------------------------------ editing
  /** Apply an edit locally (optimistic) and send it. */
  apply(action: Action): Promise<void> {
    const cfg = this.snap.config;
    if (!cfg) return Promise.reject(new Error('pas de configuration'));
    const cmds = actionCommands(cfg, action);
    const channels = applyAction(cfg, action);
    this.emit('action', { action, channels });
    const key = cmds.length === 1 ? actionKey(action) : undefined;
    return Promise.all(cmds.map((c) => this.request(c, [CMD.ACK], { key }))).then(() => undefined);
  }

  /**
   * Makes the live preset equal to `target` (opened file, scene, A/B, undo...). Only the parameters
   * that differ are sent, unless `full` is set (then every parameter is written, like the editor).
   */
  async pushConfig(target: DeviceConfig, label = 'Envoi', full = false): Promise<void> {
    const cur = this.snap.config;
    const actions = full || !cur ? configToActions(target) : diffActions(cur, target);
    if (!actions.length) return;
    this.setStatus('busy');
    let done = 0;
    try {
      for (const a of actions) {
        await this.apply(a);
        this.snap.progress = { label, done: ++done, total: actions.length };
        if (done % 8 === 0) this.changed();
      }
    } finally { this.snap.progress = null; this.setStatus('ready'); }
  }

  async loadPreset(n: number): Promise<void> {
    const m = this.model!;
    if (!(n >= 0 && n <= m.userPresets)) throw new RangeError(`preset ${n} hors limites`);
    this.setStatus('busy');
    try {
      await this.request(cmd.loadPreset(n), [CMD.ACK], { timeoutMs: 4000 });
      const ap = await this.request(cmd.activePreset(), [CMD.ACTIVE_PRESET]);
      this.snap.activePreset = ap.data[0] ?? n;
      await this.readConfig();
    } finally { this.setStatus('ready'); }
  }

  async storePreset(n: number, name: string): Promise<void> {
    const m = this.model!;
    if (!(n >= 1 && n <= m.userPresets)) throw new RangeError(`preset ${n} hors limites`);
    this.setStatus('busy');
    try {
      await this.request(cmd.setPresetName(name), [CMD.ACK]);
      if (this.snap.config) this.snap.config.presetName = name.slice(0, 14);
      await this.request(cmd.storePreset(n), [CMD.ACK], { timeoutMs: 4000 });
      this.snap.activePreset = n;
      const p = this.snap.presets.find((x) => x.slot === n);
      if (p) { p.name = name.trim(); p.user = true; }
      if (this.snap.config) this.foundSlot(n, { slot: n, name: name.trim(), config: cloneConfig(this.snap.config) });
      this.changed();
    } finally { this.setStatus('ready'); }
  }

  async factoryReset(): Promise<void> {
    this.setStatus('busy');
    try { await this.request(cmd.factoryReset(), [CMD.ACK], { timeoutMs: 20000 }); } catch { /* the firmware may answer late */ }
    await this.sync();
  }

  /**
   * Reads every user preset ("download unit"). The firmware can only read a preset through the live
   * buffer, so each one is recalled in turn (the sound changes meanwhile, exactly as with the Windows
   * editor); the preset that was active is recalled at the end.
   */
  async readAllPresets(onProgress?: (done: number, total: number) => void): Promise<UnitPreset[]> {
    const m = this.model!;
    const back = this.snap.activePreset;
    const out: UnitPreset[] = [];
    this.setStatus('busy');
    try {
      for (let s = 1; s <= m.userPresets; s++) {
        this.snap.progress = { label: 'Lecture des presets', done: s - 1, total: m.userPresets }; this.changed();
        onProgress?.(s - 1, m.userPresets);
        await this.request(cmd.loadPreset(s), [CMD.ACK], { timeoutMs: 4000 });
        const cfg = await this.readConfig();
        const p = this.snap.presets.find((x) => x.slot === s);
        out.push({ slot: s, name: p?.name ?? cfg.presetName, config: cfg });
      }
      await this.request(cmd.loadPreset(back), [CMD.ACK], { timeoutMs: 4000 });
      this.snap.activePreset = back;
      await this.readConfig();
    } finally { this.snap.progress = null; this.setStatus('ready'); }
    return out;
  }

  /**
   * Downloads the whole unit: system settings, preset flags and the 20 user presets. Read from the
   * settings memory when this firmware allows it (the sound is untouched), else by recalling every
   * preset in turn like the Windows editor.
   */
  async downloadUnit(onProgress?: (done: number, total: number) => void): Promise<UnitFile> {
    const m = this.model!;
    if (this.opts.scan) {
      const f = await this.scan();
      if (f?.presetsRead) {
        return { model: m.id, system: f.unit.system, presets: f.unit.presets.map((p) => (p ? { ...p, config: cloneConfig(p.config) } : null)) };
      }
    }
    const sys = await this.request(cmd.eepromRead(0, UNIT_SYSTEM_BYTES), [CMD.EEPROM_READ]);
    const info = await this.request(cmd.presetInfo(), [CMD.PRESET_INFO]);
    const all = await this.readAllPresets(onProgress);
    const presets = all.map((p) => (info.data[p.slot - 1] === 0xff ? p : null));
    while (presets.length < m.userPresets) presets.push(null);
    return { model: m.id, system: decodeUnitSystem(sys.data), presets };
  }

  /**
   * Writes a configuration straight into user preset `slot` (page by page, command 0x25), without
   * changing what is playing. This is how the Windows editor uploads a unit.
   */
  async writePresetSlot(slot: number, cfg: DeviceConfig, name = cfg.presetName): Promise<void> {
    const m = this.model!;
    if (!(slot >= 1 && slot <= m.userPresets)) throw new RangeError(`preset ${slot} hors limites`);
    if (cfg.model !== m.id) throw new Error(`ce preset est pour un ${MODELS[cfg.model].name}`);
    const img = serializeConfig({ ...cfg, presetName: name.slice(0, 14) });
    img[0] = 0xff; img[1] = 0xff;
    for (let p = 0; p < m.pages; p++) {
      const f = await this.request(cmd.writePresetPage(slot, p, img.subarray(p * m.pageSize, (p + 1) * m.pageSize)), [CMD.WRITE_PRESET_PAGE], { timeoutMs: 2000 });
      if (f.data[0] !== p) throw new Error(`écriture du preset U${String(slot).padStart(2, '0')} : page ${p} non confirmée`);
    }
    const ps = this.snap.presets.find((x) => x.slot === slot);
    if (ps) { ps.name = name.trim(); ps.user = true; }
    this.foundSlot(slot, { slot, name: name.trim(), config: parseConfig(m, img) });
    this.changed();
  }

  /** Writes several presets into the unit (live sound untouched). */
  async writePresets(list: { slot: number; name: string; config: DeviceConfig }[]): Promise<void> {
    this.setStatus('busy');
    try {
      for (const [i, p] of list.entries()) {
        this.snap.progress = { label: `Écriture du preset U${String(p.slot).padStart(2, '0')}`, done: i, total: list.length }; this.changed();
        await this.writePresetSlot(p.slot, p.config, p.name);
      }
    } finally { this.snap.progress = null; this.setStatus('ready'); }
    await this.sync();
  }

  /**
   * Uploads a whole unit like the Windows editor: factory reset (every slot back to default), optional
   * restore of the PTS / lock settings stored in the file (EEPROM bytes 1..17, never the device id),
   * then every used preset written page by page.
   */
  async uploadUnit(u: UnitFile, opts: { restoreSystem?: boolean } = {}): Promise<void> {
    const m = this.model!;
    if (u.model !== m.id) throw new Error(`cette sauvegarde est pour un ${MODELS[u.model].name}`);
    this.setStatus('busy');
    try {
      this.snap.progress = { label: 'Remise à zéro des presets', done: 0, total: 1 }; this.changed();
      await this.request(cmd.factoryReset(), [CMD.ACK], { timeoutMs: 20000 });
      if (opts.restoreSystem) {
        const raw = decodeUnitSystem(u.system.raw).raw.slice(1, UNIT_SYSTEM_BYTES);
        await this.request(cmd.eepromWrite(1, raw), [CMD.ACK], { timeoutMs: 2000 });
      }
      const used = u.presets.filter((p): p is UnitPreset => !!p);
      for (const [i, p] of used.entries()) {
        this.snap.progress = { label: `Écriture du preset U${String(p.slot).padStart(2, '0')}`, done: i, total: used.length }; this.changed();
        await this.writePresetSlot(p.slot, p.config, p.name);
      }
    } finally { this.snap.progress = null; this.setStatus('ready'); }
    await this.refreshLock();
    if (this.snap.lock?.locked) this.enterLocked(); // the restored system settings lock the device
    else await this.sync();
  }

  /** Locked: like at connection, nothing can be changed until the password is given. */
  private enterLocked(): void {
    this.stopMeters();
    this.setStatus('locked');
  }
  async lock(pw: string): Promise<void> {
    await this.request(cmd.lock(pw), [CMD.ACK]);
    await this.refreshLock();
    if (this.snap.lock?.locked) this.enterLocked();
  }
  async unlock(pw: string): Promise<boolean> {
    const f = await this.request(cmd.unlock(pw), [CMD.UNLOCK]);
    const ok = f.data[1] === 1;
    await this.refreshLock();
    if (ok && this.snap.status === 'locked') { await this.sync(); this.startMeters(); }
    return ok;
  }
  /** Sends the PTS password (needed once the power-on counter has reached its limit). */
  async unlockPts(pw: string): Promise<boolean> {
    const f = await this.request(cmd.unlockPts(pw), [CMD.UNLOCK]);
    const ok = f.data[1] === 1;
    await this.refreshLock();
    if (ok && this.snap.status === 'locked' && !this.snap.lock?.locked) { await this.sync(); this.startMeters(); }
    return ok;
  }
  async ptsSetup(pw: string, limit: number, on: boolean): Promise<void> {
    await this.request(cmd.ptsSetup(pw, limit, on), [CMD.ACK]);
    await this.refreshLock();
  }
  /** Device id and IP are stored in EEPROM and used after the next power cycle. */
  async setNetwork(id: number, ip: [number, number, number, number]): Promise<void> {
    if (!(id >= 1 && id <= 250)) throw new RangeError('ID 1..250');
    await this.request(cmd.setDeviceId(id), [CMD.ACK]);
    await this.request(cmd.setIp(ip), [CMD.ACK]);
    await this.readSystem();
  }

  async close(): Promise<void> {
    this.stopMeters();
    this.stopWatch();
    try { if (this.snap.status !== 'closed') await Promise.race([this.request(cmd.logout(), [CMD.ACK]), new Promise((r) => setTimeout(r, 150))]); } catch { /* no reply to logout */ }
    this.failAll(new Error('liaison fermée'));
    await this.transport.close();
    this.setStatus('closed');
  }
}
