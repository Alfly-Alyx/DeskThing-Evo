# DeskThing Evo 0.13.39 — navigation et tiroir d’applications

Cette version embarque le client 0.13.25 et corrige la page mémorisée après la suppression d’une application.

- Après réception de la liste réelle des applications, une page supprimée ou désactivée est remplacée par la première application visible disponible, dans l’ordre choisi, ou par le tableau de bord si la liste est vide.
- La liste vide avant connexion n’entraîne pas de changement prématuré de page. Les pages intégrées et les réglages restent accessibles.
- Les quatre boutons supérieurs restent quatre raccourcis, sans limiter le nombre d’applications installées.
- Le bouton sous la molette ouvre le tiroir complet depuis son état caché ou réduit. Toutes les pages d’applications disponibles restent sélectionnables au toucher, avec défilement si nécessaire.
- Une application peut déclarer une action de sélection. Screenshot 0.1.1 l’utilise pour déclencher la capture depuis son raccourci ou sa tuile tout en conservant l’écran affiché.
- Les moteurs audio et utilitaires sans page utilisable restent installés et actifs en arrière-plan ; ils ne deviennent pas des pages vides dans le tiroir.

Aucune modification de l’isolation USB, du firmware, des serveurs ADB ou d’AndroLink n’est incluse. Album Cover et Screenshot restent des applications séparées, importables par le mécanisme habituel de DeskThing ; elles ne sont pas installées automatiquement chez les autres utilisateurs.

SHA-256 de l’installeur Windows : `8fcfdec866d715770158c1d2c13b32c0a986e8af9263b5ca1899804a846f19cb`
