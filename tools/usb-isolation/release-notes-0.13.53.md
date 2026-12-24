# DeskThing Evo 0.13.53

Cette version corrige les bascules entre lecteurs et rétablit l'indicateur de volume Windows avec la molette du DeskThing.

## Correctifs

- Le démarrage ou la reprise d'un lecteur lui donne automatiquement la main sur le DeskThing, y compris lorsque plusieurs lecteurs sont ouverts.
- Une ancienne notification de YouTube en pause ne remplace plus MediaMonkey en cours de lecture.
- La reprise de la même vidéo YouTube conserve sa durée connue lorsque Firefox renvoie temporairement une progression vide, ce qui évite une récupération inutile de plusieurs secondes.
- Les déplacements manuels dans YouTube sont pris en compte pendant la lecture et après une pause, tout en écartant les réponses périmées.
- La progression complète de MediaMonkey reste utilisée lorsque sa session multimédia Windows annonce une durée nulle.
- Le chemin d'origine des commandes de volume Windows est restauré ; le sens du réglage de secours et la lecture des valeurs indisponibles sont corrigés.
- Un contrôle automatisé des régressions audio, des commandes du client et de l'affichage des pochettes précède désormais les builds du workflow de release.

## Versions

- DeskThing Evo pour Windows : **0.13.53**
- Audio local Evo intégré et fourni séparément : **0.13.44**
- Client DeskThing intégré : **0.13.30**

## Validation

- 146 tests ciblés réussis : 44 audio, 25 volume et sélection de source, 33 client et 44 Album Cover.
- Vérifications TypeScript et compilation de production réussies.
- Installateur vérifié et installé sur le PC de test ; Audio local Evo reste la source sélectionnée.
- Observation du DeskThing physique : bascules entre JRiver, YouTube, MediaMonkey et Windows Media Player, progression et déplacements dans YouTube et Windows Media Player. Aucun retour parasite vers le navigateur en pause pendant cette observation.
- Fonctionnement avec tous les lecteurs et retour de l'indicateur de volume Windows confirmés par l'utilisateur.

## SHA-256

- Installateur : `526a6905ce572fe4a9a68c9e816d262ea486503e9ed4d69289fb45480c846c63`
- Audio local Evo : `b2f83c81ad3b4128be5adfa8ee0baaeb0a832ab6669e168b165113fd345a76e7`
