// The device hub: every DSP the bridge knows (several at once). Devices are remembered and connected
// from the interface; once connected, a device that goes away is reconnected automatically until it
// is disconnected. Each device has one DeviceSession, shared by all web clients, so they always see
// the same state. A device in proxy mode (the relay of an installed DSP, see protocol/proxy.ts) is
// also connected again when the bridge starts, if it was connected when the bridge stopped.

import { EventEmitter } from 'node:events';
import {
  describeSource, DeviceProxy, DeviceSession, DSP_TCP_PORT, sourceKey,
  type DeviceInfo, type NativeUnitFile, type ProxyHost, type ProxyReference, type SessionSnapshot, type SourceSpec, type Transport, type VirtualDsp,
} from '@dsp-studio/protocol';
import { demoTransport, serialTransport, tcpTransport, usbTransport } from './transports.ts';

export type { DeviceInfo, SourceSpec };
export const describe = describeSource;
export const specKey = sourceKey;

/** What the bridge remembers of a device (bridge.json). */
export interface SavedDevice {
  spec: SourceSpec;
  label?: string;
  /** proxy mode on */
  proxy?: boolean;
  /** connected by the user (a proxy device is connected again when the bridge starts) */
  wanted?: boolean;
  /** the state found, in the library */
  reference?: ProxyReference | null;
}

/** Where the proxy mode keeps its references (the shared library). */
export interface ReferenceStore {
  save(e: { kind: 'unit'; model: NativeUnitFile['model']; name: string; notes: string; tags: string[]; data: unknown }): Promise<{ id: string; name: string; savedAt: string }>;
  get(id: string): Promise<{ data: unknown }>;
}

async function open(spec: SourceSpec): Promise<{ transport: Transport; sim?: VirtualDsp }> {
  switch (spec.kind) {
    case 'tcp': return { transport: await tcpTransport(spec.host, spec.port ?? DSP_TCP_PORT) };
    case 'usb': return { transport: await usbTransport(spec.path) };
    case 'serial': return { transport: await serialTransport(spec.path, spec.baud ?? 115200) };
    case 'demo': return demoTransport(spec.model, spec.deviceId ?? 1);
    default: throw new Error('cette source ne fonctionne que dans le navigateur');
  }
}

export class Device extends EventEmitter {
  readonly key: string;
  label: string;
  readonly spec: SourceSpec;
  session: DeviceSession | null = null;
  sim: VirtualDsp | null = null;
  state: DeviceInfo['state'] = 'idle';
  error: string | null = null;
  /** connected by the user: stays true while the device is away or the bridge stops */
  wanted = false;
  readonly proxy: DeviceProxy;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private opening = false;
  private retryMs = 2000;

  constructor(spec: SourceSpec, label?: string, host?: ProxyHost, saved: Pick<SavedDevice, 'proxy' | 'reference' | 'wanted'> = {}) {
    super();
    this.spec = spec;
    this.key = specKey(spec);
    this.label = label ?? describe(spec);
    this.wanted = !!saved.wanted;
    const none = (): never => { throw new Error('pas de bibliothèque'); };
    this.proxy = new DeviceProxy({
      on: saved.proxy, reference: saved.reference, label: () => this.label,
      host: host ?? { save: async () => none(), load: async () => none(), persist: () => {} },
    });
    this.proxy.onState((st) => this.emit('proxy', st));
    this.proxy.onExternal((c) => this.emit('external', c));
  }

  info(): DeviceInfo {
    const snap = this.session?.snap;
    return {
      key: this.key, label: this.label, spec: this.spec, state: this.state, error: this.error,
      model: snap?.model ?? null, presetName: snap?.config?.presetName ?? '', proxy: this.proxy.on,
    };
  }

  saved(): SavedDevice {
    const out: SavedDevice = { spec: this.spec, label: this.label };
    if (this.proxy.on) out.proxy = true;
    if (this.proxy.on && this.wanted) out.wanted = true;
    if (this.proxy.reference) out.reference = this.proxy.reference;
    return out;
  }

  private setState(s: DeviceInfo['state'], error: string | null = null): void {
    this.state = s; this.error = error;
    this.emit('info', this.info());
  }

