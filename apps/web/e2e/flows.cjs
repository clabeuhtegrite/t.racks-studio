// Parcours de bout en bout dans un vrai navigateur : deux écrans (ordinateur et téléphone) sur le
// même pont. Les appareils s'ajoutent depuis l'écran Connexion, puis 62 vérifications
// (connexion et déconnexion, synchronisation, champs de valeur, annuler / rétablir, égaliseur, noms,
// liaisons, presets, fichiers .prs, bibliothèque, générateur, verrouillage, second appareil, vue globale,
// gain automatique, sa pause et l'écran DJ, marge avant le limiteur, mode proxy et retour à
// l'état trouvé, QR code et écran télécommande du téléphone, pages d'ordinateur sans défilement,
// libellés jamais coupés ni sur deux lignes, même en 1180 et 1280 px, rien qui se chevauche ni
// ne sort de sa carte de 1101 à 1279 px, tuiles et alertes de la vue globale sur téléphone, menu
// de la tablette, les 31 fréquences et les 31 valeurs de l'égaliseur graphique).
//
//   npm start -- --data "$(mktemp -d)"        # un pont neuf, sans appareil mémorisé
//   node apps/web/e2e/flows.cjs [adresse] [--appareils liste] [--lent n] [--captures dossier]
//
// --appareils : appareils à ajouter, « demo206,demo408 » par défaut, ou
// « tcp:localhost:9761,tcp:localhost:9762 » pour deux DSP émulés (le premier doit être un 206) ;
// --lent : multiplie les attentes (2 ou 3 avec l'émulateur).
// Il faut Playwright et son Chromium : npm i --no-save playwright && npx playwright install chromium
// Les parcours modifient l'appareil (U01, verrouillage) : jamais sur un DSP en service.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const DEVICES = opt('--appareils', 'demo206,demo408').split(',');
const SECOND = DEVICES[1].startsWith('demo') ? `DSP ${DEVICES[1].slice(4)}` : DEVICES[1].split(':').pop();
const FACTOR = Number(opt('--lent', '1'));
const SHOTS = opt('--captures', '');
const BASE = args[0] || 'http://localhost:8080/';
const results = [];
const ok = (name, cond, extra = '') => { results.push(`${cond ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms * FACTOR));

(async () => {
  const browser = await chromium.launch();
  const ctxA = await browser.newContext({ viewport: { width: 1536, height: 864 }, acceptDownloads: true, locale: 'fr-FR' });
  const ctxB = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'fr-FR' });
  const A = await ctxA.newPage();
  const B = await ctxB.newPage();
  const errors = [];
  for (const [n, p] of [['A', A], ['B', B]]) {
    p.on('pageerror', (e) => errors.push(`${n}: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(`${n}: ${m.text()}`); });
  }
  const sent = []; // the changes that the computer sends
  A.on('websocket', (ws) => ws.on('framesent', (f) => { if (/"t":"action"/.test(String(f.payload))) sent.push(String(f.payload)); }));
  await A.goto(BASE + '#/connexion');
  await B.goto(BASE + '#/console');
  await wait(1500);

  const field = (p, name) => p.getByRole('textbox', { name, exact: true });
  const setField = async (p, name, text) => { const f = field(p, name); await f.click(); await f.fill(text); await f.press('Enter'); };

  // 0. devices are added from the connection screen (never from the command line)
  for (const d of DEVICES) {
    await A.evaluate(() => { location.hash = '#/connexion'; });
    await wait(400);
    if (d.startsWith('demo')) {
      await A.getByRole('tab', { name: /Démo/ }).click();
      await A.getByRole('radio', { name: new RegExp(`DSP ${d.slice(4)}`) }).click();
      await A.getByRole('button', { name: new RegExp(`Ajouter un DSP ${d.slice(4)} de démonstration`) }).click();
    } else {
      const [, host, port] = d.split(':');
      await A.getByRole('tab', { name: /Ethernet/ }).click();
      await field(A, 'Adresse IP du DSP').fill(host);
      await field(A, 'Port TCP').fill(port);
      await A.locator('form').getByRole('button', { name: 'Ajouter', exact: true }).click();
    }
    await wait(2500);
  }
  ok('appareils ajoutés depuis l’écran Connexion', (await A.locator('.devpick-label').innerText()).length > 0);
  // the first one (206) on the computer; the phone took the first device that appeared
  await A.locator('.devpick-btn').click();
  await A.locator('.pop-item').first().click();
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(1500);
  ok('le téléphone voit l’appareil ajouté sur l’ordinateur', (await B.locator('.strip').count()) === 8, String(await B.locator('.strip').count()));

  // 0b. disconnect, then connect again from the interface
  await A.evaluate(() => { location.hash = '#/connexion'; });
  await wait(500);
  await A.locator('.dev').first().getByRole('button', { name: 'Se déconnecter' }).click();
  await wait(1200);
  ok('se déconnecter : l’autre écran le voit', await B.getByText('Appareil non connecté').isVisible());
  await A.locator('.dev').first().getByRole('button', { name: 'Se connecter' }).click();
  await wait(2500 + 1000 * (FACTOR - 1));
  ok('se connecter : l’appareil repasse en ligne', (await A.locator('.dev').first().innerText()).includes('en ligne'));
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(600);
  ok('se connecter depuis l’interface : la console revient', (await B.locator('.strip').count()) === 8 && (await A.locator('.strip').count()) === 8);

  // 1. gain sync between screens; Enter sends the value once, Escape gives up what was typed
  const already = sent.length;
  await setField(A, 'Volume InA', '-6');
  await wait(600);
  ok('volume envoyé et affiché sur un autre écran', (await field(B, 'Volume InA').inputValue()) === '−6,0 dB', await field(B, 'Volume InA').inputValue());
  const once = sent.length - already;
  await field(A, 'Volume InA').click();
  await field(A, 'Volume InA').fill('-20');
  await field(A, 'Volume InA').press('Escape');
  await wait(600);
  const shown = await field(A, 'Volume InA').inputValue();
  ok('champ de valeur : Entrée envoie une seule fois, Échap n’envoie rien et rend la valeur', once === 1 && sent.length - already === 1 && shown === '−6,0 dB', `Entrée ${once} envoi(s), Échap ${sent.length - already - once}, ${shown}`);

  // 2. mute sync
  await A.locator('.strip').first().getByRole('button', { name: 'Mute' }).click();
  await wait(500);
  ok('mute synchronisé', (await B.locator('.strip').first().getByRole('button', { name: 'Mute' }).getAttribute('aria-pressed')) === 'true');

  // 3. undo
  await A.locator('body').click({ position: { x: 700, y: 700 } });
  await A.keyboard.press('Control+z');
  await wait(500);
  ok('annuler (Ctrl+Z) défait le mute', (await B.locator('.strip').first().getByRole('button', { name: 'Mute' }).getAttribute('aria-pressed')) === 'false');
  await A.keyboard.press('Control+z');
  await wait(500);
  ok('annuler deux fois rétablit le volume', (await field(B, 'Volume InA').inputValue()) === '0,0 dB', await field(B, 'Volume InA').inputValue());
  await A.keyboard.press('Control+Shift+z');
  await wait(500);
  ok('rétablir (Ctrl+Maj+Z)', (await field(B, 'Volume InA').inputValue()) === '−6,0 dB', await field(B, 'Volume InA').inputValue());

  // 4. PEQ band gain from the computer's band table, seen in the phone's band editor
  await A.evaluate(() => { location.hash = '#/canal/0'; });
  await B.evaluate(() => { location.hash = '#/canal/0'; });
  await wait(800);
  const peqB = B.locator('.card-eq');
  await setField(A, 'Gain bande 1', '6');
  await wait(600);
  ok('PEQ : gain de bande synchronisé', (await field(peqB, 'Gain').inputValue()) === '+6,0 dB', await field(peqB, 'Gain').inputValue());
  await setField(A, 'Fréquence bande 2', '1k');
  await wait(600);
  await peqB.getByRole('tab', { name: '2', exact: true }).click();
  ok('PEQ : fréquence saisie « 1k »', (await field(peqB, 'Fréquence').inputValue()).includes('kHz'), await field(peqB, 'Fréquence').inputValue());
  if (SHOTS) await A.screenshot({ path: `${SHOTS}/flow-peq.png` });

  // 5. rename a channel from the channel page
  await A.getByRole('button', { name: 'Renommer' }).first().click();
  await A.getByRole('textbox', { name: 'Nom (8 caractères)' }).fill('Voix é');
  await A.getByRole('button', { name: 'Renommer' }).last().click();
  await wait(600);
  const chipB = await B.locator('.chip').first().innerText();
  ok('nom de canal (accents retirés comme sur l’appareil)', chipB.includes('Voix e'), chipB.replace(/\n/g, ' | '));

  // 6. links: link Out1 + Out2 then change Out1 gain
  await A.evaluate(() => { location.hash = '#/appareil/liaisons'; });
  await wait(600);
  const linkCard = A.locator('.card', { hasText: 'Liaisons' }).first();
  await linkCard.locator('.link-ch', { hasText: 'Out1' }).click();
  await linkCard.locator('.link-ch', { hasText: 'Out2' }).click();
  await linkCard.getByRole('button', { name: 'Lier', exact: true }).click();
  await wait(600);
  ok('liaison Out1 + Out2 affichée', (await linkCard.locator('.group-line').count()) === 1);
  await A.evaluate(() => { location.hash = '#/console'; });
  await B.evaluate(() => { location.hash = '#/console'; });
  await wait(600);
  await setField(A, 'Volume Out1', '-3');
  await wait(700);
  ok('canaux liés : Out2 suit Out1', (await field(B, 'Volume Out2').inputValue()) === '−3,0 dB', await field(B, 'Volume Out2').inputValue());

  // 7. store a preset in U01, recall F00 then U01
  await A.evaluate(() => { location.hash = '#/presets'; });
  await wait(600);
  await A.getByRole('button', { name: 'Enregistrer dans une mémoire…' }).click();
  await A.locator('.modal').getByRole('combobox', { name: 'Mémoire' }).selectOption('1');
  await A.getByRole('textbox', { name: 'Nom du preset (14 caractères)' }).fill('Concert test');
  await A.locator('.modal').getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await wait(1500);
  ok('preset enregistré dans U01', (await A.locator('.preset', { hasText: 'U01' }).innerText()).includes('Concert test'));
  await A.locator('.preset', { hasText: 'F00' }).getByRole('button', { name: 'Rappeler' }).click();
  await wait(2500);
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(500);
  ok('rappel F00 : volume revenu à 0 dB', (await field(A, 'Volume Out1').inputValue()) === '0,0 dB', await field(A, 'Volume Out1').inputValue());
  await A.evaluate(() => { location.hash = '#/presets'; });
  await wait(400);
  await A.locator('.preset', { hasText: 'U01' }).getByRole('button', { name: 'Rappeler' }).click();
  await wait(2500);
  ok('rappel U01 : nom du preset en haut', (await A.locator('.preset-badge').innerText()).includes('Concert test'));
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(500);
  ok('rappel U01 : volume Out1 −3 dB', (await field(A, 'Volume Out1').inputValue()) === '−3,0 dB', await field(A, 'Volume Out1').inputValue());

  // 8. save .prs and .json
  await A.evaluate(() => { location.hash = '#/presets'; });
  await wait(400);
  await A.getByRole('button', { name: 'Enregistrer sur l’ordinateur' }).click();
  const [dl] = await Promise.all([A.waitForEvent('download'), A.getByRole('button', { name: /\.prs/ }).click()]);
  const prsPath = path.join(SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'dsp-e2e-')), 'test.prs');
  await dl.saveAs(prsPath);
  const size = fs.statSync(prsPath).size;
  ok('export .prs (taille du format du logiciel Windows)', size > 800, `${size} octets`);

  // 9. reopen the .prs and listen to it
  const chooser = A.waitForEvent('filechooser');
  await A.getByRole('button', { name: 'Ouvrir un fichier' }).click();
  await (await chooser).setFiles(prsPath);
  await wait(500);
  ok('fichier .prs rouvert', await A.getByText('Fichier .prs du logiciel Windows').isVisible());
  await A.getByRole('button', { name: /Écouter maintenant/ }).click();
  await wait(2000);

  // 11. scene in the library
  await A.evaluate(() => { location.hash = '#/bibliotheque'; });
  await wait(600);
  await A.getByRole('button', { name: 'Nouvelle scène' }).click();
  await A.getByRole('textbox', { name: 'Nom de la scène' }).fill('Scène B');
  await A.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await wait(1000);
  ok('scène ajoutée à la bibliothèque', (await A.locator('.lib-item').count()) >= 1);
  await B.evaluate(() => { location.hash = '#/bibliotheque'; });
  await wait(1000);
  ok('bibliothèque partagée vue sur l’autre écran', (await B.locator('.lib-item', { hasText: 'Scène B' }).count()) === 1);

  // 12. test tone
  await A.evaluate(() => { location.hash = '#/appareil/generateur'; });
  await wait(500);
  await A.getByRole('radio', { name: 'Bruit rose' }).click();
  await A.getByRole('button', { name: /Envoyer le bruit rose/ }).click();
  await wait(600);
  ok('générateur : bruit rose actif', await A.getByText('Générateur actif : bruit rose').isVisible());
  await A.getByRole('button', { name: /Arrêter/ }).click();
  await wait(500);

  // 13. lock / unlock
  await A.evaluate(() => { location.hash = '#/appareil/securite'; });
  await wait(500);
  await A.getByRole('textbox', { name: 'Mot de passe', exact: true }).fill('1234');
  await A.getByRole('textbox', { name: 'Confirmation du mot de passe' }).fill('1234');
  await A.getByRole('button', { name: 'Verrouiller', exact: true }).click();
  await A.locator('.modal').getByRole('button', { name: 'Verrouiller' }).click();
  await wait(1500);
  await B.evaluate(() => { location.hash = '#/console'; });
  await wait(800);
  ok('verrouillage : l’autre écran voit l’appareil verrouillé', await B.getByText('Appareil verrouillé').isVisible());
  if (SHOTS) await B.screenshot({ path: `${SHOTS}/flow-locked-phone.png` });
  await A.getByRole('textbox', { name: 'Mot de passe', exact: true }).fill('9999');
  await A.getByRole('button', { name: 'Déverrouiller' }).click();
  await wait(1200);
  ok('mot de passe faux refusé', await A.getByText('Mot de passe incorrect').isVisible());
  await A.getByRole('textbox', { name: 'Mot de passe', exact: true }).fill('1234');
  await A.getByRole('button', { name: 'Déverrouiller' }).click();
  await wait(3000);
  await B.waitForTimeout(500);
  ok('déverrouillé : la console revient sur l’autre écran', await B.locator('.strip').first().isVisible());

  // 14. switch device (408) and check 4 inputs / 8 outputs
  await A.locator('.devpick-btn').click();
  await A.locator('.pop-item', { hasText: SECOND }).first().click();
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(2500);
  ok('DSP 408 : 12 tranches', (await A.locator('.strip').count()) === 12, String(await A.locator('.strip').count()));

  // 15. overview: every connected device, live, current one first
  await A.evaluate(() => { location.hash = '#/vue'; });
  await wait(1500);
  const devs = await A.locator('.gv-dev').count(), tiles = await A.locator('.gv-ch').count();
  ok('vue globale : les deux appareils et tous leurs canaux', devs === 2 && tiles === 20, `${devs} appareils, ${tiles} canaux`);
  const tile = A.locator('.gv-dev').first().locator('.gv-ch').first();
  await tile.getByRole('button', { name: 'Mute' }).click();
  await wait(800);
  ok('vue globale : mute d’un canal depuis sa tuile', (await tile.getAttribute('class')).includes('is-muted'));
  await tile.getByRole('button', { name: 'Mute' }).click();
  await wait(500);

  // 16. automatic gain: turned on from the computer, followed by the phone's DJ screen, badge in the overview
  await A.evaluate(() => { location.hash = '#/niveau'; });
  await wait(1500);
  await A.getByRole('button', { name: 'Gain automatique désactivé' }).click();
  await wait(800);
  ok('gain auto : activé depuis la page Gain auto', await A.getByRole('button', { name: 'Gain automatique activé' }).isVisible());
  await setField(A, 'Niveau cible', '-10');
  await wait(1000);
  ok('gain auto : niveau cible enregistré', (await field(A, 'Niveau cible').inputValue()) === '−10,0 dBFS', await field(A, 'Niveau cible').inputValue());
  const key = await A.evaluate(() => JSON.parse(localStorage.getItem('dsp-studio.prefs') || '{}').lastDevice);
  await B.evaluate((k) => { location.hash = '#/dj/' + encodeURIComponent(k); }, key);
  await wait(3000);
  const djLine = await B.locator('.dj-foot').innerText().catch(() => '');
  ok('écran DJ : le téléphone suit le gain auto de cet appareil', (await B.locator('.dj-main').isVisible()) && /Gain automatique\s:\s[+−]?\d/.test(djLine), djLine.split('\n')[0]);
  if (SHOTS) await B.screenshot({ path: `${SHOTS}/flow-dj-phone.png` });
  // the DJ pauses it for 5 minutes from the phone, then resumes
  await B.getByRole('button', { name: /^Pause 5 min/ }).click();
  await wait(1500);
  const paused = await B.locator('.dj-foot').innerText().catch(() => '');
  ok('écran DJ : pause de 5 minutes', /En pause, reprise dans [45]:\d\d/.test(paused) && await B.getByRole('button', { name: 'Reprendre maintenant' }).isVisible(), paused.split('\n')[0]);
  await B.getByRole('button', { name: 'Reprendre maintenant' }).click();
  await wait(1500);
  ok('écran DJ : reprise avant la fin de la pause', await B.getByRole('button', { name: /^Pause 5 min/ }).isVisible());
  ok('gain auto : bilan de la soirée et compte des écritures',
    (await A.locator('h2', { hasText: 'Bilan de la soirée' }).count()) === 1 && (await A.getByText('Écritures dans la mémoire du DSP').count()) === 1);
  await A.evaluate(() => { location.hash = '#/vue'; });
  await wait(1200);
  ok('vue globale : badge du gain auto', (await A.locator('.lv-badge', { hasText: 'Gain auto' }).count()) === 1);
  await A.evaluate(() => { location.hash = '#/niveau'; });
  await wait(1000);
  await A.getByRole('button', { name: 'Gain automatique activé' }).click();
  await wait(600);

  // 17. margin before the limiter: set on Out1 of the 408, shown with its mark in the overview
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1500);
  const thr = A.locator('.card').filter({ has: A.locator('h2', { hasText: 'Limiteur' }) }).getByRole('textbox', { name: 'Seuil', exact: true });
  await thr.click(); await thr.fill('10'); await thr.press('Enter');
  await wait(1000);
  await A.evaluate(() => { location.hash = '#/vue'; });
  await wait(4000);
  const out1 = A.locator('.gv-dev').first().locator('.gv-ch').nth(4);
  const margin = (await out1.locator('.gv-margin').allInnerTexts()).join(' ');
  ok('vue globale : marge avant le limiteur, seuil marqué sur le vumètre', /Lim\.\s*(\d+\sdB|en action)/.test(margin) && (await out1.locator('.meter-thr-limit').count()) === 1, margin);
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1200);
  await thr.click(); await thr.fill('20'); await thr.press('Enter');
  await wait(600);

  // 18. crossover assistant: a way left without outputs (Out2 moved from the treble to the bass) is still drawn
  await A.evaluate(() => { location.hash = '#/outils/filtrage'; });
  await wait(1200);
  const way = (name) => A.locator('.way').filter({ hasText: name });
  const applyXo = A.getByRole('button', { name: 'Appliquer aux sorties' });
  await way('Grave').locator('.pick', { hasText: 'Out2' }).click();
  await wait(400);
  ok('assistant de filtrage : une voie sans sortie reste affichée, « Appliquer » attend', (await A.locator('.xo-outs').count()) === 1 && await applyXo.isDisabled());
  await way('Aigu').locator('.pick', { hasText: 'Out3' }).click();
  await wait(400);
  ok('assistant de filtrage : chaque voie a sa sortie, « Appliquer » revient', await applyXo.isEnabled());

  // 19. proxy mode on the 408: everything it holds read without recalling a preset, kept in the library
  await A.evaluate(() => { location.hash = '#/proxy'; });
  await wait(1200);
  await A.getByRole('button', { name: 'Activer le mode proxy' }).click();
  const kept = A.locator('dt', { hasText: 'Gardé dans la bibliothèque' });
  await kept.waitFor({ timeout: 30000 * FACTOR }).catch(() => {});
  ok('mode proxy : tout le DSP lu sans rappeler de preset, état trouvé gardé dans la bibliothèque',
    (await kept.isVisible()) && (await A.locator('.px-found').innerText()).includes('sans rappeler de preset'));

  // 20. QR code for the phones: the remote screen of this device, at an address of the network
  await A.getByRole('button', { name: 'Ouvrir sur un téléphone ou une tablette' }).first().click();
  await wait(600);
  const qrUrl = await A.locator('.qr-url code').innerText().catch(() => '');
  ok('QR code : adresse de l’écran télécommande de cet appareil', (await A.locator('svg.qr').isVisible()) && /^https?:\/\/[^/]+\/#\/telecommande\/./.test(qrUrl), qrUrl);
  await A.keyboard.press('Escape');

  // 21. the phone opens it: a volume and a mute in big buttons, seen on the computer's console
  await B.evaluate((h) => { location.hash = h; }, qrUrl.slice(qrUrl.indexOf('#')));
  await wait(2000);
  const rcOut3 = B.locator('.rc-ch').filter({ hasText: 'Out3' });
  const dbOf = (s) => Number(s.replace('−', '-').replace(',', '.').replace(/[^\d.-]/g, ''));
  const rcBefore = await rcOut3.locator('.rc-db').innerText().catch(() => '');
  const muteBefore = await rcOut3.getByRole('button', { name: 'Mute' }).getAttribute('aria-pressed').catch(() => null);
  await rcOut3.getByRole('button', { name: 'Monter Out3 de 1 dB' }).click();
  await wait(300);
  await rcOut3.getByRole('button', { name: 'Monter Out3 de 1 dB' }).click();
  await wait(800);
  await A.evaluate(() => { location.hash = '#/console'; });
  await wait(1200);
  const rcAfter = await rcOut3.locator('.rc-db').innerText().catch(() => '');
  ok('télécommande : +1 dB deux fois sur Out3, vu sur l’ordinateur',
    Math.abs(dbOf(rcAfter) - dbOf(rcBefore) - 2) < 0.05 && (await field(A, 'Volume Out3').inputValue()) === rcAfter, `${rcBefore} → ${rcAfter}`);
  await rcOut3.getByRole('button', { name: 'Mute' }).click();
  await wait(800);
  const strip3 = A.locator('.strip').filter({ hasText: 'Out3' });
  ok('télécommande : mute d’Out3, vu sur la console de l’ordinateur',
    (await strip3.getByRole('button', { name: 'Mute' }).getAttribute('aria-pressed')) === String(muteBefore !== 'true'));

  // 22. back to the state found: Out3 gets its volume and its mute back
  await A.evaluate(() => { location.hash = '#/proxy'; });
  await wait(1000);
  await A.getByRole('button', { name: 'Revenir à cet état' }).click();
  await A.locator('.modal').getByRole('button', { name: 'Revenir à cet état' }).click();
  await wait(2500);
  const restored = await rcOut3.locator('.rc-db').innerText().catch(() => '');
  ok('mode proxy : retour à l’état trouvé (volume et mute d’Out3 remis)',
    restored === rcBefore && (await rcOut3.getByRole('button', { name: 'Mute' }).getAttribute('aria-pressed')) === muteBefore
      && (await A.locator('.toast', { hasText: 'État trouvé remis' }).count()) === 1, restored);
  await A.evaluate(() => { location.hash = '#/bibliotheque'; });
  await wait(1200);
  ok('bibliothèque : l’état trouvé y est, avec son badge', (await A.locator('.lib-item').filter({ has: A.locator('.badge', { hasText: 'État trouvé' }) }).count()) === 1);

  // 23. the phone switches to the other device and recalls U01 after a confirmation
  const other = await B.evaluate(() => { const s = document.querySelector('.rc-select'); return s ? [...s.options].find((o) => o.value && o.value !== s.value)?.value ?? '' : ''; });
  await B.selectOption('.rc-select', other);
  await wait(2000);
  await B.locator('.rc-preset', { hasText: 'U01' }).click();
  await wait(400);
  await B.locator('.modal').getByRole('button', { name: 'Rappeler' }).click();
  await wait(1500);
  ok('télécommande : rappel d’U01 après confirmation', (await B.locator('.toast', { hasText: 'Preset U01 rappelé' }).count()) === 1 && (await B.locator('.rc-cur').innerText()).includes('U01'));
  if (SHOTS) await B.screenshot({ path: `${SHOTS}/flow-remote-phone.png` });

  // 24. narrow computer: each label stays on one line and nothing is cut (Out1 of the 408 fed by its four inputs,
  // polarity inverted and named with eight W, the widest name the DSP takes: the longest texts of an overview
  // tile; the slope list of a crossover; then, Out1 named MONITEUR, every label and every list of the pages at 1280 px)
  await A.evaluate(() => { location.hash = '#/matrice'; });
  await wait(1200);
  const cells = ['InB', 'InC', 'InD'].map((i) => A.locator(`.mx-btn[title="${i} → Out1"]`));
  for (const c of cells) { await c.click(); await wait(250); }
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1200);
  await A.getByRole('button', { name: 'Polarité normale' }).click();
  await wait(600);
  await A.getByRole('button', { name: 'Renommer' }).first().click();
  await A.getByRole('textbox', { name: 'Nom (8 caractères)' }).fill('WWWWWWWW');
  await A.getByRole('button', { name: 'Renommer' }).last().click();
  await wait(600);
  await A.setViewportSize({ width: 1180, height: 720 });
  await A.evaluate(() => { location.hash = '#/vue'; });
  await wait(2500);
  const pills = await A.evaluate(() => [...document.querySelectorAll('.gv-pills .pill')].map((p) => {
    const box = p.parentElement.getBoundingClientRect(), r = p.getBoundingClientRect();
    return { text: p.textContent, oneLine: r.height <= 19, inside: r.right <= box.right + 0.5 && p.scrollWidth <= p.clientWidth + 1 };
  }));
  const bad = pills.filter((p) => !p.oneLine || !p.inside).map((p) => p.text);
  ok('vue globale étroite : chaque traitement tient sur une ligne, sans être coupé', pills.length > 0 && bad.length === 0, bad.join(', '));
  const out1Pills = await A.locator('.gv-dev').first().locator('.gv-ch').nth(4).locator('.pill').allInnerTexts();
  ok('vue globale étroite : les entrées de Out1 en forme courte', out1Pills.some((x) => /^← A\+?B\+?C\+?D$/.test(x)) && out1Pills.includes('Ø'), out1Pills.join(' | '));
  const whole = await A.evaluate(() => {
    const texts = [...document.querySelectorAll('.gv-ch-sub, .gv-vol .fit')].filter((e) => e.textContent.trim());
    return { names: texts.filter((e) => e.matches('.gv-ch-sub')).map((e) => e.textContent), cut: texts.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent) };
  });
  ok('vue globale étroite : noms des canaux (huit W) et volumes en entier', whole.names.includes('WWWWWWWW') && whole.cut.length === 0, whole.cut.join(', ') || whole.names.join(', '));
  // the same tiles on the narrowest computer and on phones: the names whole, and the mute clear of the channel and of
  // its link icon (Out1 and Out2 of the 206 are linked)
  const cutNames = [], touching = [];
  let links = 0;
  await B.evaluate(() => { location.hash = '#/vue'; });
  for (const [p, w, h] of [[A, 1180, 720], [A, 1101, 600], [B, 390, 844], [B, 360, 740]]) {
    await p.setViewportSize({ width: w, height: h });
    await wait(1500);
    const tiles = await p.evaluate(() => [...document.querySelectorAll('.gv-ch')].map((tile) => {
      const id = tile.querySelector('.gv-ch-id'), name = tile.querySelector('.gv-ch-sub'), icon = id.querySelector('.icon');
      const text = document.createRange();
      text.selectNodeContents(id);
      const right = Math.max(text.getBoundingClientRect().right, icon ? icon.getBoundingClientRect().right : 0);
      return {
        id: id.textContent, name: name.textContent.trim(), cut: name.scrollWidth > name.clientWidth + 1, linked: !!icon,
        gap: tile.querySelector('.gv-ch-head .tg').getBoundingClientRect().left - right,
      };
    }));
    links += tiles.filter((x) => x.linked).length;
    if (!tiles.some((x) => x.name === 'WWWWWWWW')) cutNames.push(`${w} px : nom absent`);
    for (const x of tiles) {
      if (x.cut) cutNames.push(`${w} px ${x.id} « ${x.name} »`);
      if (x.gap < 4) touching.push(`${w} px ${x.id} ${x.gap.toFixed(1)} px`);
    }
  }
  ok('vue globale, ordinateur de 1101 px et téléphones : noms de huit W en entier', cutNames.length === 0, cutNames.slice(0, 6).join(', '));
  ok('vue globale, ordinateur de 1101 px et téléphones : Mute à l’écart du canal et de son icône de liaison', links > 0 && touching.length === 0, touching.slice(0, 6).join(', ') || `${links} icônes`);
  // the list of the outputs that compress, the eight of the 408: longer than the line of a phone, it goes on inside its
  // badge and never past the card (an emulated DSP plays no sound, so nothing compresses there)
  await A.evaluate(() => { location.hash = '#/dynamique/comp'; });
  await wait(1200);
  const compressAll = async (threshold, ratio) => {
    for (const row of await A.locator('.dy-comp tbody tr').all()) {
      await setField(row, 'Seuil', threshold);
      await setField(row, 'Taux', ratio);
    }
  };
  await compressAll('-40', '20');
  const sound = DEVICES[1].startsWith('demo');
  const past = [];
  for (const [w, h] of [[390, 844], [360, 740], [320, 640]]) {
    await B.setViewportSize({ width: w, height: h });
    await wait(1200);
    const badges = await B.evaluate(() => [...document.querySelectorAll('.gv-dev')].flatMap((dev) => {
      const edge = dev.getBoundingClientRect().right - parseFloat(getComputedStyle(dev).paddingRight);
      return [...dev.querySelectorAll('.gv-head .badge')].map((x) => ({ text: x.innerText.trim(), past: Math.round(x.getBoundingClientRect().right - edge) }));
    }));
    if (sound && !badges.some((x) => /^Compresseur\s: Out1, .*Out8$/s.test(x.text))) past.push(`${w} px : liste des huit sorties absente`);
    for (const x of badges) if (x.past > 0) past.push(`${w} px « ${x.text} » +${x.past} px`);
  }
  ok('vue globale, téléphones : la liste des huit sorties qui compressent ne dépasse pas sa carte', past.length === 0, past.join(', '));
  await compressAll('20', '1');
  await A.setViewportSize({ width: 1280, height: 720 });
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1500);
  const slope = await A.evaluate(() => {
    const s = document.querySelector('select[aria-label^="Pente"]');
    if (!s) return null;
    const cs = getComputedStyle(s), cv = document.createElement('canvas').getContext('2d');
    cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const text = s.selectedOptions[0].text;
    return { text, fits: cv.measureText(text).width <= s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 16 };
  });
  ok('canal en 1280 px : la pente tient dans sa liste', !!slope && slope.fits, slope ? slope.text : 'liste introuvable');
  // a long name of real life (eight capitals) for the pages that follow
  await A.getByRole('button', { name: 'Renommer' }).first().click();
  await A.getByRole('textbox', { name: 'Nom (8 caractères)' }).fill('MONITEUR');
  await A.getByRole('button', { name: 'Renommer' }).last().click();
  await wait(600);
  // every label on one line and whole, every list showing its choice whole (explanations and table cells may wrap)
  const labelIssues = () => A.evaluate(() => {
    const res = [];
    const cv = document.createElement('canvas').getContext('2d');
    const shown = (el) => {
      for (let a = el, k = 0; a && k < 4; a = a.parentElement, k++) {
        if (getComputedStyle(a).display === 'contents') continue;
        const b = a.getBoundingClientRect();
        if (b.width <= 2 || b.height <= 2) return false;
      }
      return getComputedStyle(el).visibility !== 'hidden';
    };
    for (const s of document.querySelectorAll('select')) {
      if (!shown(s)) continue;
      const cs = getComputedStyle(s);
      cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const text = s.selectedOptions[0] ? s.selectedOptions[0].text : '';
      if (!text.trim() || cv.measureText(text).width > s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 16) res.push(`liste « ${s.getAttribute('aria-label')} » : « ${text} »`);
    }
    const hosts = 'button, a, label, th, h1, h2, h3, h4, .pill, .chip, .badge, .prow-label, .gv-ch-head, .gv-vol, .gv-db, dt, dd, [role=tab], .nav-link, .fit, .field-hint';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      const text = n.textContent.trim();
      const el = n.parentElement;
      if (text.length < 2 || !el || !shown(el) || el.closest('p, td, .note, .sr-only, .modal, [role=dialog], .toast')) continue;
      const host = el.closest(hosts);
      if (!host) continue;
      const r = document.createRange();
      r.selectNodeContents(n);
      const rects = [...r.getClientRects()].filter((x) => x.width > 0.5);
      const tops = [];
      for (const x of rects) if (!tops.some((y) => Math.abs(y - x.top) < x.height / 2)) tops.push(x.top);
      let cut = false;
      for (let a = el, k = 0; k < 3 && a; k++, a = a.parentElement) {
        const cs = getComputedStyle(a);
        if ((cs.overflowX === 'hidden' || cs.textOverflow === 'ellipsis') && a.scrollWidth > a.clientWidth + 1) { cut = true; break; }
      }
      const hb = host.getBoundingClientRect();
      const out = rects.some((x) => x.right > hb.right + 1 || x.left < hb.left - 1);
      if (tops.length > 1 || cut || out) res.push(`« ${text.slice(0, 40)} » ${tops.length > 1 ? 'sur deux lignes' : cut ? 'coupé' : 'déborde'}`);
    }
    return [...new Set(res)];
  });
  const cutLabels = [];
  for (const r of ['vue', 'console', 'canal/0', 'canal/4', 'niveau', 'geq', 'dynamique', 'delais', 'matrice', 'presets', 'bibliotheque', 'appareil', 'outils/filtrage', 'outils/calculs', 'outils/trames', 'connexion', 'proxy', 'telecommande']) {
    await A.evaluate((h) => { location.hash = h; }, '#/' + r);
    await wait(900);
    for (const i of await labelIssues()) cutLabels.push(`${r} ${i}`);
  }
  ok('ordinateur 1280 px : aucun libellé coupé ni sur deux lignes, chaque liste montre son choix', cutLabels.length === 0, cutLabels.slice(0, 8).join(' ; '));
  // narrower computers (1101 to 1279 px), with the longest values (680 ms, ratio "Limite", a name of eight capitals): on
  // the page of an input and of an output, and on the pages of the automatic gain, the dynamics, the presets and the
  // connections, no slider, thumb, value, label or button covers another or passes its card, every value shows whole,
  // and the page does not scroll
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1200);
  const typeValue = async (name, text) => { await setField(A, name, text); await wait(400); };
  await typeValue('Délai', '680');
  await typeValue('Taux de compression', 'lim');
  const crowded = () => A.evaluate(() => {
    const res = [];
    const shown = (el) => { const b = el.getBoundingClientRect(); return b.width > 1 && b.height > 1 && getComputedStyle(el).visibility !== 'hidden'; };
    const what = (el) => `${el.classList[0] || el.tagName.toLowerCase()} « ${(el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 24)} »`;
    const main = document.querySelector('.main');
    if (main && main.scrollHeight > main.clientHeight + 1) res.push(`la page défile (${main.scrollHeight - main.clientHeight} px)`);
    for (const card of document.querySelectorAll('.page .card')) {
      if (!shown(card)) continue;
      const cb = card.getBoundingClientRect();
      const els = [...card.querySelectorAll('.sl, .sl-thumb, .vf, .prow-label, .field-label, button, .seg, select, label, h2, h3, .badge')].filter(shown);
      for (const e of els) {
        const b = e.getBoundingClientRect();
        if (b.right > cb.right + 0.5 || b.left < cb.left - 0.5) res.push(`${what(e)} dépasse sa carte`);
        if (e.matches('.vf') && e.scrollWidth > e.clientWidth + 0.5) res.push(`${what(e)} coupée (${e.value})`);
      }
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const a = els[i], c = els[j];
        // a label around its own control is not an overlap
        if (a.contains(c) || c.contains(a) || a.control === c || c.control === a) continue;
        const ra = a.getBoundingClientRect(), rc = c.getBoundingClientRect();
        if (Math.min(ra.right, rc.right) - Math.max(ra.left, rc.left) > 1 && Math.min(ra.bottom, rc.bottom) - Math.max(ra.top, rc.top) > 1) res.push(`${what(a)} sur ${what(c)}`);
      }
    }
    return [...new Set(res)];
  });
  const crowding = [];
  for (const [w, h] of [[1101, 600], [1180, 720], [1240, 640]]) {
    await A.setViewportSize({ width: w, height: h });
    for (const r of ['canal/0', 'canal/4', 'niveau', 'dynamique', 'presets', 'connexion']) {
      await A.evaluate((x) => { location.hash = x; }, '#/' + r);
      await wait(900);
      for (const i of await crowded()) crowding.push(`${w}×${h} ${r} ${i}`);
    }
  }
  ok('ordinateur de 1101 à 1279 px : rien ne se chevauche ni ne sort de sa carte, et la page ne défile pas (canaux, gain auto, dynamique, presets, connexion)', crowding.length === 0, crowding.slice(0, 6).join(' ; '));
  // the graphic EQ of an input: its 31 frequencies all shown, none on another
  const bandTexts = (p, cls) => p.evaluate((c) => {
    const geq = document.querySelector('.geq'), box = geq.getBoundingClientRect();
    const slides = getComputedStyle(geq).overflowX === 'auto'; // on a phone the bands slide under the finger
    geq.scrollLeft = 0;
    const texts = [...geq.querySelectorAll(c)].filter((e) => e.textContent && getComputedStyle(e).visibility !== 'hidden').map((e) => {
      const text = document.createRange();
      text.selectNodeContents(e);
      return text.getBoundingClientRect();
    });
    const inside = (x) => x.top >= box.top - 1 && x.bottom <= box.bottom + 1 && x.left >= box.left - 1 && (slides || x.right <= box.right + 1);
    const over = (a, b, x, y) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > x && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > y;
    const thumbs = [...geq.querySelectorAll('.sl-thumb')].map((e) => e.getBoundingClientRect());
    return {
      shown: texts.filter(inside).length,
      over: texts.filter((a, i) => texts.some((b, j) => j > i && over(a, b, 0, 3))).length,
      hidden: texts.filter((a) => thumbs.some((t) => over(a, t, 1, 1))).length,
    };
  }, cls);
  const freqs = [];
  await A.evaluate(() => { location.hash = '#/canal/0'; });
  for (const [w, h] of [[1101, 600], [1280, 720], [1536, 864], [1720, 900]]) {
    await A.setViewportSize({ width: w, height: h });
    await wait(900);
    const r = await bandTexts(A, '.geq-f');
    if (r.shown !== 31 || r.over) freqs.push(`${w} px : ${r.shown} fréquences, ${r.over} sur une autre`);
  }
  ok('canal d’une entrée : les 31 fréquences de l’égaliseur graphique, sans se toucher', freqs.length === 0, freqs.join(', '));
  // its exact values (« Valeurs »), with the longest ones side by side: on the page of the channel, on the page of the
  // graphic EQ and on a phone; at either end of its travel, the thumb of a fader covers neither a value nor a frequency
  const values = [], thumbed = [];
  for (const [p, route, sizes] of [
    [A, 'canal/0', [[1101, 600], [1280, 720], [1536, 864], [1720, 900]]], [A, 'geq/0', [[1101, 600], [1280, 720]]], [B, 'geq/0', [[390, 844]]],
  ]) {
    await p.setViewportSize({ width: sizes[0][0], height: sizes[0][1] });
    await p.evaluate((x) => { location.hash = x; }, '#/' + route);
    await wait(1200);
    const faders = await p.getByRole('slider', { name: /^GEQ / }).all();
    for (const [i, f] of faders.entries()) await f.press(i % 2 ? 'End' : 'Home');
    await p.locator('.card-geq').getByRole('button', { name: 'Valeurs' }).click();
    for (const [w, h] of sizes) {
      await p.setViewportSize({ width: w, height: h });
      await wait(900);
      const r = await bandTexts(p, '.geq-val');
      if (r.shown !== 31 || r.over) values.push(`${route} ${w} px : ${r.shown} valeurs entières, ${r.over} sur une autre`);
      const f = await bandTexts(p, '.geq-f');
      if (r.hidden || f.hidden) thumbed.push(`${route} ${w} px : ${r.hidden} valeurs, ${f.hidden} fréquences`);
    }
    await p.locator('.card-geq').getByRole('button', { name: 'Réinitialiser' }).click();
    await p.locator('.modal').getByRole('button', { name: 'Réinitialiser' }).click();
    await wait(400);
  }
  ok('égaliseur graphique, « Valeurs » affiché : les 31 valeurs entières, sans se toucher (ordinateur et téléphone)', values.length === 0, values.join(', '));
  ok('égaliseur graphique : le bouton d’un curseur à fond ne couvre ni valeur ni fréquence', thumbed.length === 0, thumbed.join(', '));
  await A.setViewportSize({ width: 1280, height: 720 });
  await A.evaluate(() => { location.hash = '#/canal/4'; });
  await wait(1200);
  await typeValue('Délai', '0');
  await typeValue('Taux de compression', '1');
  await A.getByRole('button', { name: 'Polarité inversée' }).click();
  await A.setViewportSize({ width: 1536, height: 864 });
  await A.evaluate(() => { location.hash = '#/matrice'; });
  await wait(1200);
  for (const c of cells) { await c.click(); await wait(250); }

  // 14. on the computer each page fits the screen: nothing to scroll, down or sideways, also on the smallest
  // computer screens (the overview keeps the head of each device on one line, the signal chain its line)
  const scrolls = [];
  for (const [w, h] of [[1536, 864], [1280, 600], [1101, 600]]) {
    await A.setViewportSize({ width: w, height: h });
    for (const r of ['vue', 'console', 'canal/0', 'canal/4', 'niveau', 'dynamique', 'delais', 'matrice', 'presets', 'appareil/general', 'outils/filtrage', 'connexion', 'proxy', 'telecommande']) {
      await A.evaluate((x) => { location.hash = x; }, '#/' + r);
      await wait(700);
      const over = await A.evaluate(() => {
        const d = document.documentElement, m = document.querySelector('.main');
        return Math.max(d.scrollHeight - d.clientHeight, m ? m.scrollHeight - m.clientHeight : 0, d.scrollWidth - d.clientWidth);
      });
      if (over > 1) scrolls.push(`${w}×${h} ${r} +${over}px`);
      const wrapped = await A.evaluate(() => [...document.querySelectorAll('.gv-head, .ch-page .flow')].filter((e) => {
        const tops = [...e.children].filter((k) => k.getBoundingClientRect().height > 2).map((k) => k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2);
        return tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 8;
      }).length);
      if (wrapped) scrolls.push(`${w}×${h} ${r} : ${wrapped} ligne(s) sur deux lignes`);
    }
  }
  ok('ordinateur : chaque page tient sur l’écran, sans défiler (1536×864, 1280×600, 1101×600)', scrolls.length === 0, scrolls.join(', '));

  // 25. tablet: each word of the side menu keeps inside its box, in the three languages
  const menu = [];
  for (const locale of ['fr-FR', 'en-GB', 'de-DE']) {
    const ctxC = await browser.newContext({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, locale });
    const C = await ctxC.newPage();
    await C.goto(BASE + '#/vue');
    await C.locator('.rail .nav-link').first().waitFor();
    await wait(500);
    menu.push(...await C.evaluate(() => [...document.querySelectorAll('.rail .nav-link')].filter((a) => {
      const cs = getComputedStyle(a), box = a.getBoundingClientRect(), text = document.createRange();
      text.selectNodeContents(a.querySelector('span'));
      const b = text.getBoundingClientRect();
      return b.left < box.left + parseFloat(cs.paddingLeft) - 0.5 || b.right > box.right - parseFloat(cs.paddingRight) + 0.5;
    }).map((a) => a.textContent)));
    await ctxC.close();
  }
  ok('tablette : chaque mot du menu tient dans sa case (français, anglais, allemand)', menu.length === 0, menu.join(', '));

  console.log(results.join('\n'));
  console.log(errors.length ? 'ERREURS :\n' + errors.join('\n') : 'aucune erreur JavaScript');
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`${results.length - failed} / ${results.length} réussis`);
  await browser.close();
  process.exit(failed || errors.length ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('ARRÊT :', e.message); process.exit(1); });
