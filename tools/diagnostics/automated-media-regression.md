# Régression des lecteurs sur le DeskThing physique

Cet outil vérifie l'installation Windows en cours avec les médias déjà ouverts. Il ne lance aucun lecteur, n'ouvre aucune URL, ne change pas la source audio et ne pilote pas l'interface du navigateur. Audio local Evo doit rester la seule source sélectionnée et active.

Depuis la racine du dépôt, avec Node.js 22 ou plus récent :

```powershell
# Plan uniquement : aucun processus Windows, aucune connexion.
node tools/diagnostics/automated-media-regression.mjs --dry-run

# Découverte en lecture seule, également le comportement par défaut.
node tools/diagnostics/automated-media-regression.mjs --discover --outputDirectory=.staging

# Scénarios réels, explicitement demandés et toujours en muet.
node tools/diagnostics/automated-media-regression.mjs --run --outputDirectory=.staging

# Après découverte, identifier explicitement la session YouTube existante.
# L'identifiant doit être copié depuis le rapport, sans en inventer un.
node tools/diagnostics/automated-media-regression.mjs --run --youtube-session=IDENTIFIANT_DECOUVERT --require-artwork=mediamonkey,wmp --outputDirectory=.staging

# Rejouer uniquement les cas qui nécessitent un diagnostic.
node tools/diagnostics/automated-media-regression.mjs --run --youtube-session=IDENTIFIANT_DECOUVERT --only=jriver:progress,youtube:artwork,youtube:seek,transition:wmp:mediamonkey --outputDirectory=.staging
```

Les options à valeur utilisent `--nom=valeur`. `--run=false`, les options inconnues et `--run --discover` sont refusées avant toute interaction. `--dry-run` reste sans interaction même avec `--run`.

`--only` accepte une liste exacte d'identifiants séparés par des virgules. Pour chaque lecteur (`jriver`, `youtube`, `mediamonkey`, `wmp`), les cas sont `lecteur:progress`, `lecteur:artwork`, `lecteur:seek` et `lecteur:native`. `transition:A:B` teste A → B → A, avec A et B distincts. Le plan `--dry-run` liste les 28 identifiants. Une faute, une entrée vide ou un doublon est refusé avant toute connexion. Les cas exclus sont listés séparément et ne comptent pas comme réussites. Le filtre conserve l'inventaire initial et les pauses de sécurité de tous les lecteurs déjà ouverts ; il ne change que les scénarios exécutés.

## Conditions et portée

L'outil utilise le pont `windowsMediaBridge.ps1` et le petit exécutable de volume déjà installés dans `%APPDATA%/deskthing-evo/apps/audio/server`. Il relève les états initiaux de JRiver, MediaMonkey, Windows Media Player et les sessions Windows existantes. L'outil ne vérifie pas l'URL : un résultat Firefox sur une autre page ne prouve pas le fonctionnement de YouTube. `--youtube-session=identifiant-exact` est donc obligatoire pour identifier explicitement une session Firefox déjà ouverte comme celle de YouTube. Sans cette option, les sessions Firefox sont listées mais le scénario YouTube est `SKIP`.

Le DeskThing physique doit être connecté et son observation de diagnostic disponible sur `127.0.0.1:9223` avec une page intitulée `DeskThing Client`. La connexion CDP sert uniquement à lire les messages musique reçus et les dimensions de la barre de progression. Elle n'envoie aucun clic, aucune touche, aucune navigation et aucun JavaScript de lecture. L'absence de cette observation empêche de prétendre avoir validé l'appareil physique.

Le serveur DeskThing local doit écouter sur `ws://127.0.0.1:8891` pour le deuxième chemin de commande. Le harnais envoie les messages musique natifs `play`, `pause` et `seek` au serveur après son dialogue d'identification normal. Le client de diagnostic possède un UUID temporaire distinct de celui du matériel. Le nettoyage ferme la connexion et attend sa confirmation pendant deux secondes. Le serveur supprime sa socket et signale la suppression à l'interface PC ; son registre garde une identité inactive en mémoire jusqu'au redémarrage. Aucun endpoint public de suppression de cette identité n'est disponible. Son identifiant exact et la confirmation de fermeture figurent dans le rapport. Aucune configuration de matériel ni base de données n'est éditée.

## Vérifications

- Pause/reprise externe, état Windows, propriétaire reçu par le DeskThing et progression visible.
- Pause confirmée dans Windows et sur le DeskThing, puis stabilité de la position et de la barre.
- Image réellement chargée dans l'application albumcover, dimensions naturelles et affichées non nulles, titre identique au morceau reçu, puis capture PNG de l'écran physique.
- Déplacement dans le média en pause et en lecture, confirmé par Windows et par le progrès reçu sur l'appareil.
- Pause/reprise/déplacement demandés par le chemin natif du serveur DeskThing.
- Toutes les paires de lecteurs disponibles : démarrer B pendant A, vérifier que B prend la main, puis mettre en pause et reprendre A.

