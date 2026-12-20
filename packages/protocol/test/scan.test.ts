// Proxy mode, protocol side: the silent read of everything a DSP holds (settings memory, 0x19), the
// check against the device itself, changes made elsewhere and the way back to the state found.
import { describe, expect, it, vi } from 'vitest';
import { CMD, cmd } from '../src/commands.ts';
import { cloneConfig, defaultConfig, serializeConfig } from '../src/config.ts';
import {
  configFromRecord, EEPROM_READ_LIMIT, presetRecordAddress, recordOfConfig, sameStoredSettings, storedConfigBytes,
} from '../src/eeprom.ts';
import type { NativeUnitFile } from '../src/files.ts';
import { DeviceProxy, type ProxyHost } from '../src/proxy.ts';
import { DeviceSession, type ExternalChange, type FoundState, type SessionOptions } from '../src/session.ts';
import { VirtualDsp } from '../src/sim.ts';
import { countChanges } from '../src/state.ts';

type Model = 'dsp206' | 'dsp408';

/** A virtual DSP that already holds a few presets of its user, playing U02 with a change. */
function installed(model: Model = 'dsp408'): VirtualDsp {
  const sim = new VirtualDsp({ model, latencyMs: 0 });
  sim.request(CMD.LOGIN);
  const edit = (f: (c: VirtualDsp['config']) => void, slot: number, name: string): void => {
    sim.config = defaultConfig(model);
    f(sim.config);
    sim.config.presetName = name;
    sim.request(CMD.STORE_PRESET, [slot]);
  };
  edit((c) => { c.inputs[0].gain = 250; c.outputs[0].name = 'TOP L'; }, 1, 'Soiree');
  edit((c) => { c.outputs[1].mute = true; c.outputs[0].delay = 480; c.inputs[1].peq[2].gain = 150; }, 2, 'Concert');
  edit((c) => { c.outputs[2].comp.threshold = 40; c.outputs[3].limiter.threshold = 100; }, 7, 'Club 7');
  sim.request(CMD.LOAD_PRESET, [2]);
  sim.config.inputs[0].gain = 260; // played with since the recall
  return sim;
}

const open = (sim: VirtualDsp, o: SessionOptions = {}): DeviceSession =>
  new DeviceSession(sim.transport(), { meterIntervalMs: 1000, timeoutMs: 200, retries: 1, ...o });

const nextFound = (s: DeviceSession): Promise<FoundState> => new Promise((r) => { const off = s.on('found', (f) => { off(); r(f); }); });

/** Every command sent by the session, as opcodes. */
const sentOps = (s: DeviceSession): number[] => {
  const out: number[] = [];
  s.on('frame', (f) => { if (f.dir === 'tx') out.push(parseInt(f.hex.slice(0, 2), 16)); });
  return out;
};

/** The device changed by another editor, on another link. */
const elsewhere = (sim: VirtualDsp, c: number, data: number[] = []): void => { sim.request(c, data); };

describe('settings memory layout (firmware v1.04, measured in the emulator)', () => {
  it('places the presets and the live settings where the firmware keeps them', () => {
    expect(presetRecordAddress('dsp206', 1)).toBe(0x17);
    expect(presetRecordAddress('dsp206', 2)).toBe(0x3cd);
    expect(presetRecordAddress('dsp206', 0)).toBe(0x4a4f);
    expect(presetRecordAddress('dsp408', 2)).toBe(0x5c1);
    expect(presetRecordAddress('dsp408', 3)).toBe(0xb6b);
    expect(presetRecordAddress('dsp408', 0)).toBe(0x715f);
    expect(() => presetRecordAddress('dsp206', 21)).toThrow(RangeError);
  });

  it('turns a record back into the configuration, the parts it does not keep aside', () => {
    for (const model of ['dsp206', 'dsp408'] as const) {
      const c = defaultConfig(model);
      c.inputs[1].gain = 123; c.outputs[2].name = 'SUB'; c.outputs[0].peq[4].freq = 77; c.outputs[1].peqBypass = true; c.toneSource = 2;
      const rec = recordOfConfig(c);
      expect(rec.length).toBe(storedConfigBytes(model));
      const back = configFromRecord(model, rec, c.delayUnit);
      expect(back.inputs[1].gain).toBe(123);
      expect(back.outputs[2].name).toBe('SUB');
      expect(back.outputs[1].peqBypass).toBe(false); // not kept: a recall clears it
      expect(back.toneSource).toBe(0);
      expect(sameStoredSettings(back, c)).toBe(true);
      back.outputs[0].peq[4].freq = 78;
      expect(sameStoredSettings(back, c)).toBe(false);
    }
  });

  it('never asks for more than the firmware answers', () => {
    expect(() => cmd.eepromRead(0, EEPROM_READ_LIMIT + 5)).toThrow(RangeError);
    expect(() => cmd.eepromRead(0, 0)).toThrow(RangeError);
    expect(cmd.eepromRead(0x715f, 50).data).toEqual([0x5f, 0x71, 50]);
  });

  it('the virtual DSP lays its memory out the same way', () => {
    const sim = installed('dsp206');
    const at = (slot: number, n: number): number[] => sim.readMemory(presetRecordAddress('dsp206', slot), n);
    expect(at(3, 4)).toEqual([0x00, 0xff, 0xff, 0xff]); // factory content
    expect(at(2, storedConfigBytes('dsp206'))).toEqual(Array.from(recordOfConfig(sim.slots[1].config!)));
    expect(at(0, storedConfigBytes('dsp206'))).toEqual(Array.from(recordOfConfig(sim.config)));
    // and, like the firmware, does not answer a read that is too long
    expect(sim.request(CMD.EEPROM_READ, [0, 0, 255])).toEqual([]);
    expect(sim.request(CMD.EEPROM_READ, [0, 0, 250])[0].data.length).toBe(250);
  });
});

