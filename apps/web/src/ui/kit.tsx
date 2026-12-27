// Small UI building blocks shared by every screen.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons.tsx';
import type { Param } from './format.ts';
import { Slider } from './Slider.tsx';
import { t } from '../i18n.tsx';
import { fitting, roomInRow, textWidth, useFit } from './fit.ts';

export function Button(p: {
  children?: ReactNode; onClick?: () => void; icon?: IconName; kind?: 'primary' | 'ghost' | 'danger' | 'plain';
  small?: boolean; disabled?: boolean; title?: string; type?: 'button' | 'submit'; className?: string; active?: boolean;
}): React.JSX.Element {
  return (
    <button
      type={p.type ?? 'button'}
      className={`btn btn-${p.kind ?? 'plain'} ${p.small ? 'btn-sm' : ''} ${p.active ? 'is-active' : ''} ${!p.children ? 'btn-icon' : ''} ${p.className ?? ''}`}
      onClick={p.onClick}
      disabled={p.disabled}
      title={p.title}
      aria-label={!p.children ? p.title : undefined}
      aria-pressed={p.active === undefined ? undefined : p.active}
    >
      {p.icon && <Icon name={p.icon} />}
      {p.children && <span>{p.children}</span>}
    </button>
  );
}

/** Latching button (mute, phase, bypass...). `tone` colours the "on" state. */
export function Toggle(p: { on: boolean; onChange: (v: boolean) => void; children: ReactNode; tone?: 'red' | 'amber' | 'accent' | 'blue'; disabled?: boolean; title?: string; small?: boolean; icon?: IconName }): React.JSX.Element {
  return (
    <button
      type="button"
      className={`tg tg-${p.tone ?? 'accent'} ${p.on ? 'is-on' : ''} ${p.small ? 'tg-sm' : ''}`}
      aria-pressed={p.on}
      disabled={p.disabled}
      title={p.title}
      onClick={() => p.onChange(!p.on)}
    >
      {p.icon && <Icon name={p.icon} />}
      <span>{p.children}</span>
    </button>
  );
}

export function Segmented<T extends string | number>(p: { value: T; options: { value: T; label: ReactNode; title?: string }[]; onChange: (v: T) => void; disabled?: boolean; label: string; small?: boolean }): React.JSX.Element {
  return (
    <div className={`seg ${p.small ? 'seg-sm' : ''}`} role="radiogroup" aria-label={p.label}>
      {p.options.map((o) => (
        <button
          key={String(o.value)} type="button" role="radio" aria-checked={o.value === p.value} title={o.title}
          className={o.value === p.value ? 'is-on' : ''} disabled={p.disabled} onClick={() => p.onChange(o.value)}
        >{o.label}</button>
      ))}
    </div>
  );
}

/** room the native arrow of a select takes inside its content box */
const SELECT_ARROW = 22;

/**
 * A list. An option may also give shorter labels (`fit`, longest first): when its full label does not fit the width
 * of the list, every option switches to the same shorter form, so the chosen one is never cut.
 */
export function Select<T extends string | number>(p: { value: T; options: { value: T; label: string; fit?: string[] }[]; onChange: (v: T) => void; disabled?: boolean; label: string; className?: string }): React.JSX.Element {
  const ref = useRef<HTMLSelectElement>(null);
  const forms = p.options.some((o) => o.fit?.length) ? p.options.map((o) => [o.label, ...(o.fit ?? [])]) : [];
  const [level = 0] = useFit(ref, forms, (box, texts) => {
    const cs = getComputedStyle(box);
    const room = box.clientWidth - (Number.parseFloat(cs.paddingLeft) || 0) - (Number.parseFloat(cs.paddingRight) || 0) - SELECT_ARROW;
    const depth = Math.max(1, ...texts.map((f) => f.length));
    for (let k = 0; k < depth; k++) if (texts.every((f) => textWidth(box, f[Math.min(k, f.length - 1)]) <= room + 0.5)) return [k];
    return [depth - 1];
  });
  return (
    <select
      ref={ref} className={`select ${p.className ?? ''}`} aria-label={p.label} value={String(p.value)} disabled={p.disabled}
      onChange={(e) => {
        const o = p.options.find((x) => String(x.value) === e.target.value);
        if (o) p.onChange(o.value);
      }}
    >
      {p.options.map((o) => {
        const forms = [o.label, ...(o.fit ?? [])];
        const text = forms[Math.min(level, forms.length - 1)];
        return <option key={String(o.value)} value={String(o.value)} title={text === o.label ? undefined : o.label}>{text}</option>;
      })}
    </select>
  );
}