JRiver ne dispose pas d'une commande de déplacement dans son pont historique. Son déplacement est donc `SKIP`, sauf si une session Windows native compatible est déjà présente. Un lecteur absent ou sans média lisible est également `SKIP`, jamais démarré pour compléter artificiellement la couverture. Le test ne parcourt pas plusieurs vidéos et ne lance ni piste suivante ni piste précédente : il n'a pas de moyen fiable de restaurer une file de lecture arbitraire.

Les transitions sont chronométrées depuis la demande de lecture, incluant la vérification du muet et l'appel Windows. La limite par défaut est 2 500 ms. Une barre introuvable ou une position non vérifiable produit un échec explicite du cas concerné.

Avant de mesurer l'avancée pendant 1,8 seconde, le scénario de progression exige une position initiale Windows valide et cohérente avec le message et la barre physiques. Cette vérification partage le délai de 2 500 ms déjà ouvert depuis la demande de lecture : elle n'accorde aucun nouveau délai de bascule. `details.initialAlignment` conserve les premières positions, les dimensions et le temps de recalage. La tolérance de position reprend les 3 secondes du contrôle de seek physique, converties en largeur de barre avec une marge minimale de 1 pixel. Cela évite de comparer une ancienne barre à 30 % avec son retour correct vers zéro comme s'il s'agissait d'une barre bloquée. Un recalage trop tardif reste un échec explicite ; une barre immobile après recalage échoue toujours pendant la même fenêtre de 1,8 seconde.

Pendant l'attente du propriétaire physique, l'outil relève en parallèle l'état Windows du lecteur et la session Windows courante. Les horodatages de début et de fin permettent de distinguer une commande acceptée mais pas encore reflétée par Windows d'un état Windows déjà confirmé mais absent sur le matériel. Ces sondes ne prolongent pas la limite d'arrivée du message physique. Une sonde encore en cours est terminée avant le scénario suivant et son heure de fin reste visible ; une observation postérieure à l'échéance ne prouve pas l'état Windows à cette échéance.

Le contrôle après pause garde sa tolérance de 450 ms sur la position Windows et de 1 pixel sur la barre. Les positions, les dimensions et leurs heures de lecture sont conservées même si l'assertion échoue. Un dernier saut d'une seconde de JRiver reste donc signalé comme échec à analyser : l'outil ne l'assimile pas automatiquement à une quantification acceptable.

Pour le seek YouTube en pause, `seekDiagnostics` suit également la cible de façon passive. Si Windows ne la confirme pas dans les 4 secondes, le scénario reste en échec. Si une reprise déjà prévue par un autre scénario publie ensuite la cible, ce diagnostic relève le premier état Windows valide et le premier message physique correspondant, avec la limite de propagation `--switch-ms` existante. Une réponse Windows `0/0` ne confirme jamais le déplacement. L'outil n'ajoute ni reprise, ni interrogation, ni attente pour compléter ce diagnostic ; sans observation ultérieure, il indique que la cible n'a pas été observée.

Ce résultat de propagation est distinct d'un `PASS` du scénario initial : son échec est conservé dans `originalScenario`. Un autre seek, par l'API Windows ou par le chemin natif DeskThing, remplace l'attribution à la cible précédente ; le rapport conserve sa nouvelle cible, son heure et son chemin de commande. Un changement de média empêche aussi la validation. Les heures des observations restent présentes si le message physique précède la première sonde Windows qui voit la cible : le délai observé vaut alors zéro, sans prétendre connaître l'instant exact auquel Windows a changé. Cette agrégation vérifie la position reçue par le matériel ; le contrôle visuel de la barre reste celui du scénario normal.

Le cas `lecteur:seek` comporte deux phases indépendantes dans `details.phases` : `paused`, puis `playing`. Un échec de confirmation en pause n'annule plus la reprise déjà prévue ni le contrôle du déplacement en lecture. Il n'y a aucune reprise supplémentaire ni répétition d'une commande de seek. Chaque phase garde son résultat, sa cible, ses heures, ses lectures Windows et les observations de position/barre physiques, même en cas d'échec ; le cas global reste `FAIL` dès qu'une phase échoue. Les limites restent de 4 secondes par confirmation Windows et de 4 secondes pour la propagation physique du seek en lecture. En pause, le matériel est observé sans exiger qu'un seek externe change le lecteur sélectionné : le contrôle de cette phase porte sur la confirmation Windows. Les règles de muet s'appliquent avant la reprise et avant chacun des déplacements.

Le cas `lecteur:native` précise séparément `details.seekStatus` : `pass` si le déplacement est confirmé, `fail` si la tentative échoue, `skipped` avec `seekReason` s'il manque une commande compatible ou une durée exploitable, et `not-reached` si une étape antérieure a empêché de l'atteindre. Un `PASS` de ce cas avec `seekStatus: skipped` valide seulement les commandes pause/reprise exercées ; il ne valide jamais le seek.

