// Real DJ sets through the automatic gain. The readings are what the meters give on recordings of
// real sets (fixtures/real-sets.json: the sample peak of each 250 ms, see docs/gain-auto-sets-reels.md),
// played 4 times a second like the session does. The mixer level is set so that a set sits at the
// target, or moved by a few dB to play a DJ change. The first version of the automatic gain failed
// every test below: it moved the gain 59 times in an hour on a set already at the target, went back
// and forth on the records of a vinyl set, waited two minutes before raising a quieter DJ, and kept
// raising for a while after a louder one.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gainRawToDb } from '../src/codecs.ts';
import { defaultConfig } from '../src/config.ts';
import { LevelerCore, LEVELER_DEFAULTS } from '../src/leveler.ts';
import { applyAction } from '../src/state.ts';

interface RealSet { name: string; what: string; minutes: number; readings: string }
const here = dirname(fileURLToPath(import.meta.url));
const SETS = (JSON.parse(readFileSync(join(here, 'fixtures', 'real-sets.json'), 'utf8')) as { sets: RealSet[] }).sets;

type Src = (number | null)[];
/** Meter level of a set (both channels), dBFS, 4 a second; null: silence. */
function levels(name: string): Src {
  const set = SETS.find((s) => s.name === name);
  if (!set) throw new Error(name);
  return Array.from(Buffer.from(set.readings, 'base64'), (q) => (q === 0 ? null : q / 2 - 100));
}

const TARGET = LEVELER_DEFAULTS.target;
const powerMean = (xs: number[]): number => 10 * Math.log10(xs.reduce((a, x) => a + 10 ** (x / 10), 0) / xs.length);
/** Level of a set as a sound engineer sets it: power mean of its music, quiet passages left out. */
function setLevel(src: Src): number {
  const v = src.filter((x): x is number => x !== null && x > -50);
  const m = powerMean(v);
  return powerMean(v.filter((x) => x >= m - 10));
}
/** The set played so that its level is the target, plus `db`. */
const atTarget = (src: Src, db = 0): Src => { const off = TARGET - setLevel(src) + db; return src.map((x) => (x === null ? null : x + off)); };
const silence = (seconds: number): Src => Array<null>(seconds * 4).fill(null);

interface Step { t: number; dir: 1 | -1 }
/** Plays the readings (meters after the gain) and applies the edits like the session does. */
function play(src: Src): { steps: Step[]; corr: number[]; backs: number } {
  const cfg = defaultConfig('dsp206');
  const core = new LevelerCore({ ...LEVELER_DEFAULTS, enabled: true, inputs: [0, 1], meter: 'post' });
  const steps: Step[] = [];
  const corr: number[] = [];
  const db = Array<number>(12).fill(-140);
  src.forEach((x, i) => {
    const t = i * 250;
    const g = gainRawToDb(cfg.inputs[0].gain);
    db[0] = db[1] = x === null ? -140 : x + g;
    core.observe(t, db, cfg, 0);
    const next = core.decide(t, cfg);
    if (next !== null) {
      const dir = next > core.correction ? 1 : -1;
      const acts = core.actionsFor(next, cfg);
      for (const a of acts) applyAction(cfg, a);
      core.commit(t, next, cfg, acts.length);
      if (acts.length) steps.push({ t, dir });
    }
    corr.push(core.correction);
  });
  // a step the other way less than 2 minutes after the previous one: up in a quiet passage, then
  // down again when the music comes back (or the other way round)
  const backs = steps.filter((s, i) => i > 0 && s.dir !== steps[i - 1].dir && s.t - steps[i - 1].t < 120_000).length;
  return { steps, corr, backs };
}

/** How far the loud parts of 3 minute stretches stand from their median (mean, dB), with the
 *  correction or without it: how even the records come out. */
function spread(src: Src, corr: number[] | null): number {
  const loud: number[] = [];
  for (let a = 0; a + 720 <= src.length; a += 720) {
    const blocks: number[] = [];
    for (let b = a; b < a + 720; b += 12) {
      const v: number[] = [];
      for (let i = b; i < b + 12; i++) { const x = src[i]; if (x !== null && x > -50) v.push(x + (corr ? corr[i] : 0)); }
      if (v.length >= 6) blocks.push(powerMean(v));
    }
    blocks.sort((x, y) => y - x);
    if (blocks.length >= 30) loud.push(powerMean(blocks.slice(0, Math.round(blocks.length / 2))));
  }
  const m = [...loud].sort((x, y) => x - y)[Math.floor(loud.length / 2)];
  return loud.reduce((s, x) => s + Math.abs(x - m), 0) / loud.length;
}

describe('automatic gain on real DJ sets', () => {
  it('leaves a set at the target alone: a few steps in an hour, never back and forth', () => {
    const src = atTarget(levels('A')); // 69 min of a live tekno set
    const r = play(src);
    expect(r.steps.length).toBeLessThanOrEqual(8); // the first version: 59
    expect(r.backs).toBe(0); // the first version: 8
    expect(spread(src, r.corr)).toBeLessThanOrEqual(spread(src, null) + 0.05);
  });

  it('evens out the records of a vinyl set cut at different levels, without pumping', () => {
    const src = atTarget(levels('B')); // 55 min of hardtrance, records up to 5 dB apart
    const r = play(src);
    const before = spread(src, null), after = spread(src, r.corr);
    expect(before).toBeGreaterThan(0.6);
    expect(after).toBeLessThan(before * 0.75);
    expect(r.steps.length).toBeLessThanOrEqual(40); // the first version: 93
    expect(r.backs).toBeLessThanOrEqual(4); // the first version: 10
  });

  // 20 min of B at the target, 10 s of silence, then the next DJ (A, from its second minute) 5 dB off
  const change = (db: number): { r: ReturnType<typeof play>; at: number } => {
    const first = atTarget(levels('B')).slice(2400, 7200);
    const next = atTarget(levels('A'), db).slice(240, 240 + 4800);
    return { r: play([...first, ...silence(10), ...next]), at: (first.length + 40) * 250 };
  };

  it('raises a quieter DJ within a minute and a half, and only raises', () => {
    const { r, at } = change(-5);
    const c0 = r.corr[at / 250];
    const after = (s: number): number => r.corr[(at + s * 1000) / 250] - c0;
    expect(after(30)).toBe(0); // the first half minute is listened to
    expect(after(90)).toBeGreaterThanOrEqual(3); // the first version: still nothing after 2 min
    expect(after(300)).toBeGreaterThanOrEqual(4.5);
    expect(r.steps.filter((s) => s.t >= at && s.dir < 0)).toEqual([]);
  });

  it('lowers a louder DJ within half a minute, and only lowers', () => {
    const { r, at } = change(5);
    const c0 = r.corr[at / 250];
    const after = (s: number): number => r.corr[(at + s * 1000) / 250] - c0;
    expect(after(30)).toBeLessThanOrEqual(-3);
    expect(r.steps.filter((s) => s.t >= at && s.dir > 0)).toEqual([]); // the first version: 12 steps up
  });
});
