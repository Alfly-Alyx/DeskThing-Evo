# DeskThing Evo 0.13.36 — isolation USB/ADB sous Windows

Cette version conserve le protocole ADB, le client DeskThing et le programme ADB d’origine du Car Thing, dans la continuité du fonctionnement conçu par Riprod.

- EVO utilise son propre serveur ADB local sur 5038, réservé aux interfaces USB DeskThing préparées. Il ne démarre ni n’arrête le serveur partagé 5037 utilisé par les téléphones.
- La récupération demandée dans EVO redémarre uniquement les DeskThings identifiés, puis son serveur privé. Une commande ADB destinée à un téléphone, une identité ambiguë ou un changement de serveur inattendu sont refusés.
- Les tunnels de connexion sont rétablis automatiquement après un changement de serveur ou de transport, sans la commande incompatible `adb reverse --list`.
- La première préparation USB, soumise à confirmation, configure les deux systèmes internes du Car Thing, conserve leurs sauvegardes et vérifie les fichiers avant activation. Le numéro du périphérique est détecté ; aucun port USB, dock ou numéro de série particulier n’est imposé.
- Le profil USB fournit à Windows les informations WinUSB de l’interface dédiée. Les appareils déjà préparés peuvent être reconnus sans ancien fichier de configuration EVO sur le PC.
- AndroLink n’est pas modifié. Les reconnexions ADB ne relancent pas la préparation ni le redémarrage du DeskThing.

Validation : 288 tests EVO, 75 contrôles simulés du helper Windows, 26 scénarios de transaction sur les deux systèmes, 10 tests du moteur d’installation et 7 scénarios de démarrage réussis. Sur le matériel testé, la préparation, le redémarrage ciblé du DeskThing et la mise à jour d’EVO ont conservé les trois connexions téléphoniques surveillées. Le nouveau lancement d’EVO a reconnu le profil actif sans réinstallation ni redémarrage supplémentaire.

Le dernier essai après coupure physique d’alimentation et rebranchement sur le dock a également réussi : profil conservé sur les deux systèmes, interface EVO seule active et connexion à EVO rétablie automatiquement. Les quatre connexions téléphoniques surveillées pendant ce rebranchement sont restées ouvertes. Le branchement direct au PC avait également été vérifié.

La préparation est limitée au firmware Car Thing ADB-only explicitement vérifié ; un firmware inconnu est signalé et n’est pas modifié. Une réinstallation complète de Windows n’a pas été effectuée pendant cette validation. Les essais sur un exemplaire ne garantissent pas tous les firmwares personnalisés ni les futurs moteurs USB.