/**
 * A text kept on one line: the longest of its forms (longest first) that fits the width its box is given. The box
 * must take its width from the layout, never from its text (a block, a grid cell, a flex item that grows from 0),
 * or it would never find room again for a longer form. The full text is the tooltip while a shorter form shows.
 * With `row` (the selector of a flex row around it, a card head for instance), the box keeps the width of its text
 * and the room is what that row leaves on one line of the width of its parent (see roomInRow).
 * With `wrap`, the box never gets narrower than its shortest form: in a flex row that may wrap, it then goes to the
 * next line rather than be cut.
 */
export function FitText({ forms, className, title, row, wrap }: { forms: string[]; className?: string; title?: string; row?: string; wrap?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const rowOf = (box: HTMLElement): HTMLElement | null => (row ? box.closest<HTMLElement>(row) : null);
  const [at = 0] = useFit(ref, [forms], (box, texts) => {
    const r = rowOf(box);
    return fitting(box, texts, r ? roomInRow(box, r) : box.clientWidth, 0);
  }, (box) => rowOf(box)?.parentElement ?? null);
  const shortest = forms[forms.length - 1] ?? '';
  useLayoutEffect(() => {
    const box = ref.current;
    if (box) box.style.minWidth = wrap ? `min(100%, ${Math.ceil(textWidth(box, shortest))}px)` : '';
  }, [wrap, shortest]);
  const shown = forms[Math.min(at, forms.length - 1)] ?? '';
  return <span ref={ref} className={`fit ${className ?? ''}`} title={title ?? (shown === forms[0] ? undefined : forms[0])}>{shown}</span>;
}

/** (i) with the explanation as a tooltip, shown instead of the explanation where a page is laid out to fit a computer screen. */
export function HintIcon({ text, size = 14 }: { text: string; size?: number }): React.JSX.Element {
  return <span className="card-hint" title={text}><Icon name="info" size={size} /><span className="sr-only">{text}</span></span>;
}

export function Card(p: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string; subtitle?: ReactNode }): React.JSX.Element {
  return (
    <section className={`card ${p.className ?? ''}`} id={p.id}>
      {(p.title || p.actions) && (
        <header className="card-head">
          <div>
            {p.title && (
              <h2>
                {p.title}
                {/* where a page is laid out to fit the screen, the explanation moves into a tooltip */}
                {typeof p.subtitle === 'string' && <HintIcon text={p.subtitle} />}
              </h2>
            )}
            {p.subtitle && <p className="muted small card-sub">{p.subtitle}</p>}
          </div>
          {p.actions && <div className="card-actions">{p.actions}</div>}
        </header>
      )}
      {p.children}
    </section>
  );
}