describe('scan: everything the device holds, the sound untouched', () => {
  it('reads the 20 slots, the live settings and the system without recalling anything', async () => {
    for (const model of ['dsp206', 'dsp408'] as const) {
      const sim = installed(model);
      const before = serializeConfig(sim.config);
      const s = open(sim);
      const ops = sentOps(s);
      const found = nextFound(s);
      await s.connect();
      const f = await found;
      expect(f.presetsRead).toBe(true);
      expect(s.snap.scan).toMatchObject({ state: 'done', presets: 3 });
      expect(s.snap.scan!.done).toBe(s.snap.scan!.total);
      expect(f.activePreset).toBe(2);
      expect(f.live.inputs[0].gain).toBe(260);
      expect(f.unit.presets.map((p) => p?.slot ?? null).filter(Boolean)).toEqual([1, 2, 7]);
      expect(f.unit.presets[1]!.name).toBe('Concert');
      for (const k of [0, 1, 6]) expect(sameStoredSettings(f.unit.presets[k]!.config, sim.slots[k].config!)).toBe(true);
      expect(f.unit.system.deviceId).toBe(1);
      // nothing recalled, nothing written
      expect(ops.filter((c) => [CMD.LOAD_PRESET, CMD.LOAD_PRESET_ALT, CMD.STORE_PRESET, CMD.WRITE_PRESET_PAGE].includes(c as never))).toEqual([]);
      expect(sim.active).toBe(2);
      expect(serializeConfig(sim.config)).toEqual(before);
      await s.close();
    }
  });

  it('downloads a whole unit silently, with the same content as the editor’s way', async () => {
    const sim = installed();
    const s = open(sim);
    await s.connect();
    await s.scan();
    const ops = sentOps(s);
    const quiet = await s.downloadUnit();
    expect(ops).not.toContain(CMD.LOAD_PRESET);
    await s.close();
    // the Windows editor's way: every preset recalled in turn
    const t = open(sim, { scan: false });
    await t.connect();
    const loud = await t.downloadUnit();
    await t.close();
    expect(quiet.presets.map((p) => p?.name ?? null)).toEqual(loud.presets.map((p) => p?.name ?? null));
    for (const [i, p] of quiet.presets.entries()) if (p) expect(sameStoredSettings(p.config, loud.presets[i]!.config)).toBe(true);
    expect(quiet.system.raw).toEqual(loud.system.raw);
  });

  it('only keeps the names when the memory does not hold the live settings (another firmware)', async () => {
    const sim = installed();
    sim.readMemory = (addr, n) => Array.from({ length: n }, (_, i) => (addr + i < 0x17 ? sim.eeprom[addr + i] : 0x5a));
    const s = open(sim);
    const found = nextFound(s);
    await s.connect();
    const f = await found;
    expect(f.presetsRead).toBe(false);
    expect(s.snap.scan?.state).toBe('partial');
    expect(f.unit.presets.every((p) => p === null)).toBe(true);
    // the unit backup then recalls each preset, like the Windows editor
    const ops = sentOps(s);
    const u = await s.downloadUnit();
    expect(ops).toContain(CMD.LOAD_PRESET);
    expect(u.presets[6]?.name).toBe('Club 7');
    await s.close();
  });

  it('goes on while the user edits, and sees what the edits changed', async () => {
    const sim = installed();
    const s = open(sim);
    const found = nextFound(s);
    await s.connect();
    await s.apply({ t: 'gain', ch: 4, raw: 200 }); // during the scan
    const f = await found;
    expect(f.presetsRead).toBe(true);
    expect(sim.config.outputs[0].gain).toBe(200);
    await s.close();
  });

  it('keeps what it found up to date with the presets this session stores or writes', async () => {
    const sim = installed();
    const s = open(sim);
    await s.connect();
    await s.scan();
    await s.apply({ t: 'mute', ch: 5, on: true });
    await s.storePreset(4, 'Neu');
    const before = s.found!;
    expect(s.found!.unit.presets[3]?.name).toBe('Neu');
    expect(s.found!.unit.presets[3]!.config.outputs[1].mute).toBe(true);
    const c = cloneConfig(s.config!); c.outputs[3].gain = 111;
    await s.writePresetSlot(9, c, 'Ecrit');
    expect(s.found!.unit.presets[8]!.config.outputs[3].gain).toBe(111);
    expect(before.unit.presets[8]).toBeNull(); // what was handed out before stays as it was
    await s.close();
  });

  it('reads everything again when this session stores a preset during the read', async () => {
    const sim = installed();
    const s = open(sim);
    const seen: FoundState[] = [];
    s.on('found', (f) => { seen.push(f); });
    const found = nextFound(s);
    await s.connect(); // the read goes on in the background
    expect(s.snap.scan?.state).toBe('reading');
    await s.apply({ t: 'mute', ch: 5, on: true });
    await s.storePreset(4, 'Pendant'); // a slot this read did not plan to read
    const f = await found;
    expect(f.presetsRead).toBe(true);
    expect(f.unit.presets[3]?.name).toBe('Pendant');
    expect(f.unit.presets[3]!.config.outputs[1].mute).toBe(true);
    expect(s.snap.scan).toMatchObject({ state: 'done', presets: 4 });
    expect(seen).toEqual([f]); // the read overtaken by the store was never published
    expect(s.found).toBe(f);
    await s.close();
  });

  it('proxy mode turned on later keeps the presets stored during the first read', async () => {
    const sim = installed();
    const s = open(sim);
    const saved: NativeUnitFile[] = [];
    const host: ProxyHost = {
      save: async (e) => { saved.push(e.data); return { id: `ref${saved.length}`, name: e.name, savedAt: '' }; },
      load: async (id) => saved[Number(id.slice(3)) - 1],
      persist: () => { /* nothing to remember here */ },
    };
    const proxy = new DeviceProxy({ host, label: () => 'Salle' });
    const found = nextFound(s);
    await s.connect();
    proxy.attach(s);
    await s.storePreset(3, 'Trois'); // during the read
    await s.loadPreset(3);
    await s.apply({ t: 'gain', ch: 4, raw: 200 });
    await found;
    expect(proxy.state().found).toMatchObject({ activePreset: 3, presetsRead: true, liveDiffers: 1 });
    proxy.set(true);
    await vi.waitFor(() => expect(proxy.reference).not.toBeNull());
    expect(saved).toHaveLength(1);
    expect(saved[0].presets[2]?.name).toBe('Trois');
    expect(saved[0].presets.filter(Boolean).map((p) => p!.slot)).toEqual([1, 2, 3, 7]);
    await s.close();
  });
});

