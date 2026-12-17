// Pitch detection (McLeod Pitch Method, FFT autocorrelation) + music helpers.
// Shared by the live coach (main thread) and the song extractor (worker).

export const SWARAS = ['Sa', 're', 'Re', 'ga', 'Ga', 'Ma', 'Ma′', 'Pa', 'dha', 'Dha', 'ni', 'Ni'];
export const SWARA_LONG = ['Sa', 'komal Re', 'Re', 'komal Ga', 'Ga', 'Ma', 'tivra Ma', 'Pa', 'komal Dha', 'Dha', 'komal Ni', 'Ni'];
export const WESTERN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const SHUDDHA = [0, 2, 4, 5, 7, 9, 11];

export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const midiName = (m) => {
  const r = Math.round(m);
  return WESTERN[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
};

// Swara label for a pitch (midi float) relative to Sa (midi float).
export function swaraOf(midi, sa) {
  const rel = midi - sa;
  const semi = Math.round(rel);
  const pc = ((semi % 12) + 12) % 12;
  const oct = Math.floor(semi / 12);
  return { semi, pc, oct, cents: (rel - semi) * 100, name: SWARAS[pc], label: swaraLabel(pc, oct) };
}
export function swaraLabel(pc, oct) {
  const n = SWARAS[pc];
  if (oct < 0) return '·'.repeat(-oct) + n;
  if (oct > 0) return n + '·'.repeat(oct);
  return n;
}

// ---- FFT (in place, radix-2) ----
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

// Creates a detector for a fixed window size. Returns detect(buf) -> {hz, clarity, rms} | null
export function makeDetector(sampleRate, size, minHz = 65, maxHz = 1050) {
  let n2 = 1; while (n2 < size * 2) n2 <<= 1;
  const re = new Float64Array(n2), im = new Float64Array(n2), cs = new Float64Array(size + 1);
  const nsdf = new Float64Array(size);
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(size - 2, Math.ceil(sampleRate / minHz));
  return function detect(buf, offset = 0) {
    let mean = 0;
    for (let i = 0; i < size; i++) mean += buf[offset + i];
    mean /= size;
    let energy = 0;
    re.fill(0); im.fill(0);
    cs[0] = 0;
    for (let i = 0; i < size; i++) {
      const v = buf[offset + i] - mean;
      re[i] = v; energy += v * v; cs[i + 1] = cs[i] + v * v;
    }
    const rms = Math.sqrt(energy / size);
    if (rms < 1e-4) return { hz: 0, clarity: 0, rms };
    fft(re, im);
    for (let i = 0; i < n2; i++) { re[i] = re[i] * re[i] + im[i] * im[i]; im[i] = 0; }
    // inverse FFT via conjugate trick
    fft(re, im);
    const inv = 1 / n2;
    for (let tau = 0; tau <= maxLag; tau++) {
      const r = re[tau] * inv;
      const m = cs[size - tau] + (cs[size] - cs[tau]);
      nsdf[tau] = m > 0 ? 2 * r / m : 0;
    }
    // key maxima between positive-going zero crossings
    let best = -1, bestVal = 0, tau = 1;
    const peaks = [];
    while (tau < maxLag && nsdf[tau] > 0) tau++; // skip first lobe
    while (tau < maxLag) {
      while (tau < maxLag && nsdf[tau] <= 0) tau++;
      let pk = -1, pv = 0;
      while (tau < maxLag && nsdf[tau] > 0) {
        if (nsdf[tau] > pv) { pv = nsdf[tau]; pk = tau; }
        tau++;
      }
      if (pk > 0 && pk >= minLag) peaks.push([pk, pv]);
    }
    if (!peaks.length) return { hz: 0, clarity: 0, rms };
    let top = 0;
    for (const p of peaks) if (p[1] > top) top = p[1];
    const thr = 0.88 * top;
    for (const p of peaks) if (p[1] >= thr) { best = p[0]; bestVal = p[1]; break; }
    // parabolic interpolation
    const a = nsdf[best - 1], b = nsdf[best], c = nsdf[best + 1] ?? b;
    const den = a - 2 * b + c;
    const shift = den !== 0 ? 0.5 * (a - c) / den : 0;
    const period = best + Math.max(-1, Math.min(1, shift));
    return { hz: sampleRate / period, clarity: bestVal, rms };
  };
}

export const median = (arr) => {
  if (!arr.length) return NaN;
  const s = Float64Array.from(arr).sort();
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
export const std = (arr) => {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
};

// Segments a contour (array of {t, m} with m=midi float or NaN) into held notes.
// Used live (incrementally via NoteTracker) and offline (extractNotes).
export class NoteTracker {
  constructor({ minDur = 0.22, attackWin = 0.15, jump = 0.7, gap = 0.12 } = {}) {
    Object.assign(this, { minDur, attackWin, jump, gap });
    this.cur = null; this.lastVoiced = -1;
  }
  // feed one frame; returns a finished note or null
  push(t, m) {
    let done = null;
    if (Number.isNaN(m)) {
      if (this.cur && t - this.lastVoiced > this.gap) { done = this.finish(); }
      return done;
    }
    this.lastVoiced = t;
    if (this.cur) {
      const recent = this.cur.m.slice(-6);
      const ref = median(recent);
      // a pitch jump that persists starts a new note
      if (Math.abs(m - ref) > this.jump) {
        this.cur.pend = (this.cur.pend || 0) + 1;
        this.cur.pendM = (this.cur.pendM || []);
        this.cur.pendM.push([t, m]);
        if (this.cur.pend >= 3) {
          const carry = this.cur.pendM;
          this.cur.pendM = []; this.cur.pend = 0;
          done = this.finish();
          this.cur = { t0: carry[0][0], ts: carry.map((x) => x[0]), m: carry.map((x) => x[1]) };
        }
        return done;
      }
      if (this.cur.pend) { // flush outliers back in
        for (const [pt, pm] of this.cur.pendM) { this.cur.ts.push(pt); this.cur.m.push(pm); }
        this.cur.pend = 0; this.cur.pendM = [];
      }
      this.cur.ts.push(t); this.cur.m.push(m);
    } else {
      this.cur = { t0: t, ts: [t], m: [m] };
    }
    return done;
  }
  finish() {
    const c = this.cur; this.cur = null;
    if (!c || c.ts.length < 3) return null;
    const dur = c.ts[c.ts.length - 1] - c.t0;
    if (dur < this.minDur) return null;
    const att = [], body = [];
    c.ts.forEach((t, i) => (t - c.t0 <= this.attackWin ? att : body).push(c.m[i]));
    const settledArr = body.length >= 3 ? body : c.m;
    // core: drop the last 15% (phrase-end sag is reported separately)
    const k = Math.floor(settledArr.length * 0.15);
    const core = settledArr.slice(0, settledArr.length - k || settledArr.length);
    return {
      t0: c.t0, dur, attack: median(att.length ? att : c.m.slice(0, 3)),
      settled: median(core), end: median(c.m.slice(-Math.max(3, Math.floor(c.m.length * 0.15)))),
      wobble: std(core) * 100,
    };
  }
  flush() { return this.finish(); }
}

// Classify a finished note against the nearest allowed swara.
// allowed: array of pitch classes (0-11) or null for all 12.
export function judgeNote(note, sa, tol, allowed = null) {
  const rel = note.settled - sa;
  let semi = Math.round(rel);
  if (allowed) {
    let bestS = semi, bestD = 99;
    for (let s = semi - 2; s <= semi + 2; s++) {
      const pc = ((s % 12) + 12) % 12;
      if (allowed.includes(pc) && Math.abs(rel - s) < bestD) { bestD = Math.abs(rel - s); bestS = s; }
    }
    semi = bestS;
  }
  const target = sa + semi;
  const dev = (note.settled - target) * 100;
  const att = (note.attack - target) * 100;
  const endDev = (note.end - target) * 100;
  let verdict;
  if (Math.abs(dev) > tol) verdict = dev < 0 ? 'flat' : 'sharp';
  else if (att < -Math.max(35, tol * 1.6)) verdict = 'scoop';
  else if (att > Math.max(35, tol * 1.6)) verdict = 'overshoot';
  else verdict = 'clean';
  const pc = ((semi % 12) + 12) % 12;
  return { ...note, semi, pc, oct: Math.floor(semi / 12), dev, att, endDev, verdict, label: swaraLabel(pc, Math.floor(semi / 12)) };
}

// ---------------- Key finder ----------------
// Harmonium pitch names used in Pakistan/India: white keys "Safed", black keys "Kaali".
const HARM = { 0: 'Safed 1', 1: 'Kaali 1', 2: 'Safed 2', 3: 'Kaali 2', 4: 'Safed 3', 5: 'Safed 4', 6: 'Kaali 3', 7: 'Safed 5', 8: 'Kaali 4', 9: 'Safed 6', 10: 'Kaali 5', 11: 'Safed 7' };
export const harmoniumName = (midi) => HARM[((Math.round(midi) % 12) + 12) % 12];

const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(a, b) {
  const ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return n / Math.sqrt(da * db || 1);
}
// Home note (tonic) of what was sung, from pitch-class weights. Returns {pc, mode, conf}.
export function detectTonic(pcw) {
  const w = Array.from(pcw), top = Math.max(...w) || 1;
  const res = [];
  for (let k = 0; k < 12; k++) for (const [prof, mode] of [[MAJ, 'major'], [MIN, 'minor']]) {
    const rolled = Array.from({ length: 12 }, (_, i) => prof[(i - k + 12) % 12]);
    res.push({ pc: k, mode, r: corr(w, rolled) + 0.15 * (w[k] / top) });
  }
  res.sort((a, b) => b.r - a.r);
  return { pc: res[0].pc, mode: res[0].mode, conf: res[0].r - res[1].r, ranked: res };
}
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];

// voiced: array of midi floats (one per ~20 ms frame of singing).
export function analyzeVoice(voiced) {
  // remove octave glitches: frames > 9 semitones from a running median of 25 frames
  const clean = [];
  for (let i = 0; i < voiced.length; i++) {
    const w = voiced.slice(Math.max(0, i - 12), i + 13);
    const m = median(w);
    if (Math.abs(voiced[i] - m) <= 9) clean.push(voiced[i]);
  }
  if (clean.length < 200) return null; // need ~4 s of clear singing
  const s = Float64Array.from(clean).sort();
  const lo = pct(s, 0.04), hi = pct(s, 0.96), tLo = pct(s, 0.25), tHi = pct(s, 0.75), med = pct(s, 0.5);
  const pcw = new Float64Array(12);
  for (const v of clean) pcw[((Math.round(v) % 12) + 12) % 12]++;
  const tonic = detectTonic(pcw);
  // Score every possible Sa. Comfortable riyaz key: the voice's centre sits between Sa and Pa,
  // upper Sa is within reach, and the low notes reach towards mandra Pa.
  const cands = [];
  for (let sa = Math.floor(lo) + 1; sa <= Math.ceil(lo) + 10; sa++) {
    let cost = Math.max(0, Math.abs(sa + 3 - med) - 1.5); // centre of the voice anywhere from Re to Pa
    cost += 1.2 * Math.max(0, sa + 12 - (hi + 1));          // upper Sa should be reachable
    cost += 0.6 * Math.max(0, (lo - 1) - (sa - 5));         // low end should reach near mandra Pa
    const sameAsSong = ((sa % 12) + 12) % 12 === tonic.pc;
    if (sameAsSong) cost -= tonic.conf > 0.05 ? 0.9 : 0.5;
    cands.push({ sa, cost, sameAsSong });
  }
  cands.sort((a, b) => a.cost - b.cost);
  const best = cands[0];
  // the song's own home note placed in the octave nearest the recommendation
  const songSa = tonic.pc + 12 * Math.round((best.sa - tonic.pc) / 12);
  const mid = (tLo + tHi) / 2;
  const voiceType = mid < 50 ? 'bass' : mid < 55 ? 'baritone' : mid < 61 ? 'tenor' : mid < 65 ? 'alto' : mid < 69 ? 'mezzo-soprano' : 'soprano';
  return {
    lo, hi, tLo, tHi, med, span: hi - lo, tonic, songSa,
    best: best.sa, alts: cands.slice(1).filter((c) => Math.abs(c.sa - best.sa) <= 3).slice(0, 2).map((c) => c.sa),
    voiceType, frames: clean.length,
  };
}
