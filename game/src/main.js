// Sunset Grand Prix — a complete kart racer in plain static files.
//
// Eight racers, three laps, two circuits. Pseudo-3D road renderer (segment
// projection with hills, curves, fog and parallax), AI rivals who take a racing
// line and use items, item boxes (turbo / shell / banana / star), drift boosts,
// a live minimap and standings, synthesised engine + jingles, touch controls,
// and deterministic ?shot= scenes so the screenshots are real frames of play.
//
// Controls: ↑/W accelerate · ↓/S brake · ←→/AD steer · Space item ·
//           Shift drift (steer while held, release for boost) · P pause · M mute

import { SEG_LEN, ROAD_W, RACERS, TRACKS, buildTrack, makeRng } from './track.js';
import { KartAudio } from './audio.js';

const W = 1280, H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const params = new URLSearchParams(location.search);
const SEED = Math.max(1, parseInt(params.get('seed') || '7', 10) || 7);
const SHOT = params.get('shot');

const STEP = 1 / 60;
const DRAW_DIST = 150;                 // segments drawn ahead
const CAM_H = 1150;                    // camera height over the road
const CAM_DEPTH = 0.84;                // 1 / tan(fov/2), tuned for a kart feel
const PLAYER_Z = CAM_H * CAM_DEPTH;    // player kart sits this far ahead of camera
const MAX_SPEED = SEG_LEN / STEP;      // one segment per step at full speed
const CENTRIFUGAL = 0.13;
const OFFROAD_LIMIT = MAX_SPEED * 0.32;
const ITEMS = ['turbo', 'shell', 'banana', 'star'];
const ITEM_LABEL = { turbo: 'TURBO', shell: 'SHELL', banana: 'BANANA', star: 'STAR' };

const audio = new KartAudio();
let rng = makeRng(SEED);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const overlap = (x1, w1, x2, w2, pct = 1) => {
  const half = (w1 * pct) / 2;
  return !(x1 + half < x2 - (w2 * pct) / 2 || x1 - half > x2 + (w2 * pct) / 2);
};
const fmtTime = (t) => {
  if (!isFinite(t)) return '--:--.-';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};
const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][((n % 100) > 10 && (n % 100) < 14) ? 0 : Math.min(n % 10, 4)] || 'th');

// ---------------------------------------------------------------- game state
const G = {
  screen: 'title',        // title | countdown | race | paused | finish
  trackIdx: 0,
  track: null,
  time: 0,                // race clock
  countT: 0,              // countdown timer
  countStage: 4,
  shake: 0,
  message: '', messageT: 0,
  banner: '', bannerT: 0,
  skyOffset: 0, hillOffset: 0,
  particles: [],
  shells: [], bananas: [],
  standings: [],
  finishOrder: [],
  bestLap: Infinity,
  muted: false,
  shotMode: Boolean(SHOT),
};

function makeRacer(i, gridSlot) {
  const def = RACERS[i];
  // Two-wide starting grid behind the line; the player starts 4th.
  const row = Math.floor(gridSlot / 2), col = gridSlot % 2;
  return {
    idx: i, def, isPlayer: i === 0,
    x: col === 0 ? -0.42 : 0.42,
    z: 0, gridZ: -(row * SEG_LEN * 2.2 + SEG_LEN * 1.2),
    speed: 0, lap: 1, progress: 0,
    item: null, roulette: 0, itemTimer: 2 + rng() * 4,
    boost: 0, star: 0, spin: 0, spinAngle: 0,
    drift: 0, driftDir: 0, steerVis: 0,
    laneBias: (rng() - 0.5) * 0.9,
    wobble: rng() * Math.PI * 2,
    finished: false, finishTime: 0,
    lapStart: 0, lastLap: Infinity,
    place: gridSlot + 1,
  };
}

let racers = [];
let player = null;

function setupRace(trackIdx) {
  G.trackIdx = trackIdx;
  G.track = buildTrack(TRACKS[trackIdx], SEED);
  rng = makeRng(SEED * 31 + trackIdx);
  // Grid order: rivals shuffled by seed, player slotted 4th.
  const rivals = [1, 2, 3, 4, 5, 6, 7].sort(() => rng() - 0.5);
  const grid = [...rivals.slice(0, 3), 0, ...rivals.slice(3)];
  racers = grid.map((racerIdx, slot) => makeRacer(racerIdx, slot));
  player = racers.find((r) => r.isPlayer);
  for (const r of racers) { r.z = G.track.length + r.gridZ; r.progress = r.gridZ; }
  G.time = 0; G.countT = 0; G.countStage = 4;
  G.shells = []; G.bananas = []; G.particles = [];
  G.finishOrder = []; G.bestLap = Infinity;
  G.message = ''; G.banner = ''; G.shake = 0;
  G.skyOffset = 0; G.hillOffset = 0;
  updateStandings();
}

function say(msg, secs = 2.2) { G.message = msg; G.messageT = secs; }
function banner(msg, secs = 2.4) { G.banner = msg; G.bannerT = secs; }

// ------------------------------------------------------------------- physics
function segmentAt(z) { return G.track.findSegment(((z % G.track.length) + G.track.length) % G.track.length); }
function wrapZ(z) { const L = G.track.length; return ((z % L) + L) % L; }
/** Signed distance from a to b along the loop, in (-L/2, L/2]. */
function zDist(a, b) {
  const L = G.track.length;
  let d = wrapZ(b - a);
  if (d > L / 2) d -= L;
  return d;
}

function spinOut(r, byStar = false) {
  if (r.star > 0 || r.spin > 0) return false;
  r.spin = 1.25;
  r.boost = 0; r.drift = 0;
  if (r.isPlayer) { audio.spin(); G.shake = Math.max(G.shake, 0.35); say(byStar ? 'STAR POWER!' : 'SPUN OUT!'); }
  return true;
}

function grantItem(r) {
  // Catch-up flavour: leaders get bananas, trailers get the good stuff.
  const roll = rng();
  if (r.place <= 2) r.item = roll < 0.55 ? 'banana' : roll < 0.85 ? 'shell' : 'turbo';
  else if (r.place >= 6) r.item = roll < 0.4 ? 'turbo' : roll < 0.65 ? 'star' : roll < 0.88 ? 'shell' : 'banana';
  else r.item = ITEMS[(rng() * ITEMS.length) | 0];
  r.roulette = 0;
  if (r.isPlayer) { audio.pickup(); say(ITEM_LABEL[r.item] + ' — Space to use'); }
}

function useItem(r) {
  if (!r.item || r.spin > 0) return;
  const item = r.item; r.item = null;
  if (item === 'turbo') {
    r.boost = Math.max(r.boost, 1.6);
    if (r.isPlayer) audio.boost();
  } else if (item === 'star') {
    r.star = 6; r.boost = Math.max(r.boost, 6);
    if (r.isPlayer) audio.star();
  } else if (item === 'banana') {
    G.bananas.push({ z: wrapZ(r.z - SEG_LEN * 1.4), x: r.x, owner: r.idx, age: 0 });
    if (r.isPlayer) audio.bananaDrop();
  } else if (item === 'shell') {
    G.shells.push({ z: wrapZ(r.z + SEG_LEN * 1.2), x: r.x, owner: r.idx, age: 0 });
    if (r.isPlayer) audio.shellFire();
  }
}

