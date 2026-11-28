# Jeu de mémoire — Solo, 2 joueurs et Multijoueur en ligne (2 joueurs)

Jeu de mémoire en français, aux couleurs JP Digital Solutions
(bleu marine `#0e2a47`, vert `#22b573`, blanc).

## Ce que fait le jeu

- **Solo** : 3 niveaux (Facile 6 paires, Moyen 8, Difficile 10), minuteur,
  compteur de coups, sons, écran de victoire avec étoiles et record de la
  session. La photo signature de Geek (toute petite, complètement ronde,
  en haut à gauche, « JP Digital Solutions » juste en dessous) est
  intégrée en base64 dans `public/index.html`.
- **2 joueurs sur le même écran** : tour par tour, une paire trouvée marque
  1 point et fait rejouer, un raté passe la main à l'autre joueur.
  Vainqueur ou « Égalité ! » à la fin.
- **En ligne, 2 joueurs sur des appareils différents** : bouton « En ligne »
  sur l'accueil. Créer : pseudo + niveau (choisi avec les boutons Facile /
  Moyen / Difficile) → un code à 4 lettres à partager. Rejoindre : pseudo +
  code. Salon d'attente, l'hôte lance la partie. Le serveur génère le
  plateau mélangé (même graine pour les 2 joueurs) et valide chaque coup :
  c'est bien le tour du joueur, cartes non déjà trouvées. Scores en direct,
  « À toi de jouer » / « Tour de X ». Pas de minuteur qui élimine : on joue
  à son rythme. Écran de fin avec le vainqueur (ou « Égalité ! ») et bouton
  Revanche (hôte, nouveau plateau). Si un joueur quitte, l'autre est prévenu.

## Technique

- `server.js` : Node.js, Express (fichiers statiques dans `public/`) +
  `ws` (WebSocket). Salles en mémoire : `createRoom`, `joinRoom`,
  `startGame`, `flip`, `rematch`, `leaveRoom`. Le serveur est l'autorité
  du jeu en ligne (plateau, tours, scores, fin de partie). Aucune base de
  données, aucun build.
- `public/index.html` : tout le jeu (HTML + CSS + JS), repris du jeu de
  mémoire d'origine (GitHub Pages, non modifié), avec le mode En ligne
  ajouté.
- `render.yaml` : service Web Render, offre gratuite, Node.

## Tester en local

```bash
npm install
npm start
# puis ouvrir http://localhost:3000
# santé : curl http://localhost:3000/health
```

## Déployer sur Render

1. Crée un dépôt GitHub, par exemple `Jacques-Geek/jeu-memoire-multi`,
   **public**, vide, puis pousse ce dossier dedans (branche `main`).
   Attention : ne pousse pas de fichiers binaires, le jeu n'en contient
   aucun (la photo est en base64 dans `index.html`).
2. Sur [render.com](https://render.com) : **New → Web Service** →
   **Build and deploy from a GitHub repository** → choisis le dépôt.
   Render détecte `render.yaml` (Blueprint) : offre **Free**, Node,
   `npm install` puis `npm start`.
   Sinon, en manuel : Runtime **Node**, Build Command `npm install`,
   Start Command `npm start`.
3. Attends le déploiement (le premier démarrage sur l'offre gratuite peut
   prendre ~1 minute, et le service s'endort après inactivité : la première
   ouverture peut prendre ~45 secondes).
4. Le lien sera du type `https://jeu-memoire-multi.onrender.com`
   — c'est ce lien qu'on envoie à l'adversaire. Chacun ouvre le lien, crée
   ou rejoint une partie avec le code, et joue sur son propre téléphone.

## Limites connues

- Les salles sont en mémoire : un redémarrage du serveur efface les
  parties en cours. Les salles de plus de 2 h sont nettoyées.
- L'offre gratuite Render s'endort après inactivité.
