// Mode proxy: t.racks Studio as the permanent relay of a DSP already installed (see
// packages/protocol/src/proxy.ts). What the DSP holds (read without changing anything), the state
// found kept in the library and the way back to it, and the changes made elsewhere.

import type { ProxyState, RestoreReport } from '@dsp-studio/protocol';
import { encodeUnt, MODELS } from '@dsp-studio/protocol';
import { confirmDialog, connectDevice, run, toast, useApp, useDevice } from '../state/store.ts';
import { readUnit } from './PresetsView.tsx';
import { externalText, proxyRequest, useProxy } from '../state/proxy.ts';
import { go, href } from '../state/route.ts';
import type { DeviceMirror } from '../client/mirror.ts';
import { downloadFile, stamp } from '../app/files.ts';
import { Badge, Button, Card, Empty, FitText, Note, Progress, Spinner } from '../ui/kit.tsx';
import { Icon } from '../ui/icons.tsx';
import { presetLabel } from '../ui/format.ts';
import { locale, t, tm, tn } from '../i18n.tsx';
import '../ui/proxy.css';

const when = (ms: number): string => new Date(ms).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' });
const clock = (ms: number): string => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ProxyView(): React.JSX.Element {
  const { mirror } = useDevice();
  const st = useProxy();
  const devices = useApp((s) => s.devices);
  if (!mirror) {
    return (
      <Empty icon="plug" title={devices.length ? t('Choisissez un appareil') : t('Aucun appareil')}>
        <Button kind="primary" icon="plus" onClick={() => go('connexion')}>{t('Ajouter un appareil')}</Button>
      </Empty>
    );
  }
  return (
    <div className="page dense px-page">
      <div className="page-head">
        <div>
          <h1>{t('Mode proxy')}</h1>
          <p className="muted small">{t('Relais permanent d’un DSP déjà installé : t.racks Studio reprend ses réglages tels quels et le pilote, gain auto compris.')}</p>
        </div>
      </div>
      {/* two columns from tablets up; on phones the cards follow in their order (see proxy.css) */}
      <div className="px-cards">
        <div className="px-col">
          <ModeCard mirror={mirror} st={st} />
          <ReferenceCard mirror={mirror} st={st} />
        </div>
        <div className="px-col">
          <FoundCard mirror={mirror} st={st} />
          <LogCard st={st} />
        </div>
      </div>
    </div>
  );
}

function ModeCard({ mirror, st }: { mirror: DeviceMirror; st: ProxyState | null }): React.JSX.Element {
  const role = useApp((s) => s.role);
  const mode = useApp((s) => s.mode);
  const sandbox = useApp((s) => s.sandbox);
  const on = !!st?.on;
  const info = mirror.info;
  const live = info?.state === 'online' || info?.state === 'locked';
  return (
    <Card className="px-mode" title={<><Icon name="relay" size={18} />{' '}{tm(info?.label ?? '')}</>} actions={on ? <Badge tone="accent">{t('proxy actif')}</Badge> : <Badge>{t('proxy inactif')}</Badge>}>
      <ul className="px-list small">
        <li>{t('Lecture de tout ce que contient le DSP, les 20 presets compris, sans rien changer : le son continue.')}</li>
        <li>{t('Cet état trouvé est gardé dans la bibliothèque, pour y revenir.')}</li>
        <li>{t('Les changements faits ailleurs (façade, autre logiciel, autre liaison) sont relus toutes les 20 secondes.')}</li>
        <li>{mode === 'local' ? t('Dans le navigateur, le relais dure tant que cette page reste ouverte.') : t('Reconnexion toute seule après une coupure ou un redémarrage du pont.')}</li>
      </ul>
      <div className="row wrap">
        {role === 'admin' && (
          <Button kind={on ? 'plain' : 'primary'} icon="relay" disabled={sandbox && !on} onClick={() => { void proxyRequest(mirror, 'set', !on); }}>
            {on ? t('Désactiver le mode proxy') : t('Activer le mode proxy')}
          </Button>
        )}
        {!live && role !== 'viewer' && info?.state !== 'connecting' && (
          <Button icon="plug" onClick={() => connectDevice(mirror.key)}>{info?.state === 'offline' ? t('Réessayer') : t('Se connecter')}</Button>
        )}
      </div>
      {sandbox && <p className="small muted">{t('Instance de démonstration : le mode proxy y est indisponible.')}</p>}
    </Card>
  );
}