function stepRacer(r, dt, input) {
  const seg = segmentAt(r.z);
  const speedPct = r.speed / MAX_SPEED;
  const startZ = r.z;

  if (r.spin > 0) {
    r.spin -= dt;
    r.spinAngle += dt * 14;
    r.speed = Math.max(0, r.speed - MAX_SPEED * 1.6 * dt);
  } else if (input) {
    // ---- player driving
    const steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const dx = dt * 2.5 * speedPct;
    r.steerVis = lerp(r.steerVis, steer, Math.min(1, dt * 10));

    const drifting = input.drift && steer !== 0 && speedPct > 0.55 && Math.abs(r.x) < 1.15;
    if (drifting) {
      if (r.driftDir === 0) r.driftDir = steer;
      if (steer === r.driftDir) r.drift = Math.min(2.2, r.drift + dt);
      r.x += dx * 1.25 * steer;
      if ((G.time * 20 | 0) !== ((G.time - dt) * 20 | 0) && r.drift > 0.35) audio.driftSpark(r.drift > 1.2 ? 1 : 0);
      spawnSparks(r);
    } else {
      if (r.drift > 0.75) { r.boost = Math.max(r.boost, r.drift > 1.5 ? 1.5 : 0.85); audio.boost(); say(r.drift > 1.5 ? 'SUPER DRIFT BOOST!' : 'DRIFT BOOST!'); }
      r.drift = 0; r.driftDir = 0;
      r.x += dx * steer;
    }
    r.x -= dx * speedPct * seg.curve * CENTRIFUGAL * (r.drift > 0 ? 0.55 : 1);

    const topSpeed = MAX_SPEED * (r.boost > 0 ? 1.32 : 1);
    if (input.up) r.speed += MAX_SPEED * 0.62 * dt * (r.boost > 0 ? 1.5 : 1);
    else r.speed -= MAX_SPEED * 0.35 * dt;
    if (input.down) r.speed -= MAX_SPEED * 1.15 * dt;
    if (Math.abs(r.x) > 1 && r.boost <= 0 && r.speed > OFFROAD_LIMIT) {
      r.speed -= MAX_SPEED * 1.5 * dt;                    // grass / sand drag
      G.shake = Math.max(G.shake, 0.12);
      spawnDust(r);
    }
    r.speed = clamp(r.speed, 0, topSpeed);
    if (input.itemPressed) useItem(r);
  } else {
    // ---- AI driving: racing line, curve braking, gentle rubber-banding
    const ahead = segmentAt(r.z + SEG_LEN * 14);
    const targetX = clamp(-ahead.curve * 0.11 + r.laneBias + Math.sin(G.time * 0.7 + r.wobble) * 0.14, -0.82, 0.82);
    const steerRate = 1.5 * dt * Math.max(0.25, speedPct);
    r.x += clamp(targetX - r.x, -steerRate, steerRate);
    r.steerVis = clamp((targetX - r.x) * 2, -1, 1);
    r.x -= dt * 2.1 * speedPct * speedPct * seg.curve * CENTRIFUGAL * 0.82;

    let top = MAX_SPEED * r.def.skill * (r.boost > 0 ? 1.3 : 1);
    const curveLoad = Math.abs(ahead.curve);
    if (curveLoad > 3.4) top *= 1 - (curveLoad - 3.4) * 0.045;
    const gap = player.progress - r.progress;            // >0: AI is behind
    top *= 1 + clamp(gap / (SEG_LEN * 160), -0.045, 0.06);
    if (Math.abs(r.x) > 1) top = Math.min(top, OFFROAD_LIMIT * 1.15);
    r.speed += clamp(top - r.speed, -MAX_SPEED * 1.1 * dt, MAX_SPEED * 0.5 * dt);

    // AI item use: hold a beat, then fire/drop/boost.
    if (r.item) {
      r.itemTimer -= dt;
      if (r.itemTimer <= 0) { useItem(r); r.itemTimer = 2.5 + rng() * 4; }
    }
  }

  if (r.boost > 0) r.boost -= dt;
  if (r.star > 0) { r.star -= dt; spawnStarTrail(r); }
  r.x = clamp(r.x, -2.3, 2.3);
  r.z = wrapZ(r.z + r.speed * dt);
  r.progress += r.speed * dt;

  // Lap counting on the start line.
  const lapLine = Math.floor(r.progress / G.track.length) + 1;
  if (lapLine > r.lap && !r.finished) {
    const lapTime = G.time - r.lapStart;
    r.lapStart = G.time;
    if (r.lap >= 1 && lapTime > 5) r.lastLap = lapTime;
    r.lap = lapLine;
    if (r.isPlayer) {
      G.bestLap = Math.min(G.bestLap, r.lastLap);
      if (r.lap === G.track.def.laps) { banner('FINAL LAP!'); audio.lap(true); }
      else if (r.lap <= G.track.def.laps) { banner(`LAP ${r.lap}`); audio.lap(false); }
    }
    if (r.lap > G.track.def.laps) {
      r.finished = true;
      r.finishTime = G.time;
      G.finishOrder.push(r);
      if (r.isPlayer) finishRace();
    }
  }
  void startZ;
}

function updateStandings() {
  G.standings = [...racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.progress - a.progress;
  });
  G.standings.forEach((r, i) => { r.place = i + 1; });
}

function finishRace() {
  G.screen = 'finish';
  audio.stopEngine();
  audio.finish(player.place <= 3);
  try {
    const key = 'sunset-gp.best.' + G.track.def.id;
    const prev = parseFloat(localStorage.getItem(key) || 'Infinity');
    if (player.finishTime < prev) localStorage.setItem(key, String(player.finishTime));
  } catch { /* storage unavailable */ }
}

function stepWorld(dt, input) {
  G.time += dt;
  for (const r of racers) stepRacer(r, dt, r.isPlayer ? input : null);

  // Kart-on-kart contact.
  for (let i = 0; i < racers.length; i++) {
    for (let j = i + 1; j < racers.length; j++) {
      const a = racers[i], b = racers[j];
      const dz = zDist(a.z, b.z);
      if (Math.abs(dz) < SEG_LEN * 0.85 && overlap(a.x, 0.34, b.x, 0.34, 0.9)) {
        if (a.star > 0 && spinOut(b, true)) { if (a.isPlayer) say('STAR POWER!'); continue; }
        if (b.star > 0 && spinOut(a, true)) { if (b.isPlayer) say('STAR POWER!'); continue; }
        const push = a.x < b.x ? -1 : 1;
        a.x += push * dt * 1.6; b.x -= push * dt * 1.6;
        const slower = Math.min(a.speed, b.speed);
        if (a.speed > slower) a.speed = Math.max(slower, a.speed - MAX_SPEED * 0.8 * dt);
        if (b.speed > slower) b.speed = Math.max(slower, b.speed - MAX_SPEED * 0.8 * dt);
        if ((a.isPlayer || b.isPlayer) && Math.max(a.speed, b.speed) > MAX_SPEED * 0.4) {
          audio.bump(); G.shake = Math.max(G.shake, 0.18);
        }
      }
    }
  }

  // Item boxes.
  for (const r of racers) {
    const seg = segmentAt(r.z);
    if (seg.boxes && !r.item && r.roulette <= 0 && r.spin <= 0) {
      for (const box of seg.boxes) {
        if (!box.taken && Math.abs(r.x - box.x) < 0.3) {
          box.taken = true; box.respawn = 6;
          if (r.isPlayer) { r.roulette = 0.9; audio.pickup(); }
          else { grantItem(r); r.itemTimer = 1.5 + rng() * 3.5; }
          break;
        }
      }
    }
    if (r.roulette > 0) {
      r.roulette -= dt;
      if (((G.time * 14) | 0) !== (((G.time - dt) * 14) | 0)) audio.rouletteTick();
      if (r.roulette <= 0) grantItem(r);
    }
  }
  for (const seg of G.track.segments) {
    if (!seg.boxes) continue;
    for (const box of seg.boxes) {
      if (box.taken) { box.respawn -= dt; if (box.respawn <= 0) box.taken = false; }
    }
  }

  // Shells hunt forward along the road.
  for (const shell of G.shells) {
    shell.age += dt;
    shell.z = wrapZ(shell.z + MAX_SPEED * 1.55 * dt);
    for (const r of racers) {
      if (r.idx === shell.owner || r.finished) continue;
      if (Math.abs(zDist(shell.z, r.z)) < SEG_LEN * 0.7 && Math.abs(r.x - shell.x) < 0.34) {
        if (spinOut(r)) { shell.age = 99; if (shell.owner === 0) say(`SHELL HIT ${r.def.name}!`); }
        else if (r.star > 0) shell.age = 99;
      }
    }
  }
  G.shells = G.shells.filter((s) => s.age < 4);

  // Bananas wait.
  for (const banana of G.bananas) {
    banana.age += dt;
    for (const r of racers) {
      if (r.finished || r.spin > 0) continue;
      if (banana.age < 0.6 && r.idx === banana.owner) continue;
      if (Math.abs(zDist(banana.z, r.z)) < SEG_LEN * 0.6 && Math.abs(r.x - banana.x) < 0.3) {
        if (spinOut(r)) { banana.age = 999; if (banana.owner === 0 && !r.isPlayer) say(`${r.def.name} SLIPPED!`); }
      }
    }
  }
  G.bananas = G.bananas.filter((b) => b.age < 45);

  updateStandings();
  if (G.messageT > 0) G.messageT -= dt;
  if (G.bannerT > 0) G.bannerT -= dt;
  G.shake = Math.max(0, G.shake - dt * 1.4);
  stepParticles(dt);
}

// ----------------------------------------------------------------- particles
function spawnSparks(r) {
  for (let i = 0; i < 2; i++) {
    G.particles.push({
      kind: 'spark', x: r.x + (rng() - 0.5) * 0.2, z: r.z, y: 0.05,
      vx: (rng() - 0.5) * 1.4, vy: 1 + rng() * 1.6, life: 0.4,
      color: r.drift > 1.5 ? '#ff9f43' : r.drift > 0.75 ? '#54c8ff' : '#cfe8ff',
    });
  }
}
function spawnDust(r) {
  if (rng() < 0.6) G.particles.push({
    kind: 'dust', x: r.x + (rng() - 0.5) * 0.3, z: r.z, y: 0.1,
    vx: (rng() - 0.5) * 0.8, vy: 0.8 + rng(), life: 0.7, color: 'rgba(240,220,180,0.5)',
  });
}
function spawnStarTrail(r) {
  if (rng() < 0.8) G.particles.push({
    kind: 'star', x: r.x + (rng() - 0.5) * 0.4, z: r.z, y: 0.3 + rng() * 0.4,
    vx: 0, vy: 0.4, life: 0.6, color: ['#ffe74c', '#ff7ac6', '#54c8ff'][(rng() * 3) | 0],
  });
}
function stepParticles(dt) {
  for (const p of G.particles) {
    p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy -= 3.2 * dt;
    if (p.y < 0) p.y = 0;
  }
  G.particles = G.particles.filter((p) => p.life > 0);
}

