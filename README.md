<div align="center">

# WingSpeak

**L'intercom de toute l'équipe, directement dans la console son.**

Des groupes de discussion, sans boîtier ni serveur audio :
WingSpeak règle pour vous les envois de votre Behringer WING, X32 / M32 ou XR / MR (X Air).

[**Télécharger pour Windows**](https://github.com/ElementV2/wingspeak/releases/latest) · [Prise en main](#prise-en-main) · [Compatibilité](#compatibilité)

<br>

<img src="docs/images/regie.png" alt="La régie de WingSpeak : les voies de la console à gauche, les groupes Plateau, Caméras et Technique à droite" width="100%">

</div>

<br>

## Le principe

Chaque membre de l'équipe a **un micro** (une entrée de la console) et **une écoute** (un bus ou une matrice qui part dans son casque). Rangez les gens dans des groupes : ceux d'un même groupe s'entendent, les autres non. Déplacez quelqu'un, et la console suit à l'instant.

Plateau, caméras, lumière, régie : chacun parle à qui il doit, sans un seul réglage à faire sur la table.

## Ce qui rend WingSpeak agréable

### Tout se fait à la souris

Glissez une personne d'un groupe à l'autre, glissez une voie de la console sur quelqu'un pour lui donner ce micro ou cette écoute. **Créer depuis les noms** prépare toute l'équipe d'un clic, en associant chaque voie à l'écoute qui porte son nom (« Réal » ↔ « Ear Réal »). La recherche ignore les accents : « real » trouve « Réal ».

Au clavier aussi : **Espace** saisit une personne, les flèches la déplacent, **Espace** la dépose (Échap annule). Sur téléphone, un appui long la saisit.

### Chacun se reconnaît en arrivant

<img src="docs/images/accueil.png" alt="L'écran d'accueil : la liste des personnes préparées par la régie, avec leur micro et leur écoute" width="100%">

La régie prépare l'équipe ; chacun ouvre l'adresse sur son téléphone ou son ordinateur et **choisit son nom dans la liste**. Son micro et son écoute sont déjà réglés. Quelqu'un d'imprévu ? « Je ne suis pas dans la liste » lui laisse choisir une voie libre. Et dans ses réglages, la liste **Je suis** permet de changer de personne à tout moment.

### Chacun règle son propre casque

<img src="docs/images/participant.png" alt="La vue d'un participant : sa barre en haut, son groupe entouré, et le clic droit sur une personne pour régler son volume" width="100%">

- **Clic droit sur quelqu'un** (un appui sur téléphone) : son volume dans *mon* casque uniquement, ou « Ne plus entendre… ». Réglable même pour quelqu'un d'un autre groupe : le niveau est déjà en place quand on se retrouve.
- **Micro** et **casque** coupés d'un bouton ; couper son casque coupe aussi son micro.
- **M'entendre** : sa propre voix dans son casque, au niveau voulu.
- **Parle à tous** : le talkback de la régie s'entend dans tous les groupes.

### La console reste propre

- WingSpeak ne touche **qu'aux envois des micros vers les écoutes attribuées**, au volume et au mute de ces écoutes. Les voies, la face et la façade ne bougent jamais.
- **Garder la console alignée** remet aussitôt un envoi géré que quelqu'un a modifié sur la table, ou qu'une scène a rappelé.
- **Passer les envois en pré-fader**, pour que les faders de la face n'agissent pas sur les intercoms. Sur X32, où le réglage pré/post se fait par paire de bus, WingSpeak prévient avant de toucher un bus voisin.
- Le **journal** montre chaque envoi écrit et chaque changement venu de la table, en direct. Un envoi que la console refuse y est signalé après trois essais, sans être renvoyé en boucle.

### Fait pour le direct

- **Rien ne part par erreur.** Supprimer une personne ou un groupe occupé, charger une configuration ou retirer le code régie demande toujours une confirmation.
- **La console décroche ?** Un bandeau le dit, et les changements faits entre-temps sont appliqués à son retour. Le serveur aussi : les navigateurs se reconnectent seuls, et une action faite pendant la coupure est signalée au lieu d'être perdue.
- **Code régie protégé.** Après 5 codes faux, l'appareil doit patienter, de plus en plus longtemps : impossible de le deviner en essayant tous les codes. Une page d'un autre site ne peut pas piloter WingSpeak.
- **Données à l'abri.** La configuration est écrite sur le disque à chaque changement, avec une copie de la précédente ; une coupure de courant ne la perd pas.
- **Un seul WingSpeak à la fois** : un second double-clic ramène simplement la fenêtre ouverte. Si le serveur s'arrête, la fenêtre le signale avec l'emplacement du journal.

### Un Stream Deck pour la régie

<img src="docs/images/companion.png" alt="Options › Accès : le code régie et la section Stream Deck (Companion), avec le module à télécharger, l'adresse IP et le port à copier" width="400" align="right">

Le module **WingSpeak pour Bitfocus Companion** se télécharge depuis **Options › Accès** ; l'adresse et le port à donner à Companion sont juste en dessous, prêts à copier.

- **Actions** : couper ou rétablir le micro de quelqu'un, sa sourdine (casque et micro), « Parle à tous », le mettre dans un groupe.
- **Presets** : des boutons déjà dessinés (une icône dans un anneau de la couleur de l'état, le nom dessous), une section par personne et un bouton par groupe ; plus « Tous les micros » et « Toutes les sourdines ». Demande Companion 5 ou plus récent.
- **Retour** : les boutons changent de couleur selon l'état réel (micro coupé, sourdine, groupe actuel) et suivent les renommages. Une personne supprimée passe en gris ; recréée sous le même nom, ses boutons la retrouvent.

<img src="docs/images/boutons.png" alt="Une page de Stream Deck dans Companion : pour chaque personne, les boutons micro, casque, parle à tous et un bouton par groupe, colorés selon l'état" width="100%">

Companion parle à WingSpeak, pas à la console : il ne prend pas l'abonnement OSC de la WING.

<br clear="right">

### Une petite fenêtre sur le PC régie

<img src="docs/images/lanceur.png" alt="La fenêtre de WingSpeak sur le PC régie : état de la console, personnes et groupes, réseau et adresse à partager, vérifications Windows (pare-feu, carte réseau, veille)" width="400" align="right">

WingSpeak est une application Windows autonome : un double-clic et le serveur tourne. Sa fenêtre résume l'essentiel (console, personnes, connectés), donne **l'adresse à partager** et le choix de la carte réseau, et rassemble les réglages, les configurations enregistrées, le code régie, les mises à jour et le journal.

Elle se range dans la zone de notification, peut démarrer avec Windows, et se met à jour toute seule depuis GitHub.

<br clear="right">

## Compatibilité

| | Behringer WING · WING Compact · WING Rack | Behringer X32 · Midas M32 (toutes versions) | Behringer XR12 · XR16 · XR18 · X18 · Midas MR12 · MR18 |
|---|---|---|---|
| Connexion | OSC, UDP 2223 | OSC, UDP 10023 | OSC, UDP 10024 |
| Micros | 40 voies + 8 aux | 32 voies + 8 aux | 12 ou 16 voies + aux/USB |
| Écoutes | 16 bus + 8 matrices | 16 bus | 2, 4 ou 6 bus selon le modèle |
| Stéréo | lue sur la console | bus liés = une écoute stéréo, voies liées = un micro stéréo | comme la X32 |

Les XR / MR n’ont pas d’interrupteur par envoi : un envoi coupé y est mis à −∞, et WingSpeak lui rend son niveau quand il se rouvre.

- Connexion **directe par l'adresse IP** de la console, ou **Rechercher** pour la trouver sur le réseau. Aucun logiciel tiers à installer.
- Pas de console sous la main ? Le **simulateur** (WING, X32 ou XR18) permet de tout préparer à l'avance.
- **WING : liaison TCP native** (port 2222). WingSpeak écrit, lit et reçoit chaque changement de la table en temps réel par le protocole natif de la WING, sans toucher à l'OSC : l'unique abonnement OSC reste à Companion. Si le TCP ne passe pas (16 clients déjà connectés, WING Edit compris), WingSpeak bascule en OSC (port 2223) sans coupure et revient au TCP dès que possible. En OSC, il relit la console toutes les 3 s, ou prend l'abonnement si **Retour instantané en OSC** est coché.
- **Windows prêt pour le spectacle** : au lancement, la fenêtre WingSpeak vérifie le pare-feu (le port des participants ouvert, aucune règle qui bloque WingSpeak) et la carte réseau de la console (pas de mise en veille par Windows, pas d'économie d'énergie Ethernet). **Corriger…** règle tout d'un coup, avec une seule autorisation administrateur. Tant qu'une console est en ligne, le PC ne se met pas en veille.

## Installation

1. Téléchargez `WingSpeak-Setup-x.y.z.exe` depuis la [dernière version](https://github.com/ElementV2/wingspeak/releases/latest) et lancez-le sur le PC régie. Aucun droit administrateur n'est demandé.
2. Au premier démarrage, Windows demande d'autoriser WingSpeak sur le réseau : acceptez au moins les **réseaux privés**, sinon ni les téléphones ni la console ne pourront le joindre.

> Les exécutables ne sont pas signés. Si Windows affiche « Windows a protégé votre ordinateur », choisissez **Informations complémentaires**, puis **Exécuter quand même**.

## Prise en main

1. **Console** : choisissez WING, X32 / M32 ou XR / MR, puis **Rechercher** ou tapez son adresse IP.
2. **Créer depuis les noms** prépare l'équipe. Sinon, **Nouvelle personne**, ou glissez une voie de la colonne Console dans un groupe.
3. **Nouveau groupe**, puis glissez les personnes d'un groupe à l'autre. Hors groupe, on n'entend personne.
4. Partagez **l'adresse** affichée dans la fenêtre de WingSpeak : chacun l'ouvre et choisit son nom.

**Régie et participants.** Chacun gère tout seul ce qui le concerne : son micro, son casque, le volume de chacun, ses groupes. Le **code régie** donne en plus la main sur tout le monde : déplacer, attribuer les micros et les écoutes, et les options. Tant qu'aucun code n'est défini, tout le monde est régie. En arrivant, « Je suis à la régie » demande le code. Le code se définit, se change ou se retire dans **Options › Accès** (ou l'onglet **Accès** de la fenêtre WingSpeak).

**Réseau.** WingSpeak écoute sur le port **7300** (modifiable dans la fenêtre) et en prend un autre tout seul si une autre application l'occupe. Sur un PC à plusieurs cartes, choisissez celle du réseau de la console et des participants.

**Configurations.** Enregistrez la disposition d'un spectacle (personnes, micros, écoutes, groupes) et rechargez-la la prochaine fois. Charger remplace la disposition de tout le monde : WingSpeak demande confirmation.

## Mises à jour

À chaque lancement, puis toutes les 12 heures, WingSpeak regarde s'il existe une nouvelle version. La régie voit un bandeau : **Mettre à jour**, **Plus tard** ou **Ignorer cette version**. L'installateur est téléchargé, vérifié (taille et empreinte SHA-256 publiées par GitHub ; sans empreinte, rien n'est installé), puis WingSpeak redémarre ; les navigateurs ouverts se reconnectent seuls.

## Développement

WingSpeak est écrit en TypeScript : un serveur [Bun](https://bun.sh) (HTTP, WebSocket et OSC) et une interface React, compilés en un seul `WingSpeak.exe`.

```powershell
bun install
bun run dev          # serveur (port 8080) + interface Vite sur http://localhost:5173
                     # fenêtre du lanceur : http://localhost:5173/?launcher=dev
bun run demo         # remplit le simulateur avec une équipe de démonstration (--port=…, --pin=…)
bun test             # tests (moteur, pilotes WING, X32 et X Air contre de fausses consoles, sécurité, interface) : une dizaine de secondes
bun run typecheck
bun run build        # dist\app\WingSpeak.exe et dist\installer\WingSpeak-Setup-x.y.z.exe (Inno Setup 6)
```

Publier une version : changez `version` dans `package.json`, écrivez ses notes dans `docs/releases/vX.Y.Z.md` (elles s'affichent dans le bandeau de mise à jour), committez, puis poussez le tag correspondant (`git tag vX.Y.Z && git push origin vX.Y.Z`). Le workflow **Release** construit l'installateur et publie la release.

Les données (personnes, groupes, configurations, options) sont dans `%APPDATA%\WingSpeak\wingspeak.json`, avec la copie précédente `wingspeak.json.bak` ; le journal est dans `wingspeak.log` à côté (et le précédent dans `wingspeak.log.1`).

## Remerciements

- Fenêtre native : [webview](https://github.com/webview/webview) via [webview-bun](https://github.com/tr1ckydev/webview-bun) (MIT, intégré dans `src/server/webview`), sur WebView2, déjà présent dans Windows 10 et 11.
- Icônes : [Lucide](https://lucide.dev) (ISC).
- Police : [Inter](https://rsms.me/inter/) (SIL Open Font License), utilisée quand SF Pro n'est pas installée.

<sub>WingSpeak est un projet indépendant, sans lien avec Behringer, Midas ou Music Tribe. WING, X32, M32, X Air, XR et MR sont des marques de leurs propriétaires.</sub>
