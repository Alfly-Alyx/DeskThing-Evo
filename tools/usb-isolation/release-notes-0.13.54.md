# DeskThing Evo 0.13.54

Seule la source audio choisie dans les réglages fonctionne désormais. Les autres sources restent installées et disponibles, mais ne collectent plus de données en arrière-plan.

## Changements

- Au démarrage, DeskThing active uniquement la source enregistrée.
- Lors d'un changement de source, la précédente termine son arrêt avant le démarrage de la suivante.
- Les commandes de démarrage des applications ne peuvent plus lancer une source non sélectionnée.
- Les choix « aucune source » et « désactivé » sont respectés. Une source indisponible n'est pas remplacée silencieusement.
- Les réglages distinguent la source active du choix en cours d'édition, appliqué lors de l'enregistrement.
- Le volume Windows reste indépendant : la molette ne réveille plus une source audio non sélectionnée. Le petit pont de volume existant est réutilisé sans lancer la collecte multimédia.
- Audio local Evo conserve les correctifs de volume, de bascule entre lecteurs et de progression de la version précédente.

## Versions

- DeskThing Evo pour Windows : **0.13.54**
- Audio local Evo : **0.13.44**
- Client DeskThing : **0.13.30**

## Validation

- 473 tests du serveur réussis.
- Tests de sélection exclusive, changements concurrents, arrêt confirmé, erreurs et reprise, installation et redémarrage.
- Tests des commandes de volume, de leur annulation lors d'un changement de source et du maintien du comportement Windows existant.
- Vérifications TypeScript et compilation de production réussies.
- Version installée sur le PC de test : Audio local Evo seul démarré, Better Local Audio arrêté, reconnexion du DeskThing et progression en lecture vérifiées.

## SHA-256

- Installateur : `fdbfd9272b74dcfa81ca5f5f19777f36963563d589fb685d9999abe0cf897274`
- Audio local Evo : `b2f83c81ad3b4128be5adfa8ee0baaeb0a832ab6669e168b165113fd345a76e7`