function FoundCard({ mirror, st }: { mirror: DeviceMirror; st: ProxyState | null }): React.JSX.Element {
  const role = useApp((s) => s.role);
  const sc = st?.scan ?? null;
  const f = st?.found ?? null;
  const reading = sc?.state === 'reading';
  const download = async (): Promise<void> => {
    const u = await readUnit(mirror);
    if (u) downloadFile(`${mirror.model?.name.replace(' ', '') ?? 'DSP'}_${stamp()}.unt`, encodeUnt(u) as Uint8Array<ArrayBuffer>);
  };
  const active = f ? f.presets.find((p) => p.slot === f.activePreset) : undefined;
  // as the Appareil page shows it (the device's own answer)
  const lock = mirror.snap?.lock ?? null;
  return (
    <Card className="px-found" title={t('Contenu du DSP')} actions={role !== 'viewer' && st?.online ? (
      <Button small icon="refresh" disabled={reading || !sc} title={t('Tout relire, sans rien changer')} onClick={() => { void proxyRequest(mirror, 'rescan'); }}>{t('Relire')}</Button>
    ) : undefined}>
      {!st?.online && <p className="muted">{t('Connectez l’appareil pour le lire.')}</p>}
      {/* the settings in use are read first (progress at the top of the page), then the memories */}
      {st?.online && !sc && !f && <p className="muted small px-wait"><Spinner />{t('Lecture de l’appareil, le son ne change pas…')}</p>}
      {st?.online && reading && sc && (
        <div className="px-reading">
          <span className="small">{t('Lecture de l’appareil, le son ne change pas…')}</span>
          <Progress value={sc.done} max={sc.total} label={t('Lecture de l’appareil')} />
        </div>
      )}
      {st?.online && sc?.state === 'failed' && <Note tone="warn">{t('Lecture interrompue : {0}', tm(sc.error ?? ''))}</Note>}
      {st?.online && f && (
        <>
          {!f.presetsRead && (
            <Note tone="warn">{t('Ce DSP ne garde pas ses presets là où t.racks Studio les cherche : seuls leurs noms sont connus. La sauvegarde complète rappellera chaque preset, comme le logiciel Windows.')}</Note>
          )}
          <dl className="kv">
            <div><dt>{t('Lu le')}</dt><dd>{f.presetsRead ? <FitText forms={[`${when(f.at)} · ${t('sans rappeler de preset')}`, when(f.at)]} /> : when(f.at)}</dd></div>
            <div>
              <dt>{t('Preset actif')}</dt>
              <dd className="px-active">
                <span><strong>{presetLabel(f.activePreset)}</strong>{' '}{f.activePreset === 0 ? t('(usine)') : `« ${active?.name ?? ''} »`}</span>
                {f.liveDiffers !== null && (
                  <FitText className="muted" forms={f.liveDiffers === 0
                    ? [`· ${t('identique au preset enregistré')}`, `· ${t('identique')}`]
                    : [`· ${tn(f.liveDiffers, '{0} réglage changé depuis le rappel', '{0} réglages changés depuis le rappel', f.liveDiffers)}`, `· ${tn(f.liveDiffers, '{0} réglage changé', '{0} réglages changés', f.liveDiffers)}`]} />
                )}
              </dd>
            </div>
            <div>
              <dt>{t('Presets utilisateur')}</dt>
              <dd>
                {f.presets.length === 0 ? t('aucun') : (
                  <span className="px-presets">{f.presets.map((p) => <span key={p.slot} className="px-chip" title={p.name}><b>{presetLabel(p.slot)}</b> {p.name}</span>)}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t('Système')}</dt>
              <dd>{[
                t('ID {0}', f.system.deviceId),
                ...(lock ? [lock.locked ? t('verrouillé') : t('déverrouillé')] : []),
                ...(lock?.ptsOn ? [t('limite d’allumages active ({0} sur {1})', lock.ptsCount, lock.ptsLimit)] : []),
              ].join(' · ')}</dd>
            </div>
          </dl>
          {role === 'admin' && (
            <div className="row wrap">
              <Button small icon="download" disabled={reading} onClick={download}>{t('Télécharger la sauvegarde (.unt)')}</Button>
              <a className="btn btn-plain btn-sm" href={href('presets')}><span>{t('Presets')}</span></a>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function restoreText(r: RestoreReport): string {
  const parts: string[] = [];
  if (r.written.length) parts.push(tn(r.written.length, '{0} preset réécrit', '{0} presets réécrits', r.written.length));
  if (r.recalled) parts.push(t('preset rappelé'));
  parts.push(tn(r.changes, '{0} réglage remis', '{0} réglages remis', r.changes));
  if (r.kept.length) parts.push(tn(r.kept.length, '{0} preset ajouté depuis, laissé en place', '{0} presets ajoutés depuis, laissés en place', r.kept.length));
  return t('État trouvé remis : {0}', parts.join(', '));
}

function ReferenceCard({ mirror, st }: { mirror: DeviceMirror; st: ProxyState | null }): React.JSX.Element {
  const role = useApp((s) => s.role);
  const ref = st?.reference ?? null;
  const admin = role === 'admin';
  const ready = !!st?.online && st.scan?.state !== 'reading';
  const restore = async (): Promise<void> => {
    if (!ref) return;
    const ok = await confirmDialog({
      title: t('Revenir à l’état trouvé'),
      message: t('Les presets modifiés depuis sont réécrits tels qu’ils étaient, le preset qui jouait est rappelé et les réglages en cours sont remis comme ils étaient : le son change. Les presets ajoutés depuis restent.'),
      ok: t('Revenir à cet état'), danger: true,
    });
    if (!ok) return;
    const r = await run(t('Retour à l’état trouvé'), () => mirror.backend.proxy<RestoreReport>(mirror.key, 'restore'));
    if (r) toast(restoreText(r), 'ok', 6000);
  };
  const take = async (): Promise<void> => {
    if (ref && !await confirmDialog({
      title: t('Nouvel état de référence'),
      message: t('L’appareil est relu (sans rien changer) et ce qu’il contient maintenant devient l’état de référence. L’ancien reste dans la bibliothèque.'),
      ok: t('Garder l’état actuel'),
    })) return;
    const r = await run(t('Lecture de l’appareil'), () => mirror.backend.proxy<ProxyState>(mirror.key, 'reference'), t('État actuel gardé dans la bibliothèque'));
    if (r) mirror.setProxy(r);
  };
  return (
    <Card className="px-ref" title={t('État trouvé')} subtitle={t('Ce que contenait le DSP quand le mode proxy l’a pris en charge : presets, preset actif et réglages en cours.')}>
      {ref ? (
        <dl className="kv">
          <div><dt>{t('Gardé dans la bibliothèque')}</dt><dd><a href={href('bibliotheque')}>{tm(ref.name)}</a></dd></div>
        </dl>
      ) : (
        <p className="muted small">{st?.on ? t('Il sera gardé dès la fin de la première lecture complète.') : t('Activez le mode proxy pour garder l’état trouvé à la connexion, ou gardez l’état actuel.')}</p>
      )}
      {admin && (
        <div className="row wrap">
          {ref && <Button kind="danger" icon="undo" disabled={!ready} onClick={restore}>{t('Revenir à cet état')}</Button>}
          <Button icon="save" disabled={!ready} onClick={take}>{ref ? t('Remplacer par l’état actuel') : t('Garder l’état actuel')}</Button>
        </div>
      )}
      {mirror.model && ref && <p className="small muted">{t('Pour un {0} seulement. Les réglages système (ID, adresse IP, verrouillage) ne sont jamais touchés.', MODELS[mirror.model.id].name)}</p>}
    </Card>
  );
}

function LogCard({ st }: { st: ProxyState | null }): React.JSX.Element {
  const log = st?.log ?? [];
  return (
    <Card className="px-log" title={t('Changements faits ailleurs')} subtitle={t('Faits sur le DSP par sa façade, un autre logiciel ou une autre liaison, puis repris ici.')}>
      {log.length === 0 ? (
        <p className="muted small">{st?.on ? t('Aucun depuis la connexion. Le DSP est relu toutes les 20 secondes.') : t('Activez le mode proxy pour surveiller les changements faits ailleurs.')}</p>
      ) : (
        <ul className="px-events">
          {log.map((c, i) => (
            <li key={`${c.at}-${i}`}><span className="px-time">{clock(c.at)}</span><span>{externalText(c)}</span></li>
          ))}
        </ul>
      )}
    </Card>
  );
}
