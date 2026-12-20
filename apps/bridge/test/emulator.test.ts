// Integration tests against the real firmware running in the emulator (emulator/server.py).
// Skipped unless DSP_EMULATOR lists the emulated units, for example:
//   python3 emulator/server.py 206 & python3 emulator/server.py 408 --port 9762 &
//   DSP_EMULATOR=localhost:9761,localhost:9762 npm run test:emulator
// Each unit is left as it was found (settings, presets, network), except for the lock and PTS
// passwords, which go back to the factory values.

import { describe, expect, it } from 'vitest';
import { CMD, DeviceSession, encodeFrame, GAIN_RAW_0DB, masksFromLeaders, MODELS, sameStoredSettings, type DeviceConfig } from '@dsp-studio/protocol';
import { tcpTransport } from '../src/transports.ts';

const targets = (process.env.DSP_EMULATOR ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const T = 120_000;

async function open(target: string): Promise<DeviceSession> {
  const [host, port] = target.split(':');
  const s = new DeviceSession(await tcpTransport(host, Number(port || 9761)), { meterIntervalMs: 60_000 });
  await s.connect();
  return s;
}
const outGain = (c: DeviceConfig, i: number): number => c.outputs[i].gain;
/** Every channel on its own: the firmware applies an edit to the whole link group. */
async function unlinkAll(s: DeviceSession): Promise<void> {
  const m = MODELS[s.snap.model!];
  const own = (n: number): number[] => masksFromLeaders(Array.from({ length: n }, (_, i) => i));
  await s.apply({ t: 'link', kind: 'in', masks: own(m.inputs) });
  await s.apply({ t: 'link', kind: 'out', masks: own(m.outputs) });
}
/** The live config, apart from the header bytes, which tell where it was loaded from. */
const settings = (c: DeviceConfig): Omit<DeviceConfig, 'header'> => { const { header: _h, ...rest } = c; return rest; };

describe.skipIf(!targets.length)('real firmware (emulator)', () => {
  for (const target of targets) {
    describe(target, () => {
      it('connects, reads everything, edits and stores like the Windows editor', async () => {
        const s = await open(target);
        try {
          expect(s.snap.status).toBe('ready');
          const m = MODELS[s.snap.model!];
          expect(s.snap.version).toMatch(/^DSP(206|408) V0104/);
          expect(s.snap.presets).toHaveLength(20);
          expect(s.snap.system?.ip).toBeDefined();
          const before = structuredClone(s.config!);
          await unlinkAll(s);

          // live edit, read back from the firmware
          await s.apply({ t: 'gain', ch: m.inputs, raw: GAIN_RAW_0DB - 30 });
          expect(outGain(await s.readConfig(), 0)).toBe(GAIN_RAW_0DB - 30);

          // preset written page by page (0x25) into U20 without touching the sound, then recalled
          const target20 = structuredClone(s.config!);
          target20.outputs[1].gain = GAIN_RAW_0DB - 60;
          await s.writePresetSlot(20, target20, 'INTEGRATION');
          expect(outGain(s.config!, 1)).toBe(before.outputs[1].gain);
          await s.loadPreset(20);
          expect(s.snap.activePreset).toBe(20);
          expect(s.config!.presetName.trim()).toBe('INTEGRATION');
          expect(outGain(s.config!, 1)).toBe(GAIN_RAW_0DB - 60);
          expect(outGain(s.config!, 0)).toBe(GAIN_RAW_0DB - 30);

          // back to what the unit had
          await s.pushConfig(before);
          expect(settings(await s.readConfig())).toEqual(settings(before));
        } finally { await s.close(); }
      }, T);

      it('backs up and restores the whole unit (.unt), with a factory reset in between', async () => {
        const s = await open(target);
        try {
          const live = structuredClone(s.config!);
          await unlinkAll(s);
          const cfg = structuredClone(s.config!);
          cfg.inputs[0].gain = GAIN_RAW_0DB - 12;
          await s.writePresetSlot(7, cfg, 'SAUVEGARDE');
          const unit = await s.downloadUnit();
          expect(unit.presets[6]?.name.trim()).toBe('SAUVEGARDE');
          expect(unit.presets[6]?.config.inputs[0].gain).toBe(GAIN_RAW_0DB - 12);

          await s.factoryReset();
          expect(s.snap.presets[6].user).toBe(false);

          await s.uploadUnit(unit);
          expect(s.snap.presets[6].user).toBe(true);
          expect(s.snap.presets[6].name.trim()).toBe('SAUVEGARDE');
          await s.loadPreset(7);
          expect(s.config!.inputs[0].gain).toBe(GAIN_RAW_0DB - 12);
          await s.pushConfig(live);
        } finally { await s.close(); }
      }, T * 3);

      it('proxy mode: reads every preset from the memory without recalling one, follows a change made elsewhere, goes back', async () => {
        const s = await open(target);
        let live: DeviceConfig, active: number, a: DeviceConfig, b: DeviceConfig;
        try {
          live = structuredClone(s.config!);
          active = s.snap.activePreset;
          // two presets stored without touching the sound, like another editor would have left them
          a = structuredClone(live); a.inputs[1].gain = GAIN_RAW_0DB - 18; a.outputs[0].name = 'SCAN A'; a.presetName = 'SCAN A';
          b = structuredClone(live); b.outputs[1].mute = !b.outputs[1].mute; b.outputs[0].delay = 321; b.presetName = 'SCAN B';
          await s.writePresetSlot(19, a, 'SCAN A');
          await s.writePresetSlot(20, b, 'SCAN B');
        } finally { await s.close(); }

        const t = await open(target);
        try {
          const ops: number[] = [];
          t.on('frame', (f) => { if (f.dir === 'tx') ops.push(parseInt(f.hex.slice(0, 2), 16)); });
          const f = await t.scan();
          expect(t.snap.scan?.state).toBe('done');
          expect(f?.presetsRead).toBe(true);
          expect(f!.activePreset).toBe(active);
          expect(f!.unit.presets[18]?.name.trim()).toBe('SCAN A');
          expect(f!.unit.presets[19]?.name.trim()).toBe('SCAN B');
          expect(sameStoredSettings(f!.unit.presets[18]!.config, a)).toBe(true);
          expect(sameStoredSettings(f!.unit.presets[19]!.config, b)).toBe(true);
          for (const p of f!.unit.presets) if (p) expect(t.snap.presets[p.slot - 1].user).toBe(true);
          // nothing recalled: the sound never changed
          expect(ops.filter((c) => c === CMD.LOAD_PRESET || c === CMD.LOAD_PRESET_ALT)).toEqual([]);
          expect(settings(await t.readConfig())).toEqual(settings(live));

          // a gain changed elsewhere (frame sent behind the session's back) is seen and taken over
          const raw = GAIN_RAW_0DB - 7;
          await t.transport.send(encodeFrame(CMD.GAIN, [1, raw & 0xff, raw >> 8], 0, t.snap.deviceId));
          await new Promise((r) => setTimeout(r, 400));
          const c = await t.verify();
          expect(c?.changes).toBeGreaterThanOrEqual(1);
          expect(t.config!.inputs[1].gain).toBe(raw);

          // and back to the state found
          await t.loadPreset(19);
          const r = await t.restoreState({ activePreset: f!.activePreset, live: f!.live, presets: f!.unit.presets });
          expect(r.written).toEqual([]);
          expect(t.snap.activePreset).toBe(active);
          expect(sameStoredSettings(await t.readConfig(), live)).toBe(true);
        } finally { await t.close(); }
      }, T * 2);

      it('locks with a password and refuses a wrong one', async () => {
        const s = await open(target);
        try {
          await s.lock('5678');
          expect(s.snap.status).toBe('locked');
          expect(await s.unlock('1111')).toBe(false);
          expect(s.snap.lock?.locked).toBe(true);
          expect(await s.unlock('5678')).toBe(true);
          expect(s.snap.status).toBe('ready');
        } finally { await s.close(); }
      }, T);

      it('sets up the power-on counter (PTS) and checks its password', async () => {
        const s = await open(target);
        try {
          await s.ptsSetup('4321', 50, true);
          expect(s.snap.lock).toMatchObject({ ptsOn: true, ptsLimit: 50 });
          expect(await s.unlockPts('0000')).toBe(false);
          expect(await s.unlockPts('4321')).toBe(true);
          await s.ptsSetup('0000', 9999, false);
          expect(s.snap.lock?.ptsOn).toBe(false);
        } finally { await s.close(); }
      }, T);

      it('stores the device id and IP address (used at the next power on)', async () => {
        const s = await open(target);
        try {
          const { deviceId, ip } = s.snap.system!;
          await s.setNetwork(deviceId, [10, 0, 0, 42]);
          expect(s.snap.system!.ip).toEqual([10, 0, 0, 42]);
          await s.setNetwork(deviceId, ip);
          expect(s.snap.system!.ip).toEqual(ip);
        } finally { await s.close(); }
      }, T);

      it('copies a channel inside the firmware', async () => {
        const s = await open(target);
        try {
          const m = MODELS[s.snap.model!];
          const live = structuredClone(s.config!);
          await unlinkAll(s);
          await s.apply({ t: 'hpf', ch: m.inputs, x: { ...s.config!.outputs[0].hpf, freq: 120, slope: 4 } });
          await s.apply({ t: 'copy', src: m.inputs, dst: m.inputs + 2 });
          const read = await s.readConfig();
          expect(read.outputs[2].hpf).toEqual(read.outputs[0].hpf);
          expect(read.outputs[2].name).toBe(live.outputs[2].name);
          await s.pushConfig(live);
        } finally { await s.close(); }
      }, T);
    });
  }
});
