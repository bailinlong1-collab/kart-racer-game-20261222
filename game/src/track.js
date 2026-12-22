// Circuits for Sunset Grand Prix. A track is a ribbon of segments; each segment
// carries a curve (how hard the road bends), a height (hills), roadside sprites,
// and optionally a row of item boxes. Two circuits share the builder:
//   Sunset Bay  — a coastal loop at golden hour, palms and billboards
//   Neon Harbor — the same ribbon idea at night, lamps and lit towers
// The minimap outline is integrated from the same curves, so it always matches.

export const SEG_LEN = 200;          // world units per segment
export const RUMBLE = 3;             // segments per rumble-strip colour swap
export const ROAD_W = 2100;          // half-width of the road in world units

export const RACERS = [
  { name: 'YOU',   body: '#ff5964', suit: '#ffe74c', helmet: '#ff5964', skill: 1.0 },
  { name: 'MOMO',  body: '#ffb84d', suit: '#7c4dff', helmet: '#ffb84d', skill: 0.9152 },
  { name: 'PICO',  body: '#35d0ba', suit: '#123c69', helmet: '#35d0ba', skill: 0.938 },
  { name: 'SORA',  body: '#4da3ff', suit: '#ffffff', helmet: '#4da3ff', skill: 0.945 },
  { name: 'HANA',  body: '#ff7ac6', suit: '#5b2a86', helmet: '#ff7ac6', skill: 0.93 },
  { name: 'GORO',  body: '#8bd450', suit: '#263238', helmet: '#8bd450', skill: 0.922 },
  { name: 'YUKI',  body: '#e8f4ff', suit: '#4da3ff', helmet: '#bfe3ff', skill: 0.934 },
  { name: 'TAIGA', body: '#9b5de5', suit: '#ffd166', helmet: '#9b5de5', skill: 0.915 },
];

export const TRACKS = [
  {
    id: 'sunset',
    name: 'Sunset Bay',
    tag: 'Coastal loop · golden hour',
    laps: 3,
    palette: {
      skyTop: '#2a1a5e', skyMid: '#b83a6e', skyLow: '#ff9e5e', sun: '#ffd97a',
      far: '#5e2a72', near: '#3c1d55',
      grassA: '#31916f', grassB: '#2c8565', sand: '#f2c98a',
      roadA: '#4a4a55', roadB: '#454550', lane: '#ffe9b8',
      rumbleA: '#e8452c', rumbleB: '#fff3e0', fog: '#ff9e5e',
      water: '#ff8f6b',
    },
    // [enter, hold, leave, curve, hill] — eased road sections
    sections: [
      [30, 30, 30, 0, 0], [40, 40, 40, 2, 12], [30, 30, 30, -3, -8],
      [50, 50, 50, 4, 20], [25, 25, 25, 0, -14], [40, 40, 40, -5, 6],
      [35, 35, 35, 3, 26], [30, 30, 30, -2, -20], [45, 45, 45, 6, 0],
      [30, 30, 30, -4, 14], [40, 40, 40, 1, -10], [35, 35, 35, -6, 8],
      [30, 30, 30, 0, 0],
    ],
    sprites: ['palm', 'palm', 'sign', 'rock', 'palm', 'billboard', 'cone', 'palm'],
  },
  {
    id: 'neon',
    name: 'Neon Harbor',
    tag: 'Night circuit · harbour lights',
    laps: 3,
    palette: {
      skyTop: '#050816', skyMid: '#101b4d', skyLow: '#274b8f', sun: '#f4f7ff',
      far: '#0d1440', near: '#080d2e',
      grassA: '#14204a', grassB: '#101a3e', sand: '#1c2a5e',
      roadA: '#2c2f42', roadB: '#282b3c', lane: '#9be7ff',
      rumbleA: '#00c2ff', rumbleB: '#ff2e88', fog: '#16265c',
      water: '#0e2a5e',
    },
    sections: [
      [30, 30, 30, 0, 0], [35, 35, 35, -4, 8], [45, 45, 45, 5, -6],
      [25, 25, 25, -6, 16], [40, 40, 40, 2, -18], [50, 50, 50, -3, 10],
      [30, 30, 30, 6, 22], [35, 35, 35, -2, -12], [40, 40, 40, 4, 4],
      [30, 30, 30, -5, 18], [35, 35, 35, 0, -8], [30, 30, 30, 3, 0],
    ],
    sprites: ['lamp', 'tower', 'lamp', 'sign', 'tower', 'billboard', 'lamp', 'cone'],
  },
];

