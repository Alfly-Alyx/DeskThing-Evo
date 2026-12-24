# DeskThing Evo 0.13.59

[English](#english) · [Français](#français)

## English

Maintenance release focused on performance and reliable DeskThing reconnection.

- Fixes a music refresh loop that could consume a full CPU core when a player reported a track already at its end.
- Keeps zero-progress tracks updating normally and clears completed tracks before notifying listeners.
- Hardens ADB reconnect heartbeats and critical-command timeouts.
- Defers large client transfers until the USB connection has settled and protects them with a firmware maintenance lease.
- Preserves embedded firmware binaries byte-for-byte when building on Windows.

### Installation

Download and run **deskthing-evo-win-0.13.59-setup.exe** from the assets below.

---

## Français

Version de maintenance centrée sur les performances et la fiabilité de la reconnexion du DeskThing.

- Corrige une boucle d'actualisation musicale qui pouvait saturer un cœur CPU lorsqu'un lecteur signalait une piste déjà terminée.
- Conserve le suivi normal des pistes démarrant à zéro et efface une piste terminée avant d'en notifier la fin.
- Renforce les délais et battements de reconnexion ADB pour les commandes critiques.
- Diffère les transferts volumineux jusqu'à la stabilisation de la connexion USB et les protège par un mode maintenance côté firmware.
- Préserve à l'identique les binaires du firmware lors d'un build sous Windows.

### Installation

Télécharger et lancer **deskthing-evo-win-0.13.59-setup.exe** dans les fichiers ci-dessous.
