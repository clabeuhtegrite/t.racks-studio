# Le gain auto rejoué sur de vrais sets

En décembre 2026, le [gain automatique](architecture.md#le-gain-automatique) a été rejoué sur
79 enregistrements de sets, pour le régler sur de la vraie musique plutôt que sur des signaux de
synthèse. Cette page dit ce que montrent ces enregistrements, comment ils ont été rejoués, ce qui a
changé et ce qu’il reste à vérifier sur un boîtier.

## Les enregistrements

- 79 fichiers, dont un en double : 78 sets différents, 68 h 46 en tout, de 11 min à 2 h 14
  (59 min en médiane) ;
- hardcore, gabber, tribe, tekno, frenchcore, hardstyle, acid, hardtrance… : surtout des mixes
  vinyles, et une partie de lives ;
- ce sont des enregistrements, pas ce qui arrive aux entrées du DSP un soir donné : leur niveau
  dépend de l’enregistreur. Ils servent pour ce qui n’en dépend pas : les écarts d’un set à
  l’autre, la forme de la musique (intros, breaks, passages forts) et ce que montrent les vumètres.

## Ce qu’on y voit

| Mesure | Résultat | Pour le gain auto |
| --- | --- | --- |
| Volume perçu d’un set entier | de −19,6 à −4,5 LUFS (−9,4 en médiane) | jusqu’à 15 dB d’un enregistrement à l’autre |
| Écart d’un set à l’autre | 3,1 dB (écart type de leurs passages forts) | le plus gros du travail : rattraper le DJ suivant |
| Écart dans un set | au cours d’un set, 3 dB en médiane entre les passages forts les plus faibles et les plus forts (10 % de chaque côté ; 1,5 dB au vumètre crête) | les DJ corrigent déjà leurs disques à la table : il reste peu à faire pendant un set |
| Lectures du vumètre (4 par seconde) | ±2,5 dB (écart type) d’une lecture à l’autre, plus souvent vers le bas | une décision sur quelques secondes bouge pour rien : il faut juger les passages forts sur plusieurs dizaines de secondes |
| Breaks | environ 5 par heure, 4 s en médiane, 25 s au plus | le gain ne doit pas monter pendant un break |
| Intros | 30 s en médiane, moins de 78 s pour 9 sets sur 10, 7 min au plus | ni pendant l’intro d’un set |
| Écrêtage | 26 enregistrements à pleine échelle plus de 5 % du temps (jusqu’à 62 %) | enregistrés trop fort : leur crête ne dit plus grand-chose de leur volume |
| Crête et volume perçu | l’écart entre la lecture du vumètre et le volume perçu change d’un set à l’autre : 1,5 dB (écart type) avec un vumètre crête, 0,65 dB avec un vumètre efficace | avec un vumètre crête, deux sets au même niveau sur le vumètre peuvent s’entendre à quelques dB l’un de l’autre |

Ce dernier point fixe une limite. Un technicien parfait, qui réglerait le gain une fois par set
d’après le vumètre, laisserait environ 78 % des extraits de 3 min à ±2 dB du niveau de la soirée
avec un vumètre crête, et 93 % avec un vumètre efficace ; d’après le volume perçu, 96 % ; sans rien
toucher, 57 %. Savoir quel vumètre a le boîtier compte donc beaucoup (voir [Limites](#limites)).

## Comment on a rejoué

- Chaque enregistrement est réduit à ce que montrerait le vumètre d’une entrée, 4 fois par
  seconde : la crête des 250 dernières ms (vumètre « crête ») ou la valeur efficace sur 300 ms
  (vumètre « efficace »). On ne sait pas encore lequel des deux le boîtier affiche.
- Le volume perçu sert de juge : la pondération K des normes UIT-R BS.1770 et EBU R 128, celle
  des mesureurs de loudness.
- Des soirées sont reconstituées : 2 à 8 sets à la suite (5 en médiane), 3 à 30 s de silence
  entre deux DJ, le gain de départ réglé sur le premier set comme le ferait un technicien.
  62 soirées tirées au hasard, 274 h en tout.
- Deux cas plus durs : chaque disque décalé au hasard de ±4 dB, un nouveau décalage toutes les 4
  à 6 min, puis toutes les 2 à 3 min 30 (fondu de 20 s). Ce sont des disques gravés à des niveaux
  différents, que personne ne rattrape à la table.
- C’est le vrai code du gain auto (`LevelerCore`) qui tourne, avec les réglages d’origine : cible
  −14 dBFS, tolérance ±2 dB, correction ±6 dB, vitesse normale, 120 pas par heure au plus,
  vumètre « après le gain ».
- Ce qu’on compte :
  - **régularité** : la part des extraits de 3 min dont les passages forts (volume perçu) sont à
    ±2 dB du niveau médian de la soirée, et leur écart moyen à ce niveau ;
  - **pas** : chaque pas de 0,5 dB est une écriture dans la mémoire du DSP ;
  - **allers-retours** : un pas défait moins de 2 min plus tard (monté dans un passage calme, puis
    rebaissé quand la musique revient).

## Ce qui a changé

1. **Les deux sens jugent les passages forts**, la moitié la plus forte des blocs de 3 s. Le gain
   baisse quand ceux des 20 dernières secondes dépassent la zone (avant : la moyenne des
   10 dernières secondes) ; il monte quand ceux de la dernière minute sont en dessous (avant : les
   40 % les plus forts des 40 dernières secondes). Les deux sens visent le même niveau : un pas
   vers le haut appelle bien moins souvent un pas vers le bas quelques secondes plus tard.
2. **Une montée s’arrête avant de faire trop fort** : dès que les moments forts récents
   atteignent la moitié haute de la zone, pour ne pas avoir à redescendre ensuite.
3. **Un break se juge contre les passages forts** de la dernière minute, plus contre la moyenne.
4. **Après 3 s de silence** (diamant levé, changement de DJ), la musique est mesurée à neuf : le
   DJ suivant n’est plus jugé sur la musique du précédent. Avec deux vrais sets à la suite, un DJ
   5 dB plus faible remonte à partir de 48 s au lieu de 2 min ; un DJ 5 dB plus fort baisse de
   3,5 dB en 30 s, sans un seul pas à contresens (la première version en faisait 12).
5. **« Prendre le niveau actuel comme cible »** prend les passages forts de la dernière minute, le
   niveau que le gain auto tient ensuite (avant : la moyenne, qu’un break ou une intro tirait vers
   le bas). À cible égale, le niveau tenu ne bouge presque pas : les moments forts dépassent la
   moyenne de 0,1 à 0,3 dB en médiane dans ces sets.
6. L’écran DJ suit les mêmes règles pour ses conseils.

## Résultats

62 soirées reconstituées (274 h), vitesse normale, première version → nouvelle :

| Disques | Vumètre | Régularité (3 min à ±2 dB) | Écart moyen | Pas par heure | Allers-retours par heure |
| --- | --- | --- | --- | --- | --- |
| tels quels | crête | 76,1 → 74,9 % | 1,37 → 1,40 dB | 23,8 → 14,2 | 2,1 → 0,8 |
| tels quels | efficace | 89,3 → 90,2 % | 0,98 → 0,97 dB | 43,1 → 25,8 | 3,8 → 1,1 |
| ±4 dB, toutes les 4 à 6 min | crête | 71,3 → 69,5 % | 1,50 → 1,57 dB | 59,0 → 48,8 | 2,6 → 1,2 |
| ±4 dB, toutes les 4 à 6 min | efficace | 79,3 → 79,2 % | 1,33 → 1,33 dB | 70,4 → 56,9 | 3,8 → 1,6 |
| ±4 dB, toutes les 2 à 3 min 30 | crête | 71,0 → 68,6 % | 1,53 → 1,59 dB | 80,1 → 68,6 | 4,1 → 2,8 |
| ±4 dB, toutes les 2 à 3 min 30 | efficace | 78,7 → 79,2 % | 1,37 → 1,34 dB | 85,4 → 74,0 | 5,0 → 3,2 |

Sans gain auto, 59 % des extraits sont à ±2 dB avec les sets tels quels (écart moyen 2,2 dB), 42 à
45 % avec les disques décalés (2,8 à 2,9 dB).

La musique sort aussi régulière, à moins de 0,1 dB près sur l’écart moyen, avec 40 % de pas en
moins sur les sets tels quels (13 à 19 % quand les disques sont très inégaux) et deux à trois fois
moins d’allers-retours (un tiers de moins quand les disques changent toutes les 2 à 3 min). Avec
un vumètre crête, la part à ±2 dB perd 1 à 2,5 points ; avec un vumètre efficace, rien.

Aux autres vitesses (sets tels quels, vumètre crête) :

| Vitesse | Régularité | Écart moyen | Pas par heure | Allers-retours par heure |
| --- | --- | --- | --- | --- |
| lente | 74,8 → 73,8 % | 1,42 → 1,43 dB | 12,7 → 9,6 | 0,7 → 0,3 |
| rapide | 77,6 → 76,1 % | 1,38 → 1,38 dB | 60,8 → 33,1 | 8,1 → 3,5 |

Une fenêtre plus courte pour monter (45 s au lieu d’une minute) a été essayée : 1 à 2 points de
plus à ±2 dB avec un vumètre crête, mais jusqu’à un tiers de pas en plus et des montées pour rien
dans les intros et les passages calmes (33 pas au lieu de 4 sur un live déjà au bon niveau). Elle
n’a pas été retenue : chaque pas s’écrit dans la mémoire du DSP, le gain auto doit corriger
rarement. La vitesse « rapide » reste là pour suivre de plus près.

## Limites

- Ce sont des enregistrements, pas l’entrée du DSP : seuls les écarts comptent, pas les niveaux.
- Les DJ de ces sets corrigent déjà leurs disques à la table : les cas à ±4 dB représentent des
  disques que personne ne rattrape.
- Le juge est le volume perçu mesuré (pondération K), pas une écoute.
- Deux inconnues du boîtier changent le résultat :
  - **vumètre crête ou efficace** : avec un vumètre efficace, le gain auto tient 90 % des extraits
    de 3 min à ±2 dB ; avec un vumètre crête, 75 % ;
  - **vumètre avant ou après le gain d’entrée** : les essais ci-dessus le supposent après, et le
    gain auto le sait. Tant que Gain auto > Réglages avancés > Vérifier ne l’a pas établi, il fait
    comme si c’était avant : si c’est en fait après, la correction ne fait qu’une partie du chemin
    (à peu près la moitié).

  Les deux se vérifient en quelques minutes : voir [Essais sur un vrai appareil](essais-materiel.md).

## Pistes, non faites

- Si le boîtier a des vumètres crête : corriger la lecture d’après la dispersion des lectures.
  Dans ces sets, elle prédit une bonne part de l’écart entre la crête et le volume perçu
  (corrélation −0,79) : l’erreur d’un set à l’autre passerait de 1,5 à 0,9 dB.
- Rejouer ses propres enregistrements dans le gain auto, pour choisir la cible et la vitesse avant
  une soirée.

## Le test sur de vrais sets

`packages/protocol/test/leveler-real.test.ts` rejoue deux de ces sets
(`fixtures/real-sets.json` : la crête de chaque 250 ms au 0,5 dB près, sans le son ni les noms) :
un live tekno déjà au bon niveau, un set hardtrance aux disques gravés à des niveaux différents, et
le passage de l’un à l’autre comme un changement de DJ, dans les deux sens. La première version du
gain auto échoue à chacun de ces tests.
