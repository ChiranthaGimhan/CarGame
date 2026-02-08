// =======================
// public/client.js
// FULL UPDATED
// - obstacle images obstacle1/obstacle2
// - play again button support (backToLobby)
// =======================
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const playerCountEl = document.getElementById("playerCount");
const speedGearEl = document.getElementById("speedGear");
const distanceEl = document.getElementById("distanceHud");
const readyBtn = document.getElementById("readyBtn");
const startBtn = document.getElementById("startBtn");
const centerText = document.getElementById("centerText");

// =======================
// Load images
// =======================
function loadImg(src) {
  const im = new Image();
  im.src = src;
  return im;
}

const cars = {
  car1: loadImg("assets/car1.png"),
  car2: loadImg("assets/car2.png"),
  car3: loadImg("assets/car3.png"),
  car4: loadImg("assets/car4.png"),
  car5: loadImg("assets/car5.png")
};

const tires = {
  car1: loadImg("assets/tire_car1.png"),
  car2: loadImg("assets/tire_car2.png"),
  car3: loadImg("assets/tire_car3.png"),
  car4: loadImg("assets/tire_car4.png"),
  car5: loadImg("assets/tire_car5.png"),
  fallback: loadImg("assets/tire.png")
};

// ✅ lane.png as whole background (ONE ROW, repeat columns only)
const laneBgImg = loadImg("assets/lane.png");
const laneBgScroll = 0.35;

// ✅ obstacle sprites
const obstacleImgs = {
  obstacle1: loadImg("assets/obstacle1.png"),
  obstacle2: loadImg("assets/obstacle2.png"),
};

// =======================
// Wheel config per car (editable)
// =======================
const defaultWheelConfig = {
  car1: { tireSize: 50, rearX: 53, frontX: 245, offsetY: 20 },
  car2: { tireSize: 50, rearX: 49.0, frontX: 239.0, offsetY: 25.0 },
  car3: { tireSize: 50, rearX: 55.0, frontX: 251.0, offsetY: 20.0 },
  car4: { tireSize: 50, rearX: 54.0, frontX: 236.0, offsetY: 15.0 },
  car5: { tireSize: 50, rearX: 52.0, frontX: 230.0, offsetY: 15.0 }
};

const wheelConfig = loadWheelConfig();

function loadWheelConfig() {
  try {
    const raw = localStorage.getItem("wheel_config_v1");
    if (!raw) return structuredClone(defaultWheelConfig);
    const parsed = JSON.parse(raw);

    const merged = structuredClone(defaultWheelConfig);
    for (const k of Object.keys(merged)) {
      if (parsed[k]) merged[k] = { ...merged[k], ...parsed[k] };
    }
    return merged;
  } catch {
    return structuredClone(defaultWheelConfig);
  }
}

function saveWheelConfig() {
  localStorage.setItem("wheel_config_v1", JSON.stringify(wheelConfig));
}

function resetCurrentCarConfig(carKey) {
  wheelConfig[carKey] = { ...defaultWheelConfig[carKey] };
  saveWheelConfig();
}

// =======================
// Canvas resize
// =======================
function resize() {
  canvas.width = Math.floor(window.innerWidth * devicePixelRatio);
  canvas.height = Math.floor(window.innerHeight * devicePixelRatio);
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
}
window.addEventListener("resize", resize);
resize();

// =======================
// Networking
// =======================
const protocol = location.protocol === "https:" ? "wss" : "ws";
const ws = new WebSocket(`${protocol}://${location.host}`);

let myId = null;
let state = null;

function wsSend(obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

ws.addEventListener("message", (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }

  if (msg.type === "full") {
    alert(msg.message || "Server full");
    return;
  }
  if (msg.type === "welcome") {
    myId = msg.id;
    return;
  }
  if (msg.type === "state") {
    state = msg.data;
    updateHUD();
  }
});

ws.addEventListener("close", () => console.log("WebSocket closed"));
ws.addEventListener("error", (e) => console.log("WebSocket error", e));

