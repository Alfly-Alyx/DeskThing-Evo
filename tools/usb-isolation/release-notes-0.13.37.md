# DeskThing Evo 0.13.37 — commandes communes et reconnexion de l’écran

- Toutes les pages utilisent désormais la même barre de lecture que VinylPlayer : lecture aléatoire, précédent, grand bouton lecture/pause, suivant, répétition et progression. Les préférences globales de taille, de style et de visibilité restent respectées.
- Une nouvelle connexion de l’écran reçoit à nouveau les réglages des applications, même si le lien ADB est resté actif. Une ancienne déconnexion ne peut plus écraser l’état d’une session reconnectée. Cela corrige les pages vides observées après reconnexion.
- Un échec du contrôle USB en lecture seule n’affiche plus une erreur de préparation ni une commande PowerShell brute. Le contrôle dispose de davantage de temps et réessaie à intervalles espacés ; un échec persistant est signalé sans fenêtre bloquante. Les véritables erreurs de configuration restent visibles et aucune autorisation Windows n’est déclenchée par un diagnostic défaillant.
- Client intégré 0.13.23, avec les fichiers de compatibilité pour le navigateur Chrome 69 du Car Thing.

Le protocole ADB et l’isolation USB de la version 0.13.36 sont conservés. AndroLink n’est pas modifié ; EVO ne démarre ni n’arrête le serveur ADB partagé des téléphones.

Validation du code : 305 tests du serveur et 7 tests de rendu des commandes réussis ; vérifications TypeScript du serveur et du client réussies.

Validation sur le PC et le Car Thing : installateur 0.13.37 installé, client 0.13.23 transféré automatiquement, contenu et commandes vérifiés sur VinylPlayer, Image Viewer et Ultimate Clock après rechargement de l’interface. Le même identifiant de démarrage du Car Thing et les mêmes processus ADB ont été conservés. Les cinq connexions téléphoniques surveillées pendant dix minutes sont restées ouvertes pendant l’installation et le transfert du client.

Les applications autonomes Screenshot et Album Cover sont des projets séparés ; elles ne font pas partie de cet installateur.
