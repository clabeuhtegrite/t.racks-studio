// Remote screen for a phone or a tablet, opened from the QR code shown on the computer: the volume
// and mute of every channel, the presets and the automatic gain, in big buttons and without the
// menus. #/telecommande/<device> stays on one device. No slider here: a stray touch while scrolling
// must not move a volume, so volumes move by 1 dB per tap (and keep going while held down).

import { useEffect, useRef } from 'react';
import { gainDbToRaw, gainRawToDb, GAIN_RAW_MAX, MODELS, type DeviceConfig } from '@dsp-studio/protocol';
import type { DeviceMirror } from '../client/mirror.ts';
import { confirmDialog, connectDevice, login, promptDialog, run, selectDevice, useApp, useDevice } from '../state/store.ts';
import { fmtCountdown, levelerRequest, statusText, statusTone, useLeveler } from '../state/leveler.ts';
import { go, href, useRoute } from '../state/route.ts';
import { Badge, Button, Toggle } from '../ui/kit.tsx';
import { Icon, type IconName } from '../ui/icons.tsx';
import { LevelPause } from '../ui/LevelPause.tsx';
import { chan, colorOf, labelOf } from '../ui/channels.tsx';
import { fmtSigned, P, presetLabel, stateLabel } from '../ui/format.ts';
import { t, tm } from '../i18n.tsx';
import '../ui/proxy.css';

const STEP_DB = 1;
const jump = (id: string): void => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