function myPlayer() {
  if (!state || !myId) return null;
  return state.players.find(p => p.id === myId) || null;
}
function isHost() {
  return state && myId && state.hostId === myId;
}
function allReady() {
  if (!state || state.players.length === 0) return false;
  return state.players.every(p => p.ready);
}

// =======================
// HUD
// =======================
function updateHUD() {
  if (!state) return;

  playerCountEl.textContent = `Players: ${state.players.length}/${state.maxPlayers}`;

  const me = myPlayer();
  if (me) {
    speedGearEl.textContent = `Gear: ${me.gear} | Speed: ${Math.abs(me.vx).toFixed(0)}`;
    if (distanceEl) distanceEl.textContent = `Distance: ${(me.km || 0).toFixed(2)} km`;
    readyBtn.textContent = me.ready ? "Unready" : "Ready";
  } else {
    speedGearEl.textContent = `Gear: - | Speed: -`;
    if (distanceEl) distanceEl.textContent = `Distance: - km`;
    readyBtn.textContent = "Ready";
  }

  // ✅ enable/label buttons depending on phase
  if (state.phase === "lobby") {
    readyBtn.disabled = false;
    startBtn.textContent = "Start";
    startBtn.disabled = !(isHost() && allReady());
  } else if (state.phase === "finished") {
    // host can reset lobby so everyone can play again
    readyBtn.disabled = true;
    startBtn.textContent = isHost() ? "Play Again" : "Waiting Host";
    startBtn.disabled = !isHost();
  } else {
    // countdown / race
    readyBtn.disabled = true;
    startBtn.textContent = "Start";
    startBtn.disabled = true;
  }

  if (state.phase === "countdown") {
    centerText.classList.remove("hidden");
    centerText.textContent = String(state.countdownLeft);
  } else if (state.phase === "finished") {
    centerText.classList.remove("hidden");
    centerText.textContent = "FINISH";
  } else {
    centerText.classList.add("hidden");
    centerText.textContent = "";
  }
}

readyBtn.addEventListener("click", () => wsSend({ type: "toggleReady" }));

startBtn.addEventListener("click", () => {
  if (!state) return;
  if (state.phase === "finished") {
    wsSend({ type: "backToLobby" });
  } else {
    wsSend({ type: "startRace" });
  }
});

// =======================
// Input
// =======================
const keys = {
  left: false, right: false, brake: false,
  laneUp: false, laneDown: false
};

let editMode = false;
let editSelectedWheel = "rear";

window.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  const k = e.key;

  if (k === "t" || k === "T") { editMode = !editMode; return; }

  if (editMode) {
    const me = myPlayer();
    const carKey = me ? me.skin : "car1";
    const cfg = wheelConfig[carKey] || wheelConfig.car1;
    const step = e.shiftKey ? 3 : 1;

    if (k === "1") editSelectedWheel = "rear";
    if (k === "2") editSelectedWheel = "front";

    if (k === "r" || k === "R") { resetCurrentCarConfig(carKey); return; }

    if (k === "ArrowLeft") {
      if (editSelectedWheel === "rear") cfg.rearX -= step;
      else cfg.frontX -= step;
      saveWheelConfig();
      return;
    }
    if (k === "ArrowRight") {
      if (editSelectedWheel === "rear") cfg.rearX += step;
      else cfg.frontX += step;
      saveWheelConfig();
      return;
    }

    if (k === "ArrowUp" || k === "PageUp") { cfg.offsetY -= step; saveWheelConfig(); return; }
    if (k === "ArrowDown" || k === "PageDown") { cfg.offsetY += step; saveWheelConfig(); return; }

    if (k === "+" || k === "=") { cfg.tireSize += step; saveWheelConfig(); return; }
    if (k === "-" || k === "_") { cfg.tireSize = Math.max(6, cfg.tireSize - step); saveWheelConfig(); return; }

    return;
  }

  if (k === "ArrowLeft" || k === "a" || k === "A") keys.left = true;
  if (k === "ArrowRight" || k === "d" || k === "D") keys.right = true;
  if (k === " ") keys.brake = true;

  if (k === "ArrowUp" || k === "w" || k === "W") keys.laneUp = true;
  if (k === "ArrowDown" || k === "s" || k === "S") keys.laneDown = true;

  if (k === "q" || k === "Q") wsSend({ type: "gearDown" });
  if (k === "e" || k === "E") wsSend({ type: "gearUp" });
});

