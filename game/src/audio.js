// Every sound in Sunset Grand Prix is synthesised with WebAudio — no audio files.
// A little two-stroke engine (saw + square through a low-pass, pitch follows speed),
// countdown beeps, item jingles, boost whooshes, spins, and lap fanfares.

export class KartAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.engine = null;
  }

  /** Browsers only allow audio after a gesture; call this from the first key/click. */
  unlock() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.5;
    return this.muted;
  }

  tone(freq, dur, { type = 'sine', gain = 0.18, slide = 0, delay = 0 } = {}) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  }

  noise(dur, { gain = 0.2, from = 400, to = 2400, delay = 0 } = {}) {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const len = Math.max(1, (dur * this.ctx.sampleRate) | 0);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const filter = this.ctx.createBiquadFilter(); filter.type = 'bandpass'; filter.Q.value = 0.9;
    filter.frequency.setValueAtTime(from, t0);
    filter.frequency.exponentialRampToValueAtTime(to, t0 + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t0);
  }

  /** Start/stop the continuous engine voice; call setEngine every frame with 0..1.2 speed. */
  startEngine() {
    if (!this.ctx || this.engine) return;
    const ctx = this.ctx;
    const saw = ctx.createOscillator(); saw.type = 'sawtooth';
    const square = ctx.createOscillator(); square.type = 'square';
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 700; filter.Q.value = 2;
    const g = ctx.createGain(); g.gain.value = 0.0;
    const squareGain = ctx.createGain(); squareGain.gain.value = 0.5;
    saw.connect(filter); square.connect(squareGain).connect(filter);
    filter.connect(g).connect(this.master);
    saw.start(); square.start();
    this.engine = { saw, square, filter, g };
  }

  setEngine(ratio, boosting) {
    if (!this.engine) return;
    const t = this.ctx.currentTime;
    const base = 55 + ratio * 165 + (boosting ? 35 : 0);
    this.engine.saw.frequency.setTargetAtTime(base, t, 0.05);
    this.engine.square.frequency.setTargetAtTime(base * 0.5 + 2, t, 0.05);
    this.engine.filter.frequency.setTargetAtTime(500 + ratio * 1600, t, 0.08);
    this.engine.g.gain.setTargetAtTime(0.028 + ratio * 0.05, t, 0.09);
  }

  stopEngine() {
    if (!this.engine) return;
    const e = this.engine; this.engine = null;
    e.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
    setTimeout(() => { try { e.saw.stop(); e.square.stop(); } catch { /* already stopped */ } }, 400);
  }

  countBeep(final) { this.tone(final ? 880 : 440, final ? 0.5 : 0.22, { type: 'square', gain: 0.14 }); }
  pickup() { [660, 880, 1320].forEach((f, i) => this.tone(f, 0.14, { type: 'triangle', gain: 0.16, delay: i * 0.07 })); }
  rouletteTick() { this.tone(1180, 0.05, { type: 'square', gain: 0.05 }); }
  boost() { this.noise(0.55, { gain: 0.22, from: 500, to: 3200 }); this.tone(220, 0.5, { type: 'sawtooth', gain: 0.06, slide: 520 }); }
  shellFire() { this.noise(0.3, { gain: 0.16, from: 1800, to: 500 }); }
  bananaDrop() { this.tone(520, 0.18, { type: 'sine', gain: 0.14, slide: -260 }); }
  spin() { this.tone(700, 0.55, { type: 'triangle', gain: 0.18, slide: -520 }); this.noise(0.4, { gain: 0.1, from: 900, to: 300 }); }
  bump() { this.noise(0.12, { gain: 0.18, from: 220, to: 120 }); this.tone(90, 0.14, { type: 'sine', gain: 0.2, slide: -40 }); }
  driftSpark(level) { this.noise(0.09, { gain: 0.05 + level * 0.04, from: 2400, to: 3800 }); }
  star() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => this.tone(f, 0.16, { type: 'square', gain: 0.09, delay: i * 0.09 })); }
  lap(final) {
    const notes = final ? [784, 988, 1175, 1568] : [659, 784, 988];
    notes.forEach((f, i) => this.tone(f, 0.22, { type: 'triangle', gain: 0.16, delay: i * 0.11 }));
  }
  finish(win) {
    const notes = win ? [523, 659, 784, 1047, 1319, 1568] : [392, 370, 349, 330];
    notes.forEach((f, i) => this.tone(f, 0.34, { type: 'triangle', gain: 0.17, delay: i * 0.16 }));
  }
  uiMove() { this.tone(740, 0.06, { type: 'square', gain: 0.06 }); }
  uiPick() { this.tone(990, 0.12, { type: 'square', gain: 0.09 }); }
}
