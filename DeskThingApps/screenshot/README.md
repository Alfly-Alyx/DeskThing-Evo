# Screenshot 0.1.1

Screenshot enregistre sur le PC une image PNG de l’écran actuellement visible
sur un Spotify Car Thing utilisé avec DeskThing. L’application fonctionne avec
DeskThing Evo et avec le logiciel DeskThing standard récent.

Elle conserve le protocole ADB de DeskThing. Elle utilise uniquement un serveur
ADB local **déjà actif**, sélectionne un client déclaré par DeskThing, vérifie
l’identité `spotify-car-thing / Car_Thing`, puis ouvre un flux ciblé vers le
débogueur Chromium du même appareil. Elle ne lance et n’arrête aucun serveur
ADB, ne crée aucun tunnel global, n’exécute aucune commande ADB générale et ne
redémarre aucun appareil. Les téléphones présents sur le serveur partagé ne
reçoivent aucune commande. Les identifiants ADB propres aux téléphones sans fil
(par exemple `adresse:port`) sont écartés avant toute sélection de l’appareil.

## Installation

1. Dans DeskThing, ouvrir la gestion des applications.
2. Choisir l’ajout d’une application locale et importer
   `dist/screenshot-v0.1.1.zip`.
3. Démarrer Screenshot si nécessaire.
4. Ouvrir l’application sur le client, puis toucher **Capturer l’écran**.
5. Pendant le compte à rebours, revenir à la page à photographier.

Screenshot déclare désormais l’action `capture` comme action de sélection. Avec
un client qui prend en charge cette extension, notamment DeskThing Evo 0.13.39
avec son client 0.13.25, son raccourci physique ou sa tuile déclenche la capture,
ferme le tiroir et conserve la page visible. Le bouton Screenshot n’apparaît donc
plus dans l’image. Sur un client DeskThing standard plus ancien, l’application
reste installable et l’action **Capturer l’écran DeskThing** peut être associée
manuellement à n’importe quel bouton depuis les réglages habituels.

## Options dans le logiciel DeskThing

- **Dossier des captures sur le PC** : chemin absolu. Par défaut :
  `Pictures/DeskThingCaptures` dans le profil de l’utilisateur. Le dossier est
  créé si nécessaire. Chaque nom contient la date, le numéro de l’appareil et
  un identifiant unique ; aucun fichier existant n’est remplacé.
- **Délai avant capture** : de 0 à 30 secondes, 3 secondes par défaut.
- **DeskThing à capturer** : numéro ADB facultatif quand plusieurs DeskThing
  sont connectés. Une valeur inconnue ou ambiguë est refusée.
- **Connexion existante** : automatique (Evo 5038 puis standard 5037), Evo
  uniquement ou standard uniquement.
- **Port ADB personnalisé** : facultatif, pour un serveur local déjà actif.

Le chemin est saisi comme texte car l’API publique DeskThing 0.11 ne fournit
pas de sélecteur de dossier aux applications. Une erreur de chemin reste
visible dans l’état de l’application et n’entraîne aucune capture ailleurs.

## Compatibilité et limites

Compatibilité déclarée : serveur DeskThing >= 0.11.17 et client >= 0.11.2.
Le client doit être le client Chromium du Car Thing avec son point de débogage
local habituel sur le port interne 2222. Cette application ne capture pas un
téléphone Android ni le bureau Windows. Si plusieurs DeskThing correspondent,
elle exige le numéro exact dans ses options.

La capture vise la surface visible 800 × 480 du client, y compris les contrôles
du client placés au-dessus des applications. Elle ne change ni la page, ni le
défilement, ni la taille de l’écran.

## Développement et compilation

Utiliser Node.js 20 ou plus récent :

```sh
npm install
npm test
npm run typecheck
npm run build
```

La compilation utilise le CLI DeskThing 0.11.15 et produit
`dist/screenshot-v0.1.1.zip`. Les dépendances sont épinglées dans
`package.json`. L’application n’a besoin d’aucun exécutable ADB embarqué.

## Licence et attribution

Licence MIT, voir `deskthing/LICENSE`. L’application utilise les SDK publics
DeskThing de Riprod et conserve leurs attributions. Les bibliothèques incluses
et leurs licences sont indiquées dans `deskthing/THIRD_PARTY_NOTICES.txt`.