/** Editable value: shows the formatted value, becomes a text field on focus / click. */
export function ValueField(p: { value: number; param: Param; onChange: (raw: number) => void; disabled?: boolean; label: string; className?: string; wide?: boolean }): React.JSX.Element {
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const cancelled = useRef(false);
  // leaving the field sends what was typed, once, whatever the way out (Enter, Tab, a click elsewhere); after Escape
  // it is dropped
  const leave = (): void => {
    const typed = cancelled.current ? null : text;
    cancelled.current = false;
    setText(null);
    if (typed === null) return;
    const v = p.param.parse(typed);
    if (v === null) { setBad(true); setTimeout(() => setBad(false), 900); }
    else if (v !== p.value) p.onChange(Math.min(p.param.max, Math.max(p.param.min, v)));
  };
  return (
    <input
      className={`vf ${bad ? 'is-bad' : ''} ${p.wide ? 'vf-wide' : ''} ${p.className ?? ''}`}
      aria-label={p.label}
      disabled={p.disabled}
      inputMode="decimal"
      value={text ?? p.param.fmt(p.value)}
      onFocus={(e) => {
        const el = e.target;
        setText(p.param.edit(p.value));
        // select once the click that focused it is done, but only if it still has the focus:
        // select() gives it back, and an Enter or Tab before that frame would land in it again
        requestAnimationFrame(() => { if (document.activeElement === el) el.select(); });
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={leave}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        else if (e.key === 'Escape') { cancelled.current = true; (e.target as HTMLInputElement).blur(); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const st = (p.param.step ?? 1) * (e.shiftKey ? 10 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
          const v = Math.min(p.param.max, Math.max(p.param.min, p.value + st));
          p.onChange(v);
          setText(p.param.edit(v));
        }
      }}
    />
  );
}

/** Label + slider + value field on one row (stacked on narrow screens). */
export function ParamRow(p: { label: ReactNode; param: Param; value: number; onChange: (raw: number) => void; disabled?: boolean; color?: string; origin?: number; hint?: string }): React.JSX.Element {
  const label = typeof p.label === 'string' ? p.label : t('valeur');
  return (
    <div className="prow" title={p.hint}>
      <span className="prow-label">{p.label}</span>
      <Slider
        value={p.value} min={p.param.min} max={p.param.max} def={p.param.def} step={p.param.step} onChange={p.onChange}
        disabled={p.disabled} label={label} valueText={p.param.fmt} color={p.color} origin={p.origin}
      />
      <ValueField value={p.value} param={p.param} onChange={p.onChange} disabled={p.disabled} label={label} />
    </div>
  );
}

/** Step control (ratio, knee...) */
export function Stepper(p: { value: number; param: Param; onChange: (v: number) => void; disabled?: boolean; label: string }): React.JSX.Element {
  const set = (v: number): void => p.onChange(Math.min(p.param.max, Math.max(p.param.min, v)));
  return (
    <div className="stepper">
      <button type="button" aria-label={t('{0} moins', p.label)} disabled={p.disabled || p.value <= p.param.min} onClick={() => set(p.value - 1)}>−</button>
      <ValueField value={p.value} param={p.param} onChange={set} disabled={p.disabled} label={p.label} />
      <button type="button" aria-label={t('{0} plus', p.label)} disabled={p.disabled || p.value >= p.param.max} onClick={() => set(p.value + 1)}>+</button>
    </div>
  );
}

/** `result`: the hint is a live result (a computed value, an error), shown even where the
 *  explanations go into the (i) tooltips. */
export function Field(p: { label: ReactNode; children: ReactNode; hint?: ReactNode; result?: boolean; className?: string }): React.JSX.Element {
  return (
    <label className={`field ${p.className ?? ''}`}>
      <span className="field-label">{p.label}{typeof p.hint === 'string' && !p.result && <HintIcon text={p.hint} size={13} />}</span>
      {p.children}
      {p.hint && <span className={p.result ? 'field-hint is-result' : 'field-hint'}>{p.hint}</span>}
    </label>
  );
}

export function TextInput(p: { value: string; onChange: (v: string) => void; maxLength?: number; placeholder?: string; disabled?: boolean; label?: string; inputMode?: 'text' | 'numeric' | 'decimal'; type?: string; autoFocus?: boolean; onEnter?: () => void; className?: string }): React.JSX.Element {
  return (
    <input
      className={`input ${p.className ?? ''}`} value={p.value} maxLength={p.maxLength} placeholder={p.placeholder} disabled={p.disabled} aria-label={p.label}
      inputMode={p.inputMode} type={p.type ?? 'text'} autoFocus={p.autoFocus}
      onChange={(e) => p.onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') p.onEnter?.(); }}
    />
  );
}

export function Modal(p: { title: string; children: ReactNode; onClose: () => void; footer?: ReactNode; wide?: boolean }): React.JSX.Element {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(p.onClose);
  close.current = p.onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close.current(); };
    window.addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x)');
    first?.focus();
    return () => { window.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, []);
  return (
    <div className="modal-back" onPointerDown={(e) => { if (e.target === e.currentTarget) p.onClose(); }}>
      <div className={`modal ${p.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} ref={ref}>
        <header className="modal-head">
          <h2 id={id}>{p.title}</h2>
          <button type="button" className="modal-x" aria-label={t('Fermer')} onClick={p.onClose}><Icon name="close" /></button>
        </header>
        <div className="modal-body">{p.children}</div>
        {p.footer && <footer className="modal-foot">{p.footer}</footer>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>(p: { value: T; tabs: { id: T; label: ReactNode; hidden?: boolean }[]; onChange: (v: T) => void; label: string }): React.JSX.Element {
  return (
    <div className="tabs" role="tablist" aria-label={p.label}>
      {p.tabs.filter((t) => !t.hidden).map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === p.value} className={t.id === p.value ? 'is-on' : ''} onClick={() => p.onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  );
}

export function Empty(p: { icon?: IconName; title: string; children?: ReactNode }): React.JSX.Element {
  return (
    <div className="empty">
      {p.icon && <Icon name={p.icon} size={36} />}
      <h2>{p.title}</h2>
      {p.children}
    </div>
  );
}

export function Badge(p: { children: ReactNode; tone?: 'ok' | 'warn' | 'error' | 'muted' | 'accent'; title?: string; className?: string }): React.JSX.Element {
  return <span className={`badge badge-${p.tone ?? 'muted'}${p.className ? ` ${p.className}` : ''}`} title={p.title}>{p.children}</span>;
}

export function Note(p: { children: ReactNode; tone?: 'info' | 'warn' | 'danger' }): React.JSX.Element {
  return (
    <div className={`note note-${p.tone ?? 'info'}`}>
      <Icon name={p.tone === 'info' || !p.tone ? 'info' : 'warning'} />
      <div>{p.children}</div>
    </div>
  );
}

export function Spinner(): React.JSX.Element { return <span className="spinner" aria-hidden="true" />; }

export function Progress(p: { value: number; max: number; label?: string }): React.JSX.Element {
  const pc = p.max ? Math.round((p.value / p.max) * 100) : 0;
  return (
    <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pc} aria-label={p.label}>
      <div style={{ width: `${pc}%` }} />
    </div>
  );
}