window.addEventListener("keyup", (e) => {
  if (editMode) return;

  const k = e.key;
  if (k === "ArrowLeft" || k === "a" || k === "A") keys.left = false;
  if (k === "ArrowRight" || k === "d" || k === "D") keys.right = false;
  if (k === " ") keys.brake = false;

  if (k === "ArrowUp" || k === "w" || k === "W") keys.laneUp = false;
  if (k === "ArrowDown" || k === "s" || k === "S") keys.laneDown = false;
});

// send input frequently
setInterval(() => {
  const throttle = (keys.right ? 1 : 0) + (keys.left ? -1 : 0);
  wsSend({
    type: "input",
    input: {
      throttle,
      brake: keys.brake,
      laneUp: keys.laneUp,
      laneDown: keys.laneDown
    }
  });
}, 50);

// =======================
// Rendering helpers
// =======================
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function laneY(laneIndex, lanes, h) {
  const pad = 70;
  const usable = h - pad * 2;
  const step = usable / lanes;
  return pad + step * (laneIndex + 0.5);
}

function drawRotatedImage(img, cx, cy, w, h, angleRad) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angleRad);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  ctx.restore();
}

// background lane.png (one row, repeat columns only)
function drawTiledBackgroundOneRow(img, w, h, camX) {
  if (!img || !img.complete || img.naturalWidth === 0) return;

  const scale = h / img.naturalHeight;
  const tileW = img.naturalWidth * scale;

  let offsetX = -(camX * laneBgScroll) % tileW;
  if (offsetX > 0) offsetX -= tileW;

  for (let x = offsetX; x < w + tileW; x += tileW) {
    ctx.drawImage(img, x, 0, tileW, h);
  }
}

// wheel rotation
const wheelAngle = new Map();
const wheelRadiusForSpin = 10;

let lastFrame = performance.now();
function updateWheelAngles(dt) {
  if (!state) return;

  for (const p of state.players) {
    const prev = wheelAngle.get(p.id) || 0;
    const rot = (p.vx * dt) / Math.max(1, wheelRadiusForSpin);
    wheelAngle.set(p.id, prev + rot);
  }

  const ids = new Set(state.players.map(p => p.id));
  for (const k of wheelAngle.keys()) {
    if (!ids.has(k)) wheelAngle.delete(k);
  }
}

