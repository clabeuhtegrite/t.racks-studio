// The settings memory of the DSP (the I2C EEPROM where the firmware keeps everything), read
// straight with command 0x19. Measured on firmware v1.04 in the emulator, the same on both models:
//
//   0x00 .. 0x16    system settings (device ID, active preset, PTS, lock, IP address)
//   0x17 + k × S    user preset U(k+1), k = 0 .. 19
//   0x17 + 20 × S   the live settings, which the device takes back at power on
//
// S = 950 bytes on the DSP 206 (928-byte configuration) and 1450 on the DSP 408 (1448 bytes). Each
// record holds the configuration image of the page reads (0x27) from its first byte (0xff for a
// preset of the user, 0x00 while the slot holds the factory content) to the end of the band bypass
// masks. The test generator, the delay display unit and the PEQ / GEQ bypass words are not kept
// (0xff): the firmware resets them at each recall anyway.
//
// Reading a preset this way leaves the sound untouched, unlike recalling it (the Windows editor
// recalls every preset in turn to download a unit). A read of more than 250 bytes hangs firmware
// v1.04 (no answer, to that frame or the next ones, until the device is switched off and on): reads
// ask for 50 bytes at most, so that every answer fits one USB report, like the page reads.

import { defaultConfig, parseConfig, serializeConfig, type DeviceConfig } from './config.ts';
import { layoutOf, MODELS, type ModelId, type ModelSpec } from './models.ts';

/** bytes asked by one 0x19 read */
export const EEPROM_READ_MAX = 50;
/** the firmware answers reads up to this length; longer ones hang it */
export const EEPROM_READ_LIMIT = 250;
/** first byte of user preset U01 in the settings memory */
export const PRESET_RECORDS_BASE = 0x17;
const RECORD_SIZE: Record<ModelId, number> = { dsp206: 950, dsp408: 1450 };

const specOf = (m: ModelId | ModelSpec): ModelSpec => (typeof m === 'string' ? MODELS[m] : m);

/** Bytes between two preset records. */
export const presetRecordSize = (m: ModelId | ModelSpec): number => RECORD_SIZE[specOf(m).id];

/** Address of user preset `slot` (1 .. 20) in the settings memory; slot 0 = the live settings. */
export function presetRecordAddress(model: ModelId | ModelSpec, slot: number): number {
  const m = specOf(model);
  if (!(Number.isInteger(slot) && slot >= 0 && slot <= m.userPresets)) throw new RangeError(`preset ${slot} hors limites`);
  const k = slot === 0 ? m.userPresets : slot - 1;
  return PRESET_RECORDS_BASE + k * presetRecordSize(m);
}

/** Bytes of a configuration kept in the settings memory (up to the band bypass masks). */
export const storedConfigBytes = (model: ModelId | ModelSpec): number => layoutOf(specOf(model)).g.toneSource;

/**
 * The configuration held by a record. The parts the memory does not keep take the values a recall
 * gives them: test generator off, no EQ bypass; the delay display unit (a global setting) is `delayUnit`.
 */
export function configFromRecord(model: ModelId | ModelSpec, record: ArrayLike<number>, delayUnit = 0): DeviceConfig {
  const m = specOf(model);
  const n = storedConfigBytes(m);
  if (record.length < n) throw new RangeError(`enregistrement trop court : ${record.length} octets au lieu de ${n}`);
  const img = serializeConfig({ ...defaultConfig(m.id), delayUnit });
  for (let i = 0; i < n; i++) img[i] = record[i] & 0xff;
  return parseConfig(m, img);
}

/** The bytes of `cfg` a record keeps (header included): what the firmware writes when it stores it. */
export function recordOfConfig(cfg: DeviceConfig): Uint8Array {
  return serializeConfig(cfg).subarray(0, storedConfigBytes(cfg.model));
}

/**
 * Whether two configurations hold the same settings, as far as a stored preset goes (the header,
 * test generator, delay unit and EQ bypass words left out).
 */
export function sameStoredSettings(a: DeviceConfig, b: DeviceConfig): boolean {
  if (a.model !== b.model) return false;
  const x = serializeConfig(a), y = serializeConfig(b);
  const n = storedConfigBytes(a.model);
  for (let i = 2; i < n; i++) if (x[i] !== y[i]) return false;
  return true;
}
