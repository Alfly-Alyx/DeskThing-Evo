# Diagnostics reproductibles

Ces outils mesurent DeskThing Evo installé sur Windows et comparent deux versions. Le collecteur lit uniquement les processus et leurs compteurs : il ne lance aucun lecteur, ne change ni la lecture ni le volume, et ne commande pas le périphérique USB. Le comparateur lit uniquement les fichiers JSON enregistrés. Aucun suivi périodique n'est installé.

Les tests unitaires du serveur, du client, de l'audio et de ces outils sont exécutés par GitHub lors d'une modification de `main`, d'une demande d'intégration vers `main` ou d'un tag de release. Ils simulent les adaptateurs système et ne remplacent pas les essais ci-dessous sur un PC relié au DeskThing. Dans le dépôt Evo, la publication utilise le paquet vérifié localement ; les jobs de construction multiplateforme restent disponibles sur demande explicite.

## Mesurer une version

Exécuter depuis la racine du dépôt avec PowerShell et Node.js disponibles. Conserver les mêmes conditions avant/après : PC et DeskThing identiques, fenêtre PC cachée, DeskThing connecté, mêmes lecteurs ouverts et même source audio sélectionnée. Ne lancer qu'une campagne à la fois, sans build ni autre test concurrent.

Pour la phase **lecture**, préparer la lecture souhaitée puis exécuter :

```powershell
& .\tools\diagnostics\measure-deskthing-resources.ps1 -Label lecture-0-13-54
```

Pour la phase **repos**, mettre les lecteurs en pause puis exécuter :

```powershell
& .\tools\diagnostics\measure-deskthing-resources.ps1 -Label repos-0-13-54
```

Répéter ces deux commandes après installation de la version à comparer, en remplaçant par exemple `0-13-54` par `0-13-55`. Chaque commande mesure pendant **120 secondes**, avec un relevé toutes les **5 secondes** ; le temps de collecte est pris en compte dans l'intervalle réel. La méthode et les calculs sont identiques à ceux de la campagne de référence 0.13.54. L'option `-DurationSeconds` existe pour un diagnostic ponctuel, mais conserver 120 pour cette comparaison.

Les rapports sont écrits dans `tools/diagnostics/output/`, ignoré par Git. Pour un autre dossier, ajouter `-OutputDirectory C:\chemin\rapports` à chaque mesure. Un label existant réécrit son rapport : conserver des dossiers distincts pour des campagnes répétées. Le résultat final de chaque commande indique `completed: true` et le chemin du fichier.

## Comparer deux versions

Après la fin des quatre mesures :

```powershell
node .\tools\diagnostics\compare-deskthing-cpu.mjs --before 0.13.54 --after 0.13.55
```

Ajouter `--directory C:\chemin\rapports` si les JSON se trouvent ailleurs. Ce dossier contient les entrées et reçoit `deskthing-cpu-comparison-0.13.55.json` et `.md`. `--check` valide les entrées et affiche les résultats sans écrire. Une entrée absente, illisible ou de moins de 120 secondes provoque une sortie avec le code 2, sans attendre ni lancer de mesure.

Le CPU est normalisé sur tous les processeurs logiques, avec une moyenne pondérée par la durée des intervalles. Chaque delta est recoupé avec le temps CPU brut et l'identité PID/date de création. Le total inclut tous les processus observés et toutes les vies successives des ponts, même s'ils redémarrent. Le rapport distingue les groupes, les remplacements, les ponts détachés, les réutilisations de PID et la RAM privée résidente. Le sous-ensemble des seuls processus persistants ne sert jamais au calcul du gain.

Des processus très courts et le CPU consommé entre leur dernier relevé et leur arrêt peuvent échapper à l'observation. Le rapport conserve cette limite : un ratio sur deux minutes n'est pas une garantie causale ni une validation du fonctionnement des lecteurs. La RAM est fournie à titre complémentaire ; deux minutes ne suffisent pas à conclure à une fuite mémoire.

## Vérifier les fonctions média

Le [harnais de régression média](automated-media-regression.md) documente séparément les contrôles de progression et de bascule entre lecteurs. Son exécution avec commandes média est explicite et vérifie le mode muet. Ne pas le lancer simultanément avec les mesures de ressources.