  /** Connects (or retries at once when a retry is pending); does nothing when already connected. */
  async start(): Promise<void> {
    this.stopped = false;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    if (this.session || this.opening) return;
    this.opening = true;
    this.setState('connecting');
    try {
      const { transport, sim } = await open(this.spec);
      this.sim = sim ?? null;
      const s = new DeviceSession(transport, { deviceId: this.spec.deviceId ?? 1 });
      this.session = s;
      this.proxy.attach(s);
      s.on('snapshot', (snap) => this.emit('snapshot', snap));
      s.on('action', (a) => this.emit('action', a));
      s.on('meters', (m) => this.emit('meters', m));
      s.on('frame', (f) => this.emit('frame', f));
      s.on('status', (st) => {
        if (st === 'closed' && this.session === s) {
          this.session = null;
          this.setState('offline', 'liaison perdue');
          this.schedule();
        } else if (st === 'locked') this.setState('locked');
        else if (st === 'ready') this.setState('online');
      });
      await s.connect();
      this.retryMs = 2000;
      this.setState(s.snap.status === 'locked' ? 'locked' : 'online');
    } catch (e) {
      const msg = (e as Error).message;
      const s = this.session;
      this.session = null; // before close(): the 'closed' status must not schedule a second retry
      try { await s?.close(); } catch { /* ignore */ }
      if (this.stopped) this.setState('idle'); // disconnected while connecting
      else { this.setState('offline', msg); this.schedule(); }
    } finally { this.opening = false; }
    if (this.stopped && this.session) await this.stop(); // disconnected while connecting
  }

  private schedule(): void {
    if (this.stopped || this.spec.kind === 'demo') return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(() => { this.retry = null; void this.start(); }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, 30000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.retry) { clearTimeout(this.retry); this.retry = null; }
    const s = this.session;
    this.session = null;
    if (s) await s.close();
    this.setState('idle');
  }

  snapshot(): SessionSnapshot | null { return this.session?.snap ?? null; }
}

export class Hub extends EventEmitter {
  readonly devices = new Map<string, Device>();
  private readonly store: ReferenceStore | null;

  /** `library`: where the proxy mode keeps the states it finds */
  constructor(o: { library?: ReferenceStore } = {}) {
    super();
    this.store = o.library ?? null;
  }

  list(): DeviceInfo[] { return [...this.devices.values()].map((d) => d.info()); }
  /** What to remember of every device (bridge.json). */
  saved(): SavedDevice[] { return [...this.devices.values()].map((d) => d.saved()); }

  private hostFor(): ProxyHost | undefined {
    const lib = this.store;
    if (!lib) return undefined;
    return {
      save: async (e) => { const r = await lib.save(e); return { id: r.id, name: r.name, savedAt: r.savedAt }; },
      load: async (id) => (await lib.get(id)).data,
      persist: () => this.emit('devices', this.list()),
    };
  }

  /** Adds a device (or returns the known one with that key), connecting it unless `connect` is false. */
  add(spec: SourceSpec, label?: string, connect = true, saved: Pick<SavedDevice, 'proxy' | 'reference' | 'wanted'> = {}): Device {
    const key = specKey(spec);
    const existing = this.devices.get(key);
    if (existing) { if (connect) this.connect(key); return existing; }
    const d = new Device(spec, label, this.hostFor(), saved);
    this.devices.set(key, d);
    d.on('info', () => this.emit('devices', this.list()));
    for (const ev of ['snapshot', 'action', 'meters', 'frame', 'proxy', 'external'] as const) d.on(ev, (v) => this.emit(ev, d.key, v));
    this.emit('devices', this.list());
    if (connect) this.connect(key);
    return d;
  }

  /** Connects a device on the user's demand (a proxy device is then connected again at the next start). */
  connect(key: string): void {
    const d = this.need(key);
    d.wanted = true;
    d.start().catch(() => { /* reported in the device state */ });
  }
  async disconnect(key: string): Promise<void> {
    const d = this.need(key);
    d.wanted = false;
    await d.stop();
  }

  private need(key: string): Device {
    const d = this.devices.get(key);
    if (!d) throw new Error('appareil inconnu');
    return d;
  }

  async remove(key: string): Promise<void> {
    const d = this.devices.get(key);
    if (!d) return;
    this.devices.delete(key);
    await d.stop();
    this.emit('devices', this.list());
  }

  get(key: string): Device | undefined { return this.devices.get(key); }

  /** Stops every device (the bridge stops): the devices that were connected are remembered as such. */
  async close(): Promise<void> {
    await Promise.all([...this.devices.values()].map((d) => d.stop()));
  }
}