La pochette n'est vérifiée que si l'application albumcover est déjà affichée ; l'outil ne change pas l'application du matériel. `--require-artwork=mediamonkey,wmp` rend une miniature absente bloquante pour ces lecteurs lorsque leurs pistes de test sont connues pour posséder une pochette. Sans cette option, absence de miniature = `SKIP`, car le média peut réellement ne pas contenir d'image. Une miniature fournie mais non chargée avec le bon titre est toujours un échec. Si l'iframe albumcover est indisponible, la vérification visuelle reste `SKIP`.

## Silence et nettoyage

Le muet Windows est appliqué puis relu immédiatement avant chaque commande de lecture et de déplacement, sur les deux chemins. Le harnais ne commande jamais une hausse/baisse relative du volume ni un basculement du muet. Ces commandes pourraient rétablir le son. Il ne valide donc pas visuellement l'indicateur de volume Windows ou la molette physique ; ces résultats doivent rester distincts des tests unitaires du volume.

En fin de scénario, tous les lecteurs testés sont mis en pause. Les positions initiales sont restaurées uniquement lorsque l'identité du média est toujours la même et que le déplacement est disponible. Une seconde pause est confirmée après ces déplacements. Les lecteurs initialement en lecture restent en pause ; aucune reprise automatique n'est faite. Le muet initial n'est restauré que si tous les cas et toutes les pauses sont confirmés. Au moindre échec, lecteur initialement ouvert dont l'état est illisible ou autre session Windows encore en lecture, le muet reste engagé.

Chaque restauration distingue l'acceptation de la commande (`seekAccepted`) de sa confirmation (`restored`). Pour YouTube, une durée Windows strictement positive et une position proche de la cible sont indispensables : une réponse `0/0` ne confirme jamais une restauration à zéro. Une confirmation manquante conserve la dernière réponse Windows et une raison explicite, entraîne une erreur de nettoyage et un code de sortie non nul, et maintient le muet. Le harnais poursuit néanmoins la restauration des autres lecteurs et confirme leur pause finale ; il ne lance aucune reprise pour obtenir cette confirmation.

Une interruption `Ctrl+C` demande ce même nettoyage. Une fermeture forcée du processus ou une panne du PC ne peut pas garantir la restauration ; le harnais ne rétablit jamais le son en dehors du nettoyage confirmé.

## Options et rapport

| Option | Effet |
| --- | --- |
| `--outputDirectory=chemin` | Dossier des rapports JSON horodatés ; créé si nécessaire. |
| `--output=chemin.json` | Nom exact du rapport, au lieu du nom horodaté. |
| `--expected-audio=0.13.45` | Refuse les scénarios si la version installée diffère. Aucun numéro n'est imposé par défaut. |
| `--bridge=chemin.ps1` | Pont média explicite, à réserver à la comparaison d'une version du même protocole. |
| `--max-ms=600000` | Budget des scénarios, entre 60 000 et 900 000 ms, hors nettoyage. |
| `--switch-ms=2500` | Délai maximal d'une bascule, entre 1 000 et 10 000 ms. |
| `--youtube-session=identifiant` | Session Firefox déjà ouverte à utiliser. |
| `--require-artwork=mediamonkey,wmp` | Lecteurs dont les pistes courantes doivent avoir une pochette ; noms admis : `jriver`, `mediamonkey`, `wmp`, `youtube`. |
| `--only=youtube:seek,transition:wmp:mediamonkey` | Exécute uniquement les identifiants exacts choisis ; les lecteurs absents restent `SKIP`. |
| `--server-ws=ws://127.0.0.1:8891` | Port du serveur local ; les hôtes distants sont refusés. |

Le rapport sépare `pass`, `fail` et `skipped`, les commandes OS, les commandes natives DeskThing, les états initiaux, les messages reçus physiquement et les résultats du nettoyage. `statusReads` conserve chaque requête d'état, sa réponse intégrale, le cas associé et ses heures de début et de fin. `ownershipWaits` rapproche ces états et les messages physiques. Les détails déjà relevés restent présents dans un cas en échec ; ses indices d'observation distinguent les preuves antérieures à l'échec des pauses de nettoyage. Il peut contenir les titres des médias et leurs identifiants locaux ; les images et leurs données ne sont pas enregistrées dans le JSON, les captures physiques demandées sont enregistrées séparément en PNG. Le code de sortie est non nul pour un échec de scénario ou de nettoyage. La découverte seule n'affirme aucune réussite de lecture.

Ne pas lancer ce harnais pendant une mesure CPU : son propre pont de diagnostic et ses sondes Windows ajouteraient de la charge à la mesure.
