# Album Cover 0.1.7

Une application autonome pour DeskThing : l’affichage de Vinyl sans le disque qui tourne. La pochette du média en cours remplit le fond, centrée dans l’espace réservé à l’application. Les textes conservent la présentation de Vinyl : album léger, titre plus grand en gras, puis interprète, le tout centré. L’horloge du client reste en haut au centre. Aucun disque, aucune rotation et aucune barre de lecture supplémentaire.

Elle utilise les SDK publics `@deskthing/client` et `@deskthing/server`. Elle ne dépend ni de DeskThing Evo, ni d’un port particulier, ni d’ADB. Les contrôles de lecture et la place réservée à leur barre restent gérés par le client DeskThing choisi.

## Installation

1. Dans DeskThing, importer le fichier `dist/albumcover-v0.1.7.zip` depuis la page d’installation des applications.
2. Démarrer Album Cover si le serveur ne le fait pas automatiquement.
3. Ouvrir Album Cover sur le client, ou lui affecter un bouton avec le système de raccourcis habituel.
4. Lancer un média depuis une source audio déjà configurée dans DeskThing.

Le ZIP contient le manifeste, le serveur de réglages et le client web au format habituel du CLI de Riprod. Il ne s’agit pas d’un nouveau firmware ni d’un remplacement du client. Aucune application existante ne doit être désinstallée.

## Réglage

Dans les paramètres de l’application, **Affichage de la pochette** propose :

- **Remplir — recadrage centré** : réglage initial. La pochette remplit tout l’espace disponible sans déformation ; les bords qui dépassent sont rognés.
- **Image entière — sans recadrage** : toute la pochette reste visible et conserve ses proportions. Les bandes libres ont un fond gris très sombre.

Le cadrage reste centré horizontalement et verticalement dans les deux modes. Sans pochette, avec une adresse non exploitable ou après une erreur de chargement, le fond neutre apparaît et les informations musicales disponibles restent affichées. Aucun logo ni image de démonstration ne remplace la pochette manquante. Comme dans Vinyl, les faux libellés « Nothing », « No media » ou « Unknown » sont masqués. Les textes très longs se replient sur deux lignes au maximum pour ne pas déborder. L’heure provient du client hôte ; son format 12 ou 24 heures est conservé.

Si la source audio ne transmet aucune image, le réglage **Chercher une pochette locale** est actif par défaut. Sous Windows, Album Cover interroge l’instance JRiver déjà ouverte pour récupérer la vraie pochette du fichier en cours, y compris une image intégrée au morceau. L’identifiant JRiver, lorsqu’il est conservé par le client, ainsi que le titre, l’artiste, l’album et la zone sont vérifiés pour éviter une pochette provenant d’un autre morceau. Avec les clients qui remplacent cet identifiant par un horodatage, la source JRiver explicite et les trois métadonnées complètes doivent correspondre au fichier actif. Les actualisations de progression ne relancent pas la recherche. À défaut, les dossiers de pochettes JRiver sont recherchés uniquement par correspondance exacte « interprète - album ». Un dossier absolu différent peut être indiqué dans les options. La pochette trouvée est copiée dans le cache de ressources de l’application afin que le DeskThing puisse l’afficher ; aucun accès Internet n’est ajouté. Les copies du cache (dossier `images` de l’application) qui n’ont pas été affichées depuis six heures sont supprimées automatiquement ; la pochette affichée et les images d’origine ne sont jamais touchées. Ce dossier appartient à l’application : n’y rangez pas vos propres images. Une correspondance absente ou ambiguë laisse le fond neutre.

La demande de pochette est adressée explicitement à Album Cover, avec trois tentatives maximum si la réponse ou le chargement échoue. Chaque recherche a un identifiant distinct : une réponse retardée d’un ancien titre ou d’anciens réglages est ignorée. Une adresse primaire cassée reste exclue quand la pochette de secours arrive. Cela couvre le bref intervalle où la page est déjà visible mais où sa liaison avec le serveur termine encore son initialisation. La détection JRiver ne dépend pas de la variable `APPDATA`, car DeskThing lance normalement les applications avec un environnement restreint ; sous Windows, le dossier de profil est résolu par le système.

La couleur du texte est choisie automatiquement en noir ou blanc à partir des pixels placés derrière chaque zone : l’horloge et les informations musicales sont traitées séparément, avec une ombre et un voile discret.

Les réglages tardifs ne bloquent pas l’affichage : le mode Remplir est disponible immédiatement. Les abonnements sont installés avant les demandes initiales, et une réponse ancienne ne remplace pas un événement de média plus récent.

## Développement et compilation

Utiliser Node.js 20 ou plus récent pour l’outillage. Les dépendances directes sont épinglées dans `package.json`, notamment SDK client 0.11.2, SDK serveur 0.11.6 et types 0.11.18, versions présentes dans les projets locaux existants.

```sh
npm install
npm test
npm run typecheck
npm run build
```

Le script de compilation appelle `deskthing package --no-release=true` avec le CLI standard 0.11.15. La valeur explicite évite une ambiguïté d’analyse de l’option `--no-release` dans cette version. Le CLI ajoute les fichiers de compatibilité Chrome 69 ; ceux-ci prennent la priorité sur la cible Vite. La commande produit `dist/albumcover-v0.1.7.zip`, sans publication ni installation automatique. Elle reconstruit le dossier généré `dist`.

Les tests de logique fonctionnent aussi sans installer les dépendances : `node --test test/albumCover.test.mjs`.

## Compatibilité et validation

Compatibilité déclarée : serveur DeskThing ≥0.11.13 et client ≥0.11.2 utilisant l’API publique 0.11. Le client embarqué Chrome 69 est la cible de compilation ; les contrôles visibles dépendent du client hôte et ne sont pas recréés dans l’application.

Cette version est une proposition autonome à tester avec Riprod, pas une application officielle validée par lui. Les tests locaux couvrent le cadrage, le choix du mode, les pochettes absentes ou invalides, le repli après erreur et les réponses SDK retardées. Une validation visuelle sur DeskThing standard, Evo et Chromium 69 reste nécessaire : la compilation seule ne garantit pas chaque source de média ou format d’image. La qualité et la disponibilité des pochettes dépendent de la source audio. Aucun téléchargement, compte externe ou secret n’est ajouté par l’application.

## Licence et attribution

Licence MIT, voir `deskthing/LICENSE`. L’architecture, les conventions de manifeste, l’empaquetage et les SDK suivent les projets DeskThing de Riprod ; les exemples VinylPlayer et Image Viewer ont servi de référence. Les droits et notices de Riprod sont conservés. L’interface de cette application et son icône sont spécifiques à Album Cover ; aucune pochette tierce n’est distribuée.

Les notices des bibliothèques embarquées figurent dans `deskthing/THIRD_PARTY_NOTICES.txt` et dans le ZIP. Le dépôt indiqué dans le manifeste est le dépôt officiel visé par la contribution ; ce paquet local n’effectue aucune publication GitHub automatique.
