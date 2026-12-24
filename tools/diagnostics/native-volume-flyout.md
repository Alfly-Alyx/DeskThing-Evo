# Indicateur de volume Windows compact

Le pont `DeskThingApps/audio/server/windowsVolumeBridge.ps1` conserve les commandes natives de volume et leur repli Core Audio. Sur le modèle de panneau reconnu de Windows 10 (builds 19041 à 19045), il limite la zone de dessin du panneau à la colonne de volume de 65 × 140 unités logiques. Les métadonnées SMTC, les lecteurs et les sources audio ne sont pas modifiés. Il ne crée pas d'indicateur de remplacement.

Cette personnalisation utilise l'API publique [SetWindowRgn](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowrgn), mais la géométrie du panneau Windows reste un détail d'interface, pas un contrat Microsoft. Le principe existe aussi dans [ReMOSD](https://github.com/qt-kaneko/ReMOSD). Aucun exécutable tiers n'est installé et aucune commande Mute supplémentaire n'est utilisée.

Le code vérifie le build Windows, le propriétaire de la fenêtre, sa classe `NativeHWNDHost`, son enfant `DirectUIHWND`, sa géométrie et son DPI. Il refuse les cibles ambiguës et les régions appartenant à un autre outil. Une incompatibilité conserve le panneau Windows complet et n'empêche jamais le réglage du volume.

## Application et durée

Le masquage est appliqué avant et après les commandes de volume existantes. Il n'ajoute aucun processus résident, thread de surveillance ni temporisateur. Windows reste propriétaire de sa fenêtre et de sa région. La découpe persiste sur cette fenêtre, y compris pour les apparitions déclenchées par le clavier. Si Windows recrée le panneau, le prochain réglage par le DeskThing le configure à nouveau.

## Retour à l'affichage complet

Le protocole du pont accepte deux commandes supplémentaires, qui ne modifient ni le volume ni le mode muet :

```json
{"requestId":1,"command":"flyout_full"}
{"requestId":2,"command":"flyout_compact"}
```

`flyout_full` retire uniquement une région identifiée comme appartenant à Evo et désactive le masquage automatique dans cette instance du pont. Un nouveau pont démarre en mode compact. Pour une restauration de diagnostic depuis un second processus, arrêter d'abord DeskThing, puis envoyer `flyout_full` au script installé : cela évite qu'un autre pont actif réapplique le mode compact. Une suppression permanente demande de retirer cette personnalisation du pont.

Les marqueurs de propriété sont conservés sur la fenêtre : une nouvelle instance peut restaurer une découpe antérieure. Le marquage précède le changement visible ; un échec de promotion du marqueur laisse une preuve permettant le retour arrière. Le code ne libère pas une région GDI après transfert réussi de sa propriété à Windows.

## Vérifications

- Les tests compilent les déclarations de production dans Windows PowerShell 5.1, simulent les fenêtres et les échecs de marquage, et vérifient le protocole sans appeler le volume.
- Une fenêtre invisible appartenant au test reproduit la virtualisation DPI : la région est toujours lue en coordonnées physiques, comme lors de son application.
- L'empreinte de la classe historique de volume est comparée à celle du correctif déjà validé par l'utilisateur.
- Sur le PC Windows 10 22H2, à 125 %, les commandes compact/complet/compact ont été vérifiées : région 81 × 175 pixels, puis absence de région, sans modification du niveau ni du mode muet.
- L'utilisateur a confirmé l'affichage du seul volume, puis sa disparition complète sans réapparition du volet droit, pendant un essai sans commande de retour arrière concurrente.

Les autres échelles et la recréation du panneau sont couvertes par les simulations ; aucun changement de résolution ou redémarrage d'Explorer n'est imposé au PC pendant cette validation.
