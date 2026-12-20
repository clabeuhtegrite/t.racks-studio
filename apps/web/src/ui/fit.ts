// Texts that must stay on one line in a box of a given width: each one comes in several forms, longest first
// ("Sources A+C+D", "← A+C+D"), and the longest form that fits is shown. Nothing wraps and nothing is cut.
import { useLayoutEffect, useState, type RefObject } from 'react';

const widths = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null | undefined;
let probe: HTMLSpanElement | null = null;

/** Width of a text in the font of an element, letter spacing and tabular figures included (cached). */
export function textWidth(el: Element, text: string): number {
  const cs = getComputedStyle(el);
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const spacing = Number.parseFloat(cs.letterSpacing) || 0;
  const numeric = cs.fontVariantNumeric || 'normal';
  const key = `${font}|${spacing}|${numeric}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (numeric !== 'normal') {
      // a canvas knows nothing of tabular figures (wider than the usual ones): a hidden copy of the text is measured
      if (!probe) {
        probe = document.createElement('span');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;white-space:pre;pointer-events:none';
        document.body.append(probe);
      }
      probe.style.font = font;
      probe.style.letterSpacing = cs.letterSpacing;
      probe.style.fontVariantNumeric = numeric;
      probe.textContent = text;
      w = probe.getBoundingClientRect().width;
    } else {
      if (ctx === undefined) ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) return 0;
      ctx.font = font;
      w = ctx.measureText(text).width + spacing * [...text].length;
    }
    widths.set(key, w);
  }
  return w;
}

/** Horizontal padding and borders of an element. */
export function sidesOf(el: Element): number {
  const cs = getComputedStyle(el);
  return ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((s, k) => s + (Number.parseFloat(cs[k as 'paddingLeft']) || 0), 0);
}

/** data-fit of a box at step n of its shorter forms: the words "1 2 … n", so that the CSS of a step
 *  (`[data-fit~="k"]`) applies at every step above it. */
export function fitSteps(n: number): string {
  return Array.from({ length: n }, (_, i) => i + 1).join(' ');
}

/**
 * Picks a form for each text: `pick(box)` gets the box being watched and returns the index of the form of each text
 * (0 = longest). Runs again whenever the box (or the element `watch` gives) changes size or the texts change, before
 * the page is painted.
 */
export function useFit(
  ref: RefObject<HTMLElement | null>, texts: string[][], pick: (box: HTMLElement, texts: string[][]) => number[],
  watch?: (box: HTMLElement) => Element | null,
): number[] {
  const key = texts.map((f) => f.join('\u0001')).join('\u0002');
  const [chosen, setChosen] = useState<{ key: string; at: number[] }>({ key: '', at: [] });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || !texts.length || typeof ResizeObserver === 'undefined') return;
    const run = (): void => {
      const at = pick(box, texts);
      setChosen((prev) => (prev.key === key && prev.at.length === at.length && prev.at.every((v, i) => v === at[i]) ? prev : { key, at }));
    };
    run();
    const ro = new ResizeObserver(run);
    ro.observe(box);
    const also = watch?.(box);
    if (also) ro.observe(also);
    return () => ro.disconnect();
    // texts are described by key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, key]);
  return texts.length && chosen.key === key ? chosen.at : texts.map(() => 0);
}

/**
 * Room of a text that shares a line with other boxes in `row` (a flex row): its own width plus what the line would
 * leave free if the row took the whole width of its parent. The row may be narrower than its parent or wrap meanwhile
 * (the free room is then negative): the result does not depend on the form shown, so a longer form comes back as
 * soon as the parent grows.
 */
export function roomInRow(text: HTMLElement, row: HTMLElement): number {
  const parent = row.parentElement;
  if (!parent) return text.clientWidth;
  const ps = getComputedStyle(parent);
  const avail = parent.clientWidth - (Number.parseFloat(ps.paddingLeft) || 0) - (Number.parseFloat(ps.paddingRight) || 0);
  let used = sidesOf(row);
  let n = 0;
  for (const c of Array.from(row.children)) {
    const cs = getComputedStyle(c);
    if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
    used += c.getBoundingClientRect().width + (Number.parseFloat(cs.marginLeft) || 0) + (Number.parseFloat(cs.marginRight) || 0);
    n++;
  }
  used += (Number.parseFloat(getComputedStyle(row).columnGap) || 0) * Math.max(0, n - 1);
  return text.getBoundingClientRect().width + avail - used;
}

/** The first form of each text that fits `room` px once `sides` px are added (the last form when none does). */
export function fitting(el: Element, texts: string[][], room: number, sides: number): number[] {
  return texts.map((forms) => {
    const i = forms.findIndex((f) => textWidth(el, f) + sides <= room + 0.5);
    return i < 0 ? forms.length - 1 : i;
  });
}
