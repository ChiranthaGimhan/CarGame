const http = require("http");
const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");

// ✅ Render provides PORT env. Local fallback: 3000
const PORT = Number(process.env.PORT || 3000);
const MAX_PLAYERS = 4;

// ===== Simulation =====
const TICK_HZ = 20;
const DT = 1 / TICK_HZ;

// Track
const TRACK_LEN = 12000;
const START_X = 220;

// 4 lanes
const LANES = 4;

// Car size (for obstacle hitbox)
const CAR_W = 300;
const CAR_H = 90;

// Skins (max 4 players)
const CAR_SKINS = ["car1", "car2", "car3", "car4", "car5"];

// ===== "Real-ish" gearing model =====
const GEARS = [
  { top: 26, accel: 95 },  // gear 1
  { top: 44, accel: 80 },  // gear 2
  { top: 62, accel: 68 },  // gear 3
  { top: 80, accel: 58 },  // gear 4
  { top: 98, accel: 50 }   // gear 5
];

const MAX_GEAR = GEARS.length;
const MIN_GEAR = 1;

const IDLE_RPM = 900;
const REDLINE_RPM = 6500;
const SHIFT_UP_RPM = 5600;

const COAST_DECEL = 55;
const BRAKE_RATE = 240;
const DRAG = 0.55;

// Lane changing
const LANE_CHANGE_COOLDOWN = 0.12;

// Obstacles
const OB_W = 52;
const OB_H = 52;
const OB_MIN_X = 1300;
const OB_MAX_X = TRACK_LEN - 900;
const OB_COUNT_PER_LANE = 6;

const SAME_LANE_MIN = 1500;
const GLOBAL_MIN = 900;
const NEAR_PAIR_DIST = 650;

const HIT_STUN = 0.40;
const HIT_BOUNCE = -0.22;

const OB_SPRITES = ["obstacle1", "obstacle2"];

// ===== Static server =====
const publicDir = path.join(__dirname, "public");

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const type =
      ext === ".html" ? "text/html" :
      ext === ".js" ? "text/javascript" :
      ext === ".css" ? "text/css" :
      ext === ".png" ? "image/png" :
      ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" :
      ext === ".webp" ? "image/webp" :
      "application/octet-stream";

    // ✅ prevents old client.js in 2nd tab/device
    const noCache = (ext === ".html" || ext === ".js" || ext === ".css");
    const headers = {
      "Content-Type": type,
      ...(noCache ? { "Cache-Control": "no-store, max-age=0" } : {})
    };

    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  let urlPath = req.url.split("?")[0];
  if (urlPath === "/") urlPath = "/index.html";

  const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(publicDir, safePath);

  if (!filePath.startsWith(publicDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  serveFile(res, filePath);
});

// ===== WebSocket =====
const wss = new WebSocket.Server({ server });