export function RemoteView(): React.JSX.Element {
  const route = useRoute();
  const devices = useApp((s) => s.devices);
  const current = useApp((s) => s.current);
  const role = useApp((s) => s.role);
  const pinRequired = useApp((s) => s.pinRequired);
  // #/telecommande/<device>: a phone can stay on one device
  useEffect(() => {
    if (route.arg && route.arg !== current && devices.some((d) => d.key === route.arg)) selectDevice(route.arg);
  }, [route.arg, current, devices]);
  const { mirror, snap, config } = useDevice();
  const operate = role !== 'viewer';
  const link = mirror?.info?.state;

  const changeRole = async (): Promise<void> => {
    const pin = await promptDialog({ title: t('Code d’accès'), message: t('Code administrateur (tous les réglages) ou opérateur (volumes, mutes, rappel de presets).'), label: t('Code'), inputMode: 'numeric', ok: t('Valider') });
    if (pin) await login(pin);
  };

  let wait: { icon: IconName; text: string; detail?: string } | null = null;
  if (!mirror) wait = { icon: 'plug', text: devices.length ? t('Choisissez un appareil') : t('Aucun appareil') };
  else if (link === 'connecting' || (link === 'online' && (!config || !snap))) wait = { icon: 'refresh', text: link === 'connecting' ? t('Connexion…') : t('Lecture de la configuration…') };
  else if (link === 'locked') wait = { icon: 'lock', text: t('Appareil verrouillé'), detail: t('Déverrouillez-le depuis l’application complète.') };
  else if (link !== 'online' || !config || !snap) wait = { icon: link === 'offline' ? 'warning' : 'plug', text: link === 'offline' ? t('Appareil hors ligne') : t('Appareil non connecté') };

  return (
    <div className="rc">
      <header className="rc-head">
        <div className="rc-dev">
          {devices.length > 1 ? (
            <select className="select rc-select" aria-label={t('Appareil')} value={current ?? ''}
              onChange={(e) => { selectDevice(e.target.value); go('telecommande', e.target.value); }}>
              {!current && <option value="">{t('Choisissez un appareil')}</option>}
              {devices.map((d) => <option key={d.key} value={d.key}>{tm(d.label)}</option>)}
            </select>
          ) : (
            <strong className="rc-name">{mirror ? tm(mirror.info?.label ?? '') : t('Télécommande')}</strong>
          )}
          {mirror?.info && link !== 'online' && <Badge tone="warn">{stateLabel(mirror.info.state)}</Badge>}
        </div>
        <div className="row">
          {(!operate || pinRequired) && (
            <Button small kind="ghost" icon="user" title={t('Changer d’accès (code PIN)')} onClick={changeRole}>
              {role === 'viewer' ? t('Entrer un code') : role === 'operator' ? t('Opérateur') : t('Administrateur')}
            </Button>
          )}
          <a className="btn btn-ghost btn-sm" href={href('vue')} title={t('Tous les écrans, comme sur l’ordinateur')}>
            <Icon name="overview" /><span>{t('Application complète')}</span>
          </a>
        </div>
        {/* phones: everything is one below the other, these jump to each part */}
        {!wait && (
          <nav className="rc-jump" aria-label={t('Aller à')}>
            <button type="button" onClick={() => jump('rc-vol')}>{t('Volumes')}</button>
            <button type="button" onClick={() => jump('rc-presets')}>{t('Presets')}</button>
            <button type="button" onClick={() => jump('rc-auto')}>{t('Gain auto')}</button>
          </nav>
        )}
      </header>

      {!operate && !wait && <p className="rc-banner small">{t('Lecture seule : entrez le code opérateur pour régler les volumes, les mutes et les presets.')}</p>}

      {wait || !mirror || !config || !snap ? (
        <main className="rc-wait" aria-live="polite">
          <Icon name={wait?.icon ?? 'plug'} size={40} />
          <p className="rc-wait-text">{wait?.text}</p>
          {wait?.detail && <p className="muted">{wait.detail}</p>}
          {mirror && (link === 'idle' || link === 'offline') && operate && (
            <Button kind="primary" icon="plug" onClick={() => connectDevice(mirror.key)}>{link === 'offline' ? t('Réessayer') : t('Se connecter')}</Button>
          )}
        </main>
      ) : (
        <main className="rc-body">
          <Volumes mirror={mirror} config={config} operate={operate} />
          <div className="rc-side">
            <Presets mirror={mirror} active={snap.activePreset} name={config.presetName} presets={snap.presets} operate={operate} />
            <AutoGain mirror={mirror} operate={operate} />
          </div>
        </main>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ volumes
function Volumes({ mirror, config, operate }: { mirror: DeviceMirror; config: DeviceConfig; operate: boolean }): React.JSX.Element {
  const m = MODELS[config.model];
  const ins = config.inputs.map((_, i) => i);
  const outs = config.outputs.map((_, j) => m.inputs + j);
  const allOutMuted = outs.every((ch) => chan(config, ch).mute);
  return (
    <section className="rc-card rc-vol" id="rc-vol" aria-label={t('Volumes')}>
      <div className="rc-group">
        <div className="rc-title-row"><h2 className="rc-title">{t('Entrées')}</h2></div>
        {ins.map((ch) => <Channel key={ch} mirror={mirror} config={config} ch={ch} operate={operate} />)}
      </div>
      <div className="rc-group">
        <div className="rc-title-row">
          <h2 className="rc-title">{t('Sorties')}</h2>
          <Button small icon={allOutMuted ? 'speaker' : 'mute'} kind={allOutMuted ? 'plain' : 'danger'} disabled={!operate}
            title={t('Coupe ou rétablit toutes les sorties d’un coup')}
            onClick={() => outs.forEach((ch) => { if (chan(config, ch).mute === allOutMuted) mirror.apply({ t: 'mute', ch, on: !allOutMuted }); })}>
            {allOutMuted ? t('Rétablir les sorties') : t('Couper les sorties')}
          </Button>
        </div>
        {outs.map((ch) => <Channel key={ch} mirror={mirror} config={config} ch={ch} operate={operate} />)}
      </div>
    </section>
  );
}

function Channel({ mirror, config, ch, operate }: { mirror: DeviceMirror; config: DeviceConfig; ch: number; operate: boolean }): React.JSX.Element {
  const c = chan(config, ch);
  const label = labelOf(config, ch);
  const name = c.name && c.name !== label ? c.name : '';
  // from the latest settings, so that a held button keeps counting from the last step
  const step = (d: number): void => {
    const cfg = mirror.config;
    if (!cfg) return;
    const raw = gainDbToRaw(gainRawToDb(chan(cfg, ch).gain) + d);
    if (raw !== chan(cfg, ch).gain) mirror.apply({ t: 'gain', ch, raw });
  };
  return (
    <div className={`rc-ch ${c.mute ? 'is-muted' : ''}`} style={{ ['--ch' as string]: colorOf(config, ch) }}>
      <div className="rc-ch-name">
        <b>{label}</b>
        {name && <span>{name}</span>}
      </div>
      <StepButton icon="minus" className="rc-minus" label={t('Baisser {0} de {1} dB', label, STEP_DB)} disabled={!operate || c.gain <= 0} onStep={() => step(-STEP_DB)} />
      <output className="rc-db" aria-label={t('Volume {0}', label)}>{P.gain.fmt(c.gain)}</output>
      <StepButton icon="plus" className="rc-plus" label={t('Monter {0} de {1} dB', label, STEP_DB)} disabled={!operate || c.gain >= GAIN_RAW_MAX} onStep={() => step(STEP_DB)} />
      <Toggle on={c.mute} onChange={(on) => mirror.apply({ t: 'mute', ch, on })} tone="red" disabled={!operate} title={t('Mute {0}', label)}>{t('Mute')}</Toggle>
    </div>
  );
}

/** A tap moves one step; held down, it keeps going until the finger lifts (or the page scrolls). */
function StepButton({ icon, label, disabled, onStep, className }: { icon: IconName; label: string; disabled: boolean; onStep: () => void; className: string }): React.JSX.Element {
  const timer = useRef<number | null>(null);
  const held = useRef(false);
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const stop = (): void => {
    if (timer.current !== null) { clearTimeout(timer.current); clearInterval(timer.current); timer.current = null; }
  };
  useEffect(() => stop, []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  return (
    <button type="button" className={`btn btn-plain rc-step ${className}`} title={label} aria-label={label} disabled={disabled}
      onPointerDown={(e) => {
        if (e.button > 0) return;
        held.current = false;
        stop();
        timer.current = window.setTimeout(() => {
          held.current = true;
          stepRef.current();
          timer.current = window.setInterval(() => stepRef.current(), 150);
        }, 450);
      }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onClick={() => { if (held.current) { held.current = false; return; } stepRef.current(); }}
      onContextMenu={(e) => e.preventDefault()}>
      <Icon name={icon} />
    </button>
  );
}

// ------------------------------------------------------------------------------------ presets
function Presets({ mirror, active, name, presets, operate }: {
  mirror: DeviceMirror; active: number; name: string; presets: { slot: number; name: string; user: boolean }[]; operate: boolean;
}): React.JSX.Element {
  const stored = presets.filter((p) => p.user);
  const recall = async (slot: number, pname: string): Promise<void> => {
    const ok = await confirmDialog({
      title: t('Rappeler {0}', presetLabel(slot)),
      message: t('« {0} » remplace tous les réglages en cours : le son change.', pname || t('Sans nom')),
      ok: t('Rappeler'),
    });
    if (!ok) return;
    await run(t('Rappel du preset {0}', presetLabel(slot)), () => mirror.call('loadPreset', slot), t('Preset {0} rappelé', presetLabel(slot)));
    mirror.clearHistory();
  };
  return (
    <section className="rc-card rc-presets" id="rc-presets" aria-label={t('Presets')}>
      <h2 className="rc-title">{t('Presets')}</h2>
      <p className="rc-cur"><b>{presetLabel(active)}</b><span>{name || t('Sans nom')}</span></p>
      {stored.length === 0 ? <p className="muted small">{t('Aucun preset enregistré dans ce DSP.')}</p> : (
        <div className="rc-preset-grid">
          {stored.map((p) => (
            <button key={p.slot} type="button" className={`rc-preset ${p.slot === active ? 'is-on' : ''}`} aria-pressed={p.slot === active}
              disabled={!operate} title={t('Rappeler {0}', presetLabel(p.slot))} onClick={() => { void recall(p.slot, p.name); }}>
              <b>{presetLabel(p.slot)}</b><span>{p.name || t('Sans nom')}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------ automatic gain
function AutoGain({ mirror, operate }: { mirror: DeviceMirror; operate: boolean }): React.JSX.Element | null {
  const st = useLeveler(mirror);
  if (!st) return null;
  const on = st.settings.enabled;
  return (
    <section className="rc-card rc-auto" id="rc-auto" aria-label={t('Gain auto')}>
      <div className="rc-title-row">
        <h2 className="rc-title">{t('Gain auto')}</h2>
        <a className="btn btn-ghost btn-sm" href={href('dj', mirror.key)}><Icon name="turntable" /><span>{t('Écran DJ')}</span></a>
      </div>
      {on && (
        <p className="rc-auto-state">
          <Badge tone={statusTone(st.status)}>{st.pause > 0 ? t('En pause, reprise dans {0}', fmtCountdown(st.pause)) : statusText(st.status)}</Badge>
          <span>{t('Correction : {0}', `${fmtSigned(st.correction)} dB`)}</span>
        </p>
      )}
      <div className="rc-auto-btns">
        <Toggle on={on} disabled={!operate || st.status === 'offline'} onChange={(v) => { void levelerRequest(mirror, 'enable', v); }} icon="wave">
          {on ? t('Gain automatique activé') : t('Gain automatique désactivé')}
        </Toggle>
        {operate && <LevelPause mirror={mirror} st={st} />}
      </div>
    </section>
  );
}