describe('verify: changes made elsewhere', () => {
  const ready = async (model: Model = 'dsp408'): Promise<{ sim: VirtualDsp; s: DeviceSession }> => {
    const sim = installed(model);
    const s = open(sim, { quietMs: 0 });
    await s.connect();
    await s.scan();
    return { sim, s };
  };

  it('sees nothing when nothing changed', async () => {
    const { s } = await ready();
    expect(await s.verify()).toBeNull();
    await s.close();
  });

  it('takes over a setting changed by another editor', async () => {
    const { sim, s } = await ready();
    const seen: ExternalChange[] = [];
    s.on('external', (c) => seen.push(c));
    elsewhere(sim, CMD.GAIN, [1, 200, 0]);
    elsewhere(sim, CMD.MUTE, [6, 1]);
    const c = await s.verify();
    expect(c).toMatchObject({ preset: null, changes: 2, presets: [] });
    expect(seen).toHaveLength(1);
    expect(s.config!.inputs[1].gain).toBe(200);
    expect(s.config!.outputs[2].mute).toBe(true);
    expect(serializeConfig(s.config!)).toEqual(sim.image());
    await s.close();
  });

  it('takes over a preset recalled elsewhere', async () => {
    const { sim, s } = await ready();
    elsewhere(sim, CMD.LOAD_PRESET, [7]);
    const c = await s.verify();
    expect(c?.preset).toEqual({ from: 2, to: 7 });
    expect(s.snap.activePreset).toBe(7);
    expect(s.config!.outputs[2].comp.threshold).toBe(40);
    await s.close();
  });

  it('sees a preset stored elsewhere and reads it', async () => {
    const { sim, s } = await ready();
    elsewhere(sim, CMD.GAIN, [0, 111, 0]);
    elsewhere(sim, CMD.PRESET_NAME, [...'Ailleurs'].map((x) => x.charCodeAt(0)));
    elsewhere(sim, CMD.STORE_PRESET, [12]);
    const found = nextFound(s);
    const c = await s.verify();
    expect(c?.presets).toEqual([12]);
    expect(s.snap.presets[11]).toMatchObject({ name: 'Ailleurs', user: true });
    const f = await found;
    expect(f.unit.presets[11]?.config.inputs[0].gain).toBe(111);
    await s.close();
  });

  it('leaves the session alone while it is editing', async () => {
    const sim = installed();
    const s = open(sim, { quietMs: 60_000 });
    await s.connect();
    await s.scan();
    await s.apply({ t: 'gain', ch: 0, raw: 222 });
    elsewhere(sim, CMD.GAIN, [1, 150, 0]);
    expect(await s.verify()).toBeNull();
    expect(s.config!.inputs[1].gain).not.toBe(150);
    await s.close();
  });

  it('checks on its own every watchMs, and stops when closed', async () => {
    const sim = installed();
    const s = open(sim, { quietMs: 0, watchMs: 40 });
    await s.connect();
    await s.scan();
    const seen = new Promise<ExternalChange>((r) => s.on('external', r));
    elsewhere(sim, CMD.GAIN, [2, 199, 0]);
    expect((await seen).changes).toBe(1);
    expect(s.watchMs).toBe(40);
    await s.close();
    const sent = sentOps(s);
    await new Promise((r) => setTimeout(r, 120));
    expect(sent).toEqual([]);
  });

  it('counts the parameters that differ, link steps aside', () => {
    const a = defaultConfig('dsp408'), b = cloneConfig(a);
    b.outputs[0].link = 0b11; b.outputs[1].link = 0b11; b.inputs[0].gain = 10;
    expect(countChanges(a, b)).toBe(2);
    expect(countChanges(b, b)).toBe(0);
  });
});

