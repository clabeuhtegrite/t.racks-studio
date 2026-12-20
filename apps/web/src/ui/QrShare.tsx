// Opens t.racks Studio on a phone or a tablet: the QR code of the address of the bridge on the local
// network (on the computer itself the page is often at localhost, which means nothing to a phone),
// pointing at the remote screen or at the whole app.

import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { getState, toast, useApp } from '../state/store.ts';
import { encodeQr, qrPath } from './qr.ts';
import { Button, Modal, Note, Segmented } from './kit.tsx';
import { Icon } from './icons.tsx';
import { t } from '../i18n.tsx';
import './proxy.css';

const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/i;
const hostOf = (u: string): string => { try { return new URL(u).hostname; } catch { return ''; } };
/** home networks first (192.168.x.x), then the other private ranges */
const rank = (u: string): number => {
  const h = hostOf(u);
  return h.startsWith('192.168.') ? 0 : h.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(h) ? 2 : 3;
};

/**
 * Addresses where another screen reaches this bridge: the address of this page when other screens can
 * open it too (then the bridge's own addresses as a fallback: a phone may not know a name such as
 * raspberrypi.local), otherwise the bridge's addresses on the local network. Empty in browser mode.
 */
export function shareBases(): string[] {
  const { mode, served, backend } = getState();
  if (mode !== 'bridge') return [];
  const lan = (backend?.urls ?? []).filter((u) => !LOCAL_HOST.test(hostOf(u))).sort((a, b) => rank(a) - rank(b));
  const here = window.location.hostname;
  if (served && !LOCAL_HOST.test(here)) return [`${window.location.origin}${window.location.pathname}`, ...lan.filter((u) => hostOf(u) !== here)];
  return lan;
}

type Target = 'remote' | 'app';

/** Button of the top bar (and of the Connexion page) that shows the QR code. */
export function ShareButton({ withText = false }: { withText?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const label = t('Ouvrir sur un téléphone ou une tablette');
  return (
    <>
      <Button small icon="qr" kind={withText ? 'plain' : 'ghost'} title={label} className="share-btn" onClick={() => setOpen(true)}>
        {withText ? t('QR code pour téléphone et tablette') : undefined}
      </Button>
      {/* out of the top bar, whose blur would hold a fixed window inside it */}
      {open && createPortal(<QrShare onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export function QrShare({ onClose }: { onClose: () => void }): React.JSX.Element {
  const mode = useApp((s) => s.mode);
  const current = useApp((s) => s.current);
  const pinRequired = useApp((s) => s.pinRequired);
  const bases = useMemo(shareBases, []);
  const [base, setBase] = useState(bases[0] ?? '');
  const [target, setTarget] = useState<Target>('remote');
  const url = base ? `${base.replace(/#.*$/, '')}#/${target === 'remote' ? `telecommande${current ? `/${encodeURIComponent(current)}` : ''}` : 'vue'}` : '';
  const code = useMemo(() => {
    try { return url ? encodeQr(url) : null; } catch { return null; }
  }, [url]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      toast(t('Adresse copiée'), 'ok');
    } catch {
      toast(t('Copie impossible : sélectionnez l’adresse à la main.'), 'warn');
    }
  };
  return (
    <Modal title={t('Ouvrir sur un téléphone ou une tablette')} onClose={onClose} footer={<Button kind="primary" onClick={onClose}>{t('Fermer')}</Button>}>
      {mode !== 'bridge' ? (
        <Note>{t('En mode navigateur, les DSP sont pilotés par cette page seule : un téléphone ne peut pas la rejoindre. Lancez le pont t.racks Studio sur l’ordinateur relié aux DSP, puis ouvrez-le ici pour obtenir le QR code.')}</Note>
      ) : !bases.length ? (
        <Note tone="warn">{t('Aucune adresse réseau : cet ordinateur n’est relié à aucun réseau, ou le pont n’écoute que sur lui-même.')}</Note>
      ) : (
        <div className="qr-share">
          <Segmented label={t('Écran à ouvrir')} value={target} onChange={setTarget} options={[
            { value: 'remote', label: <><Icon name="remote" size={16} />{' '}{t('Télécommande')}</>, title: t('Volumes, mutes, presets et gain auto, en gros boutons') },
            { value: 'app', label: <><Icon name="overview" size={16} />{' '}{t('Application complète')}</>, title: t('Tous les écrans, comme sur l’ordinateur') },
          ]} />
          {code && (
            <svg className="qr" viewBox={`0 0 ${code.size + 8} ${code.size + 8}`} role="img" aria-label={t('QR code de {0}', url)} shapeRendering="crispEdges">
              <rect width={code.size + 8} height={code.size + 8} fill="#fff" />
              <path d={qrPath(code)} fill="#000" />
            </svg>
          )}
          <div className="qr-url">
            <code>{url}</code>
            <Button small icon="copy" title={t('Copier l’adresse')} onClick={copy} />
          </div>
          {bases.length > 1 && (
            <div className="found" role="radiogroup" aria-label={t('Adresse de cet ordinateur')}>
              {bases.map((b) => (
                <button key={b} type="button" role="radio" aria-checked={b === base} className={`pick ${b === base ? 'is-on' : ''}`} onClick={() => setBase(b)}>{hostOf(b)}</button>
              ))}
            </div>
          )}
          <ul className="qr-hints small muted">
            <li>{t('Visez le QR code avec l’appareil photo du téléphone ou de la tablette, puis ouvrez le lien.')}</li>
            <li>{t('L’appareil doit être sur le même réseau que cet ordinateur (le Wi-Fi de la salle).')}</li>
            {pinRequired && <li>{t('Il demandera un code : le code opérateur suffit pour les volumes, les mutes et les presets.')}</li>}
            {bases.length > 1 && <li>{t('Plusieurs adresses : si le lien ne s’ouvre pas, essayez l’autre adresse.')}</li>}
          </ul>
        </div>
      )}
    </Modal>
  );
}