const easeIn = (a, b, t) => a + (b - a) * t * t;
const easeInOut = (a, b, t) => a + (b - a) * (-Math.cos(t * Math.PI) / 2 + 0.5);
const lastY = (segs) => (segs.length === 0 ? 0 : segs[segs.length - 1].p2.world.y);

/** Deterministic RNG so ?seed= screenshots and item rolls are reproducible. */
export function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Build a circuit: segments with world points, roadside sprites, item-box rows,
 * and a normalised minimap outline integrated from the curves.
 */
export function buildTrack(def, seed = 1) {
  const rng = makeRng(seed * 7919 + def.id.length);
  const segs = [];
  const addSeg = (curve, y) => {
    const n = segs.length;
    segs.push({
      index: n,
      curve,
      p1: { world: { x: 0, y: lastY(segs), z: n * SEG_LEN }, camera: {}, screen: {} },
      p2: { world: { x: 0, y, z: (n + 1) * SEG_LEN }, camera: {}, screen: {} },
      sprites: [],
      boxes: null,      // [{x, taken, respawn}] when this segment holds item boxes
      color: Math.floor(n / RUMBLE) % 2,
      fog: 0,
      clip: 0,
      looped: false,
    });
  };
  const addRoad = (enter, hold, leave, curve, hill) => {
    const startY = lastY(segs);
    const endY = startY + hill * SEG_LEN;
    const total = enter + hold + leave;
    for (let n = 0; n < enter; n++) addSeg(easeIn(0, curve, n / enter), easeInOut(startY, endY, n / total));
    for (let n = 0; n < hold; n++) addSeg(curve, easeInOut(startY, endY, (enter + n) / total));
    for (let n = 0; n < leave; n++) addSeg(easeInOut(curve, 0, n / leave), easeInOut(startY, endY, (enter + hold + n) / total));
  };

  for (const [enter, hold, leave, curve, hill] of def.sections) addRoad(enter, hold, leave, curve, hill);

  // Flatten the seam so the loop joins smoothly, then mark the start/finish.
  const flat = 24;
  for (let n = 0; n < flat; n++) {
    const seg = segs[segs.length - flat + n];
    seg.p2.world.y = easeInOut(seg.p2.world.y, 0, n / flat);
    if (n + 1 < flat) segs[segs.length - flat + n + 1].p1.world.y = seg.p2.world.y;
  }
  segs[0].p1.world.y = 0;
  for (let n = 0; n < RUMBLE * 2; n++) segs[n].startLine = true;

  // Roadside dressing: alternate sides, denser on straights, signs before bends.
  for (let n = 12; n < segs.length; n += 2) {
    const seg = segs[n];
    if (rng() < 0.72) {
      const kind = def.sprites[(rng() * def.sprites.length) | 0];
      const side = rng() < 0.5 ? -1 : 1;
      seg.sprites.push({ kind, offset: side * (1.7 + rng() * 2.6), scale: 0.8 + rng() * 0.7, seed: rng() });
    }
    if (Math.abs(seg.curve) >= 4 && n % 9 === 0) {
      seg.sprites.push({ kind: 'chevron', offset: Math.sign(seg.curve) * 1.45, scale: 1, seed: rng(), dir: Math.sign(seg.curve) });
    }
  }

  // Item-box rows: five boxes across the road, roughly every ninth of a lap.
  const rows = 9;
  for (let r = 0; r < rows; r++) {
    const idx = Math.floor(((r + 0.55) / rows) * segs.length);
    segs[idx].boxes = [-0.72, -0.36, 0, 0.36, 0.72].map((x) => ({ x, taken: false, respawn: 0 }));
  }

  // Minimap: integrate heading from curve, normalise into a unit box.
  const pts = [];
  let heading = 0, mx = 0, my = 0;
  for (const seg of segs) {
    heading += seg.curve * 0.0042;
    mx += Math.sin(heading); my -= Math.cos(heading);
    pts.push([mx, my]);
  }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY) || 1;
  const minimap = pts.map(([x, y]) => [(x - minX) / span, (y - minY) / span]);

  return {
    def,
    segments: segs,
    length: segs.length * SEG_LEN,
    minimap,
    findSegment(z) {
      return segs[Math.floor(z / SEG_LEN) % segs.length];
    },
  };
}
