# WingSpeak

**Un TeamSpeak qui passe par la console son.** Une page web où l'on glisse les personnes (leur micro et leur écoute) dans des groupes : chaque groupe s'entend entre lui, et WingSpeak règle les envois de la console en conséquence.

Fonctionne avec **Behringer WING, WING Compact, WING Rack** et **Behringer X32 / Midas M32** (toutes versions), directement par l'adresse IP de la console : pas besoin de Companion.

## Installation

Téléchargez `WingSpeak-Setup-x.y.z.exe` depuis la [dernière version](https://github.com/ElementV2/wingspeak/releases/latest) et lancez-le sur le PC régie. Aucun droit administrateur n'est demandé.

Au lancement, WingSpeak ouvre sa fenêtre : l'état de la console, un QR code et l'adresse à partager, le code régie, la console à utiliser, les mises à jour et le journal. **Ouvrir l'interface** lance la page des groupes dans le navigateur.

Comme FluxOMT, WingSpeak a son icône dans la zone de notification (clic : rouvrir la fenêtre ; clic droit : ouvrir, ouvrir l'interface, quitter). Réduire la fenêtre l'y range, et la croix demande s'il faut annuler, réduire ou quitter (la console garde ses derniers réglages). WingSpeak peut se lancer au démarrage de Windows, réduit. Relancer WingSpeak alors qu'il tourne déjà ramène simplement sa fenêtre.

Au premier démarrage, Windows demande d'autoriser WingSpeak sur le réseau : acceptez au moins les **réseaux privés**, sinon les autres appareils et la console ne pourront pas lui parler.

> Les exécutables ne sont pas signés. Si Windows affiche « Windows a protégé votre ordinateur », choisissez **Informations complémentaires**, puis **Exécuter quand même**.

## Démarrage rapide

1. **Options › Console** : choisissez WING ou X32 / M32, puis **Rechercher** (ou tapez l'adresse IP). Le simulateur permet de tout préparer sans console.
2. **Créer les personnes depuis les noms** associe chaque voie nommée à l'écoute qui porte son nom (« Réal » ↔ « Ear Réal »). Sinon, glissez une voie de la colonne **Console** dans un groupe, ou sur une personne pour lui attribuer ce micro ou cette écoute.
3. **Nouveau groupe**, puis glissez les personnes d'un groupe à l'autre. Hors groupe, on n'entend personne.
4. Partagez l'adresse affichée dans **Options › Accès** : chacun l'ouvre sur son téléphone ou son ordinateur.

## Ce que fait WingSpeak sur la console

| | WING | X32 / M32 |
|---|---|---|
| Connexion | OSC, UDP 2223 | OSC, UDP 10023 (`/xremote`) |
| Micros | 40 voies + 8 aux | 32 voies + 8 aux |
| Écoutes | 16 bus + 8 matrices | 16 bus (bus liés = une écoute stéréo) |
| Envoi | `/ch/N/send/B/on`, `lvl` (dB) | `/ch/NN/mix/BB/on`, `level` |

- WingSpeak ne touche qu'aux **envois des micros vers les écoutes attribuées**, au volume et au mute de ces écoutes. Les voies, la face et la façade ne sont jamais modifiées.
- Écoute mono ou stéréo : c'est la console qui le dit. Sur X32, deux bus liés forment une seule écoute (seul l'envoi impair est écrit) ; deux voies liées forment un micro stéréo (les deux voies sont écrites).
- **Garder la console alignée** remet aussitôt un envoi géré que quelqu'un a changé sur la table ou qu'une scène a rappelé.
- **WING et Companion** : la WING n'accepte qu'un seul abonnement OSC à la fois. Par défaut WingSpeak ne le prend pas (il relit la console toutes les quelques secondes), pour ne pas couper les retours de Companion. **Retour instantané** le prend si rien d'autre n'en a besoin.
- **Passer les envois en pré-fader** règle en PRE les envois utilisés, pour que les faders de la face n'agissent pas sur les écoutes.

## Rôles

- **Régie** : tout (groupes, attributions, déplacer tout le monde, options).
- **Participant** : se choisit dans la liste, coupe son micro, règle son écoute, se déplace lui-même.

Sans code régie, tout le monde est régie. Un code se définit dans **Options › Accès**.

## Mises à jour

À chaque lancement (puis toutes les 12 h), WingSpeak regarde la dernière release GitHub. La régie voit un bandeau : **Mettre à jour**, **Plus tard** ou **Ignorer cette version**. La mise à jour télécharge l'installateur, vérifie sa taille et son empreinte SHA-256, puis relance WingSpeak ; les navigateurs se reconnectent seuls. Réglable dans **Options › Mises à jour**.

## Développement

```powershell
bun install
bun run dev        # serveur (port 8080) + interface Vite (http://localhost:5173)
                   # la fenêtre du lanceur : http://localhost:5173/?launcher=dev
bun run demo -- --port=8080 --pin=CODE   # remplit un WingSpeak (simulateur) avec 3 groupes de démo
bun test           # tests
bun run typecheck
bun run build      # dist\app\WingSpeak.exe et dist\installer\WingSpeak-Setup-x.y.z.exe (Inno Setup 6)
```

Publier une version : changez `version` dans `package.json`, committez, puis poussez le tag correspondant (`git tag v0.2.0 && git push --tags`). Le workflow **Release** construit l'installateur et crée la release GitHub.

Les données (personnes, groupes, configurations, options) sont dans `%APPDATA%\WingSpeak\wingspeak.json`, le journal dans `wingspeak.log` à côté.

Fenêtre native : [webview](https://github.com/webview/webview) par [webview-bun](https://github.com/tr1ckydev/webview-bun) (MIT, intégré dans `src/server/webview`), sur WebView2 déjà présent dans Windows 10 et 11.

Icônes micro, casque et réglages : [Lucide](https://lucide.dev) (ISC).

Polices : [Inter](https://rsms.me/inter/) (SIL Open Font License), utilisée quand SF Pro n'est pas installée.
