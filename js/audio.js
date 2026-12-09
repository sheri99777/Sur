// Audio: shared AudioContext, synthesized tanpura drone, harmonium-like guide tone, microphone input.
import { midiToHz, makeDetector, hzToMidi } from './pitch.js';

let ctx = null, master = null;
export function audioCtx() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    master = ctx.createGain(); master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 3;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// ---------- Tanpura ----------
let tanWave = null;
function tanpuraWave(c) {
  if (tanWave) return tanWave;
  const n = 40, re = new Float32Array(n), im = new Float32Array(n);
  for (let h = 1; h < n; h++) {
    // jawari: strong, slowly falling upper partials with a formant bump
    const formant = 1 + 1.6 * Math.exp(-((h - 9) ** 2) / 18);
    im[h] = (formant / Math.pow(h, 0.85)) * (h % 2 ? 1 : 0.8);
  }
  tanWave = c.createPeriodicWave(re, im);
  return tanWave;
}

export class Tanpura {
  constructor() { this.on = false; this.timer = null; this.vol = 0.5; this.saMidi = 54; this.first = 'Pa'; this.out = null; }
  setSa(m) { this.saMidi = m; }
  setVolume(v) { this.vol = v; if (this.out) this.out.gain.setTargetAtTime(v * 0.5, audioCtx().currentTime, 0.1); }
  strings() {
    const sa = this.saMidi;
    const firstOff = { Pa: -5, Ma: -7, Ni: -1 }[this.first] ?? -5;
    return [sa + firstOff, sa, sa, sa - 12];
  }
  pluck(t, midi, dur) {
    const c = audioCtx();
    const f = midiToHz(midi);
    const g = c.createGain(), lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 1.2;
    lp.frequency.setValueAtTime(Math.min(9000, f * 26), t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(400, f * 7), t + dur * 0.9);
    // shimmer: slow wobble of the filter = the "alive" jawari sound
    const lfo = c.createOscillator(), lg = c.createGain();
    lfo.frequency.value = 0.7 + Math.random() * 0.6; lg.gain.value = f * 2.2;
    lfo.connect(lg).connect(lp.frequency);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.6);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const oscs = [0, 3.5].map((det) => {
      const o = c.createOscillator();
      o.setPeriodicWave(tanpuraWave(c)); o.frequency.value = f; o.detune.value = det + (Math.random() - 0.5) * 1.5;
      o.connect(lp); o.start(t); o.stop(t + dur + 0.05); return o;
    });
    lfo.start(t); lfo.stop(t + dur + 0.05);
    lp.connect(g).connect(this.out);
    oscs[0].onended = () => { g.disconnect(); };
  }
  start() {
    if (this.on) return;
    const c = audioCtx();
    this.on = true;
    this.out = c.createGain(); this.out.gain.value = this.vol * 0.5; this.out.connect(master);
    const cycle = 4.6, gapT = [0, 1.05, 2.1, 3.15];
    let next = c.currentTime + 0.05;
    const schedule = () => {
      const now = audioCtx().currentTime;
      while (next < now + 1.5) {
        const s = this.strings();
        s.forEach((m, i) => this.pluck(next + gapT[i], m, 5.2));
        next += cycle;
      }
    };
    schedule();
    this.timer = setInterval(schedule, 400);
  }
  stop() {
    if (!this.on) return;
    this.on = false; clearInterval(this.timer);
    const o = this.out; const c = audioCtx();
    o.gain.setTargetAtTime(0, c.currentTime, 0.15);
    setTimeout(() => o.disconnect(), 1200);
    this.out = null;
  }
}
export const tanpura = new Tanpura();

// ---------- Guide tone (harmonium-like reed) ----------
let reedWave = null;
function reed(c) {
  if (reedWave) return reedWave;
  const n = 24, re = new Float32Array(n), im = new Float32Array(n);
  for (let h = 1; h < n; h++) im[h] = (h % 2 ? 1 : 0.55) / Math.pow(h, 1.05);
  reedWave = c.createPeriodicWave(re, im);
  return reedWave;
}
// play a note; detuneCents lets ear-training make a slightly off note
export function bus() { const c = audioCtx(); const g = c.createGain(); g.connect(master); return g; }
export function playNote(midi, dur = 1, when = 0, { detuneCents = 0, vol = 0.55, dest = null, at = null } = {}) {
  const c = audioCtx();
  const t = at ?? c.currentTime + 0.03 + when;
  const g = c.createGain(), lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 2600; lp.Q.value = 0.6;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol * 0.5, t + 0.06);
  g.gain.setValueAtTime(vol * 0.5, t + Math.max(0.07, dur - 0.12));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  [-4, 4].forEach((d) => {
    const o = c.createOscillator();
    o.setPeriodicWave(reed(c));
    o.frequency.value = midiToHz(midi); o.detune.value = d + detuneCents;
    o.connect(lp); o.start(t); o.stop(t + dur + 0.05);
  });
  lp.connect(g).connect(dest || master);
  return t + dur; // context time when it ends
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Microphone ----------
// Calls onFrame({t, hz, midi, clarity, rms, voiced}) ~50x per second.
export class Mic {
  constructor() { this.stream = null; this.running = false; this.listeners = new Set(); this.noiseFloor = 0.004; }
  async start() {
    if (this.running) return;
    const c = audioCtx();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    this.src = c.createMediaStreamSource(this.stream);
    this.an = c.createAnalyser(); this.an.fftSize = 2048;
    this.src.connect(this.an);
    this.N = 2048; this.buf = new Float32Array(this.N);
    this.det = makeDetector(c.sampleRate, this.N, 65, 1000);
    this.running = true; this.t0 = performance.now();
    this.levels = [];
    const tick = () => {
      if (!this.running) return;
      this.an.getFloatTimeDomainData(this.buf);
      const r = this.det(this.buf);
      // adaptive noise floor from quiet frames
      this.levels.push(r.rms); if (this.levels.length > 150) this.levels.shift();
      const sorted = [...this.levels].sort((a, b) => a - b);
      const floor = Math.max(0.003, sorted[Math.floor(sorted.length * 0.1)] * 2.2);
      const voiced = r.hz > 60 && r.clarity > 0.86 && r.rms > floor;
      const fr = { t: (performance.now() - this.t0) / 1000, hz: r.hz, midi: voiced ? hzToMidi(r.hz) : NaN, clarity: r.clarity, rms: r.rms, voiced };
      this.listeners.forEach((fn) => fn(fr));
    };
    this.iv = setInterval(tick, 20);
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  stop() {
    this.running = false; clearInterval(this.iv);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
  // record raw audio for listen-back
  startRecording() {
    if (!this.stream || !window.MediaRecorder) return false;
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream);
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start();
    return true;
  }
  stopRecording() {
    return new Promise((res) => {
      if (!this.rec || this.rec.state === 'inactive') return res(null);
      this.rec.onstop = () => res(new Blob(this.chunks, { type: this.rec.mimeType }));
      this.rec.stop();
    });
  }
}
export const mic = new Mic();
