// Texts that must stay on one line in a box of a given width: each one comes in several forms, longest first
// ("Sources A+C+D", "← A+C+D"), and the longest form that fits is shown. Nothing wraps and nothing is cut.
import { useLayoutEffect, useState, type RefObject } from 'react';

const widths = new Map<string, number>();
let ctx: CanvasRenderingContext2D | null | undefined;

/** Width of a text in the font of an element, letter spacing included (cached). */
export function textWidth(el: Element, text: string): number {
  const cs = getComputedStyle(el);
  const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const spacing = Number.parseFloat(cs.letterSpacing) || 0;
  const key = `${font}|${spacing}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (ctx === undefined) ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return 0;
    ctx.font = font;
    w = ctx.measureText(text).width + spacing * [...text].length;
    widths.set(key, w);
  }
  return w;
}

/** Horizontal padding and borders of an element. */
export function sidesOf(el: Element): number {
  const cs = getComputedStyle(el);
  return ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((s, k) => s + (Number.parseFloat(cs[k as 'paddingLeft']) || 0), 0);
}

/**
 * Picks a form for each text: `pick(box)` gets the box being watched and returns the index of the form of each text
 * (0 = longest). Runs again whenever the box changes size or the texts change, before the page is painted.
 */
export function useFit(ref: RefObject<HTMLElement | null>, texts: string[][], pick: (box: HTMLElement, texts: string[][]) => number[]): number[] {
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
    return () => ro.disconnect();
    // texts are described by key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, key]);
  return texts.length && chosen.key === key ? chosen.at : texts.map(() => 0);
}

/** The first form of each text that fits `room` px once `sides` px are added (the last form when none does). */
export function fitting(el: Element, texts: string[][], room: number, sides: number): number[] {
  return texts.map((forms) => {
    const i = forms.findIndex((f) => textWidth(el, f) + sides <= room + 0.5);
    return i < 0 ? forms.length - 1 : i;
  });
}