// =======================
// Main draw
// =======================
function draw() {
  requestAnimationFrame(draw);

  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  const w = window.innerWidth;
  const h = window.innerHeight;

  ctx.clearRect(0, 0, w, h);

  if (!state) {
    ctx.fillStyle = "#0b0f18";
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "#fff";
    ctx.font = "18px system-ui";
    ctx.fillText("Connecting...", 20, 30);
    return;
  }

  updateWheelAngles(dt);

  // camera
  const me = myPlayer();
  let camX = 0;
  if (me) camX = me.x - w * 0.35;
  camX = clamp(camX, 0, Math.max(0, state.trackLen - w + 300));

  // background
  drawTiledBackgroundOneRow(laneBgImg, w, h, camX);
  ctx.fillStyle = "rgba(0,0,0,0.20)";
  ctx.fillRect(0, 0, w, h);

  // lane separators
  for (let i = 0; i < state.lanes; i++) {
    const y = laneY(i, state.lanes, h);
    const bandTop = y - (h - 140) / state.lanes / 2;

    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, bandTop);
    ctx.lineTo(w, bandTop);
    ctx.stroke();
  }

  // start/finish lines
  const startX = state.startX - camX;
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(startX, 0, 6, h);

  const finishX = state.trackLen - camX;
  ctx.fillStyle = "rgba(255,221,77,0.95)";
  ctx.fillRect(finishX, 0, 10, h);

  // obstacles (✅ draw image if exists)
  for (const ob of (state.obstacles || [])) {
    const x = ob.x - camX;
    if (x < -200 || x > w + 200) continue;

    const y = laneY(ob.lane, state.lanes, h);

    const spr = ob.sprite && obstacleImgs[ob.sprite] ? obstacleImgs[ob.sprite] : null;
    if (spr && spr.complete && spr.naturalWidth > 0) {
      ctx.drawImage(spr, x, y - ob.h / 2, ob.w, ob.h);
    } else {
      ctx.fillStyle = "#7b5b2b";
      ctx.fillRect(x, y - ob.h / 2, ob.w, ob.h);
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y - ob.h / 2, ob.w, ob.h);
    }
  }

  // cars
  const sorted = state.players.slice().sort((a, b) => a.joinOrder - b.joinOrder);

  for (const p of sorted) {
    const carX = p.x - camX;
    const carY = laneY(p.lane, state.lanes, h);

    const carImg = cars[p.skin] || cars.car1;

    ctx.globalAlpha = (p.hitStun > 0) ? 0.7 : 1.0;

    if (carImg && carImg.complete && carImg.naturalWidth > 0) {
      ctx.drawImage(carImg, carX, carY - state.carH / 2, state.carW, state.carH);
    } else {
      ctx.fillStyle = "#ff4d4d";
      ctx.fillRect(carX, carY - state.carH / 2, state.carW, state.carH);
    }

    ctx.globalAlpha = 1.0;

    // tires top layer
    let tireImg = tires[p.skin];
    if (!tireImg || tireImg.naturalWidth === 0) tireImg = tires.fallback;

    const cfg = wheelConfig[p.skin] || wheelConfig.car1;
    const ang = wheelAngle.get(p.id) || 0;

    if (tireImg && tireImg.complete && tireImg.naturalWidth > 0) {
      const tireCy = carY + cfg.offsetY;
      const rearCx = carX + cfg.rearX;
      const frontCx = carX + cfg.frontX;

      drawRotatedImage(tireImg, rearCx, tireCy, cfg.tireSize, cfg.tireSize, ang);
      drawRotatedImage(tireImg, frontCx, tireCy, cfg.tireSize, cfg.tireSize, ang);
    }

    // labels
    ctx.fillStyle = "#eaeaea";
    ctx.font = "14px system-ui";
    ctx.fillText(p.name + (p.isHost ? " [H]" : ""), carX, carY - state.carH / 2 - 10);

    // edit overlay (only for me)
    if (editMode && me && p.id === me.id) {
      drawEditOverlay(p.skin, carX, carY);
    }
  }
}

function drawEditOverlay(carKey, carX, carY) {
  const cfg = wheelConfig[carKey] || wheelConfig.car1;

  const rearCx = carX + cfg.rearX;
  const frontCx = carX + cfg.frontX;
  const tireCy = carY + cfg.offsetY;

  function cross(x, y, active) {
    ctx.save();
    ctx.strokeStyle = active ? "rgba(0,255,180,0.9)" : "rgba(255,255,255,0.6)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 8, y);
    ctx.lineTo(x + 8, y);
    ctx.moveTo(x, y - 8);
    ctx.lineTo(x, y + 8);
    ctx.stroke();
    ctx.restore();
  }

  cross(rearCx, tireCy, editSelectedWheel === "rear");
  cross(frontCx, tireCy, editSelectedWheel === "front");

  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(16, 60, 390, 128);
  ctx.fillStyle = "#fff";
  ctx.font = "13px system-ui";
  ctx.fillText(`EDIT MODE (T to exit) | Car: ${carKey}`, 26, 84);
  ctx.fillText(`Selected wheel: ${editSelectedWheel} (1 rear / 2 front)`, 26, 104);
  ctx.fillText(`rearX=${cfg.rearX.toFixed(1)}  frontX=${cfg.frontX.toFixed(1)}  offsetY=${cfg.offsetY.toFixed(1)}`, 26, 124);
  ctx.fillText(`tireSize=${cfg.tireSize.toFixed(1)}  | Left/Right moves selected wheel`, 26, 144);
  ctx.fillText(`Up/Down moves BOTH wheels Y | Shift=fast | R=reset | +/- size`, 26, 164);
  ctx.restore();
}

draw();