describe('restoreState: back to the state found', () => {
  it('rewrites only the presets that changed, recalls the preset and sets the live settings back', async () => {
    const sim = installed();
    const s = open(sim);
    await s.connect();
    const f = (await s.scan())!;
    // a night later: U02 overwritten, a preset added in U05, U07 recalled and played with
    await s.apply({ t: 'gain', ch: 6, raw: 30 });
    await s.storePreset(2, 'Concert');
    await s.storePreset(5, 'Nouveau');
    await s.loadPreset(7);
    await s.apply({ t: 'gain', ch: 0, raw: 280 });
    const ops = sentOps(s);
    const r = await s.restoreState({ activePreset: f.activePreset, live: f.live, presets: f.unit.presets });
    expect(r.written).toEqual([2]);
    expect(r.kept).toEqual([5]);
    expect(r.recalled).toBe(true);
    expect(r.changes).toBeGreaterThan(0);
    expect(ops.filter((c) => c === CMD.WRITE_PRESET_PAGE).length).toBe(sim.model === 'dsp408' ? 29 : 19);
    expect(sim.active).toBe(2);
    expect(sameStoredSettings(sim.slots[1].config!, f.unit.presets[1]!.config)).toBe(true);
    expect(sameStoredSettings(sim.config, f.live)).toBe(true);
    expect(sim.config.inputs[0].gain).toBe(260);
    expect(s.snap.presets[4]).toMatchObject({ name: 'Nouveau', user: true });
    await s.close();
  });

  it('refuses a state of the other model', async () => {
    const sim = installed('dsp206');
    const s = open(sim);
    await s.connect();
    await expect(s.restoreState({ activePreset: 0, live: defaultConfig('dsp408'), presets: [] })).rejects.toThrow();
    await s.close();
  });
});
