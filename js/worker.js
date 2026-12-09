// Song melody extractor. Receives mono Float32 samples, returns notes + contour.
import { makeDetector, hzToMidi, NoteTracker, median } from './pitch.js';

self.onmessage = (e) => {
  const { samples, sr } = e.data;
  const N = 1024, hop = Math.round(sr * 0.01);
  const det = makeDetector(sr, N, 70, 1100);
  let peak = 0;
  for (let i = 0; i < samples.length; i += 7) peak = Math.max(peak, Math.abs(samples[i]));
  const frames = Math.max(0, Math.floor((samples.length - N) / hop));
  const contour = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const r = det(samples, f * hop);
    contour[f] = r.clarity > 0.85 && r.rms > peak * 0.035 && r.hz > 70 ? hzToMidi(r.hz) : NaN;
    if (f % 500 === 0) self.postMessage({ progress: f / frames });
  }
  // light median smoothing (5 frames), keeps NaN gaps
  const sm = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    if (Number.isNaN(contour[i])) { sm[i] = NaN; continue; }
    const w = [];
    for (let k = -2; k <= 2; k++) { const v = contour[i + k]; if (v !== undefined && !Number.isNaN(v)) w.push(v); }
    sm[i] = median(w);
  }
  // global tuning offset (recording may not be at A440): mode of fractional cents
  const hist = new Float64Array(100);
  for (const v of sm) if (!Number.isNaN(v)) hist[(Math.round((v - Math.round(v)) * 100) + 100) % 100]++;
  let bestC = 0, bestV = -1;
  for (let c = 0; c < 100; c++) {
    let s = 0;
    for (let k = -6; k <= 6; k++) s += hist[(c + k + 100) % 100] * Math.exp(-(k * k) / 18);
    if (s > bestV) { bestV = s; bestC = c; }
  }
  const offset = (bestC >= 50 ? bestC - 100 : bestC) / 100; // semitones
  // notes
  const tr = new NoteTracker({ minDur: 0.12, attackWin: 0.06, jump: 0.6, gap: 0.07 });
  const raw = [];
  for (let i = 0; i < frames; i++) { const n = tr.push(i * 0.01, sm[i]); if (n) raw.push(n); }
  const last = tr.flush(); if (last) raw.push(last);
  const notes = [];
  for (const n of raw) {
    const m = Math.round(n.settled - offset);
    const prev = notes[notes.length - 1];
    if (prev && prev.m === m && n.t0 - (prev.t + prev.d) < 0.09) { prev.d = +(n.t0 + n.dur - prev.t).toFixed(3); continue; }
    notes.push({ t: +n.t0.toFixed(3), d: +n.dur.toFixed(3), m, c: Math.round((n.settled - offset - m) * 100) });
  }
  // octave glitches: a short note an octave away from both neighbours is folded back
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i], nb = [notes[i - 1], notes[i + 1]].filter(Boolean).map((x) => x.m);
    if (!nb.length || n.d > 0.35) continue;
    const ref = nb.reduce((a, b) => a + b, 0) / nb.length;
    if (Math.abs(n.m - ref) >= 9) n.m -= 12 * Math.round((n.m - ref) / 12);
  }
  // tonic guess: key-profile match on duration-weighted pitch classes (+ final note bonus)
  const pcw = new Float64Array(12);
  notes.forEach((n, i) => { pcw[((n.m % 12) + 12) % 12] += n.d * (i === notes.length - 1 ? 3 : 1); });
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (a, b) => { const ma = a.reduce((x, y) => x + y) / 12, mb = b.reduce((x, y) => x + y) / 12; let n = 0, da = 0, db = 0; for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return n / Math.sqrt(da * db || 1); };
  let tonicPc = 0, bestR = -2;
  for (let k = 0; k < 12; k++) for (const prof of [MAJ, MIN]) {
    const rolled = Array.from({ length: 12 }, (_, i) => prof[(i - k + 12) % 12]);
    const r = corr(Array.from(pcw), rolled) + 0.15 * (pcw[k] / Math.max(...pcw)); // Sa is usually well sustained
    if (r > bestR) { bestR = r; tonicPc = k; }
  }
  // decimate contour to 20 ms, stored as centi-semitones (offset-corrected), -1 = silence
  const cont = [];
  for (let i = 0; i < frames; i += 2) cont.push(Number.isNaN(sm[i]) ? -1 : Math.round((sm[i] - offset) * 100));
  self.postMessage({ done: true, notes, contour: cont, offset, tonicPc, duration: frames * 0.01 });
};
