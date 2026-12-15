## WingSpeak

Pilote l'intercom WingSpeak depuis le Stream Deck.

**Connexion** : l'IP du PC qui fait tourner WingSpeak, son port (7300 par défaut), et le code régie s'il y en a un. WingSpeak donne l'adresse exacte dans **Options › Accès › Stream Deck (Companion)**.

**Actions**
- *Micro* : couper, rétablir ou basculer le micro d'une personne.
- *Sourdine* : couper le casque et le micro (comme sur Discord), puis rétablir.
- *Parler à tous* : la personne est entendue dans tous les groupes.
- *Groupe* : mettre une personne dans un groupe, ou dans aucun.

**Feedbacks**
- *Micro coupé* : le bouton passe en rouge.
- *Dans le groupe* : le bouton s'allume quand la personne est dans ce groupe.
- *En sourdine* (orange), *Parle à tous* (bleu), *WingSpeak injoignable* (gris).

**Presets** : une section par personne (micro, sourdine, parler à tous, groupe actuel, un bouton par groupe), plus « Tous les micros » et « Toutes les sourdines ». Chaque bouton est dessiné : une icône dans un anneau de la couleur de l'état (vert : micro ouvert, rouge : coupé, orange : sourdine, bleu : parle à tous), le nom dessous. Demande Companion 5 ou plus récent.

**Variables** : `$(wingspeak:muted_<nom>)`, `deaf_<nom>`, `broadcast_<nom>`, `room_<nom>` (nom sans accents, ex. `room_real`).

Les listes de personnes et de groupes se mettent à jour toutes seules quand ils changent dans WingSpeak.

**Renommer, supprimer, recréer**
- Les boutons visent une personne, pas un nom : la renommer dans WingSpeak garde ses boutons, et leur texte suit le nouveau nom.
- Personne supprimée : ses boutons passent en gris, « SUPPRIMÉ », et un appui ne fait rien.
- Recréée sous le même nom : les boutons la retrouvent tout seuls, même ceux posés avec une ancienne version du module (WingSpeak se souvient du nom des personnes supprimées).
- Deux personnes avec le même nom : chaque bouton vise toujours l'une ou l'autre (jamais les deux). Si un bouton ne peut plus savoir laquelle, il reste en gris, « DOUBLON », et ne fait rien.
