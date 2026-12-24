# DeskThing Evo

**Unofficial version, based on [DeskThing by Riprod](https://github.com/ItsRiprod/DeskThing).** DeskThing Evo is not made, endorsed or supported by Riprod. Please do not report its problems to Riprod's project.

*Version française plus bas.*

DeskThing Evo turns a Spotify Car Thing, plugged into a Windows 10 PC by USB, into a screen and remote for the music or video playing on that PC. It keeps DeskThing's look and apps, and focuses on local players and on a reliable connection.

![DeskThing Evo on the Car Thing](deskthing-evo-current.png)

## What it does

- **Shows what is playing on the PC and controls it**: title, artist, album, cover, progress bar, play and pause, next and previous, fast-forward and rewind (15 s), seeking, volume.
- **Follows the player in use** and switches by itself when another one starts playing.
- **Players supported**:
  - Windows Media Player, MediaMonkey and JRiver Media Center;
  - YouTube and Dailymotion in a web browser, through Windows media sessions;
  - VLC (through its local web interface) and MPC-HC / MPC-BE (through their local web page), the Audio app turns that interface on by itself, for this PC only.
- **Covers** for local files, including embedded images, and for VLC and MPC tracks.
- The Windows volume indicator stays visible when the volume is changed from the Car Thing.

## Differences from Riprod's DeskThing

- **Its own ADB server**, on port 5038, separate from the standard one on 5037, so other Android tools on the PC (phones, emulators) do not interfere. The Car Thing is told apart from phones and reconnects by itself after a replug, a sleep or an ADB restart.
- **This PC only, by default**: the local server answers only this PC and the Car Thing through USB. Phones and tablets on the network are served only if *Allow phones and tablets on the same network* is turned on.
- **No statistics** are sent unless you turn them on.
- **One audio source at a time**: the selected source is the only one active, and the bundled *Audio local Evo* app is protected against accidental replacement.
- Shared, configurable playback controls and navigation to every app.

## Install

1. Download the installer from the [latest release](https://github.com/Alfly-Alyx/DeskThing-Evo/releases/latest) and run it (Windows 10, 64-bit).
2. Plug in the Car Thing by USB and follow the setup in the desktop app. The DeskThing client and the Audio app are included.

DeskThing Evo installs alongside Riprod's DeskThing under its own name and data folder.

### Companion apps

Their sources are in this repository:

- [Album Cover](DeskThingApps/albumcover): the cover fills the screen, with text that adapts to the image. Covers not shown for six hours are removed from its cache.
- [Screenshot](DeskThingApps/screenshot): saves a PNG of the Car Thing screen on the PC.

## Known limits

- YouTube progress can be inaccurate when Windows does not report the video's position or duration.
- Only Windows 10 is tested.

## Build from source

Each part has its own folder: `DeskThingServer` (desktop app, Electron), `DeskThingClient` (Car Thing client), `DeskThingApps` (apps). In `DeskThingServer`: `npm install`, then `npx electron-vite build` and `npx electron-builder --win`. Tests: `npx vitest run`.

## License and credits

DeskThing Evo is released under the [MIT License](LICENSE), like DeskThing.

DeskThing was created by **[Riprod](https://github.com/ItsRiprod)** and its contributors. Copyright (c) 2024 Riprod. The original README is kept in [README.riprod.md](README.riprod.md). Third-party components keep their own licenses.

---

# DeskThing Evo (français)

**Version non officielle, basée sur [DeskThing de Riprod](https://github.com/ItsRiprod/DeskThing).** DeskThing Evo n'est ni fait, ni approuvé, ni pris en charge par Riprod. Merci de ne pas signaler ses problèmes au projet de Riprod.

DeskThing Evo fait d'un Spotify Car Thing, branché en USB à un PC Windows 10, un écran et une télécommande pour la musique ou la vidéo en cours sur ce PC. Il garde l'apparence et les applis de DeskThing, et se concentre sur les lecteurs locaux et sur une connexion fiable.

## Ce qu'il fait

- **Affiche ce que joue le PC et le pilote** : titre, artiste, album, pochette, barre de progression, lecture et pause, suivant et précédent, avance et retour rapides (15 s), déplacement dans le morceau, volume.
- **Suit le lecteur utilisé** et bascule seul quand un autre se met à jouer.
- **Lecteurs pris en charge** :
  - Windows Media Player, MediaMonkey et JRiver Media Center ;
  - YouTube et Dailymotion dans un navigateur, par les sessions multimédias de Windows ;
  - VLC (par son interface web locale) et MPC-HC / MPC-BE (par leur page web locale), l'appli Audio active elle-même cette interface, pour ce PC seulement.
- **Pochettes** des fichiers locaux, images intégrées comprises, et des morceaux de VLC et MPC.
- L'indicateur de volume de Windows reste visible quand on règle le volume depuis le Car Thing.

## Différences avec le DeskThing de Riprod

- **Son propre serveur ADB**, sur le port 5038, séparé du serveur standard sur le 5037 : les autres outils Android du PC (téléphones, émulateurs) ne le gênent pas. Le Car Thing est distingué des téléphones et se reconnecte seul après un rebranchement, une mise en veille ou un redémarrage d'ADB.
- **Ce PC seulement, par défaut** : le serveur local ne répond qu'à ce PC et au Car Thing par USB. Les téléphones et tablettes du réseau ne sont servis que si le réglage *Allow phones and tablets on the same network* est activé.
- **Aucune statistique** n'est envoyée sans votre accord.
- **Une seule source audio à la fois** : seule la source choisie est active, et l'appli intégrée *Audio local Evo* est protégée contre les remplacements involontaires.
- Commandes de lecture communes et réglables, et accès à toutes les applis.

## Installation

1. Télécharger l'installateur dans la [dernière version](https://github.com/Alfly-Alyx/DeskThing-Evo/releases/latest) et le lancer (Windows 10, 64 bits).
2. Brancher le Car Thing en USB et suivre la configuration dans le logiciel PC. Le client DeskThing et l'appli Audio sont inclus.

DeskThing Evo s'installe à côté du DeskThing de Riprod, sous son propre nom et avec son propre dossier de données.

### Applis complémentaires

Leurs sources sont dans ce dépôt :

- [Album Cover](DeskThingApps/albumcover) : la pochette remplit l'écran, avec un texte qui s'adapte à l'image. Les pochettes non affichées depuis six heures sont retirées de son cache.
- [Screenshot](DeskThingApps/screenshot) : enregistre une capture PNG de l'écran du Car Thing sur le PC.

## Limites connues

- Avec YouTube, la progression peut être imprécise quand Windows ne transmet pas la position ou la durée de la vidéo.
- Seul Windows 10 est testé.

## Licence et crédits

DeskThing Evo est distribué sous [licence MIT](LICENSE), comme DeskThing.

DeskThing a été créé par **[Riprod](https://github.com/ItsRiprod)** et ses contributeurs. Copyright (c) 2024 Riprod. Le README d'origine est conservé dans [README.riprod.md](README.riprod.md). Les composants tiers gardent leurs propres licences.