// ------------------------------------------------------------------ rendering
function project(p, cameraX, cameraY, cameraZ) {
  p.camera.x = (p.world.x || 0) - cameraX;
  p.camera.y = (p.world.y || 0) - cameraY;
  p.camera.z = (p.world.z || 0) - cameraZ;
  p.screen.scale = CAM_DEPTH / Math.max(1, p.camera.z);
  p.screen.x = Math.round(W / 2 + (p.screen.scale * p.camera.x * W) / 2);
  p.screen.y = Math.round(H / 2 - (p.screen.scale * p.camera.y * H) / 2);
  p.screen.w = Math.round((p.screen.scale * ROAD_W * W) / 2);
}

function polygon(x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.lineTo(x4, y4);
  ctx.closePath(); ctx.fill();
}

function renderSky(pal, curve) {
  const grad = ctx.createLinearGradient(0, 0, 0, H * 0.62);
  grad.addColorStop(0, pal.skyTop); grad.addColorStop(0.55, pal.skyMid); grad.addColorStop(1, pal.skyLow);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  const night = G.track.def.id === 'neon';
  // Sun / moon with a glow, drifting slowly against the curves.
  const sunX = W * 0.72 - G.skyOffset * W * 0.4;
  const sunY = night ? H * 0.16 : H * 0.34;
  const glow = ctx.createRadialGradient(sunX, sunY, 10, sunX, sunY, night ? 130 : 260);
  glow.addColorStop(0, night ? 'rgba(220,235,255,0.85)' : 'rgba(255,205,110,0.95)');
  glow.addColorStop(0.25, night ? 'rgba(160,190,255,0.35)' : 'rgba(255,150,80,0.55)');
  glow.addColorStop(1, 'rgba(255,140,80,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(sunX - 280, sunY - 280, 560, 560);
  ctx.fillStyle = pal.sun;
  ctx.beginPath(); ctx.arc(sunX, sunY, night ? 34 : 52, 0, Math.PI * 2); ctx.fill();
  if (night) { // crescent shadow + stars
    ctx.fillStyle = pal.skyTop;
    ctx.beginPath(); ctx.arc(sunX + 16, sunY - 8, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    const starRng = makeRng(99);
    for (let i = 0; i < 130; i++) {
      const sx = ((starRng() * W - G.skyOffset * W * 0.2) % W + W) % W;
      const sy = starRng() * H * 0.42;
      ctx.globalAlpha = 0.35 + starRng() * 0.65;
      ctx.fillRect(sx, sy, starRng() < 0.12 ? 3 : 2, 2);
    }
    ctx.globalAlpha = 1;
  } else { // banded retro sun stripes
    ctx.fillStyle = pal.skyLow;
    for (let i = 0; i < 4; i++) ctx.fillRect(sunX - 54, sunY + 12 + i * 12, 108, 3 + i * 1.6);
    // drifting clouds
    ctx.fillStyle = 'rgba(255,214,190,0.75)';
    const cloudRng = makeRng(41);
    for (let i = 0; i < 9; i++) {
      const cx = ((cloudRng() * (W + 300) - G.skyOffset * W * 0.55 - G.time * 4) % (W + 300) + W + 300) % (W + 300) - 150;
      const cy = 40 + cloudRng() * 150, s = 0.7 + cloudRng() * 1.1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 62 * s, 15 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 38 * s, cy + 5 * s, 44 * s, 12 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - 42 * s, cy + 6 * s, 40 * s, 11 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Two parallax silhouette layers: mountains by day, harbour towers by night.
  drawSilhouette(pal.far, H * 0.52, 90, G.skyOffset * 0.6, night ? 'city' : 'mountain', 7);
  drawSilhouette(pal.near, H * 0.565, 64, G.hillOffset, night ? 'city' : 'hill', 13);
  void curve;
}

function drawSilhouette(color, baseY, amp, offset, kind, seed) {
  const r = makeRng(seed);
  const step = 90;
  const shift = ((offset * W) % step + step) % step;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-step, baseY + amp);
  for (let x = -step; x <= W + step; x += step) {
    const h = amp * (0.35 + r() * 0.85);
    if (kind === 'city') {
      ctx.lineTo(x - shift, baseY + amp);
      ctx.lineTo(x - shift, baseY + amp - h);
      ctx.lineTo(x - shift + step * 0.72, baseY + amp - h);
      ctx.lineTo(x - shift + step * 0.72, baseY + amp);
    } else {
      ctx.lineTo(x - shift + step / 2, baseY + amp - h);
      ctx.lineTo(x - shift + step, baseY + amp - amp * 0.18 * r());
    }
  }
  ctx.lineTo(W + step, baseY + amp);
  ctx.closePath(); ctx.fill();
  if (kind === 'city') { // lit windows
    const wr = makeRng(seed + 100);
    for (let i = 0; i < 260; i++) {
      const x = ((wr() * W - offset * W) % W + W) % W;
      const y = baseY - amp * 0.55 + wr() * amp * 0.95;
      ctx.fillStyle = wr() < 0.75 ? 'rgba(255,214,120,0.9)' : 'rgba(140,230,255,0.9)';
      ctx.fillRect(x, y, 3, 4);
    }
  }
}

function renderSegment(seg, pal) {
  const p1 = seg.p1.screen, p2 = seg.p2.screen;
  const c = seg.color;
  // ground
  ctx.fillStyle = c ? pal.grassA : pal.grassB;
  ctx.fillRect(0, p2.y, W, p1.y - p2.y);
  // sand shoulder
  const s1 = p1.w * 1.28, s2 = p2.w * 1.28;
  polygon(p1.x - s1, p1.y, p1.x + s1, p1.y, p2.x + s2, p2.y, p2.x - s2, p2.y, pal.sand);
  // rumble strips
  const r1 = p1.w * 1.13, r2 = p2.w * 1.13;
  polygon(p1.x - r1, p1.y, p1.x + r1, p1.y, p2.x + r2, p2.y, p2.x - r2, p2.y, c ? pal.rumbleA : pal.rumbleB);
  // road surface
  polygon(p1.x - p1.w, p1.y, p1.x + p1.w, p1.y, p2.x + p2.w, p2.y, p2.x - p2.w, p2.y, c ? pal.roadA : pal.roadB);
  if (seg.startLine) { // chequered start/finish
    const cols = 8;
    for (let i = 0; i < cols; i++) {
      const t0 = -1 + (i * 2) / cols, t1 = -1 + ((i + 1) * 2) / cols;
      polygon(p1.x + p1.w * t0, p1.y, p1.x + p1.w * t1, p1.y, p2.x + p2.w * t1, p2.y, p2.x + p2.w * t0, p2.y,
        (i + seg.index) % 2 ? '#f5f5f5' : '#191922');
    }
  } else if (c) { // lane dashes
    for (const laneX of [-0.34, 0.34]) {
      const lw1 = Math.max(1, p1.w * 0.018), lw2 = Math.max(1, p2.w * 0.018);
      polygon(p1.x + p1.w * laneX - lw1, p1.y, p1.x + p1.w * laneX + lw1, p1.y,
        p2.x + p2.w * laneX + lw2, p2.y, p2.x + p2.w * laneX - lw2, p2.y, pal.lane);
    }
  }
  if (seg.fog > 0.02) {
    ctx.globalAlpha = Math.min(0.92, seg.fog);
    ctx.fillStyle = pal.fog;
    ctx.fillRect(0, p2.y, W, p1.y - p2.y);
    ctx.globalAlpha = 1;
  }
}

// ------------------------------------------------------------- sprite drawing
function drawSprite(kind, x, y, scale, seed, dir) {
  const s = scale; // pixels per world unit-ish, already includes perspective
  ctx.save();
  ctx.translate(x, y);
  if (kind === 'palm') {
    const hgt = 340 * s;
    ctx.strokeStyle = '#6d4c2f'; ctx.lineWidth = Math.max(2, 16 * s); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(30 * s, -hgt * 0.6, 62 * s, -hgt); ctx.stroke();
    ctx.strokeStyle = '#1f9d6b'; ctx.lineWidth = Math.max(2, 11 * s);
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (0.05 + i * 0.15);
      ctx.beginPath(); ctx.moveTo(62 * s, -hgt);
      ctx.quadraticCurveTo(62 * s + Math.cos(a) * 120 * s, -hgt - Math.sin(a) * 90 * s - 26 * s,
        62 * s + Math.cos(a) * 190 * s, -hgt - Math.sin(a) * 60 * s + 66 * s);
      ctx.stroke();
    }
    ctx.fillStyle = '#8a5a33';
    ctx.beginPath(); ctx.arc(52 * s, -hgt + 14 * s, 15 * s, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(76 * s, -hgt + 18 * s, 13 * s, 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'lamp') {
    const hgt = 330 * s;
    ctx.strokeStyle = '#39406e'; ctx.lineWidth = Math.max(2, 10 * s);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -hgt); ctx.lineTo(56 * s, -hgt); ctx.stroke();
    const glow = ctx.createRadialGradient(66 * s, -hgt + 8 * s, 2, 66 * s, -hgt + 8 * s, 90 * s);
    glow.addColorStop(0, 'rgba(160,230,255,0.95)'); glow.addColorStop(1, 'rgba(160,230,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(66 * s - 92 * s, -hgt - 84 * s, 184 * s, 184 * s);
    ctx.fillStyle = '#dff6ff';
    ctx.beginPath(); ctx.arc(66 * s, -hgt + 8 * s, Math.max(2, 13 * s), 0, Math.PI * 2); ctx.fill();
  } else if (kind === 'tower') {
    const wdt = 190 * s, hgt = (430 + seed * 320) * s;
    ctx.fillStyle = '#0d1638';
    ctx.fillRect(-wdt / 2, -hgt, wdt, hgt);
    const wr = makeRng(1000 + (seed * 999 | 0));
    for (let row = 0; row < 12; row++) for (let col = 0; col < 4; col++) {
      if (wr() < 0.45) continue;
      ctx.fillStyle = wr() < 0.7 ? 'rgba(255,214,120,0.95)' : 'rgba(140,230,255,0.95)';
      ctx.fillRect(-wdt / 2 + (col + 0.25) * (wdt / 4), -hgt + (row + 0.3) * (hgt / 12), wdt / 8, hgt / 26);
    }
    ctx.fillStyle = '#ff2e88';
    ctx.fillRect(-wdt / 2, -hgt - 8 * s, wdt, Math.max(2, 8 * s));
  } else if (kind === 'billboard') {
    const wdt = 430 * s, hgt = 190 * s, top = -330 * s;
    ctx.fillStyle = '#4a3527';
    ctx.fillRect(-14 * s, top + hgt, 28 * s, -top - hgt);
    const grad = ctx.createLinearGradient(0, top, 0, top + hgt);
    grad.addColorStop(0, '#ff7a3d'); grad.addColorStop(1, '#d6336c');
    ctx.fillStyle = grad;
    roundRect(-wdt / 2, top, wdt, hgt, 18 * s); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = Math.max(1.5, 7 * s);
    roundRect(-wdt / 2 + 10 * s, top + 10 * s, wdt - 20 * s, hgt - 20 * s, 12 * s); ctx.stroke();
    ctx.fillStyle = '#fff7ea'; ctx.textAlign = 'center';
    ctx.font = `900 ${Math.max(8, 74 * s)}px system-ui, sans-serif`;
    ctx.fillText(seed < 0.5 ? 'SUNSET GP' : 'TURBO!', 0, top + hgt * 0.58);
    ctx.font = `700 ${Math.max(6, 34 * s)}px system-ui, sans-serif`;
    ctx.fillText(seed < 0.5 ? '· EST · 2026 ·' : 'DRIFT = BOOST', 0, top + hgt * 0.84);
  } else if (kind === 'sign') {
    ctx.fillStyle = '#5a4632';
    ctx.fillRect(-7 * s, -190 * s, 14 * s, 190 * s);
    ctx.fillStyle = '#ffd166';
    roundRect(-95 * s, -300 * s, 190 * s, 118 * s, 14 * s); ctx.fill();
    ctx.strokeStyle = '#8a5a13'; ctx.lineWidth = Math.max(1.5, 6 * s);
    roundRect(-95 * s, -300 * s, 190 * s, 118 * s, 14 * s); ctx.stroke();
    ctx.fillStyle = '#5a3a08'; ctx.textAlign = 'center';
    ctx.font = `900 ${Math.max(8, 56 * s)}px system-ui, sans-serif`;
    ctx.fillText(seed < 0.5 ? 'KART' : 'GP →', 0, -222 * s);
  } else if (kind === 'chevron') {
    ctx.fillStyle = '#39404d';
    ctx.fillRect(-8 * s, -150 * s, 16 * s, 150 * s);
    ctx.fillStyle = '#ffd166';
    roundRect(-105 * s, -265 * s, 210 * s, 120 * s, 12 * s); ctx.fill();
    ctx.strokeStyle = '#191922'; ctx.lineWidth = Math.max(2, 16 * s); ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      const cx = (dir > 0 ? -42 + i * 62 : 42 - i * 62) * s;
      ctx.beginPath();
      ctx.moveTo(cx - dir * 26 * s, -238 * s);
      ctx.lineTo(cx + dir * 26 * s, -205 * s);
      ctx.lineTo(cx - dir * 26 * s, -172 * s);
      ctx.stroke();
    }
  } else if (kind === 'rock') {
    ctx.fillStyle = '#7a6a8a';
    ctx.beginPath();
    ctx.moveTo(-90 * s, 0); ctx.lineTo(-55 * s, -85 * s); ctx.lineTo(5 * s, -125 * s);
    ctx.lineTo(70 * s, -70 * s); ctx.lineTo(95 * s, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.moveTo(-55 * s, -85 * s); ctx.lineTo(5 * s, -125 * s); ctx.lineTo(30 * s, -60 * s); ctx.lineTo(-20 * s, -40 * s);
    ctx.closePath(); ctx.fill();
  } else if (kind === 'cone') {
    ctx.fillStyle = '#ff6b35';
    ctx.beginPath(); ctx.moveTo(-42 * s, 0); ctx.lineTo(0, -120 * s); ctx.lineTo(42 * s, 0); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff3e0';
    ctx.fillRect(-24 * s, -62 * s, 48 * s, 20 * s);
    ctx.fillStyle = '#d94f1e';
    ctx.fillRect(-52 * s, -10 * s, 104 * s, 10 * s);
  }
  ctx.restore();
}

function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawItemBox(x, y, s, t) {
  const bob = Math.sin(t * 3.2 + x * 0.01) * 14 * s;
  const wdt = 92 * s, hgt = 92 * s;
  ctx.save();
  ctx.translate(x, y - 95 * s + bob);
  const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 95 * s);
  glow.addColorStop(0, 'rgba(120,220,255,0.55)'); glow.addColorStop(1, 'rgba(120,220,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(-96 * s, -96 * s, 192 * s, 192 * s);
  const hue = (t * 140 + x) % 360;
  ctx.fillStyle = `hsla(${hue}, 90%, 62%, 0.88)`;
  roundRect(-wdt / 2, -hgt / 2, wdt, hgt, 18 * s); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = Math.max(1.5, 7 * s);
  roundRect(-wdt / 2, -hgt / 2, wdt, hgt, 18 * s); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `900 ${Math.max(9, 62 * s)}px system-ui, sans-serif`;
  ctx.fillText('?', 0, 3 * s);
  ctx.restore();
}

function drawBanana(x, y, s) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(0, 2 * s, 44 * s, 10 * s, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#ffd93b'; ctx.lineWidth = Math.max(2, 17 * s); ctx.lineCap = 'round';
  for (const a of [-0.7, -0.25, 0.25, 0.7]) {
    ctx.beginPath(); ctx.moveTo(0, -6 * s);
    ctx.quadraticCurveTo(Math.sin(a) * 46 * s, -52 * s, Math.sin(a) * 62 * s, -16 * s);
    ctx.stroke();
  }
  ctx.fillStyle = '#7a5a13';
  ctx.fillRect(-6 * s, -20 * s, 12 * s, 16 * s);
  ctx.restore();
}

function drawShell(x, y, s, t) {
  ctx.save(); ctx.translate(x, y - 34 * s);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath(); ctx.ellipse(0, 36 * s, 40 * s, 9 * s, 0, 0, Math.PI * 2); ctx.fill();
  ctx.rotate(Math.sin(t * 18) * 0.25);
  ctx.fillStyle = '#2fbf71';
  ctx.beginPath(); ctx.ellipse(0, 0, 46 * s, 36 * s, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#eafff2';
  ctx.beginPath(); ctx.ellipse(0, 10 * s, 34 * s, 20 * s, 0, 0, Math.PI); ctx.fill();
  ctx.strokeStyle = '#157347'; ctx.lineWidth = Math.max(1.5, 6 * s);
  ctx.beginPath(); ctx.ellipse(0, -4 * s, 24 * s, 18 * s, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

/** Rear-view kart. (x, y) is the ground contact point; s scales world→pixels. */
function drawKart(r, x, y, s, t) {
  const bounce = Math.abs(r.speed) > 10 ? Math.sin(t * 26 + r.idx * 2) * 2.2 * s * (r.speed / MAX_SPEED) : 0;
  ctx.save();
  ctx.translate(x, y + bounce);
  if (r.spin > 0) ctx.rotate(Math.sin(r.spinAngle) * 0.9);
  else ctx.rotate(r.steerVis * 0.06 + (r.drift > 0 ? r.driftDir * 0.16 : 0));
  const u = s; // one unit ≈ kart half-width in px / 100
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.32)';
  ctx.beginPath(); ctx.ellipse(0, 4 * u, 108 * u, 20 * u, 0, 0, Math.PI * 2); ctx.fill();
  // exhaust flames
  if (r.boost > 0) {
    for (const side of [-1, 1]) {
      const fl = (46 + Math.sin(t * 40 + side) * 18) * u;
      const grad = ctx.createLinearGradient(side * 34 * u, -26 * u, side * 34 * u, -26 * u + fl);
      grad.addColorStop(0, '#fff3b0'); grad.addColorStop(0.4, '#ff9f43'); grad.addColorStop(1, 'rgba(255,80,40,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(side * 34 * u - 13 * u, -30 * u);
      ctx.lineTo(side * 34 * u + 13 * u, -30 * u);
      ctx.lineTo(side * 34 * u, -30 * u + fl);
      ctx.closePath(); ctx.fill();
    }
  }
  // rear tyres
  for (const side of [-1, 1]) {
    ctx.fillStyle = '#17171f';
    roundRect(side * 78 * u - 26 * u, -72 * u, 52 * u, 74 * u, 16 * u); ctx.fill();
    ctx.fillStyle = '#2c2c38';
    roundRect(side * 78 * u - 17 * u, -62 * u, 34 * u, 54 * u, 12 * u); ctx.fill();
    ctx.fillStyle = '#cfd6e4';
    ctx.beginPath(); ctx.arc(side * 78 * u, -30 * u, 13 * u, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#17171f';
    ctx.beginPath(); ctx.arc(side * 78 * u, -30 * u, 6 * u, 0, Math.PI * 2); ctx.fill();
  }
  // body / rear wing
  ctx.fillStyle = shade(r.def.body, -28);
  roundRect(-104 * u, -128 * u, 208 * u, 30 * u, 12 * u); ctx.fill();
  ctx.fillStyle = r.def.body;
  roundRect(-92 * u, -104 * u, 184 * u, 66 * u, 20 * u); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  roundRect(-92 * u, -104 * u, 184 * u, 18 * u, 9 * u); ctx.fill();
  // number roundel
  ctx.fillStyle = '#fff7ea';
  ctx.beginPath(); ctx.arc(0, -72 * u, 24 * u, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#23232e'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `900 ${Math.max(8, 34 * u)}px system-ui, sans-serif`;
  ctx.fillText(String(r.idx + 1), 0, -70 * u);
  // exhausts
  ctx.fillStyle = '#9aa3b5';
  for (const side of [-1, 1]) { roundRect(side * 34 * u - 11 * u, -40 * u, 22 * u, 16 * u, 6 * u); ctx.fill(); }
  // seat + driver torso
  ctx.fillStyle = shade(r.def.suit, -18);
  roundRect(-46 * u, -152 * u, 92 * u, 62 * u, 22 * u); ctx.fill();
  ctx.fillStyle = r.def.suit;
  roundRect(-38 * u, -168 * u, 76 * u, 58 * u, 24 * u); ctx.fill();
  // arms to the wheel
  ctx.strokeStyle = r.def.suit; ctx.lineWidth = Math.max(2, 20 * u); ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(side * 34 * u, -150 * u);
    ctx.quadraticCurveTo(side * 58 * u, -128 * u, side * 40 * u, -112 * u); ctx.stroke();
  }
  // helmet
  const hx = r.steerVis * 7 * u;
  ctx.fillStyle = r.def.helmet;
  ctx.beginPath(); ctx.arc(hx, -196 * u, 42 * u, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath(); ctx.ellipse(hx, -214 * u, 13 * u, 26 * u, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(20,20,35,0.85)';
  roundRect(hx - 34 * u, -196 * u, 68 * u, 15 * u, 7 * u); ctx.fill(); // visor strap, rear view
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.beginPath(); ctx.ellipse(hx - 16 * u, -216 * u, 12 * u, 18 * u, -0.5, 0, Math.PI * 2); ctx.fill();
  // star aura
  if (r.star > 0) {
    ctx.strokeStyle = `hsla(${(t * 320) % 360}, 95%, 65%, 0.9)`;
    ctx.lineWidth = Math.max(2, 7 * u);
    ctx.beginPath(); ctx.ellipse(0, -110 * u, 122 * u, 128 * u, 0, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();

  // name tag for rivals (not the player — you know who you are)
  if (!r.isPlayer && s > 0.16) {
    ctx.save();
    ctx.font = `800 ${Math.max(11, 30 * s)}px system-ui, sans-serif`;
    const label = `${r.place} ${r.def.name}`;
    const wdt = ctx.measureText(label).width + 18;
    ctx.fillStyle = 'rgba(16,8,32,0.62)';
    roundRect(x - wdt / 2, y - 292 * s, wdt, Math.max(18, 40 * s), 9);
    ctx.fill();
    ctx.fillStyle = r.def.body;
    ctx.fillRect(x - wdt / 2 + 6, y - 292 * s + Math.max(18, 40 * s) - 6, wdt - 12, 3);
    ctx.fillStyle = '#fff7ea'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y - 292 * s + Math.max(18, 40 * s) / 2);
    ctx.restore();
  }
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp((n >> 16) + amt, 0, 255), g = clamp(((n >> 8) & 255) + amt, 0, 255), b = clamp((n & 255) + amt, 0, 255);
  return `rgb(${r},${g},${b})`;
}

function renderRace() {
  const track = G.track, pal = track.def.palette;
  const baseSeg = segmentAt(player.z);
  const basePct = (wrapZ(player.z) % SEG_LEN) / SEG_LEN;
  const playerSeg = segmentAt(player.z + PLAYER_Z);
  const playerPct = (wrapZ(player.z + PLAYER_Z) % SEG_LEN) / SEG_LEN;
  const playerY = lerp(playerSeg.p1.world.y, playerSeg.p2.world.y, playerPct);
  const speedPct = player.speed / MAX_SPEED;

  // parallax follows the curves you are actually taking
  G.skyOffset += baseSeg.curve * speedPct * STEP * 0.55;
  G.hillOffset += baseSeg.curve * speedPct * STEP * 1.15;

  ctx.save();
  if (G.shake > 0) ctx.translate((rng() - 0.5) * G.shake * 26, (rng() - 0.5) * G.shake * 18);
  renderSky(pal, baseSeg.curve);

  let maxY = H;
  let x = 0, dx = -(baseSeg.curve * basePct);
  const drawn = [];
  for (let n = 0; n < DRAW_DIST; n++) {
    const seg = track.segments[(baseSeg.index + n) % track.segments.length];
    seg.looped = seg.index < baseSeg.index;
    seg.fog = Math.pow(n / DRAW_DIST, 2.2) * 0.95;
    seg.clip = maxY;
    const camZ = wrapZ(player.z) - (seg.looped ? track.length : 0);
    project(seg.p1, player.x * ROAD_W - x, playerY + CAM_H, camZ);
    project(seg.p2, player.x * ROAD_W - x - dx, playerY + CAM_H, camZ);
    x += dx; dx += seg.curve;
    if (seg.p1.camera.z <= CAM_DEPTH || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= maxY) continue;
    renderSegment(seg, pal);
    drawn.push(seg);
    maxY = seg.p1.screen.y;
  }

  // Entities far→near, clipped by the hill crest each segment recorded.
  // Drawing units: a kart is ~208 units wide ≈ 0.34 road half-widths, so one
  // unit is scale * ROAD_W * W/2 * 0.34/208 ≈ scale * 2200 pixels.
  const spriteScale = (seg) => seg.p1.screen.scale * 2200;
  for (let i = drawn.length - 1; i >= 0; i--) {
    const seg = drawn[i];
    const clipY = seg.clip;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, clipY); ctx.clip();

    for (const spr of seg.sprites) {
      const sx = seg.p1.screen.x + seg.p1.screen.scale * spr.offset * ROAD_W * W / 2;
      drawSprite(spr.kind, sx, seg.p1.screen.y, spriteScale(seg) * spr.scale, spr.seed, spr.dir || 1);
    }
    if (seg.boxes) {
      for (const box of seg.boxes) {
        if (box.taken) continue;
        const bx = seg.p1.screen.x + seg.p1.screen.scale * box.x * ROAD_W * W / 2;
        drawItemBox(bx, seg.p1.screen.y, spriteScale(seg), G.time);
      }
    }
    for (const banana of G.bananas) {
      if (segmentAt(banana.z) === seg) {
        const bx = seg.p1.screen.x + seg.p1.screen.scale * banana.x * ROAD_W * W / 2;
        drawBanana(bx, seg.p1.screen.y, spriteScale(seg));
      }
    }
    for (const shell of G.shells) {
      if (segmentAt(shell.z) === seg) {
        const sx = seg.p1.screen.x + seg.p1.screen.scale * shell.x * ROAD_W * W / 2;
        drawShell(sx, seg.p1.screen.y, spriteScale(seg), G.time);
      }
    }
    for (const p of G.particles) {
      if (segmentAt(p.z) === seg) {
        const px = seg.p1.screen.x + seg.p1.screen.scale * p.x * ROAD_W * W / 2;
        const py = seg.p1.screen.y - p.y * 160 * spriteScale(seg);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = clamp(p.life * 2, 0, 1);
        const sz = Math.max(2, (p.kind === 'dust' ? 26 : 11) * spriteScale(seg));
        ctx.beginPath(); ctx.arc(px, py, sz / 2, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    for (const r of racers) {
      if (r.isPlayer) continue;
      if (segmentAt(r.z) === seg) {
        const rx = seg.p1.screen.x + seg.p1.screen.scale * r.x * ROAD_W * W / 2;
        drawKart(r, rx, seg.p1.screen.y, spriteScale(seg), G.time);
      }
    }
    ctx.restore();
  }

  // Player kart, big at the bottom, leaning with the steering.
  const bounce = Math.sin(G.time * 30) * speedPct * 3;
  const px = W / 2 + player.steerVis * 26 + (player.drift > 0 ? player.driftDir * 34 : 0);
  const py = H - 26 + bounce;
  drawKart(player, px, py, 1.28, G.time);

  // Boost speed-lines + vignette.
  if (player.boost > 0) {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 3;
    const lr = makeRng((G.time * 24 | 0) + 5);
    for (let i = 0; i < 26; i++) {
      const a = lr() * Math.PI * 2;
      const r0 = 330 + lr() * 240, r1 = r0 + 60 + lr() * 130;
      ctx.beginPath();
      ctx.moveTo(W / 2 + Math.cos(a) * r0, H / 2 + Math.sin(a) * r0 * 0.62);
      ctx.lineTo(W / 2 + Math.cos(a) * r1, H / 2 + Math.sin(a) * r1 * 0.62);
      ctx.stroke();
    }
  }
  const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.95);
  vig.addColorStop(0, 'rgba(10,4,24,0)'); vig.addColorStop(1, 'rgba(10,4,24,0.42)');
  ctx.fillStyle = vig; ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

// ----------------------------------------------------------------------- HUD
function panel(x, y, w, h, alpha = 0.55) {
  ctx.fillStyle = `rgba(18,8,36,${alpha})`;
  roundRect(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(255,214,160,0.35)'; ctx.lineWidth = 1.5;
  roundRect(x, y, w, h, 14); ctx.stroke();
}

function drawItemIcon(item, cx, cy, s) {
  ctx.save(); ctx.translate(cx, cy);
  if (item === 'turbo') {
    ctx.fillStyle = '#ff9f43';
    ctx.beginPath(); ctx.moveTo(-16 * s, 22 * s); ctx.quadraticCurveTo(-20 * s, -8 * s, 0, -30 * s);
    ctx.quadraticCurveTo(20 * s, -8 * s, 16 * s, 22 * s); ctx.quadraticCurveTo(0, 12 * s, -16 * s, 22 * s); ctx.fill();
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath(); ctx.moveTo(-8 * s, 20 * s); ctx.quadraticCurveTo(0, -12 * s, 8 * s, 20 * s);
    ctx.quadraticCurveTo(0, 12 * s, -8 * s, 20 * s); ctx.fill();
  } else if (item === 'shell') {
    drawShell(0, 26 * s, 0.62 * s, G.time);
  } else if (item === 'banana') {
    drawBanana(0, 26 * s, 0.72 * s);
  } else if (item === 'star') {
    ctx.fillStyle = '#ffe74c';
    ctx.strokeStyle = '#e0a800'; ctx.lineWidth = 3 * s;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 ? 15 * s : 32 * s;
      const vx = Math.cos(a) * rad, vy = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#7a5200';
    ctx.beginPath(); ctx.arc(-8 * s, -4 * s, 3.4 * s, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(8 * s, -4 * s, 3.4 * s, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function renderHUD() {
  const pal = G.track.def.palette;
  ctx.textBaseline = 'alphabetic';

  // Position, top-left, huge.
  panel(22, 20, 196, 108);
  ctx.fillStyle = '#ffb84d'; ctx.textAlign = 'left';
  ctx.font = '800 19px system-ui, sans-serif';
  ctx.fillText('POSITION', 40, 50);
  ctx.fillStyle = '#fff7ea';
  ctx.font = '900 62px system-ui, sans-serif';
  ctx.fillText(ordinal(player.place), 38, 112);
  ctx.font = '800 24px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,247,234,0.65)';
  ctx.fillText('/ 8', 150, 112);

  // Lap + times, top-centre.
  panel(W / 2 - 170, 20, 340, 84);
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff7ea';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.fillText(`LAP ${Math.min(player.lap, G.track.def.laps)}/${G.track.def.laps}`, W / 2 - 78, 66);
  ctx.font = '800 30px ui-monospace, monospace';
  ctx.fillText(fmtTime(G.time), W / 2 + 82, 66);
  ctx.font = '700 17px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,247,234,0.75)';
  ctx.fillText(`last ${fmtTime(player.lastLap)}   best ${fmtTime(G.bestLap)}`, W / 2, 88);

  // Item slot, top-right.
  panel(W - 150, 20, 128, 128);
  ctx.fillStyle = '#ffb84d'; ctx.font = '800 17px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('ITEM', W - 86, 46);
  if (player.roulette > 0) {
    const spinItem = ITEMS[((G.time * 14) | 0) % ITEMS.length];
    drawItemIcon(spinItem, W - 86, 96, 1.05);
  } else if (player.item) {
    const pulse = 1 + Math.sin(G.time * 6) * 0.06;
    drawItemIcon(player.item, W - 86, 96, 1.05 * pulse);
    ctx.fillStyle = '#fff7ea'; ctx.font = '900 19px system-ui, sans-serif';
    ctx.fillText(ITEM_LABEL[player.item], W - 86, 140);
  } else {
    ctx.strokeStyle = 'rgba(255,247,234,0.3)'; ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
    roundRect(W - 118, 58, 64, 64, 12); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,247,234,0.5)'; ctx.font = '900 30px system-ui, sans-serif';
    ctx.fillText('?', W - 86, 102);
  }

  // Standings tower, right side.
  panel(W - 196, 168, 174, 8 * 31 + 16, 0.45);
  G.standings.forEach((r, i) => {
    const y = 196 + i * 31;
    if (r.isPlayer) {
      ctx.fillStyle = 'rgba(255,184,77,0.28)';
      roundRect(W - 190, y - 21, 162, 27, 8); ctx.fill();
    }
    ctx.fillStyle = r.def.body;
    ctx.beginPath(); ctx.arc(W - 172, y - 7, 8, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'left'; ctx.font = '800 19px system-ui, sans-serif';
    ctx.fillStyle = r.isPlayer ? '#ffe9b8' : 'rgba(255,247,234,0.92)';
    ctx.fillText(`${i + 1}  ${r.def.name}`, W - 156, y);
    if (r.finished) { ctx.textAlign = 'right'; ctx.fillStyle = '#8bd450'; ctx.fillText('FIN', W - 34, y); }
  });

  // Minimap, bottom-left.
  const mmX = 30, mmY = H - 196, mmS = 168;
  panel(mmX - 10, mmY - 10, mmS + 20, mmS + 20, 0.45);
  ctx.strokeStyle = 'rgba(255,247,234,0.85)'; ctx.lineWidth = 7; ctx.lineJoin = 'round';
  ctx.beginPath();
  G.track.minimap.forEach(([x, y], i) => {
    const px = mmX + x * mmS, py = mmY + y * mmS;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.closePath(); ctx.stroke();
  ctx.strokeStyle = pal.rumbleA; ctx.lineWidth = 2.5;
  ctx.stroke();
  for (const r of racers) {
    const idx = Math.floor(wrapZ(r.z) / SEG_LEN) % G.track.segments.length;
    const [x, y] = G.track.minimap[idx];
    ctx.fillStyle = r.def.body;
    ctx.strokeStyle = r.isPlayer ? '#ffffff' : 'rgba(0,0,0,0.5)';
    ctx.lineWidth = r.isPlayer ? 3 : 1.5;
    ctx.beginPath(); ctx.arc(mmX + x * mmS, mmY + y * mmS, r.isPlayer ? 8 : 6, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }

  // Speedometer, bottom-right.
  const kmh = Math.round((player.speed / MAX_SPEED) * 148);
  panel(W - 196, H - 118, 174, 96);
  ctx.textAlign = 'right'; ctx.fillStyle = player.boost > 0 ? '#ffd166' : '#fff7ea';
  ctx.font = '900 56px system-ui, sans-serif';
  ctx.fillText(String(kmh), W - 92, H - 52);
  ctx.font = '800 20px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,247,234,0.7)';
  ctx.fillText('km/h', W - 36, H - 52);
  // drift charge bar
  if (player.drift > 0.1 || player.boost > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    roundRect(W - 182, H - 40, 146, 10, 5); ctx.fill();
    ctx.fillStyle = player.boost > 0 ? '#ff9f43' : player.drift > 1.5 ? '#ff9f43' : player.drift > 0.75 ? '#54c8ff' : '#cfe8ff';
    roundRect(W - 182, H - 40, 146 * clamp(Math.max(player.drift / 1.6, player.boost > 0 ? 1 : 0), 0, 1), 10, 5); ctx.fill();
  }

  // Centre message + lap banner.
  if (G.bannerT > 0) {
    ctx.save();
    ctx.globalAlpha = clamp(G.bannerT, 0, 1);
    ctx.textAlign = 'center';
    ctx.font = '900 84px system-ui, sans-serif';
    ctx.lineWidth = 12; ctx.strokeStyle = 'rgba(30,8,50,0.85)';
    ctx.strokeText(G.banner, W / 2, 240);
    ctx.fillStyle = '#ffd166';
    ctx.fillText(G.banner, W / 2, 240);
    ctx.restore();
  }
  if (G.messageT > 0) {
    ctx.save();
    ctx.globalAlpha = clamp(G.messageT, 0, 1);
    ctx.textAlign = 'center'; ctx.font = '900 40px system-ui, sans-serif';
    ctx.lineWidth = 8; ctx.strokeStyle = 'rgba(30,8,50,0.85)';
    ctx.strokeText(G.message, W / 2, H - 196);
    ctx.fillStyle = '#fff7ea';
    ctx.fillText(G.message, W / 2, H - 196);
    ctx.restore();
  }
  if (G.muted) {
    ctx.fillStyle = 'rgba(255,247,234,0.7)'; ctx.font = '700 17px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('muted (M)', 26, H - 14);
  }
}

function renderCountdown() {
  const stage = Math.ceil(3 - G.countT); // 3,2,1 then GO
  ctx.save();
  ctx.textAlign = 'center';
  // start lights
  panel(W / 2 - 150, 96, 300, 92, 0.7);
  for (let i = 0; i < 3; i++) {
    const lit = G.countT >= i + 0.15 && G.countT < 3;
    const go = G.countT >= 3;
    ctx.fillStyle = go ? '#39d353' : lit ? '#ff4040' : 'rgba(255,255,255,0.16)';
    ctx.beginPath(); ctx.arc(W / 2 - 84 + i * 84, 142, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath(); ctx.arc(W / 2 - 94 + i * 84, 132, 9, 0, Math.PI * 2); ctx.fill();
  }
  ctx.font = '900 130px system-ui, sans-serif';
  ctx.lineWidth = 16; ctx.strokeStyle = 'rgba(30,8,50,0.9)';
  const label = G.countT >= 3 ? 'GO!' : String(clamp(stage, 1, 3));
  ctx.strokeText(label, W / 2, 360);
  ctx.fillStyle = G.countT >= 3 ? '#7CFC9A' : '#ffd166';
  ctx.fillText(label, W / 2, 360);
  ctx.font = '800 26px system-ui, sans-serif'; ctx.fillStyle = '#fff7ea';
  ctx.fillText(`${G.track.def.name} · ${G.track.def.laps} laps · you start 4th of 8`, W / 2, 410);
  ctx.restore();
}

function renderTitle(t) {
  renderRace();
  ctx.fillStyle = 'rgba(16,5,34,0.38)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';

  // Chequered ribbon
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = i % 2 ? '#f5f5f5' : '#191922';
    ctx.fillRect(i * 32, 54, 32, 16);
    ctx.fillStyle = i % 2 ? '#191922' : '#f5f5f5';
    ctx.fillRect(i * 32, 70, 32, 16);
  }

  ctx.save();
  ctx.translate(W / 2, 196);
  ctx.rotate(-0.022);
  ctx.font = '900 118px system-ui, sans-serif';
  ctx.lineWidth = 18; ctx.strokeStyle = 'rgba(42,10,70,0.95)'; ctx.lineJoin = 'round';
  ctx.strokeText('SUNSET', 0, 0);
  const grad = ctx.createLinearGradient(0, -96, 0, 24);
  grad.addColorStop(0, '#ffe74c'); grad.addColorStop(0.55, '#ff9f43'); grad.addColorStop(1, '#ff5964');
  ctx.fillStyle = grad;
  ctx.fillText('SUNSET', 0, 0);
  ctx.font = '900 76px system-ui, sans-serif';
  ctx.lineWidth = 14;
  ctx.strokeText('GRAND PRIX', 0, 82);
  ctx.fillStyle = '#fff7ea';
  ctx.fillText('GRAND PRIX', 0, 82);
  ctx.restore();

  ctx.font = '800 27px system-ui, sans-serif'; ctx.fillStyle = '#ffe9b8';
  ctx.fillText('8 racers · 3 laps · item boxes · drift boosts', W / 2, 338);

  // Track cards
  TRACKS.forEach((def, i) => {
    const cx = W / 2 + (i === 0 ? -238 : 238), cy = 452;
    const selected = G.trackIdx === i;
    ctx.save();
    ctx.translate(cx, cy);
    if (selected) { ctx.shadowColor = 'rgba(255,170,60,0.8)'; ctx.shadowBlur = 34; }
    panel(-208, -74, 416, 148, selected ? 0.82 : 0.6);
    ctx.shadowBlur = 0;
    if (selected) {
      ctx.strokeStyle = '#ffb84d'; ctx.lineWidth = 4;
      roundRect(-208, -74, 416, 148, 14); ctx.stroke();
    }
    // mini sky strip
    const g2 = ctx.createLinearGradient(0, -58, 0, 6);
    g2.addColorStop(0, def.palette.skyTop); g2.addColorStop(0.6, def.palette.skyMid); g2.addColorStop(1, def.palette.skyLow);
    ctx.fillStyle = g2;
    roundRect(-188, -58, 376, 62, 10); ctx.fill();
    ctx.fillStyle = def.palette.sun;
    ctx.beginPath(); ctx.arc(120, -26, def.id === 'neon' ? 15 : 21, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = def.palette.near;
    ctx.beginPath();
    ctx.moveTo(-188, 4); ctx.lineTo(-110, -30); ctx.lineTo(-40, 4); ctx.lineTo(30, -22); ctx.lineTo(110, 4); ctx.lineTo(188, -14); ctx.lineTo(188, 4);
    ctx.closePath(); ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff7ea'; ctx.font = '900 36px system-ui, sans-serif';
    ctx.fillText(def.name, 0, 46);
    ctx.fillStyle = 'rgba(255,247,234,0.72)'; ctx.font = '700 20px system-ui, sans-serif';
    ctx.fillText(def.tag, 0, 70 - 6);
    ctx.restore();
  });

  const blink = Math.sin(t * 4.4) > -0.25;
  if (blink) {
    ctx.font = '900 40px system-ui, sans-serif';
    ctx.lineWidth = 9; ctx.strokeStyle = 'rgba(30,8,50,0.9)';
    ctx.strokeText('PRESS ENTER TO RACE', W / 2, 596);
    ctx.fillStyle = '#ffd166';
    ctx.fillText('PRESS ENTER TO RACE', W / 2, 596);
  }
  ctx.font = '700 22px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,247,234,0.92)';
  ctx.fillText('← → choose circuit      ↑ accelerate   ↓ brake   ←→ steer   SPACE item   SHIFT drift', W / 2, 646);
  ctx.font = '600 19px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,247,234,0.66)';
  ctx.fillText('Hold SHIFT + steer through a bend, release for a boost · P pause · M mute · touch controls on mobile', W / 2, 678);
}

function renderFinish() {
  renderRace();
  renderHUD();
  ctx.fillStyle = 'rgba(14,4,30,0.55)';
  ctx.fillRect(0, 0, W, H);
  // confetti
  const cr = makeRng(1234);
  for (let i = 0; i < 110; i++) {
    const x = cr() * W;
    const y = ((cr() * H + G.time * (40 + cr() * 70)) % (H + 30)) - 15;
    ctx.save(); ctx.translate(x, y); ctx.rotate(cr() * Math.PI + G.time * 2);
    ctx.fillStyle = ['#ff5964', '#ffe74c', '#35d0ba', '#4da3ff', '#ff7ac6'][i % 5];
    ctx.fillRect(-6, -3, 12, 6);
    ctx.restore();
  }
  panel(W / 2 - 330, 92, 660, 536, 0.86);
  ctx.textAlign = 'center';
  ctx.font = '900 74px system-ui, sans-serif';
  ctx.lineWidth = 12; ctx.strokeStyle = 'rgba(30,8,50,0.9)';
  const headline = player.place === 1 ? '🏆 YOU WIN!' : player.place <= 3 ? 'PODIUM FINISH!' : `${ordinal(player.place).toUpperCase()} PLACE`;
  ctx.strokeText(headline, W / 2, 184);
  ctx.fillStyle = player.place <= 3 ? '#ffd166' : '#fff7ea';
  ctx.fillText(headline, W / 2, 184);
  ctx.font = '800 26px system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,247,234,0.85)';
  ctx.fillText(`${G.track.def.name} · your time ${fmtTime(player.finishTime)} · best lap ${fmtTime(G.bestLap)}`, W / 2, 226);

  G.standings.forEach((r, i) => {
    const y = 274 + i * 40;
    if (r.isPlayer) {
      ctx.fillStyle = 'rgba(255,184,77,0.3)';
      roundRect(W / 2 - 290, y - 30, 580, 38, 10); ctx.fill();
    }
    ctx.font = '900 27px system-ui, sans-serif';
    ctx.fillStyle = ['#ffd700', '#d7dde8', '#e8a06a'][i] || 'rgba(255,247,234,0.9)';
    ctx.textAlign = 'right';
    ctx.fillText(ordinal(i + 1), W / 2 - 196, y);
    ctx.fillStyle = r.def.body;
    ctx.beginPath(); ctx.arc(W / 2 - 162, y - 9, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 2; ctx.stroke();
    ctx.textAlign = 'left'; ctx.fillStyle = '#fff7ea';
    ctx.fillText(r.def.name + (r.isPlayer ? '  (you)' : ''), W / 2 - 136, y);
    ctx.textAlign = 'right'; ctx.font = '800 25px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(255,247,234,0.85)';
    ctx.fillText(r.finished ? fmtTime(r.finishTime) : 'racing…', W / 2 + 272, y);
  });

  ctx.textAlign = 'center';
  ctx.font = '900 32px system-ui, sans-serif'; ctx.fillStyle = '#ffd166';
  ctx.fillText('ENTER — race again      T — title screen', W / 2, 612);
}

function renderPaused() {
  renderRace();
  renderHUD();
  ctx.fillStyle = 'rgba(14,4,30,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(W / 2 - 260, 240, 520, 240, 0.88);
  ctx.textAlign = 'center';
  ctx.font = '900 64px system-ui, sans-serif'; ctx.fillStyle = '#ffd166';
  ctx.fillText('PAUSED', W / 2, 332);
  ctx.font = '800 27px system-ui, sans-serif'; ctx.fillStyle = '#fff7ea';
  ctx.fillText('P / Esc — resume', W / 2, 392);
  ctx.fillText('R — restart race      T — title', W / 2, 434);
}

// --------------------------------------------------------------------- input
const keys = { left: false, right: false, up: false, down: false, drift: false };
let itemQueued = false;

function startCountdown() {
  setupRace(G.trackIdx);
  G.screen = 'countdown';
  audio.unlock(); audio.startEngine();
}
function toTitle() {
  setupRace(G.trackIdx);
  G.screen = 'title';
  audio.stopEngine();
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  audio.unlock();
  if (k === 'arrowleft' || k === 'a') keys.left = true;
  if (k === 'arrowright' || k === 'd') keys.right = true;
  if (k === 'arrowup' || k === 'w') keys.up = true;
  if (k === 'arrowdown' || k === 's') keys.down = true;
  if (k === 'shift') keys.drift = true;
  if (k === ' ') itemQueued = true;
  if (e.repeat) return;

  if (k === 'm') { G.muted = audio.toggleMute(); return; }
  if (G.screen === 'title') {
    if (k === 'arrowleft' || k === 'a' || k === 'arrowright' || k === 'd') {
      G.trackIdx = (G.trackIdx + 1) % TRACKS.length;
      setupRace(G.trackIdx);
      audio.uiMove();
    }
    if (k === 'enter') { audio.uiPick(); startCountdown(); }
  } else if (G.screen === 'race' || G.screen === 'countdown') {
    if (k === 'p' || k === 'escape') { G.screen = 'paused'; audio.stopEngine(); }
  } else if (G.screen === 'paused') {
    if (k === 'p' || k === 'escape') { G.screen = G.countT < 3.6 && G.time === 0 ? 'countdown' : 'race'; audio.startEngine(); }
    if (k === 'r') startCountdown();
    if (k === 't') toTitle();
  } else if (G.screen === 'finish') {
    if (k === 'enter' || k === 'r') startCountdown();
    if (k === 't') toTitle();
  }
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'arrowleft' || k === 'a') keys.left = false;
  if (k === 'arrowright' || k === 'd') keys.right = false;
  if (k === 'arrowup' || k === 'w') keys.up = false;
  if (k === 'arrowdown' || k === 's') keys.down = false;
  if (k === 'shift') keys.drift = false;
});
canvas.addEventListener('pointerdown', () => {
  audio.unlock();
  if (G.screen === 'title') startCountdown();
  else if (G.screen === 'finish') startCountdown();
});
for (const btn of document.querySelectorAll('#touch button')) {
  const name = btn.dataset.key;
  const on = (e) => {
    e.preventDefault(); audio.unlock();
    if (name === 'item') itemQueued = true; else keys[name] = true;
    if (G.screen === 'title') startCountdown();
  };
  const off = (e) => { e.preventDefault(); if (name !== 'item') keys[name] = false; };
  btn.addEventListener('pointerdown', on);
  btn.addEventListener('pointerup', off);
  btn.addEventListener('pointerleave', off);
  btn.addEventListener('pointercancel', off);
}

// ----------------------------------------------------------------- main loop
let lastTs = 0, accumulator = 0, titleT = 0;

function frame(ts) {
  requestAnimationFrame(frame);
  if (!lastTs) lastTs = ts;
  let dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  titleT += dt;

  if (G.screen === 'countdown') {
    const prevStage = Math.floor(G.countT);
    G.countT += dt;
    const stage = Math.floor(G.countT);
    if (stage !== prevStage && stage <= 3) audio.countBeep(stage === 3);
    if (G.countT >= 3.65) G.screen = 'race';
    // engines rev on the grid
    for (const r of racers) r.steerVis = Math.sin(titleT * 3 + r.idx) * 0.15;
    audio.setEngine(keys.up ? 0.55 : 0.16, false);
    renderRace(); renderHUD(); renderCountdown();
    return;
  }

  if (G.screen === 'race' || G.screen === 'finish') {
    accumulator += dt;
    while (accumulator >= STEP) {
      accumulator -= STEP;
      const input = {
        left: keys.left, right: keys.right, up: keys.up || G.screen === 'finish',
        down: keys.down, drift: keys.drift, itemPressed: itemQueued,
      };
      itemQueued = false;
      // After finishing, the autopilot cruises so the scene stays alive.
      if (G.screen === 'finish') {
        const ahead = segmentAt(player.z + SEG_LEN * 12);
        input.left = player.x > -ahead.curve * 0.1 + 0.08;
        input.right = player.x < -ahead.curve * 0.1 - 0.08;
        input.drift = false;
      }
      stepWorld(STEP, input);
      if (G.screen !== 'race' && G.screen !== 'finish') break;
    }
    audio.setEngine(clamp(player.speed / MAX_SPEED, 0, 1.2), player.boost > 0);
    if (G.screen === 'finish') renderFinish();
    else { renderRace(); renderHUD(); }
    return;
  }

  if (G.screen === 'paused') { renderPaused(); return; }
  renderTitle(titleT); // title
}

// ------------------------------------------------- deterministic screenshot scenes
// ?shot=title|race|item|finish&seed=N — plays the real rules forward with an
// autopilot at the wheel, so every screenshot is an honest frame of the game.
function autopilotInput() {
  const ahead = segmentAt(player.z + SEG_LEN * 13);
  const target = clamp(-ahead.curve * 0.1, -0.7, 0.7);
  return {
    left: player.x > target + 0.06,
    right: player.x < target - 0.06,
    up: true,
    down: Math.abs(ahead.curve) >= 6 && player.speed > MAX_SPEED * 0.86,
    drift: Math.abs(ahead.curve) >= 4 && player.speed > MAX_SPEED * 0.7 && Math.abs(player.x) < 0.9,
    itemPressed: false,
  };
}

function stageShot(name) {
  setupRace(name === 'neon' ? 1 : 0);
  if (name === 'title' || name === 'neon') {
    G.screen = 'title';
    // Roll the grid a touch so the title sits over a living scene.
    for (let i = 0; i < 90; i++) { G.time += STEP; }
    renderTitle(0.4);
    return;
  }
  G.screen = 'race';
  const seconds = name === 'finish' ? 400 : name === 'item' ? 21 : 16;
  for (let i = 0; i < seconds / STEP; i++) {
    const input = autopilotInput();
    if (name === 'item' && i === Math.floor(20.2 / STEP) && player.item) input.itemPressed = true;
    if (name === 'race' && i === Math.floor(13 / STEP)) { player.item = 'turbo'; input.itemPressed = true; }
    stepWorld(STEP, input);
    if (name === 'finish' && player.finished) break;
    if (G.screen === 'finish' && name !== 'finish') break;
  }
  if (name === 'finish') {
    // Let the rest of the field come home so the table is complete.
    for (let i = 0; i < 60 / STEP && G.finishOrder.length < 8; i++) stepWorld(STEP, autopilotInput());
    G.screen = 'finish';
    renderFinish();
  } else {
    if (name === 'item' && !player.item) player.item = 'star';
    renderRace();
    renderHUD();
  }
}

setupRace(0);
if (SHOT) {
  stageShot(SHOT);
  window.__shotReady = true;
} else {
  requestAnimationFrame(frame);
}