function nowMs() { return Date.now(); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function randInt(a, b) { return Math.floor(a + Math.random() * (b - a + 1)); }
function randPick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function gearTop(gear) { return GEARS[gear - 1].top; }
function gearAccel(gear) { return GEARS[gear - 1].accel; }

function rpmFor(speedAbs, gear) {
  const top = gearTop(gear);
  const t = clamp(speedAbs / Math.max(1, top), 0, 1);
  return IDLE_RPM + t * (REDLINE_RPM - IDLE_RPM);
}

function approach(current, target, maxDelta) {
  if (current < target) return Math.min(target, current + maxDelta);
  return Math.max(target, current - maxDelta);
}

// Near obstacle rule:
// allow near only for lane pairs: (4 & 2) and (3 & 4) (and reverse)
// disallow (1 & 2)
// Lanes: 0..3
function isAllowedNearPair(laneA, laneB) {
  const a = Math.min(laneA, laneB);
  const b = Math.max(laneA, laneB);
  if (a === 1 && b === 3) return true; // (2,4)
  if (a === 2 && b === 3) return true; // (3,4)
  return false;
}
function isDisallowedNearPair(laneA, laneB) {
  const a = Math.min(laneA, laneB);
  const b = Math.max(laneA, laneB);
  return (a === 0 && b === 1); // (1,2)
}

function rectsIntersect(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

// =======================
// ROOMS (lobbies)
// =======================
let nextGlobalPlayerId = 1;
let nextRoomId = 1;

class Room {
  constructor() {
    this.id = String(nextRoomId++);
    this.players = new Map();
    this.joinCounter = 1;

    this.hostId = null;

    this.phase = "lobby"; // lobby | countdown | race | finished
    this.countdownLeft = 0;
    this.winnerId = null;
    this.countdownAcc = 0;

    this.obstacles = [];
  }

  broadcast(obj) {
    const msg = JSON.stringify(obj);
    for (const p of this.players.values()) {
      if (p.ws.readyState === WebSocket.OPEN) p.ws.send(msg);
    }
  }

  sendTo(p, obj) {
    if (p.ws.readyState === WebSocket.OPEN) p.ws.send(JSON.stringify(obj));
  }

  computeHost() {
    let best = null;
    for (const p of this.players.values()) {
      if (!best || p.joinOrder < best.joinOrder) best = p;
    }
    this.hostId = best ? best.id : null;
  }

  allReady() {
    if (this.players.size === 0) return false;
    for (const p of this.players.values()) if (!p.ready) return false;
    return true;
  }

  spawnPositions() {
    const sorted = [...this.players.values()].sort((a, b) => a.joinOrder - b.joinOrder);
    sorted.forEach((p, idx) => {
      p.lane = clamp(idx, 0, LANES - 1);
      p.targetLane = p.lane;
      p.x = START_X;
      p.vx = 0;
      p.gear = 1;
      p.finished = false;
      p.hitStun = 0;
      p.laneCooldown = 0;
      p.distMeters = 0;
    });
  }

  createObstacles() {
    this.obstacles = [];
    let oid = 1;
    const byLane = Array.from({ length: LANES }, () => []);

    const okPlacement = (x, lane) => {
      for (const o of byLane[lane]) {
        if (Math.abs(o.x - x) < SAME_LANE_MIN) return false;
      }

      for (const o of this.obstacles) {
        const dx = Math.abs(o.x - x);
        if (dx < GLOBAL_MIN) return false;

        if (dx < NEAR_PAIR_DIST) {
          if (isDisallowedNearPair(lane, o.lane)) return false;
          if (lane !== o.lane && !isAllowedNearPair(lane, o.lane)) return false;
        }
      }
      return true;
    };

    for (let lane = 0; lane < LANES; lane++) {
      let placed = 0;
      let tries = 0;

      while (placed < OB_COUNT_PER_LANE && tries++ < 12000) {
        const x = randInt(OB_MIN_X, OB_MAX_X);
        if (!okPlacement(x, lane)) continue;

        const ob = {
          id: oid++,
          x,
          lane,
          w: OB_W,
          h: OB_H,
          sprite: randPick(OB_SPRITES)
        };
        this.obstacles.push(ob);
        byLane[lane].push(ob);
        placed++;
      }
    }

    this.obstacles.sort((a, b) => a.x - b.x);
  }

  buildState() {
    const plist = [...this.players.values()]
      .sort((a, b) => a.joinOrder - b.joinOrder)
      .map(p => ({
        id: p.id,
        name: p.name,
        joinOrder: p.joinOrder,
        isHost: p.id === this.hostId,
        ready: p.ready,

        x: p.x,
        vx: p.vx,
        gear: p.gear,
        lane: p.lane,
        targetLane: p.targetLane,
        hitStun: p.hitStun,

        skin: p.skin,
        km: (p.distMeters || 0) / 1000
      }));

    return {
      t: nowMs(),
      phase: this.phase,
      countdownLeft: this.countdownLeft,
      hostId: this.hostId,
      winnerId: this.winnerId,

      maxPlayers: MAX_PLAYERS,
      lanes: LANES,

      trackLen: TRACK_LEN,
      startX: START_X,

      carW: CAR_W,
      carH: CAR_H,

      maxGear: MAX_GEAR,

      obstacles: this.obstacles,
      players: plist
    };
  }

  startCountdown() {
    this.phase = "countdown";
    this.countdownLeft = 3;
    this.winnerId = null;
    this.countdownAcc = 0;

    this.spawnPositions();
    this.createObstacles();
    this.broadcast({ type: "state", data: this.buildState() });
  }

  beginRace() {
    this.phase = "race";
    this.countdownLeft = 0;
    this.winnerId = null;

    for (const p of this.players.values()) {
      p.hitStun = 0;
      p.laneCooldown = 0;
      p.finished = false;
      p.x = START_X;
      p.vx = 0;
      p.gear = 1;
      p.distMeters = 0;
    }

    this.broadcast({ type: "state", data: this.buildState() });
  }

  finishRace(winner) {
    this.phase = "finished";
    this.winnerId = winner.id;
    this.broadcast({ type: "state", data: this.buildState() });
  }

  resetToLobby() {
    this.phase = "lobby";
    this.countdownLeft = 0;
    this.winnerId = null;
    this.obstacles = [];
    for (const p of this.players.values()) p.ready = false;
    this.spawnPositions();
  }

  stepCountdown() {
    if (this.phase !== "countdown") return;
    this.countdownAcc += DT;
    if (this.countdownAcc >= 1) {
      this.countdownAcc = 0;
      this.countdownLeft -= 1;
      if (this.countdownLeft <= 0) this.beginRace();
    }
  }

  stepLane(p) {
    p.laneCooldown = Math.max(0, p.laneCooldown - DT);

    if (p.laneCooldown <= 0) {
      if (p.input.laneUp) {
        p.targetLane = clamp(p.targetLane - 1, 0, LANES - 1);
        p.laneCooldown = LANE_CHANGE_COOLDOWN;
      } else if (p.input.laneDown) {
        p.targetLane = clamp(p.targetLane + 1, 0, LANES - 1);
        p.laneCooldown = LANE_CHANGE_COOLDOWN;
      }
    }
    p.lane = p.targetLane;
  }

  handleGear(p) {
    const speedAbs = Math.abs(p.vx);
    const rpm = rpmFor(speedAbs, p.gear);

    if (p.reqGearUp) {
      if (p.gear < MAX_GEAR && rpm >= SHIFT_UP_RPM) p.gear += 1;
      p.reqGearUp = false;
    }

    if (p.reqGearDown) {
      if (p.gear > MIN_GEAR) {
        p.gear -= 1;
        const top = gearTop(p.gear);
        if (p.vx > top) p.vx = top;
        if (p.vx < -top * 0.45) p.vx = -top * 0.45;
      }
      p.reqGearDown = false;
    }
  }

  stepPhysics() {
    if (this.phase !== "race") return;

    for (const p of this.players.values()) {
      if (p.finished) continue;

      this.stepLane(p);

      p.hitStun = Math.max(0, p.hitStun - DT);
      this.handleGear(p);

      const top = gearTop(p.gear);
      const accelStrength = gearAccel(p.gear);

      const throttle = (p.hitStun > 0) ? 0 : clamp(p.input.throttle, -1, 1);

      let targetV = throttle * top;
      if (p.input.brake) targetV = 0;

      const rate = p.input.brake ? BRAKE_RATE : (Math.abs(throttle) > 0 ? accelStrength : COAST_DECEL);
      p.vx = approach(p.vx, targetV, rate * DT);

      p.vx *= Math.exp(-DRAG * DT);

      const prevX = p.x;
      p.x += p.vx * DT;
      if (p.x < 0) { p.x = 0; p.vx = 0; }

      p.distMeters += Math.max(0, p.x - prevX);

      // obstacle collision (same lane)
      const carX = p.x;
      for (const ob of this.obstacles) {
        if (ob.lane !== p.lane) continue;

        if (ob.x < carX - 220) continue;
        if (ob.x > carX + CAR_W + 220) break;

        const hit = rectsIntersect(carX, 0, CAR_W, 1, ob.x, 0, ob.w, 1);
        if (hit) {
          p.hitStun = HIT_STUN;
          if (p.vx >= 0) p.x = ob.x - CAR_W - 2;
          else p.x = ob.x + ob.w + 2;
          p.vx = p.vx * HIT_BOUNCE;
          break;
        }
      }

      if (p.x >= TRACK_LEN) {
        p.finished = true;
        if (!this.winnerId) this.finishRace(p);
      }
    }
  }
}

const rooms = new Map();

function createRoom() {
  const r = new Room();
  rooms.set(r.id, r);
  return r;
}

// rule: if host started a game, new joiners go into a new lobby
function findOrCreateJoinRoom() {
  for (const r of rooms.values()) {
    if (r.phase === "lobby" && r.players.size < MAX_PLAYERS) return r;
  }
  return createRoom();
}

function createPlayer(room, ws) {
  const id = String(nextGlobalPlayerId++);
  const joinOrder = room.joinCounter++;
  const skin = CAR_SKINS[(joinOrder - 1) % CAR_SKINS.length];

  const p = {
    id,
    ws,
    roomId: room.id,

    joinOrder,
    name: `P${id}`,
    skin,

    ready: false,

    x: START_X,
    vx: 0,
    gear: 1,

    lane: 0,
    targetLane: 0,
    laneCooldown: 0,

    hitStun: 0,

    input: { throttle: 0, brake: false, laneUp: false, laneDown: false },
    reqGearUp: false,
    reqGearDown: false,

    finished: false,
    distMeters: 0
  };

  room.players.set(id, p);
  room.computeHost();
  room.spawnPositions();
  return p;
}

wss.on("connection", (ws) => {
  const room = findOrCreateJoinRoom();

  if (room.players.size >= MAX_PLAYERS) {
    ws.send(JSON.stringify({ type: "full", message: "Lobby full." }));
    ws.close();
    return;
  }

  const p = createPlayer(room, ws);

  room.sendTo(p, { type: "welcome", id: p.id });
  room.sendTo(p, { type: "state", data: room.buildState() });

  ws.on("message", (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }

    const r = rooms.get(p.roomId);
    if (!r) return;

    if (msg.type === "toggleReady") {
      if (r.phase !== "lobby") return;
      p.ready = !p.ready;
      r.broadcast({ type: "state", data: r.buildState() });
      return;
    }

    if (msg.type === "startRace") {
      if (p.id !== r.hostId) return;
      if (r.phase !== "lobby") return;
      if (!r.allReady()) return;
      r.startCountdown();
      return;
    }

    if (msg.type === "backToLobby") {
      if (p.id !== r.hostId) return;
      if (r.phase !== "finished") return;
      r.resetToLobby();
      r.broadcast({ type: "state", data: r.buildState() });
      return;
    }

    if (msg.type === "input") {
      const i = msg.input || {};
      p.input.laneUp = !!i.laneUp;
      p.input.laneDown = !!i.laneDown;

      if (r.phase === "race") {
        p.input.throttle = Number(i.throttle || 0);
        p.input.brake = !!i.brake;
      } else {
        p.input.throttle = 0;
        p.input.brake = false;
      }
      return;
    }

    if (msg.type === "gearUp") {
      if (r.phase !== "race") return;
      p.reqGearUp = true;
      return;
    }

    if (msg.type === "gearDown") {
      if (r.phase !== "race") return;
      p.reqGearDown = true;
      return;
    }
  });

  ws.on("close", () => {
    const r = rooms.get(p.roomId);
    if (!r) return;

    r.players.delete(p.id);
    r.computeHost();
    r.spawnPositions();

    if (r.players.size === 0) {
      rooms.delete(r.id);
      return;
    }

    r.broadcast({ type: "state", data: r.buildState() });
  });
});

// tick all rooms
setInterval(() => {
  for (const r of rooms.values()) {
    r.stepCountdown();
    r.stepPhysics();
    r.broadcast({ type: "state", data: r.buildState() });
  }
}, 1000 / TICK_HZ);

// ✅ Render + local
server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
});

//git add .
//git commit -m "your message"
//git push
