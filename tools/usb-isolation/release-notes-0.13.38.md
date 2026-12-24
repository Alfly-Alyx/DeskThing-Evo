# DeskThing Evo 0.13.38 — vérification USB sans fausse alerte de préparation

Cette version corrige l’avertissement de préparation affiché à tort lorsqu’un DeskThing n’était momentanément plus disponible pendant sa vérification initiale.

- Les échecs de vérification en lecture seule sont distingués des véritables échecs d’une préparation autorisée. Une indisponibilité temporaire n’affiche plus la fenêtre « La préparation USB du DeskThing n’a pas été confirmée ».
- Les contrôles initiaux sont repris en arrière-plan à intervalles espacés, indépendamment pour chaque DeskThing, sans installation ni redémarrage implicites. Une erreur de diagnostic ne vaut jamais confirmation de l’identité ou de l’intégrité d’un appareil.
- Les fichiers de préparation invalides et les erreurs après une préparation explicitement acceptée restent signalés avec un message adapté. Une opération incertaine n’est pas automatiquement relancée.
- La vérification Windows du serveur ADB privé utilise une requête filtrée sur le seul port 5038. Son délai passe à 30 secondes, avec une seule reprise sur expiration confirmée ou disparition du processus. Une lecture impossible n’est jamais interprétée comme l’absence du serveur, et aucun serveur partagé n’est utilisé en remplacement.
- Les journaux conservent des diagnostics utiles (type d’échec, code et durée) sans afficher une commande PowerShell brute.

Le client 0.13.23 et la barre de commandes commune de la version précédente sont conservés. Aucun changement du firmware USB, d’AndroLink ou des applications Screenshot et Album Cover n’est inclus.

Le correctif s’applique aux installations utilisant cette version d’EVO ; les anciennes versions doivent être mises à jour pour en bénéficier.

## Validation

- 367 tests automatisés réussis, dont les cas de vérification indisponible, de reprise limitée et de refus d’un propriétaire ADB invalide.
- Vérifications TypeScript serveur/interface et compilation de production réussies.
- Installation Windows et reconnexion WebSocket vérifiées sur le DeskThing de test : identifiant de démarrage inchangé, processus ADB privé et partagé conservés, liaisons des deux téléphones présents restées ouvertes pendant la mise à jour.
- Aucune modification du protocole ADB, du pilote ou des fichiers de préparation du firmware.

Une réinstallation complète de Windows et un second DeskThing physique n’ont pas été testés pour cette version.
