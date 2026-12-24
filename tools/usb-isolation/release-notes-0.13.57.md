# DeskThing Evo 0.13.57

Les pochettes de MediaMonkey et du Lecteur Windows Media sont récupérées depuis le fichier en cours et affichées sur le DeskThing. Cette version réduit aussi la consommation CPU des ponts Windows, en conservant les fréquences de suivi des lecteurs.

## Changements

- Récupération des pochettes locales, avec priorité aux métadonnées natives correspondantes, protection contre les réponses d'une ancienne piste et nouvelle tentative après une erreur temporaire.
- Réutilisation des couleurs d'une pochette locale dont le contenu est inchangé, au lieu de la réanalyser à chaque progression.
- Contrôle du propriétaire de la liaison USB par un petit processus persistant. L'identité du propriétaire est vérifiée à neuf à chaque demande.
- Réduction des appels Windows redondants et des coûts d'accès à JRiver, sans mise en cache de son état de lecture. Nettoyage des objets Windows Media Player et correction de la taille mémoire d'un résultat COM sur Windows 64 bits.
- Correction d'une protection qui pouvait conserver l'ancien état « pause » de YouTube malgré une reprise confirmée par Windows.
- Suppression d'une seconde relance automatique tardive de YouTube. La récupération historique d'une timeline manquante est annulée si une nouvelle commande, un changement de piste ou de lecteur, ou un arrêt intervient.
- Sauvegardes des états des applications ordonnées pour éviter qu'une écriture concurrente efface l'état « démarré » d'Audio local Evo.
- Audio local Evo reste la seule source audio active. Le mécanisme existant de volume et d'indicateur Windows est conservé.
- Outils reproductibles de mesure CPU et de tests média en muet, ajoutés avec leurs tests au dépôt et aux contrôles GitHub. Les régressions sont vérifiées sur les modifications de main, les demandes d'intégration et avant les paquets de release.
- Dépendances de construction du client réalignées avec leur verrouillage : les contrôles GitHub précédents échouaient avant les tests sur un conflit de versions Vite. L'installation propre et les 33 tests du client ont été vérifiés ; le client embarqué reste inchangé.

## CPU observé sur le PC de test

Comparaison avec la version 0.13.54, sur le même PC à huit processeurs logiques, fenêtre PC cachée, DeskThing connecté, quatre lecteurs ouverts et une seule source audio active. Deux phases de 120 secondes par version, en lecture MediaMonkey puis en pause. Tous les processus et toutes les vies de ponts observés sont comptés.

| Phase | Avant | Après | Réduction | Division |
| --- | ---: | ---: | ---: | ---: |
| Lecture | 9,13 % | 3,09 % | 66,16 % | 2,96 |
| Pause | 7,68 % | 2,78 % | 63,85 % | 2,77 |

L'objectif exact de division par trois n'est donc pas atteint dans les deux relevés. Aucun redémarrage du pont média n'a été observé avec cette version pendant les mesures. Ces valeurs décrivent cette campagne courte ; les processus très brefs, le temps de collecte et les changements naturels de morceau limitent la précision d'une comparaison causale.

## Validation

- 773 tests automatisés réussis : 514 côté serveur, 215 pour l'audio, le client et les diagnostics, et 44 pour l'application de pochettes. Vérifications TypeScript et compilation de production réussies.
- Tests de lecture, pause, déplacements, réponses retardées, arrêt, changements de source, commandes de volume, inspection USB, couleurs et calculs CPU automatisés.
- Paquet installé contrôlé contre les fichiers construits : 69 fichiers JavaScript du serveur identiques et archive Audio local Evo vérifiée.
- Sur le DeskThing physique : les deux pochettes MediaMonkey et Windows Media Player, leurs titres, leur progression et leurs commandes ont été vérifiés. Captures conservées localement.
- Campagne complète en muet : **24 cas réussis, 2 échecs de confirmation YouTube, 2 cas non exécutables avec le média ou l'interface disponibles**. Les 12 paires ordonnées de lecteurs, avec aller et retour, réussissent : 24 bascules observées entre 198 et 762 ms.
- Audio local Evo seul démarré, Better Local Audio arrêté, identité du serveur USB privé conservée pendant l'installation.

## Limites conservées dans le bilan

Les deux échecs concernent des déplacements YouTube : l'API Windows renvoie parfois une position et une durée nulles pour la session Firefox, en pause et momentanément après un déplacement en lecture. Ces observations ne permettent pas d'attribuer la cause à Firefox ou à Windows. Le test ne reçoit alors pas la confirmation Windows dans les quatre secondes prévues. La commande native DeskThing a affiché la cible immédiatement, mais cela ne constitue pas à lui seul une confirmation indépendante de la position réelle dans le navigateur. Ces échecs restent signalés ; aucun délai n'a été élargi pour les transformer en réussites.

Les replays ciblés confirment la progression après recalage initial. Un déplacement externe en lecture a été confirmé par Windows et le DeskThing lors d'un replay, puis n'a pas reçu de confirmation Windows lors du suivant : ce cas reste intermittent et non déclaré résolu. Les rapports bruts, y compris les échecs, sont conservés localement. Le harnais distingue les déplacements en pause et en lecture, ainsi que les commandes qui n'ont pas pu être exercées.

Le média JRiver présent ne fournissait pas de miniature au harnais et son interface historique n'expose pas de déplacement. Ces deux cas restent non validés. Les essais utilisent les médias déjà ouverts et ne couvrent pas une navigation entre plusieurs vidéos ni un débranchement physique. La molette et l'indicateur Windows n'ont pas fait l'objet d'une nouvelle observation visuelle pendant cette campagne ; leur implémentation reste identique.

## Versions et SHA-256

- DeskThing Evo Windows : **0.13.57**.
- Audio local Evo : **0.13.47**.
- Client DeskThing : **0.13.30**.
- Installateur : `4558a308f57f2c9c24298730d2f6656210f5702cdaee65abbef75ecf9d038606`.
- Archive Audio local Evo : `667e05f9cf86376667ef3ecc8e37407abc0bcd63b45e7ae16b12d5723f387013`.

Les commandes et la portée des outils sont décrites dans `tools/diagnostics/README.md` et `tools/diagnostics/automated-media-regression.md`.
