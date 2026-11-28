// Jeu de mémoire — serveur multijoueur en ligne, 2 joueurs (Express + WebSocket)
// Solo et 2 joueurs sur le même écran : le jeu tourne côté client.
// En ligne : les salles sont en mémoire sur ce serveur. Le serveur est
// l'autorité : il génère le plateau mélangé (graine partagée), valide les
// coups (tour du joueur, cartes non déjà trouvées), diffuse l'état du
// plateau et déclare le gagnant. Aucune base de données, aucune inscription.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3000;

const HEARTBEAT_MS = 25000;     // ping WebSocket (évite les coupures du proxy Render)
const FLIP_BACK_MS = 900;       // temps avant de retourner 2 cartes différentes

const LEVELS = {
  facile: { label: 'Facile', pairs: 6 },
  moyen: { label: 'Moyen', pairs: 8 },
  difficile: { label: 'Difficile', pairs: 10 },
};

// Compteur de visites : combien de personnes ont ouvert le jeu.
// Un cookie anonyme (jmv) distingue un nouveau visiteur d'un rechargement.
// Sauvegardé dans stats.json (remis à zéro à chaque redéploiement Render).
const STATS_FILE = path.join(__dirname, 'stats.json');
let stats = { visits: 0, visitors: 0 };
try { const saved = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); stats.visits = saved.visits || 0; stats.visitors = saved.visitors || 0; } catch {}
function saveStats() { try { fs.writeFileSync(STATS_FILE, JSON.stringify(stats)); } catch {} }
app.get('/', (req, res, next) => {
  stats.visits += 1;
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=').map(decodeURIComponent)).filter((p) => p[0]));
  if (!cookies.jmv) { stats.visitors += 1; res.cookie('jmv', newId(), { maxAge: 365 * 24 * 60 * 60 * 1000, httpOnly: true }); }
  saveStats();
  next();
});
// Statistiques PRIVEES : seul celui qui connait la cle STATS_KEY (variable
// d'environnement Render, jamais dans le code ni sur GitHub) peut les voir.
const STATS_KEY = process.env.STATS_KEY || '';
app.get('/api/stats', (req, res) => {
  if (!STATS_KEY || req.query.key !== STATS_KEY) return res.status(403).json({ error: 'Acces refuse.' });
  res.json({ visits: stats.visits, visitors: stats.visitors, rooms: rooms.size });
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
// Petit état public (sans pseudo) utile pour vérifier le déploiement.
app.get('/api/rooms', (req, res) => {
  res.json([...rooms.values()].map((r) => ({
    code: r.code, status: r.status, level: r.level,
    players: r.players.length,
  })));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4096 });

const rooms = new Map(); // code -> room
const clients = new Map(); // ws -> { playerId, code }

const COLORS = ['#22b573', '#f5a623'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function newId() {
  return Math.random().toString(36).slice(2, 10);
}
// Générateur pseudo-aléatoire à graine : même graine = même mélange,
// donc les 2 joueurs reçoivent exactement le même plateau.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function buildDeck(level, seed) {
  const pairs = LEVELS[level].pairs;
  const deck = [];
  for (let i = 0; i < pairs; i++) deck.push(i, i);
  const rand = mulberry32(seed);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  return deck;
}
function freshPlayer(id, pseudo, color) {
  return { id, pseudo, color, score: 0 };
}
function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    level: room.level,
    hostId: room.hostId,
    players: room.players.map((p) => ({
      id: p.id, pseudo: p.pseudo, color: p.color, isHost: p.id === room.hostId,
      score: p.score,
    })),
  };
}
// État du plateau envoyé aux 2 joueurs (le plateau est visible des 2 côtés,
// comme une vraie table : le défi, c'est la mémoire, pas le secret).
function publicState(room) {
  return {
    level: room.level,
    pairs: LEVELS[room.level].pairs,
    deck: room.deck,
    matched: room.matched,
    flipped: room.flipped,
    turn: room.turn,
    scores: room.players.map((p) => p.score),
    moves: room.moves,
    found: room.found,
    status: room.status,
    winner: room.winner,
  };
}
function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) {
    const info = clients.get(ws);
    if (info && info.code === room.code && ws.readyState === 1) ws.send(data);
  }
}
function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function clearFlipTimer(room) {
  if (room.flipTimer) { clearTimeout(room.flipTimer); room.flipTimer = null; }
}
function cleanupRoom(room) {
  if (room.players.length === 0) { clearFlipTimer(room); rooms.delete(room.code); }
}
function winnerIndex(room) {
  if (room.players[0].score === room.players[1].score) return -1; // égalité
  return room.players[0].score > room.players[1].score ? 0 : 1;
}
function removePlayer(ws) {
  const info = clients.get(ws);
  if (!info) return;
  clients.delete(ws);
  const room = rooms.get(info.code);
  if (!room) return;
  const gone = room.players.find((p) => p.id === info.playerId);
  room.players = room.players.filter((p) => p.id !== info.playerId);
  if (room.hostId === info.playerId && room.players.length > 0) {
    room.hostId = room.players[0].id; // le plus ancien devient hôte
  }
  if (room.status === 'playing') {
    // Partie interrompue : l'autre joueur est prévenu, la partie s'arrête.
    clearFlipTimer(room);
    room.status = 'finished';
    broadcast(room, { type: 'playerLeft', pseudo: gone ? gone.pseudo : 'Un joueur', room: publicRoom(room) });
  } else {
    broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
  }
  cleanupRoom(room);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Message invalide.' }); }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') return send(ws, { type: 'pong' });

    if (msg.type === 'createRoom') {
      removePlayer(ws); // un joueur = une seule salle à la fois
      const pseudo = String(msg.pseudo || 'Joueur').trim().slice(0, 20) || 'Joueur';
      const level = 'difficile'; // en ligne : toujours Difficile (10 paires)
      const code = newCode();
      const playerId = newId();
      const room = {
        code, hostId: playerId, level, status: 'waiting', createdAt: Date.now(),
        seed: 0, deck: [], matched: [], flipped: [], turn: 0,
        moves: 0, found: 0, winner: null, flipTimer: null,
        players: [freshPlayer(playerId, pseudo, COLORS[0])],
      };
      rooms.set(code, room);
      clients.set(ws, { playerId, code });
      return send(ws, { type: 'roomCreated', code, playerId, room: publicRoom(room) });
    }

    if (msg.type === 'joinRoom') {
      removePlayer(ws);
      const code = String(msg.code || '').trim().toUpperCase();
      const pseudo = String(msg.pseudo || 'Joueur').trim().slice(0, 20) || 'Joueur';
      const room = rooms.get(code);
      if (!room) return send(ws, { type: 'error', message: 'Code inconnu. Vérifie le code donné par l’hôte.' });
      if (room.status !== 'waiting') return send(ws, { type: 'error', message: 'Cette partie a déjà commencé.' });
      if (room.players.length >= 2) return send(ws, { type: 'error', message: 'Cette partie est complète (2 joueurs).' });
      if (room.players.some((p) => p.pseudo.toLowerCase() === pseudo.toLowerCase())) {
        return send(ws, { type: 'error', message: 'Ce pseudo est déjà pris dans cette partie.' });
      }
      const playerId = newId();
      const used = new Set(room.players.map((p) => p.color));
      const color = COLORS.find((c) => !used.has(c)) || COLORS[1];
      room.players.push(freshPlayer(playerId, pseudo, color));
      clients.set(ws, { playerId, code });
      send(ws, { type: 'roomJoined', code, playerId, room: publicRoom(room) });
      return broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
    }

    if (msg.type === 'startGame') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room) return send(ws, { type: 'error', message: 'Tu n’es dans aucune partie.' });
      if (room.hostId !== info.playerId) return send(ws, { type: 'error', message: 'Seul l’hôte peut lancer la partie.' });
      if (room.status !== 'waiting') return send(ws, { type: 'error', message: 'La partie est déjà lancée.' });
      if (room.players.length < 2) return send(ws, { type: 'error', message: 'Il faut 2 joueurs pour lancer la partie.' });
      clearFlipTimer(room);
      room.seed = Math.floor(Math.random() * 4294967296); // même plateau pour les 2 joueurs
      room.deck = buildDeck(room.level, room.seed);
      room.matched = room.deck.map(() => false);
      room.flipped = [];
      room.turn = 0;
      room.moves = 0;
      room.found = 0;
      room.winner = null;
      for (const p of room.players) p.score = 0;
      room.status = 'playing';
      return broadcast(room, { type: 'gameStarted', room: publicRoom(room), seed: room.seed, state: publicState(room) });
    }

    if (msg.type === 'flip') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room || room.status !== 'playing') return;
      const me = room.players.findIndex((p) => p.id === info.playerId);
      if (me < 0) return;
      const idx = Number(msg.index);
      // Le serveur valide chaque coup : tour, carte existante, non trouvée, non déjà retournée.
      if (me !== room.turn) return send(ws, { type: 'error', message: 'Ce n’est pas ton tour.' });
      if (!Number.isInteger(idx) || idx < 0 || idx >= room.deck.length) return;
      if (room.matched[idx] || room.flipped.includes(idx)) return;
      if (room.flipped.length >= 2) return;
      room.flipped.push(idx);
      broadcast(room, { type: 'stateUpdate', room: publicRoom(room), state: publicState(room) });
      if (room.flipped.length < 2) return;

      room.moves++;
      const [a, b] = room.flipped;
      if (room.deck[a] === room.deck[b]) {
        // Paire trouvée : le joueur marque 1 point et rejoue.
        room.matched[a] = true;
        room.matched[b] = true;
        room.flipped = [];
        room.players[room.turn].score++;
        room.found++;
        if (room.found === LEVELS[room.level].pairs) {
          room.status = 'finished';
          room.winner = winnerIndex(room);
          return broadcast(room, { type: 'gameFinished', room: publicRoom(room), state: publicState(room) });
        }
        return broadcast(room, { type: 'stateUpdate', room: publicRoom(room), state: publicState(room) });
      }
      // Raté : les cartes se retournent après un court délai, puis la main passe.
      clearFlipTimer(room);
      room.flipTimer = setTimeout(() => {
        room.flipTimer = null;
        if (room.status !== 'playing') return;
        room.flipped = [];
        room.turn = 1 - room.turn;
        broadcast(room, { type: 'stateUpdate', room: publicRoom(room), state: publicState(room) });
      }, FLIP_BACK_MS);
      return;
    }

    if (msg.type === 'rematch') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room) return send(ws, { type: 'error', message: 'Tu n’es dans aucune partie.' });
      if (room.hostId !== info.playerId) return send(ws, { type: 'error', message: 'Seul l’hôte peut lancer une revanche.' });
      if (room.players.length < 2) return send(ws, { type: 'error', message: 'Il faut 2 joueurs pour une revanche.' });
      clearFlipTimer(room);
      room.status = 'waiting';
      room.deck = [];
      room.matched = [];
      room.flipped = [];
      room.turn = 0;
      room.moves = 0;
      room.found = 0;
      room.winner = null;
      for (const p of room.players) p.score = 0;
      return broadcast(room, { type: 'rematch', room: publicRoom(room) });
    }

    if (msg.type === 'leaveRoom') {
      removePlayer(ws);
      return send(ws, { type: 'left' });
    }

    return send(ws, { type: 'error', message: 'Action inconnue.' });
  });

  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

// Heartbeat : ping toutes les 25 s ; une connexion qui ne répond pas est fermée.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS).unref();

// Nettoyage : les salles de plus de 2 h sont supprimées.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.createdAt > 2 * 60 * 60 * 1000) { clearFlipTimer(room); rooms.delete(code); }
  }
}, 15 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`Jeu de mémoire multi — en écoute sur le port ${PORT}`);
});
