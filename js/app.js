import { SWARAS, WESTERN, SHUDDHA, hzToMidi, midiToHz, midiName, swaraOf, swaraLabel, NoteTracker, judgeNote, median, std, analyzeVoice, harmoniumName } from './pitch.js';
import { audioCtx, tanpura, playNote, mic, sleep, bus } from './audio.js';
import { db, uid } from './db.js';

// ---------------- helpers ----------------
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// resolve theme colours (light-dark()) to plain rgb for canvas/SVG
const _probe = document.createElement('i'); _probe.style.display = 'none'; document.documentElement.append(_probe);
const _cc = {}; let _scheme = '';
const css = (v) => {
  const sc = matchMedia('(prefers-color-scheme: dark)').matches ? 'd' : 'l';
  if (sc !== _scheme) { _scheme = sc; for (const k in _cc) delete _cc[k]; }
  if (!_cc[v]) { _probe.style.color = `var(${v})`; _cc[v] = getComputedStyle(_probe).color; }
  return _cc[v];
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmtC = (c) => (c == null || Number.isNaN(c) ? '–' : (c > 0 ? '+' : c < 0 ? '−' : '') + Math.abs(Math.round(c)) + '¢');
const cls = (c, tol) => (Math.abs(c) <= tol ? 'ok' : c < 0 ? 'flat' : 'sharp');
const dayKey = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const fold = (m, target) => m - 12 * Math.round((m - target) / 12);

const SCALES = {
  all: { name: 'All 12 notes', pcs: null },
  bilawal: { name: 'Bilawal (major)', pcs: [0, 2, 4, 5, 7, 9, 11] },
  kafi: { name: 'Kafi', pcs: [0, 2, 3, 5, 7, 9, 10] },
  asavari: { name: 'Asavari (minor)', pcs: [0, 2, 3, 5, 7, 8, 10] },
  bhairavi: { name: 'Bhairavi', pcs: [0, 1, 3, 5, 7, 8, 10] },
  khamaj: { name: 'Khamaj', pcs: [0, 2, 4, 5, 7, 9, 10] },
  yaman: { name: 'Yaman', pcs: [0, 2, 4, 6, 7, 9, 11] },
  bhairav: { name: 'Bhairav', pcs: [0, 1, 4, 5, 7, 8, 11] },
};
const STRICT = { 30: 'Relaxed (±30¢)', 20: 'Standard (±20¢)', 12: 'Strict (±12¢)' };

let S = { names: 'both', saMidi: 54, saFine: 0, tol: 20, scale: 'all', first: 'Pa', vol: 0.5, range: { lo: 52, hi: 65, measured: false } };
const saHz = () => S.saMidi + S.saFine / 100; // Sa as midi float
const saName = () => midiName(S.saMidi) + (S.saFine ? ' ' + fmtC(S.saFine) : '');
// ---- note naming: sargam, Western, or both ----
const wName = (midi, oct = true) => (oct ? midiName(midi) : WESTERN[((Math.round(midi) % 12) + 12) % 12]);
const pcOf = (semi) => ((Math.round(semi) % 12) + 12) % 12;
// short label, e.g. "Re (B3)"
function nm(semi, sa = saHz(), oct = true) {
  semi = Math.round(semi);
  const sg = swaraLabel(pcOf(semi), Math.floor(semi / 12)), w = wName(sa + semi, oct);
  return S.names === 'sargam' ? sg : S.names === 'western' ? w : `${sg} (${w})`;
}
// large label (HTML), Western shown underneath
function bigName(semi, sa = saHz()) {
  semi = Math.round(semi);
  const sg = swaraLabel(pcOf(semi), Math.floor(semi / 12)), w = wName(sa + semi);
  return S.names === 'sargam' ? sg : S.names === 'western' ? w : `${sg}<small class="wn">${w}</small>`;
}
const gutter = () => (S.names === 'sargam' ? 34 : 64);
// 12-note map for a Sa: the answer to "if Sa is A, what is Re?"
function mapCard(sa = saHz(), title = '') {
  const cell = (semi) => `<div class="mc ${SHUDDHA.includes(semi) ? '' : 'k'}"><b>${SWARAS[semi]}</b><span>${wName(sa + semi, false)}</span></div>`;
  return `<div class="notemap">${title ? `<p class="s"><b>${title}</b></p>` : ''}
    <div class="mrow">${SHUDDHA.map(cell).join('')}<div class="mc"><b>Sa·</b><span>${wName(sa + 12, false)}</span></div></div>
    <p class="s mute" style="margin:8px 0 4px">Komal (flat) and tivra notes</p>
    <div class="mrow">${[1, 3, 6, 8, 10].map(cell).join('')}</div></div>`;
}
async function saveS() { await db.set('settings', S); applyS(); }
function applyS() {
  $('#saLbl').textContent = saName();
  tanpura.setSa(saHz()); tanpura.first = S.first; tanpura.setVolume(S.vol);
}

function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status');
    t.style.cssText = 'position:fixed;left:50%;bottom:calc(80px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:90;background:var(--ink);color:var(--bg);padding:12px 18px;border-radius:14px;font-weight:600;max-width:90vw;box-shadow:0 8px 30px #0005';
    document.body.append(t); }
  t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 3800);
}
async function startMic() {
  try { await mic.start(); return true; } catch (e) {
    openSheet('Microphone needed', `<div class="card stack"><p>Chrome didn’t give the app the microphone.</p><p class="s mute">Tap the icon to the left of the address bar → <b>Permissions</b> → <b>Microphone</b> → <b>Allow</b>, then reload. The page must be opened from its https:// address.</p><p class="s mute">(${esc(e.message || e.name)})</p></div>`);
    return false;
  }
}

// ---------------- sheet ----------------
let sheetClose = null;
function openSheet(title, html, onClose) {
  $('#sheetInner').innerHTML = `<div class="sheethead"><h2 class="grow">${esc(title)}</h2><button class="close" id="sheetX" aria-label="Close">×</button></div>${html}`;
  $('#sheet').classList.add('on'); document.body.style.overflow = 'hidden';
  sheetClose = onClose || null;
  $('#sheetX').onclick = closeSheet;
  $('#sheet').scrollTop = 0;
}
function closeSheet() {
  $('#sheet').classList.remove('on'); document.body.style.overflow = '';
  const f = sheetClose; sheetClose = null; if (f) f();
}

// ---------------- router ----------------
const VIEWS = ['home', 'live', 'drills', 'songs', 'progress'];
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  document.querySelectorAll('section[data-view]').forEach((s) => s.classList.toggle('on', s.dataset.view === v));
  document.querySelectorAll('nav.tabs a').forEach((a) => { if (a.getAttribute('href') === '#' + v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (v !== 'live' && live.running) stopLive();
  if (v !== 'home' && kc()?.dataset.busy) { keyRun++; mic.stop(); delete kc().dataset.busy; }
  if (v === 'home') renderHome();
  if (v === 'drills') renderDrills();
  if (v === 'songs') renderSongList();
  if (v === 'progress') renderProgress();
  if (v === 'live') sizeLive();
  window.scrollTo(0, 0);
}

// ---------------- session stats ----------------
function summarize(judged) {
  const out = { notes: judged.length, clean: 0, scoop: 0, overshoot: 0, flat: 0, sharp: 0, perSwara: {} };
  if (!judged.length) return out;
  let sum = 0, sa = [];
  for (const j of judged) {
    out[j.verdict]++; sum += j.dev;
    const p = out.perSwara[j.pc] || (out.perSwara[j.pc] = [0, 0]); p[0]++; p[1] += j.dev;
    if (j.pc === 0) sa.push(j.dev);
  }
  out.meanDev = sum / judged.length;
  out.saDev = sa.length ? sa.reduce((a, b) => a + b, 0) / sa.length : null;
  out.cleanPct = (100 * out.clean) / judged.length;
  return out;
}
async function saveSession(obj) {
  const s = { id: uid(), at: Date.now(), sa: saHz(), tol: S.tol, ...obj };
  await db.addSession(s); return s;
}

// ================= HOME =================
const PLAN = [
  { key: 'sa-lock', title: 'Lock your Sa', sub: 'The note everything else hangs on · 2 min', go: () => openDrill('sa-lock') },
  { key: 'mandra', title: 'Low notes (mandra)', sub: 'Where voices tend to sag flat · 2 min', go: () => openDrill('mandra') },
  { key: 'landing', title: 'Landing drill', sub: 'Hit each note from the first instant · 3 min', go: () => openDrill('landing') },
  { key: 'intune', title: 'Ear: Sur check', sub: 'Flat, sharp or in tune? · 3 min', go: () => openEar('intune') },
  { key: 'live', title: 'Sing freely with live feedback', sub: 'A qawwali or ghazal you love · 5 min', go: () => (location.hash = '#live') },
];
async function renderHome() {
  const sess = (await db.sessions()).filter((s) => !s.baseline);
  const today = dayKey(Date.now());
  const doneKeys = new Set(sess.filter((s) => dayKey(s.at) === today).map((s) => s.key));
  $('#planList').innerHTML = PLAN.map((p, i) => `<li class="${doneKeys.has(p.key) ? 'done' : ''}"><span class="tick">${doneKeys.has(p.key) ? '✓' : ''}</span><span class="grow"><b>${p.title}</b><span>${p.sub}</span></span><button class="btn ${doneKeys.has(p.key) ? 'ghost' : 'pri'}" data-plan="${i}">${doneKeys.has(p.key) ? 'Again' : 'Start'}</button></li>`).join('');
  document.querySelectorAll('[data-plan]').forEach((b) => (b.onclick = () => PLAN[+b.dataset.plan].go()));
  // streak
  const days = new Set(sess.map((s) => dayKey(s.at)));
  let streak = 0; const d = new Date();
  if (!days.has(dayKey(d.getTime()))) d.setDate(d.getDate() - 1);
  while (days.has(dayKey(d.getTime()))) { streak++; d.setDate(d.getDate() - 1); }
  $('#streakN').textContent = streak;
  const week = sess.filter((s) => s.at > Date.now() - 7 * 864e5).reduce((a, s) => a + (s.durSec || 0), 0);
  $('#minsLbl').textContent = `${Math.round(week / 60)} min practised this week`;
  $('#insight').innerHTML = esc(await insightText(sess));
  $('#homeMap').innerHTML = mapCard(saHz(), `Your Sa is ${saName()} (${harmoniumName(S.saMidi)} on the harmonium). So your notes are:`);
  renderKeyCard();
}
async function insightText(sess) {
  const base = (await db.sessions()).filter((s) => s.baseline);
  const recent = sess.filter((s) => s.notes > 4 && s.at > Date.now() - 14 * 864e5);
  if (!recent.length) {
    const b = base[0];
    return b ? `Starting point (Dec 6 video 1): your Sa sat about ${Math.abs(Math.round(b.saDev))}¢ flat, and only ${Math.round(b.cleanPct)}% of held notes landed cleanly in tune. Today: land Sa without sliding up into it.` : S.keySet ? 'Start with “Lock your Sa” below. Your stats will appear here after your first sessions.' : 'Welcome! First, find your comfortable key: sing any song you like and the app will set your Sa.';
  }
  const tot = recent.reduce((a, s) => a + s.notes, 0);
  const mean = recent.reduce((a, s) => a + (s.meanDev || 0) * s.notes, 0) / tot;
  const clean = recent.reduce((a, s) => a + (s.clean || 0), 0) / tot * 100;
  const scoop = recent.reduce((a, s) => a + (s.scoop || 0), 0) / tot * 100;
  let msg = `Last 2 weeks: average ${fmtC(mean)} per note, ${Math.round(clean)}% clean landings`;
  if (base[0]) msg += ` (baseline ${fmtC(base[0].meanDev)}, ${Math.round(base[0].cleanPct)}%)`;
  msg += '. ';
  if (mean < -S.tol / 2) msg += 'You still lean flat: think of aiming slightly “above” the note and keep breath support up to the end of each phrase.';
  else if (mean > S.tol / 2) msg += 'You now lean sharp: relax, don’t push, let the note sit.';
  else if (scoop > 15) msg += `Pitch is centred; the next win is landing: ${Math.round(scoop)}% of notes still slide up from below.`;
  else msg += 'Nicely centred. Try Strict mode in settings for a tougher target.';
  return msg;
}

// ================= SETTINGS (Sa sheet) =================
function openSettings() {
  const pc = ((S.saMidi % 12) + 12) % 12, oct = Math.floor(S.saMidi / 12) - 1;
  openSheet('Sa & settings', `
  <div class="card stack"><h3>Your Sa (key)</h3>
    <p class="s ${S.keySource === 'detected' ? 'ok' : 'mute'}">${S.keySource === 'detected' ? `Set by key detection${S.keyInfo?.song ? ` from “${esc(S.keyInfo.song)}”` : ''}.` : S.keySet ? 'Set by hand.' : 'Not detected yet.'} <button class="btn ghost" id="keyBtn" style="min-height:36px;padding:0 10px">${S.keySet ? 'Check again' : 'Find my key'}</button></p>
    <details ${S.keySource === 'detected' ? '' : 'open'}><summary class="s" style="min-height:36px;cursor:pointer">Change the key by hand</summary><div class="stack" style="margin-top:8px">
    <div class="notesel" id="pcSel">${WESTERN.map((n, i) => `<button aria-pressed="${i === pc}" data-pc="${i}">${n}</button>`).join('')}</div>
    <div class="grid2"><label class="stack s">Octave<select id="octSel">${[2, 3, 4].map((o) => `<option ${o === oct ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
    <label class="stack s">Tanpura first string<select id="firstSel">${['Pa', 'Ma', 'Ni'].map((o) => `<option ${o === S.first ? 'selected' : ''}>${o}</option>`).join('')}</select></label></div>
    <label class="stack s">Fine tune: <b id="fineLbl">${fmtC(S.saFine)}</b><input type="range" id="fineSel" min="-50" max="50" step="1" value="${S.saFine}"></label>
    <p class="s mute">Fine tune lets you match a harmonium or guitar that isn’t at standard pitch.</p>
    </div></details>
    <div id="setMap">${mapCard(saHz(), 'With this Sa, your notes are:')}</div>
  </div>
  <div class="card stack"><h3>Feedback</h3>
    <label class="stack s">Note names<select id="namesSel">${[['both', 'Sargam + Western (Re · B)'], ['sargam', 'Sargam only (Sa Re Ga)'], ['western', 'Western only (A B C♯)']].map(([k, v]) => `<option value="${k}" ${k === S.names ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="stack s">Scale (raag family) for judging notes<select id="scaleSel">${Object.entries(SCALES).map(([k, v]) => `<option value="${k}" ${k === S.scale ? 'selected' : ''}>${v.name}</option>`).join('')}</select></label>
    <label class="stack s">Strictness<select id="tolSel">${Object.entries(STRICT).map(([k, v]) => `<option value="${k}" ${+k === S.tol ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="stack s">Tanpura volume<input type="range" id="volSel" min="0.05" max="1" step="0.05" value="${S.vol}"></label>
  </div>
  <div class="card stack"><h3>Your range</h3>
    <p>${midiName(S.range.lo)} to ${midiName(S.range.hi)} <span class="mute s">${S.range.measured ? '(measured)' : '(estimated from your videos)'}</span></p>
    <button class="btn" id="rangeBtn">Lowest / highest note test</button>
  </div>`);
  const sheet = $('#sheetInner');
  const upd = async (e) => {
    const p = +sheet.querySelector('#pcSel [aria-pressed=true]').dataset.pc;
    const nm2 = (+$('#octSel').value + 1) * 12 + p;
    if (nm2 !== S.saMidi || (e && e.target && e.target.id === 'fineSel')) { S.keySource = 'manual'; S.keySet = true; }
    S.saMidi = nm2;
    S.saFine = +$('#fineSel').value; S.first = $('#firstSel').value; S.scale = $('#scaleSel').value;
    S.tol = +$('#tolSel').value; S.vol = +$('#volSel').value; S.names = $('#namesSel').value;
    $('#fineLbl').textContent = fmtC(S.saFine);
    $('#setMap').innerHTML = mapCard(saHz(), 'With this Sa, your notes are:');
    await saveS();
  };
  sheet.querySelectorAll('#pcSel button').forEach((b) => (b.onclick = () => {
    sheet.querySelectorAll('#pcSel button').forEach((x) => x.setAttribute('aria-pressed', x === b)); upd({ target: b });
    audioCtx(); playNote((+$('#octSel').value + 1) * 12 + +b.dataset.pc + S.saFine / 100, 0.8);
  }));
  ['octSel', 'fineSel', 'firstSel', 'scaleSel', 'tolSel', 'volSel', 'namesSel'].forEach((id) => ($('#' + id).oninput = upd));
  $('#rangeBtn').onclick = rangeTest; $('#keyBtn').onclick = openKeyFinder;
}

async function capturePitch(seconds, onTick) {
  const vals = []; const t0 = performance.now();
  const off = mic.on((f) => { if (f.voiced) vals.push(f.midi); onTick && onTick(f, (performance.now() - t0) / 1000); });
  await sleep(seconds * 1000); off();
  return vals;
}
async function rangeTest() {
  if (!(await startMic())) return;
  const stepUI = (title, sub) => openSheet('Find my range', `<div class="target"><div class="s mute">${sub}</div><div class="big" id="rtNote">…</div><div class="ring"><i id="rtRing"></i></div></div><p class="s mute">Sing on “aa”, comfortably, without straining. Hold it for 4 seconds.</p><h3>${title}</h3>`, () => mic.stop());
  const take = async (title, sub) => {
    stepUI(title, sub); await sleep(1200);
    const v = await capturePitch(4, (f, t) => { $('#rtRing').style.width = (t / 4) * 100 + '%'; if (f.voiced) $('#rtNote').textContent = midiName(f.midi); });
    return v.length > 20 ? median(v) : null;
  };
  const lo = await take('Your lowest comfortable note', 'Step 1 of 2');
  if (!$('#sheet').classList.contains('on')) return;
  const hi = await take('Your highest comfortable note', 'Step 2 of 2');
  mic.stop();
  if (lo == null || hi == null || hi - lo < 5) { openSheet('Find my range', `<div class="card"><p>I couldn’t hear clear notes. Try again in a quieter spot, closer to the phone.</p><button class="btn pri" id="again">Try again</button></div>`); $('#again').onclick = rangeTest; return; }
  const sug = Math.round(lo) + 5;
  S.range = { lo: Math.round(lo), hi: Math.round(hi), measured: true }; await saveS();
  openSheet('Your range', `<div class="card stack"><p><b>${midiName(lo)}</b> to <b>${midiName(hi)}</b> (${Math.round(hi - lo)} semitones).</p>
    <p>Suggested Sa: <b class="acc" style="font-size:24px">${midiName(sug)}</b></p>
    <p class="s mute">This puts your lowest note at mandra Pa. For a recommendation based on how you actually sing, use “Find my key from a song”.</p>
    <div class="grid2"><button class="btn pri" id="useSa">Use ${midiName(sug)}</button><button class="btn" id="keepSa">Keep ${esc(saName())}</button></div></div>`);
  $('#useSa').onclick = async () => { S.saMidi = sug; S.saFine = 0; S.keySet = true; S.keySource = 'manual'; await saveS(); closeSheet(); renderHome(); toast('Sa set to ' + midiName(sug)); };
  $('#keepSa').onclick = closeSheet;
}


// ================= KEY FINDER (lives on the Today screen) =================
const NM = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
function rangeBar(r, picks) {
  const a = Math.floor(r.lo) - 6, b = Math.ceil(r.hi) + 6, pos = (m) => ((m - a) / (b - a)) * 100;
  let ticks = '';
  for (let m = a; m <= b; m++) if (((m % 12) + 12) % 12 === 0) ticks += `<span class="tk" style="left:${pos(m)}%">${midiName(m)}</span>`;
  const mk = picks.map(([m, lbl, cl]) => `<span class="mk ${cl}" style="left:${pos(m)}%"><i></i><em>${esc(lbl)}</em></span>`).join('');
  return `<div class="rbar"><div class="rtrack"><div class="rrange" style="left:${pos(r.lo)}%;width:${pos(r.hi) - pos(r.lo)}%"></div><div class="rcore" style="left:${pos(r.tLo)}%;width:${pos(r.tHi) - pos(r.tLo)}%"></div>${mk}</div><div class="rticks">${ticks}</div></div>
  <div class="row s mute"><span><i class="lg lr"></i>notes you reached</span><span><i class="lg lc"></i>where your voice spent most time</span></div>`;
}
let keyRun = 0;
const kc = () => $('#keyCard');
// Apply a Sa as the key for the whole app (tanpura, drills, live, ear training).
async function applyKey(sa, info) {
  S.saMidi = sa; S.saFine = 0; S.keySet = true; S.keySource = 'detected';
  if (info) { S.keyInfo = info; S.range = { lo: Math.round(info.lo), hi: Math.round(info.hi), measured: true }; }
  S.keyInfo && (S.keyInfo.chosen = sa);
  await saveS();
  if (tanpura.on) tanpura.setSa(saHz());
}
// The card at the top of the Today screen.
function renderKeyCard() {
  const box = kc(); if (!box) return;
  if (keyRun && box.dataset.busy) return; // a check is in progress
  const k = S.keyInfo;
  if (S.keySet && k) {
    const when = new Date(k.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    box.innerHTML = `
      <div class="keyhead"><div><span class="s mute">Your key</span><div class="keybig">Sa = ${midiName(S.saMidi)}</div>
        <div class="s"><b>${harmoniumName(S.saMidi)}</b> on the harmonium · ${esc(k.voiceType)} range</div></div>
        <button class="btn ghost" id="kcHear" aria-label="Hear your Sa">▶ Hear</button></div>
      ${rangeBar(k, [[S.saMidi, 'Sa', 'sa'], [S.saMidi + 12, 'Sa·', '']])}
      <p class="s mute">${S.keySource === 'manual' ? `You changed the key by hand. Detected key was ${midiName(k.best)}.` : `Found ${when} from ${k.song ? `“${esc(k.song)}”` : 'your singing'}.`} All drills, the tanpura, live feedback and ear training use this key.</p>
      <div class="grid2"><button class="btn" id="kcAgain">Check my key again</button>${S.keySource === 'manual' ? `<button class="btn" id="kcBack">Go back to ${midiName(k.best)}</button>` : `<button class="btn ghost" id="kcAlt">Lower / higher</button>`}</div>
      <div id="kcAlts"></div>`;
    $('#kcHear').onclick = () => { audioCtx(); tanpura.setSa(saHz()); if (!tanpura.on) { tanpura.start(); setDrone(); } playNote(saHz(), 1.2); };
    $('#kcAgain').onclick = keyIntro;
    if ($('#kcBack')) $('#kcBack').onclick = async () => { await applyKey(k.best); renderHome(); };
    if ($('#kcAlt')) $('#kcAlt').onclick = () => altPicker(k);
  } else if (S.keySet) { // key chosen earlier without a stored detection
    box.innerHTML = `<div class="keyhead"><div><span class="s mute">Your key</span><div class="keybig">Sa = ${midiName(S.saMidi)}</div><div class="s"><b>${harmoniumName(S.saMidi)}</b> on the harmonium</div></div></div>
      <p class="s mute">All drills, the tanpura, live feedback and ear training use this key. Sing a song to let the app confirm it fits your voice.</p>
      <button class="btn pri" id="kcAgain">Find my key from a song</button>`;
    $('#kcAgain').onclick = keyIntro;
  } else keyIntro();
}
function altPicker(k) {
  const opts = [...new Set([k.best, ...(k.alts || []), S.saMidi])].sort((a, b) => a - b);
  $('#kcAlts').innerHTML = `<p class="s mute">Lower Sa = more relaxed and fuller. Higher Sa = brighter, more upper range.</p>
    <div class="row">${opts.map((m) => `<button class="btn ${m === S.saMidi ? 'pri' : 'ghost'}" data-alt="${m}">${midiName(m)}${m === k.best ? ' ★' : ''}</button>`).join('')}</div>`;
  kc().querySelectorAll('[data-alt]').forEach((b) => (b.onclick = async () => { await applyKey(+b.dataset.alt); renderHome(); toast(`Key set to Sa = ${midiName(+b.dataset.alt)}`); }));
}
function keyIntro() {
  keyRun++; mic.stop(); const box = kc(); delete box.dataset.busy;
  box.innerHTML = `
    <h2>${S.keySet ? 'Check your key again' : 'Find your key'}</h2>
    <p class="s">Sing <b>any song you know well and enjoy</b>, the way you naturally sing it, with <b>no music playing</b>, for 30–60 seconds. The app listens and sets the key for all your practice.</p>
    <label class="stack s">Which song? (optional)<input type="text" id="kfSong" placeholder="e.g. Tajdar-e-Haram"></label>
    <button class="btn pri big" id="kfLive">🎤 Start singing</button>
    ${S.keySet ? '<div class="grid2"><label class="btn ghost" for="kfFile">Use a recording</label><button class="btn ghost" id="kfCancel">Cancel</button></div>' : '<label class="btn ghost" for="kfFile">Use a recording instead</label>'}
    <input type="file" id="kfFile" accept="audio/*,video/*" hidden>
    <div id="kfBody"></div>`;
  const my = keyRun;
  $('#kfLive').onclick = () => keyLive(my);
  $('#kfFile').onchange = (e) => keyFromFile(e, my);
  if ($('#kfCancel')) $('#kfCancel').onclick = () => { keyRun++; renderKeyCard(); };
}
function openKeyFinder() { // from settings or elsewhere: jump to the Today card
  if ($('#sheet').classList.contains('on')) closeSheet();
  if (location.hash !== '#home') location.hash = '#home';
  setTimeout(() => { keyIntro(); kc().scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
}
async function keyLive(my) {
  const song = $('#kfSong').value.trim();
  audioCtx(); if (tanpura.on) { tanpura.stop(); setDrone(); }
  if (!(await startMic())) return;
  const box = kc(); box.dataset.busy = '1';
  box.innerHTML = `<h2>Sing${song ? ': ' + esc(song) : ' your song'}</h2>
    <div class="target"><div class="s mute" id="kfState">Start singing whenever you’re ready</div><div class="big" id="kfNote">♪</div><div class="cents" id="kfTime">0 s of singing</div><div class="ring"><i id="kfRing"></i></div></div>
    <div><p class="s mute" style="margin:0">Range so far</p><div class="rbar"><div class="rtrack"><div class="rrange" id="kfRange"></div><span class="mk now" id="kfNow"><i></i></span></div></div><p class="s" id="kfLoHi">–</p></div>
    <div class="grid2"><button class="btn" id="kfCancel">Cancel</button><button class="btn pri" id="kfDone" disabled>Finish</button></div>
    <p class="s mute">Sing for at least 20 seconds. It stops by itself after 90.</p>`;
  $('#kfCancel').onclick = () => { keyRun++; mic.stop(); renderKeyCard(); };
  const frames = []; let lo = 99, hi = 0; const A = 36, B = 84;
  const t0 = performance.now();
  await new Promise((res) => {
    let off = () => {};
    const finish = () => { off(); res(); };
    $('#kfDone').onclick = finish;
    off = mic.on((f) => {
      if (my !== keyRun || !$('#kfTime')) return finish();
      if (f.voiced) {
        frames.push(f.midi);
        $('#kfNote').innerHTML = `${wName(f.midi)}<small class="wn">${harmoniumName(f.midi)}</small>`;
        if (frames.length > 25) { const recent = frames.slice(-25).sort((x, y) => x - y)[12]; lo = Math.min(lo, recent); hi = Math.max(hi, recent); }
        $('#kfNow').style.left = clamp(((f.midi - A) / (B - A)) * 100, 0, 100) + '%';
        if (hi > lo) { $('#kfRange').style.cssText = `left:${((lo - A) / (B - A)) * 100}%;width:${((hi - lo) / (B - A)) * 100}%`; $('#kfLoHi').textContent = `${midiName(lo)} to ${midiName(hi)}`; }
      }
      const secs = frames.length / 50;
      $('#kfTime').textContent = `${Math.round(secs)} s of singing`;
      $('#kfRing').style.width = Math.min(100, (secs / 30) * 100) + '%';
      $('#kfDone').disabled = secs < 20;
      if (secs >= 20) $('#kfState').textContent = 'Great: tap Finish when the song is done';
      if (secs >= 90 || (performance.now() - t0) / 1000 > 240) finish();
    });
  });
  mic.stop();
  if (my !== keyRun) return;
  showKeyResult(frames, song, Math.round((performance.now() - t0) / 1000));
}
async function keyFromFile(e, my) {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  const song = $('#kfSong').value.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 60);
  kc().dataset.busy = '1';
  $('#kfBody').innerHTML = `<div class="stack"><b id="kfPl">Reading the recording…</b><div class="progressbar"><i id="kfPb"></i></div></div>`;
  try {
    const res = await extractFromFile(file, (msg, frac) => { if ($('#kfPl')) { $('#kfPl').textContent = msg; $('#kfPb').style.width = frac * 100 + '%'; } });
    if (my !== keyRun) return;
    const frames = []; for (const v of res.contour) if (v >= 0) frames.push(v / 100 + res.offset);
    showKeyResult(frames, song, Math.round(res.duration));
  } catch (err) { delete kc().dataset.busy; $('#kfBody').innerHTML = `<p class="sharp">${esc(err.message || 'Couldn’t read that file.')}</p>`; }
}
async function showKeyResult(frames, song, secs) {
  const r = analyzeVoice(frames); const box = kc(); delete box.dataset.busy;
  if (!r) {
    box.innerHTML = `<h2>Couldn’t hear enough</h2><p>I need at least 20 seconds of clear singing. Try again closer to the phone, in a quiet room.</p><button class="btn pri" id="kfAgain">Try again</button>`;
    $('#kfAgain').onclick = keyIntro; return;
  }
  const prev = S.keySet ? S.saMidi : null;
  const info = { at: Date.now(), song, lo: r.lo, hi: r.hi, tLo: r.tLo, tHi: r.tHi, best: r.best, alts: r.alts, voiceType: r.voiceType, tonicPc: r.tonic.pc, tonicConf: r.tonic.conf, span: r.span };
  await applyKey(r.best, info); // detection sets the key for the whole app
  await saveSession({ type: 'key', key: 'key', name: 'Key check' + (song ? `: ${song}` : ''), durSec: secs, chosenSa: r.best, recommended: r.best, range: [r.lo, r.hi], core: [r.tLo, r.tHi], songTonic: r.tonic.pc, voiceType: r.voiceType });
  const songLine = r.tonic.conf < 0.06 ? `The home note of what you sang wasn’t clear, so this is based on your range.`
    : ((r.best - r.tonic.pc) % 12 + 12) % 12 === 0 ? `You sang ${song ? `“${esc(song)}”` : 'your song'} with its home note on <b>${NM[r.tonic.pc]}</b>, the same as your key: that’s your natural key.`
    : `You sang ${song ? `“${esc(song)}”` : 'your song'} with its home note on <b>${NM[r.tonic.pc]}</b>. For practice, <b>${NM[((r.best % 12) + 12) % 12]}</b> centres your voice better; you can still sing that song in ${NM[r.tonic.pc]}.`;
  box.innerHTML = `
    <div class="keyhead"><div><span class="s mute">${prev != null && prev !== r.best ? `Key changed from ${midiName(prev)} to` : 'Your key is set to'}</span><div class="keybig">Sa = ${midiName(r.best)}</div>
      <div class="s"><b>${harmoniumName(r.best)}</b> on the harmonium · ${esc(r.voiceType)} range</div></div>
      <button class="btn ghost" id="kcHear">▶ Hear</button></div>
    ${rangeBar(r, [[r.best, 'Sa', 'sa'], [r.best - 5, '·Pa', ''], [r.best + 12, 'Sa·', '']])}
    <p>Your voice moved between <b>${midiName(r.lo)}</b> and <b>${midiName(r.hi)}</b> and spent most of its time between <b>${midiName(r.tLo)}</b> and <b>${midiName(r.tHi)}</b>. With Sa on ${midiName(r.best)}, that’s your middle octave, roughly Sa to Pa, and upper Sa (${midiName(r.best + 12)}) ${r.best + 12 <= r.hi + 1 ? 'is within reach' : 'is just above this song’s highest note: a good stretch goal'}.</p>
    <p>${songLine}</p>
    ${r.span < 9 ? `<p class="s sharp">You stayed within a small range (${Math.round(r.span)} semitones), so this is approximate. A song with higher and lower parts gives a better answer.</p>` : ''}
    <p class="s mute">All drills, the tanpura, live feedback and ear training now use this key. Voice type is a rough guide from one song.</p>
    <div class="grid2"><button class="btn pri" id="kfOk">Done</button><button class="btn ghost" id="kcAlt">Lower / higher</button></div>
    <div id="kcAlts"></div>`;
  $('#kcHear').onclick = () => { audioCtx(); tanpura.setSa(saHz()); if (!tanpura.on) { tanpura.start(); setDrone(); } playNote(saHz(), 1.2); };
  $('#kfOk').onclick = () => { renderHome(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  $('#kcAlt').onclick = () => altPicker(S.keyInfo);
  toast(`Key set: Sa = ${midiName(r.best)} (${harmoniumName(r.best)})`);
}

// ================= LIVE COACH =================
const live = { running: false, hist: [], marks: [], judged: [], tracker: null, off: null, raf: 0, t0: 0, lo: 0, hi: 0, smooth: [] };
let lvCtx = null;
function sizeLive() {
  const c = $('#lvCanvas'); const r = c.getBoundingClientRect(); const dpr = devicePixelRatio || 1;
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  lvCtx = c.getContext('2d'); lvCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawLive();
}
new ResizeObserver(() => { if ($('section[data-view=live]').classList.contains('on')) sizeLive(); }).observe($('.stage'));

function laneRange() { const sa = saHz(); if (!live.lo) { live.lo = sa - 8; live.hi = sa + 14; } return [live.lo, live.hi]; }
function drawLanes(g, W, H, lo, hi, opts = {}) {
  const sa = opts.sa ?? saHz(); const pcs = opts.pcs ?? SCALES[S.scale].pcs;
  const y = (m) => H - ((m - lo) / (hi - lo)) * H;
  g.font = '600 12px Figtree,sans-serif'; g.textBaseline = 'middle';
  for (let s = Math.ceil(lo - sa); s <= Math.floor(hi - sa); s++) {
    const pc = ((s % 12) + 12) % 12, yy = y(sa + s);
    const inScale = pcs ? pcs.includes(pc) : SHUDDHA.includes(pc);
    if (pc === 0) {
      g.fillStyle = css('--acc'); g.globalAlpha = 0.16;
      const band = (H / (hi - lo)) * (S.tol / 100);
      g.fillRect(0, yy - band, W, band * 2); g.globalAlpha = 1;
      g.strokeStyle = css('--acc'); g.lineWidth = 1.5;
    } else { g.strokeStyle = css('--line'); g.lineWidth = inScale ? 1 : 0.5; g.globalAlpha = inScale ? 1 : 0.45; }
    const gx = gutter();
    g.beginPath(); g.moveTo(gx, yy); g.lineTo(W, yy); g.stroke(); g.globalAlpha = 1;
    if (inScale || pc === 0) {
      g.fillStyle = pc === 0 ? css('--acc') : css('--ink'); g.font = '700 12px Figtree,sans-serif';
      const sg = swaraLabel(pc, Math.floor(s / 12)), w = wName(sa + s);
      if (S.names === 'western') g.fillText(w, 4, yy);
      else { g.fillText(sg, 4, yy); if (S.names === 'both') { const tw = g.measureText(sg).width; g.fillStyle = css('--mute'); g.font = '600 11px Figtree,sans-serif'; g.fillText(w, 8 + tw, yy); } }
    }
  }
  return y;
}
function drawLive() {
  if (!lvCtx) return;
  const c = $('#lvCanvas'); const W = c.clientWidth, H = c.clientHeight, g = lvCtx;
  g.clearRect(0, 0, W, H);
  const [lo, hi] = laneRange();
  const y = drawLanes(g, W, H, lo, hi);
  const now = live.running ? (performance.now() - live.t0) / 1000 : (live.hist.at(-1)?.t ?? 0);
  const pps = (W - 40) / 7, x = (t) => W - 16 - (now - t) * pps;
  // trail
  g.lineWidth = 4; g.lineCap = 'round';
  let prev = null;
  for (const p of live.hist) {
    if (x(p.t) < gutter()) { prev = null; continue; }
    if (Number.isNaN(p.m)) { prev = null; continue; }
    if (prev && p.t - prev.t < 0.1 && Math.abs(p.m - prev.m) < 2) {
      g.strokeStyle = css(Math.abs(p.dev) <= S.tol ? '--ok' : p.dev < 0 ? '--flat' : '--sharp');
      g.beginPath(); g.moveTo(x(prev.t), y(prev.m)); g.lineTo(x(p.t), y(p.m)); g.stroke();
    }
    prev = p;
  }
  // verdict markers
  g.font = '700 13px Figtree,sans-serif'; g.textBaseline = 'bottom';
  const sym = { clean: ['✓', '--ok'], scoop: ['↗ scoop', '--flat'], overshoot: ['↘ over', '--sharp'], flat: ['♭ flat', '--flat'], sharp: ['♯ sharp', '--sharp'] };
  for (const mk of live.marks) {
    const xx = x(mk.t0); if (xx < gutter()) continue;
    const [t, col] = sym[mk.verdict]; g.fillStyle = css(col);
    g.fillText(t, Math.min(xx, W - 60), y(mk.settled) - 10);
  }
  if (!live.hist.length && !live.running) {
    g.fillStyle = css('--mute'); g.font = '600 15px Figtree,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('Your voice will draw a line here', W / 2 + 15, H / 2 - 12);
    g.fillText('green = in tune · blue = flat · orange = sharp', W / 2 + 15, H / 2 + 12); g.textAlign = 'start';
  }
}
function setMeter(dev, label) {
  $('#lvSwara').innerHTML = label;
  const tol = S.tol;
  $('#lvCents').innerHTML = dev == null ? 'Listening…' : `<span class="${cls(dev, tol)}">${fmtC(dev)} ${Math.abs(dev) <= tol ? 'in tune' : dev < 0 ? 'flat' : 'sharp'}</span>`;
  $('#lvNeedle').style.left = (dev == null ? 50 : clamp(50 + dev, 2, 98)) + '%';
}
function liveStats() {
  const s = summarize(live.judged);
  $('#stNotes').textContent = s.notes;
  $('#stClean').textContent = s.notes ? Math.round(s.cleanPct) + '%' : '–';
  $('#stBias').innerHTML = s.notes ? `<span class="${cls(s.meanDev, S.tol / 2)}">${fmtC(s.meanDev)}</span>` : '–';
  $('#stSa').innerHTML = s.saDev != null ? `<span class="${cls(s.saDev, S.tol / 2)}">${fmtC(s.saDev)}</span>` : '–';
}
async function startLive() {
  audioCtx();
  if (!(await startMic())) return;
  Object.assign(live, { running: true, hist: [], marks: [], judged: [], smooth: [], t0: performance.now(), lo: 0, hi: 0, tracker: new NoteTracker() });
  $('#lvZone').style.cssText = `left:${50 - S.tol}%;right:${50 - S.tol}%`;
  $('#lvStart').textContent = 'Stop & save'; $('#lvSummary').innerHTML = '';
  if ($('#lvRec').checked) mic.startRecording();
  const pcs = SCALES[S.scale].pcs;
  live.off = mic.on((f) => {
    const t = (performance.now() - live.t0) / 1000;
    let dev = 0, m = f.midi;
    if (f.voiced) {
      live.smooth.push(m); if (live.smooth.length > 5) live.smooth.shift();
      m = median(live.smooth);
      const sw = swaraOf(m, saHz()); dev = sw.cents;
      setMeter(dev, bigName(sw.semi));
      // keep lanes around the voice
      if (m < live.lo + 1) { live.lo -= 5; live.hi -= 5; } else if (m > live.hi - 1) { live.lo += 5; live.hi += 5; }
    } else { live.smooth = []; }
    live.hist.push({ t, m: f.voiced ? m : NaN, dev });
    while (live.hist.length && live.hist[0].t < t - 8) live.hist.shift();
    const note = live.tracker.push(t, f.voiced ? f.midi : NaN);
    if (note) onLiveNote(note, pcs);
  });
  const loop = () => { if (!live.running) return; drawLive(); live.raf = requestAnimationFrame(loop); };
  loop();
}
function onLiveNote(note, pcs) {
  const j = judgeNote(note, saHz(), S.tol, pcs);
  j.label = nm(j.semi);
  live.judged.push(j); live.marks.push(j); if (live.marks.length > 30) live.marks.shift();
  const txt = { clean: `✓ ${j.label} landed clean (${fmtC(j.dev)})`, scoop: `↗ ${j.label}: started ${fmtC(j.att)} low, slid up`, overshoot: `↘ ${j.label}: started ${fmtC(j.att)} high, came down`, flat: `♭ ${j.label} held ${fmtC(j.dev)} flat`, sharp: `♯ ${j.label} held ${fmtC(j.dev)} sharp` }[j.verdict];
  const el = $('#lvVerdict'); el.textContent = txt; el.className = 'verdict ' + ({ clean: 'ok', scoop: 'flat', flat: 'flat', overshoot: 'sharp', sharp: 'sharp' }[j.verdict]);
  liveStats();
}
async function stopLive() {
  if (!live.running) return;
  live.running = false; cancelAnimationFrame(live.raf); live.off && live.off();
  const last = live.tracker.flush(); if (last) onLiveNote(last, SCALES[S.scale].pcs);
  const blob = await mic.stopRecording(); mic.stop();
  $('#lvStart').textContent = 'Start'; setMeter(null, '–'); $('#lvCents').textContent = 'Tap Start and sing';
  const dur = (performance.now() - live.t0) / 1000;
  const s = summarize(live.judged);
  if (s.notes >= 3) await saveSession({ type: 'live', key: 'live', name: 'Live singing', durSec: Math.round(dur), ...s });
  $('#lvSummary').innerHTML = s.notes < 3 ? '<p class="mute">Not enough held notes to score. Sing a bit longer next time.</p>' : summaryCard(s, live.judged);
  if (blob) {
    const url = URL.createObjectURL(blob);
    $('#lvSummary').insertAdjacentHTML('beforeend', `<div class="card stack"><h3>Listen back</h3><audio controls src="${url}" style="width:100%"></audio><a class="btn" href="${url}" download="sur-take.webm">Save recording</a></div>`);
  }
  drawLive();
}
function summaryCard(s, judged) {
  const worst = [...judged].sort((a, b) => Math.abs(b.dev) - Math.abs(a.dev)).slice(0, 3);
  const per = Object.entries(s.perSwara).sort((a, b) => +a[0] - +b[0]).map(([pc, [n, sum]]) => `<span class="chip"><b>${nm(+pc, saHz(), false)}</b> <span class="${cls(sum / n, S.tol)}">${fmtC(sum / n)}</span></span>`).join(' ');
  return `<div class="card stack"><h3>Session summary</h3>
  <div class="row"><span class="chip ok">✓ clean ${s.clean}</span><span class="chip flat">↗ scooped ${s.scoop}</span><span class="chip flat">♭ flat ${s.flat}</span><span class="chip sharp">♯ sharp ${s.sharp}</span><span class="chip sharp">↘ overshot ${s.overshoot}</span></div>
  <p>Average ${fmtC(s.meanDev)} per held note${s.saDev != null ? `, Sa ${fmtC(s.saDev)}` : ''}.</p>
  <div class="row">${per}</div>
  ${worst.length ? `<p class="s mute">Furthest off: ${worst.map((w) => `${esc(w.label)} ${fmtC(w.dev)}`).join(', ')}.</p>` : ''}</div>`;
}

// ================= DRILLS =================
const pick = (arr, n) => Array.from({ length: n }, () => arr[Math.floor(Math.random() * arr.length)]);
const DRILLS = {
  'sa-lock': { ic: 'Sa', title: 'Lock your Sa', sub: 'Hold Sa five times. Land it dead-on from the start.', steps: () => Array(5).fill({ s: 0, hold: 3 }) },
  mandra: { ic: '·Pa', title: 'Low notes (mandra)', sub: '·Pa ·Dha ·Ni Sa and back. Keep breath up on low notes.', steps: () => [-5, -3, -1, 0, -1, -3, -5, 0].map((s) => ({ s, hold: 2 })) },
  landing: { ic: '↯', title: 'Landing drill', sub: '10 random notes. Scored mostly on the first instant.', w: [0.3, 0.6, 0.1], steps: () => pick([0, 2, 4, 5, 7, 9, 11, 12, -5], 10).map((s) => ({ s, hold: 1 })) },
  ladder: { ic: 'SRG', title: 'Sargam ladder', sub: 'Sa Re Ga Ma Pa Dha Ni Sa· and down.', steps: () => [0, 2, 4, 5, 7, 9, 11, 12, 11, 9, 7, 5, 4, 2, 0].map((s) => ({ s, hold: 1.2 })) },
  kafi: { ic: 'Kf', title: 'Kafi ladder', sub: 'With komal ga and ni, common in qawwali.', steps: () => [0, 2, 3, 5, 7, 9, 10, 12, 10, 9, 7, 5, 3, 2, 0].map((s) => ({ s, hold: 1.2 })) },
  sapa: { ic: 'SP', title: 'Sa–Pa leaps', sub: 'Big jumps that must land exactly.', steps: () => [0, 7, 0, 7, 12, 7, 0, -5, 0].map((s) => ({ s, hold: 1.2 })) },
  long: { ic: '—', title: 'Steady long tones', sub: 'Sa, Pa, Sa· for 7 seconds each. Scored on steadiness.', w: [0.4, 0.2, 0.4], steps: () => [0, 7, 12].map((s) => ({ s, hold: 7 })) },
  echo: { ic: '↺', title: 'Echo phrases', sub: 'Hear a 3-note phrase, sing it back. Ear + voice.', steps: () => pick([[0, 2, 4], [4, 2, 0], [0, 4, 7], [7, 5, 4], [5, 4, 2], [2, 4, 5], [7, 9, 7], [12, 11, 9], [0, -1, 0], [-5, 0, 2], [0, 3, 5], [5, 3, 2]], 6).map((p) => ({ phrase: p })) },
};
const EARS = {
  intune: { ic: '¢', title: 'Sur check', sub: 'Is the note flat, sharp or in tune? Gets harder as you improve.' },
  name: { ic: '?', title: 'Name the swara', sub: 'Hear Sa, then a note. Which swara is it?' },
  updown: { ic: '⇅', title: 'Higher or lower', sub: 'Two very close notes. Which is higher? Trains fine pitch.' },
};
async function bestScores() {
  const b = {};
  for (const s of await db.sessions()) if (s.score != null) b[s.key] = Math.max(b[s.key] || 0, s.score);
  return b;
}
async function renderDrills() {
  const b = await bestScores();
  const item = (k, d, fn) => `<button class="item" data-${fn}="${k}"><span class="ic">${esc(d.ic)}</span><span class="grow"><b>${d.title}</b><span>${d.sub}</span></span>${b[k] != null ? `<span class="best">${Math.round(b[k])}</span>` : ''}</button>`;
  $('#drillList').innerHTML = Object.entries(DRILLS).map(([k, d]) => item(k, d, 'drill')).join('');
  $('#earList').innerHTML = Object.entries(EARS).map(([k, d]) => item(k, d, 'ear')).join('');
  document.querySelectorAll('[data-drill]').forEach((x) => (x.onclick = () => openDrill(x.dataset.drill)));
  document.querySelectorAll('[data-ear]').forEach((x) => (x.onclick = () => openEar(x.dataset.ear)));
}

let runId = 0;
async function openDrill(key) {
  const d = DRILLS[key]; const steps = d.steps(); const my = ++runId;
  openSheet(d.title, `
    <p class="mute s">${d.sub}</p>
    <div class="target"><div class="s mute" id="drState">Get ready</div><div class="big" id="drNote">–</div><div class="cents" id="drCents"></div><div class="ring"><i id="drRing"></i></div></div>
    <div class="meter" aria-hidden="true"><div class="zone" style="left:${50 - S.tol}%;right:${50 - S.tol}%"></div><div class="mid"></div><div class="needle" id="drNeedle" style="left:50%"></div></div>
    <div class="row"><label class="row s grow"><input type="checkbox" id="drGuide" checked> Play each note first</label><span class="chip">${steps.length} steps</span></div>
    <div class="results" id="drRes"></div>
    <div id="drEnd"></div>`, () => { runId++; mic.stop(); });
  audioCtx();
  if (!(await startMic())) return;
  await sleep(600);
  const sa = saHz(); const results = [];
  for (let i = 0; i < steps.length && my === runId; i++) {
    const st = steps[i];
    if (st.phrase) results.push(await runPhrase(st, sa, my, i, steps.length));
    else results.push(await runStep(st, sa, my, i, steps.length, d.w));
    if (my !== runId) return;
    const r = results.at(-1);
    $('#drRes').insertAdjacentHTML('beforeend', `<span class="res ${r.miss ? 'mute' : cls(r.dev, S.tol)}">${esc(r.label)} ${r.miss ? 'missed' : Math.round(r.score)}</span>`);
    await sleep(500);
  }
  if (my !== runId) return;
  mic.stop();
  const ok = results.filter((r) => !r.miss);
  const score = results.reduce((a, r) => a + r.score, 0) / results.length;
  const judged = ok.filter((r) => r.j).map((r) => r.j);
  const s = summarize(judged);
  await saveSession({ type: 'drill', key, name: d.title, durSec: Math.round(steps.length * 4.5), score, ...s });
  const landLow = judged.filter((j) => j.att < -35).length;
  $('#drState').textContent = 'Done'; $('#drNote').textContent = Math.round(score); $('#drCents').textContent = 'score out of 100';
  $('#drEnd').innerHTML = `<div class="card stack"><p>Average settled offset <b class="${cls(s.meanDev ?? 0, S.tol)}">${fmtC(s.meanDev)}</b>. ${landLow ? `${landLow} of ${judged.length} notes started more than 35¢ low.` : 'No notes started low. Excellent landing.'}</p>
    <div class="grid2"><button class="btn pri" id="drAgain">Again</button><button class="btn" id="drDone">Done</button></div></div>`;
  $('#drAgain').onclick = () => openDrill(key); $('#drDone').onclick = () => { closeSheet(); renderHome(); };
}
function stepScore(dev, att, wob, w = [0.5, 0.3, 0.2]) {
  const tol = S.tol;
  const a = clamp(1 - Math.max(0, Math.abs(dev) - tol * 0.5) / (tol * 2.5), 0, 1);
  const b = clamp(1 - Math.max(0, Math.abs(att) - tol) / (tol * 3), 0, 1);
  const c = clamp(1 - Math.max(0, wob - 10) / 30, 0, 1);
  return 100 * (w[0] * a + w[1] * b + w[2] * c);
}
async function runStep(st, sa, my, i, n, w) {
  const target = sa + st.s; const pc = ((st.s % 12) + 12) % 12; const label = nm(st.s, sa);
  $('#drNote').innerHTML = bigName(st.s, sa); $('#drRing').style.width = '0%'; $('#drCents').textContent = '';
  if ($('#drGuide')?.checked) { $('#drState').textContent = `Step ${i + 1}/${n} · listen`; playNote(target, 1); await sleep(1250); }
  if (my !== runId) return { miss: true, score: 0, label };
  $('#drState').textContent = `Step ${i + 1}/${n} · sing ${label}`;
  const frames = await new Promise((res) => {
    const fr = []; let voicedT = 0, lastT = null, started = false, gapStart = null; const t0 = performance.now();
    const off = mic.on((f) => {
      const el = (performance.now() - t0) / 1000;
      if (f.voiced) {
        const m = fold(f.midi, target); const dev = (m - target) * 100;
        $('#drNeedle').style.left = clamp(50 + dev, 2, 98) + '%';
        $('#drCents').innerHTML = Math.abs(dev) > 100 ? `<span class="${dev < 0 ? 'flat' : 'sharp'}">${dev < 0 ? '↑ go higher' : '↓ go lower'}</span>` : `<span class="${cls(dev, S.tol)}">${fmtC(dev)}</span>`;
        if (lastT != null && started) voicedT += Math.min(0.05, el - lastT);
        started = true; gapStart = null; fr.push({ t: el, m });
        $('#drRing').style.width = Math.min(100, (voicedT / st.hold) * 100) + '%';
      } else if (started && gapStart == null) gapStart = el;
      lastT = el;
      const done = voicedT >= st.hold || (started && gapStart != null && el - gapStart > 0.5 && voicedT > 0.35) || el > st.hold + 6 || my !== runId;
      if (done) { off(); res(fr); }
    });
  });
  if (frames.length < 8) return { miss: true, score: 0, label, dev: 0 };
  const tStart = frames[0].t;
  const att = median(frames.filter((f) => f.t - tStart <= 0.15).map((f) => f.m));
  const body = frames.filter((f) => f.t - tStart > 0.15).map((f) => f.m);
  const core = body.slice(0, Math.max(3, Math.floor(body.length * 0.9)));
  const settled = median(core.length ? core : frames.map((f) => f.m));
  const wob = std(core) * 100;
  const dev = (settled - target) * 100, attDev = (att - target) * 100;
  // judged against the intended target, not the nearest note
  const lim = Math.max(35, S.tol * 1.6);
  const verdict = Math.abs(dev) > S.tol ? (dev < 0 ? 'flat' : 'sharp') : attDev < -lim ? 'scoop' : attDev > lim ? 'overshoot' : 'clean';
  return { label, dev, score: stepScore(dev, attDev, wob, w), j: { pc, dev, att: attDev, wobble: wob, verdict, label } };
}
async function runPhrase(st, sa, my, i, n) {
  const label = st.phrase.map((s) => nm(s, sa, false)).join(' ');
  $('#drNote').innerHTML = `<span style="font-size:${S.names === 'both' ? 30 : 44}px">${label}</span>`; $('#drRing').style.width = '0%'; $('#drCents').textContent = '';
  $('#drState').textContent = `Phrase ${i + 1}/${n} · listen`;
  st.phrase.forEach((s, k) => playNote(sa + s, 0.6, k * 0.65));
  await sleep(st.phrase.length * 650 + 400);
  if (my !== runId) return { miss: true, score: 0, label };
  $('#drState').textContent = `Phrase ${i + 1}/${n} · sing it back`;
  const notes = await new Promise((res) => {
    const tr = new NoteTracker({ minDur: 0.18, attackWin: 0.1, jump: 0.6, gap: 0.12 }); const out = []; const t0 = performance.now(); let lastVoice = null;
    const off = mic.on((f) => {
      const el = (performance.now() - t0) / 1000;
      if (f.voiced) { lastVoice = el; const sw = swaraOf(f.midi, sa); $('#drCents').textContent = nm(sw.semi, sa); }
      const nt = tr.push(el, f.voiced ? f.midi : NaN); if (nt) out.push(nt);
      $('#drRing').style.width = Math.min(100, (out.length / st.phrase.length) * 100) + '%';
      if (out.length >= st.phrase.length || el > 3 + st.phrase.length * 1.5 || (lastVoice != null && el - lastVoice > 1.2 && out.length) || my !== runId) {
        const l = tr.flush(); if (l && out.length < st.phrase.length) out.push(l); off(); res(out);
      }
    });
  });
  if (!notes.length) return { miss: true, score: 0, label };
  let tot = 0; const devs = [];
  st.phrase.forEach((s, k) => {
    const nt = notes[k]; if (!nt) return;
    const target = sa + s; const m = fold(nt.settled, target); const dev = (m - target) * 100; devs.push(dev);
    tot += Math.abs(dev) <= 50 ? stepScore(dev, (fold(nt.attack, target) - target) * 100, nt.wobble, [0.6, 0.3, 0.1]) : 0;
  });
  const dev = devs.length ? devs.reduce((a, b) => a + b, 0) / devs.length : 0;
  return { label, dev, score: tot / st.phrase.length };
}

// ================= EAR TRAINING =================
async function openEar(key) {
  const my = ++runId; audioCtx();
  const sa = saHz(); const e = EARS[key];
  const N = key === 'name' ? 12 : 16;
  const opts = key === 'intune' ? ['Flat', 'In tune', 'Sharp'] : key === 'updown' ? ['Lower', 'Higher'] : SHUDDHA.map((s) => (S.names === 'sargam' ? SWARAS[s] : S.names === 'western' ? wName(sa + s, false) : `${SWARAS[s]}<small class="wn">${wName(sa + s, false)}</small>`));
  openSheet(e.title, `<p class="mute s">${e.sub} ${key !== 'updown' ? 'You’ll hear Sa first as your reference.' : ''}</p>
    <div class="target"><div class="s mute" id="erState">Trial 1/${N}</div><div class="big" id="erBig">♪</div><div class="cents" id="erSub"></div></div>
    <div class="answers ${opts.length > 3 ? 'seven' : ''}" id="erAns">${opts.map((o, i) => `<button class="btn" data-a="${i}">${o}</button>`).join('')}</div>
    <div class="row"><button class="btn ghost grow" id="erReplay">Replay</button></div><div id="erEnd"></div>`, () => runId++);
  let d = key === 'intune' ? 40 : 45, streak = 0, correct = 0; const ds = [];
  for (let t = 0; t < N && my === runId; t++) {
    $('#erState').textContent = `Trial ${t + 1}/${N}`; $('#erSub').textContent = key !== 'name' ? `level: ${Math.round(d)}¢ steps` : '';
    let answer, play;
    if (key === 'intune') {
      const s = pick([2, 4, 5, 7, 9, 11, 12], 1)[0]; const kind = Math.floor(Math.random() * 3); // 0 flat 1 in 2 sharp
      const det = kind === 0 ? -d : kind === 2 ? d : 0; answer = kind;
      play = async () => { playNote(sa, 0.9); await sleep(1100); playNote(sa + s, 1.3, 0, { detuneCents: det }); };
    } else if (key === 'updown') {
      const base = sa + pick([0, 2, 4, 5, 7], 1)[0]; const up = Math.random() < 0.5; answer = up ? 1 : 0;
      play = async () => { playNote(base, 0.8); await sleep(950); playNote(base, 0.8, 0, { detuneCents: up ? d : -d }); };
    } else {
      const i = Math.floor(Math.random() * 7); answer = i; const s = SHUDDHA[i];
      play = async () => { playNote(sa, 0.9); await sleep(1100); playNote(sa + s, 1.2); };
    }
    $('#erReplay').onclick = play;
    document.querySelectorAll('#erAns .btn').forEach((b) => { b.className = 'btn'; b.disabled = false; });
    await play();
    const chosen = await new Promise((res) => document.querySelectorAll('#erAns .btn').forEach((b) => (b.onclick = () => res(+b.dataset.a))));
    if (my !== runId) return;
    const right = chosen === answer; if (right) correct++;
    document.querySelectorAll('#erAns .btn').forEach((b) => { b.disabled = true; if (+b.dataset.a === answer) b.classList.add('right'); else if (+b.dataset.a === chosen) b.classList.add('wrong'); });
    $('#erBig').textContent = right ? '✓' : '✗';
    ds.push(d);
    if (key !== 'name') { // 2-down / 1-up staircase
      if (right) { if (++streak >= 2) { d = Math.max(3, d * 0.78); streak = 0; } } else { d = Math.min(70, d * 1.35); streak = 0; }
    }
    await sleep(right ? 700 : 1500);
    $('#erBig').textContent = '♪';
  }
  if (my !== runId) return;
  const score = (100 * correct) / N;
  const thr = key !== 'name' ? ds.slice(-6).reduce((a, b) => a + b, 0) / Math.min(6, ds.length) : null;
  await saveSession({ type: 'ear', key, name: e.title, durSec: N * 5, score, earThreshold: thr });
  $('#erState').textContent = 'Done'; $('#erBig').textContent = `${correct}/${N}`;
  $('#erSub').textContent = thr ? `You can hear differences of about ${Math.round(thr)}¢` : '';
  $('#erEnd').innerHTML = `<div class="card stack"><p class="s mute">${thr ? (thr > 25 ? 'Your flat notes in the videos were 15–30¢ off, right around what you can currently hear. Train this daily and it will drop.' : 'Good sensitivity: you can hear errors smaller than the ones in your videos. Now get your voice to match your ear.') : 'Practise with the drone on so each swara gets its own “colour” against Sa.'}</p>
    <div class="grid2"><button class="btn pri" id="erAgain">Again</button><button class="btn" id="erDone">Done</button></div></div>`;
  $('#erAgain').onclick = () => openEar(key); $('#erDone').onclick = () => { closeSheet(); renderHome(); };
}

// ================= SONGS =================
let curSong = null;
async function renderSongList() {
  $('#songDetail').hidden = true; $('#songListView').hidden = false;
  const songs = await db.songs();
  $('#songList').innerHTML = songs.length ? songs.map((s) => `<button class="item" data-song="${esc(s.id)}"><span class="ic">${esc(WESTERN[(s.tonicPc + (s.shift || 0) + 120) % 12])}</span><span class="grow"><b>${esc(s.title)}</b><span>${s.notes.length} notes · ${Math.round(s.duration)}s${s.shift ? ` · transposed ${s.shift > 0 ? '+' : ''}${s.shift}` : ''}</span></span>${s.best != null ? `<span class="best">${Math.round(s.best)}</span>` : ''}</button>`).join('')
    : '<p class="mute s">No songs yet.</p>';
  document.querySelectorAll('[data-song]').forEach((b) => (b.onclick = async () => openSong((await db.songs()).find((x) => x.id === b.dataset.song))));
}
async function extractFromFile(file, onProg) {
  if (file.size > 200e6) throw new Error('That file is very large. Trim it to the part you need first.');
  onProg('Reading the recording…', 0.05);
  const buf = await file.arrayBuffer();
  onProg('Decoding audio…', 0.15);
  let audio;
  try { audio = await audioCtx().decodeAudioData(buf); } catch { throw new Error('Couldn’t read that file. Try an MP3, M4A, WAV or a phone video.'); }
  const sr = 22050; const off = new OfflineAudioContext(1, Math.ceil(audio.duration * sr), sr);
  const src = off.createBufferSource(); src.buffer = audio; src.connect(off.destination); src.start();
  const samples = (await off.startRendering()).getChannelData(0);
  onProg('Finding the notes…', 0.2);
  return new Promise((ok, bad) => {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (m) => { if (m.data.progress != null) onProg('Finding the notes…', 0.2 + m.data.progress * 0.78); if (m.data.done) { w.terminate(); ok(m.data); } };
    w.onerror = (e) => { w.terminate(); bad(new Error('Analysis failed on this file.')); };
    w.postMessage({ samples, sr }, [samples.buffer]);
  });
}
$('#songFile').onchange = async (ev) => {
  const file = ev.target.files[0]; ev.target.value = ''; if (!file) return;
  if (file.size > 200e6) { toast('That file is very large. Trim it to the part you want to learn first.'); return; }
  const prog = $('#songProg'); prog.hidden = false;
  try {
    const res = await extractFromFile(file, (msg, frac) => { $('#songProgLbl').textContent = msg; $('#songProgBar').style.width = frac * 100 + '%'; });
    if (res.notes.length < 3) throw new Error('No clear melody found. Try a recording with a single voice or instrument.');
    const song = { id: uid(), title: file.name.replace(/\.[^.]+$/, '').slice(0, 60), source: 'audio', created: Date.now(), updated: Date.now(), notes: res.notes, contour: res.contour, offset: res.offset, tonicPc: res.tonicPc, duration: res.duration, shift: 0, best: null };
    await db.saveSong(song); prog.hidden = true; openSong(song);
  } catch (e) { prog.hidden = true; toast(e.message && e.message.length < 140 ? e.message : 'Couldn’t read that file. Try an MP3, M4A or WAV.'); }
};
$('#songType').onclick = () => {
  const pc = ((S.saMidi % 12) + 12) % 12;
  openSheet('Type a melody', `<div class="card stack">
    <label class="stack s">Title<input type="text" id="tyTitle" placeholder="e.g. Practice phrase"></label>
    <div class="grid2"><label class="stack s">Sa of the song<select id="tyPc">${WESTERN.map((n, i) => `<option value="${i}" ${i === pc ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <label class="stack s">Tempo (beats/min)<input type="number" id="tyBpm" value="70" min="30" max="200"></label></div>
    <label class="stack s">I’ll write the notes as<select id="tyMode"><option value="west">Western letters (A B C# D…)</option><option value="sarg">Sargam letters (S R G m…)</option></select></label>
    <div id="tyMap"></div>
    <label class="stack s">Notes<textarea id="tyText" placeholder="A B C# D E - E - | C# D E F# E - - -"></textarea></label>
    <div class="card" style="padding:12px"><p class="s mute" style="margin:0 0 4px">Preview</p><div id="tyPrev" class="s">Type some notes above.</div></div>
    <p class="s mute" id="tyHelp"></p>
    <p id="tyErr" class="sharp s"></p><button class="btn pri big" id="tySave">Create song</button></div>`);
  const HELP = {
    west: 'One note per beat: <b>A B C# D</b> (use <b>#</b> or <b>b</b> for sharps/flats, e.g. <b>F#</b>, <b>Bb</b>). Add an octave number if you want (<b>A3</b>, <b>C#4</b>); otherwise each note goes to the octave closest to the one before. <b>-</b> holds the previous note one more beat, <b>_</b> is a rest, <b>|</b> is ignored.',
    sarg: 'One note per beat. <b>S R G m P D N</b> = shuddha; lowercase <b>r g d n</b> = komal; capital <b>M</b> = tivra Ma. Put <b>.</b> before a note for the low octave (<b>.N</b>), <b>\'</b> after for high (<b>S\'</b>). <b>-</b> holds the previous note one more beat, <b>_</b> is a rest, <b>|</b> is ignored.',
  };
  const MAP = { S: 0, r: 1, R: 2, g: 3, G: 4, m: 5, M: 6, P: 7, d: 8, D: 9, n: 10, N: 11 };
  const LET = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const parse = () => {
    const bpm = clamp(+$('#tyBpm').value || 70, 30, 200), beat = 60 / bpm, tPc = +$('#tyPc').value;
    const saM = 48 + tPc + (tPc < 6 ? 12 : 0); // Sa between F#3 and F4
    const west = $('#tyMode').value === 'west';
    const notes = []; let t = 0; const bad = []; let prev = saM;
    for (const tok of $('#tyText').value.trim().split(/\s+/)) {
      if (!tok || tok === '|') continue;
      if (tok === '-') { if (notes.length) notes.at(-1).d += beat; t += beat; continue; }
      if (tok === '_' || tok === ',') { t += beat; continue; }
      let m = null;
      if (west) {
        const mt = tok.match(/^([A-Ga-g])([#♯b♭]?)(\d)?$/);
        if (mt) {
          const pc = (LET[mt[1].toUpperCase()] + (/[#♯]/.test(mt[2]) ? 1 : /[b♭]/.test(mt[2]) ? -1 : 0) + 12) % 12;
          if (mt[3] != null) m = (+mt[3] + 1) * 12 + pc;
          else { m = pc + 12 * Math.round((prev - pc) / 12); }
        }
      } else {
        const mt = tok.match(/^(\.*)([SrRgGmMPdDnN])('*)$/);
        if (mt) m = saM + MAP[mt[2]] - 12 * mt[1].length + 12 * mt[3].length;
      }
      if (m == null) { bad.push(tok); continue; }
      notes.push({ t: +t.toFixed(3), d: beat, m, c: 0 }); t += beat; prev = m;
    }
    return { notes, bad, t, saM, tPc };
  };
  const refresh = () => {
    const w = $('#tyMode').value === 'west';
    $('#tyHelp').innerHTML = HELP[w ? 'west' : 'sarg'];
    $('#tyText').placeholder = w ? 'A B C# D E - E - | C# D E F# E - - -' : "S R G m P - P - | G m P D P - - -";
    const { notes, bad, saM } = parse();
    $('#tyMap').innerHTML = mapCard(saM, `With Sa = ${WESTERN[saM % 12]}:`);
    $('#tyPrev').innerHTML = notes.length ? notes.map((n) => `<span class="chip">${esc(nm(n.m - saM, saM))}</span>`).join(' ') + (bad.length ? `<p class="sharp">Didn’t understand: ${esc(bad.slice(0, 5).join(' '))}</p>` : '') : 'Type some notes above.';
  };
  ['tyMode', 'tyPc', 'tyText'].forEach((id) => ($('#' + id).oninput = refresh));
  refresh();
  $('#tySave').onclick = async () => {
    const { notes, bad, t, saM, tPc } = parse();
    if (bad.length) { $('#tyErr').textContent = 'Didn’t understand: ' + bad.slice(0, 5).join(' '); return; }
    if (notes.length < 2) { $('#tyErr').textContent = 'Type at least two notes.'; return; }
    const contour = []; for (let x = 0; x < t; x += 0.02) { const n = notes.find((q) => x >= q.t && x < q.t + q.d * 0.95); contour.push(n ? n.m * 100 : -1); }
    const song = { id: uid(), title: $('#tyTitle').value.trim() || 'Sargam melody', source: 'typed', created: Date.now(), updated: Date.now(), notes, contour, offset: 0, tonicPc: tPc, duration: t, shift: 0, best: null, saMidi: saM };
    await db.saveSong(song); closeSheet(); location.hash = '#songs'; openSong(song);
  };
};
function songSa(song) { // Sa (midi int) of the original recording
  if (song.saMidi != null) return song.saMidi;
  const med = median(song.notes.map((n) => n.m)) - 3; // melodies sit a little above Sa
  let sa = song.tonicPc; while (sa + 6 < med) sa += 12; while (sa - 6 > med) sa -= 12;
  return sa;
}
function songRange(song, sh = 0) { // 3rd–97th percentile, ignores stray glitches
  const ms = song.notes.map((n) => n.m).sort((a, b) => a - b);
  const q = (p) => ms[Math.min(ms.length - 1, Math.max(0, Math.round(p * (ms.length - 1))))];
  return [q(0.03) + sh, q(0.97) + sh];
}
function fitShift(song) {
  const [lo, hi] = songRange(song);
  let best = 0, bp = 1e9;
  for (let s = -12; s <= 12; s++) {
    const p = Math.max(0, S.range.lo - (lo + s)) + Math.max(0, hi + s - S.range.hi);
    const c = Math.abs((lo + hi) / 2 + s - (S.range.lo + S.range.hi) / 2) * 0.01 + Math.abs(s) * 0.001;
    if (p + c < bp) { bp = p + c; best = s; }
  }
  return best;
}
async function openSong(song) {
  curSong = song; $('#songListView').hidden = true; const box = $('#songDetail'); box.hidden = false; window.scrollTo(0, 0);
  const render = () => {
    const sh = song.shift || 0, sa0 = songSa(song), saNow = sa0 + sh;
    const [lo, hi] = songRange(song, sh);
    box.innerHTML = `
      <div class="row"><button class="btn ghost" id="sgBack">‹ Songs</button><span class="grow"></span><button class="btn ghost" id="sgDel" aria-label="Delete song">Delete</button></div>
      <div class="songhead"><input type="text" id="sgTitle" value="${esc(song.title)}" aria-label="Song title" style="font-size:22px;font-weight:800;border-color:transparent;padding-inline:0;background:transparent">
        <p class="s mute">${song.notes.length} notes · ${Math.round(song.duration)}s · range ${midiName(lo)}–${midiName(hi)}${song.source === 'audio' ? ` · recording tuned ${fmtC(song.offset * 100)} from A440` : ''}</p></div>
      <div class="card stack">
        <div class="keybar"><span class="grow">Sa of the song<br><b style="font-size:24px" class="acc">${midiName(saNow)}</b> <span class="s mute">${sh ? `(original ${midiName(sa0)})` : 'original key'}</span></span>
          <div class="step"><button id="sgDn" aria-label="Transpose down">−</button><output id="sgSh">${sh > 0 ? '+' : ''}${sh}</output><button id="sgUp" aria-label="Transpose up">+</button></div></div>
        <div class="grid2"><button class="btn" id="sgFit">Fit my voice</button>
          <select id="sgTonic" aria-label="Sa of the original">${WESTERN.map((n, i) => `<option value="${i}" ${i === song.tonicPc ? 'selected' : ''}>Original Sa: ${n}</option>`).join('')}</select></div>
        <p class="s mute">Sa was guessed from the melody. If the sargam looks wrong, pick the right Sa above.</p>
        <p class="s mute">Your range: ${midiName(S.range.lo)}–${midiName(S.range.hi)}. ${lo < S.range.lo || hi > S.range.hi ? '<span class="sharp">This key goes outside it.</span>' : '<span class="ok">This key fits your range.</span>'}</p>
      </div>
      <div class="roll"><svg id="sgRoll"></svg></div>
      <div class="grid2"><button class="btn" id="sgPlay">▶ Listen</button><button class="btn pri" id="sgSing">🎤 Sing along</button></div>
      <div class="card stack"><div class="grid2"><label class="stack s">From note #<input type="number" id="sgFrom" min="1" max="${song.notes.length}" value="1"></label><label class="stack s">To note #<input type="number" id="sgTo" min="1" max="${song.notes.length}" value="${song.notes.length}"></label></div>
        <label class="stack s">Speed <b id="sgSpdL">100%</b><input type="range" id="sgSpd" min="0.5" max="1" step="0.05" value="1"></label>
        <label class="row s"><input type="checkbox" id="sgGuide"> Play the melody while I sing (use earphones)</label></div>
      <div class="card"><div class="scroll"><table><thead><tr><th>#</th><th>Sargam</th><th>Note</th><th class="n">Hz</th><th class="n">Length</th></tr></thead><tbody id="sgRows">${song.notes.map((n, i) => {
        const sw = swaraOf(n.m, sa0); return `<tr data-i="${i}"><td class="n">${i + 1}</td><td><b>${esc(sw.label)}</b></td><td>${midiName(n.m + sh)}</td><td class="n">${midiToHz(n.m + sh).toFixed(1)}</td><td class="n">${n.d.toFixed(2)}s</td></tr>`; }).join('')}</tbody></table></div>
        <p class="s mute" style="margin-top:8px">Hz is the exact equal-tempered pitch of each note in the current key. Sargam stays the same in every key. Tap a row to start practice there.</p></div>`;
    $('#sgBack').onclick = () => { stopPlayback(); renderSongList(); };
    $('#sgDel').onclick = async () => { if ($('#sgDel').dataset.sure) { await db.delSong(song.id); renderSongList(); } else { $('#sgDel').dataset.sure = 1; $('#sgDel').textContent = 'Tap again to delete'; } };
    $('#sgTitle').onchange = async (e) => { song.title = e.target.value.trim() || song.title; song.updated = Date.now(); await db.saveSong(song); };
    const setShift = async (v) => { song.shift = clamp(v, -12, 12); song.updated = Date.now(); await db.saveSong(song); render(); };
    $('#sgDn').onclick = () => setShift(sh - 1); $('#sgUp').onclick = () => setShift(sh + 1);
    $('#sgFit').onclick = () => { const f = fitShift(song); setShift(f); toast(f ? `Transposed ${f > 0 ? 'up' : 'down'} ${Math.abs(f)} semitone${Math.abs(f) > 1 ? 's' : ''} to fit your range` : 'Already the best fit for your range'); };
    $('#sgTonic').onchange = async (e) => { song.tonicPc = +e.target.value; delete song.saMidi; await db.saveSong(song); render(); };
    $('#sgSpd').oninput = (e) => ($('#sgSpdL').textContent = Math.round(e.target.value * 100) + '%');
    $('#sgRows').onclick = (e) => { const tr = e.target.closest('tr'); if (!tr) return; $('#sgFrom').value = +tr.dataset.i + 1; document.querySelectorAll('#sgRows tr').forEach((r) => r.classList.toggle('sel', r === tr)); };
    $('#sgPlay').onclick = () => (playback ? stopPlayback() : playSong(song));
    $('#sgSing').onclick = () => singAlong(song);
    drawRoll(song);
  };
  render();
}
function segment(song) {
  const a = clamp((+$('#sgFrom')?.value || 1) - 1, 0, song.notes.length - 1), b = clamp((+$('#sgTo')?.value || song.notes.length) - 1, a, song.notes.length - 1);
  return { a, b, t0: song.notes[a].t, t1: song.notes[b].t + song.notes[b].d, speed: +($('#sgSpd')?.value || 1) };
}
function drawRoll(song) {
  const svg = $('#sgRoll'); if (!svg) return;
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight; if (!W) return;
    const sh = song.shift || 0, sa0 = songSa(song);
    const ms = song.notes.map((n) => n.m); const lo = Math.min(...ms) - 2, hi = Math.max(...ms) + 2;
    const L = gutter() + 2, x = (t) => L + (t / song.duration) * (W - L - 8), y = (m) => H - 8 - ((m - lo) / (hi - lo)) * (H - 16);
    let out = '';
    for (let m = Math.ceil(lo); m <= hi; m++) {
      const pc = (((m - sa0) % 12) + 12) % 12; if (!SHUDDHA.includes(pc)) continue;
      out += `<line x1="${L - 2}" x2="${W}" y1="${y(m)}" y2="${y(m)}" stroke="${css(pc === 0 ? '--acc' : '--line')}" stroke-width="${pc === 0 ? 1.4 : 0.8}"/>`;
      out += `<text x="2" y="${y(m) + 4}" font-size="11" font-weight="600" fill="${css(pc === 0 ? '--acc' : '--mute')}">${esc(nm(m - sa0, sa0))}</text>`;
    }
    let path = '', pen = false;
    song.contour.forEach((v, i) => { if (v < 0) { pen = false; return; } const px = x(i * 0.02), py = y(v / 100); path += (pen ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1); pen = true; });
    out += `<path d="${path}" fill="none" stroke="${css('--mute')}" stroke-width="1" opacity=".55"/>`;
    song.notes.forEach((n) => { out += `<rect x="${x(n.t)}" y="${y(n.m) - 3}" width="${Math.max(2, x(n.t + n.d) - x(n.t))}" height="6" rx="3" fill="${css('--acc')}"/>`; });
    out += `<text x="${W - 4}" y="14" text-anchor="end" font-size="11" fill="${css('--mute')}">${sh ? 'note names shown in original key' : ''}</text>`;
    svg.innerHTML = out;
  };
  draw(); new ResizeObserver(draw).observe(svg);
}
let playback = null;
function stopPlayback() { if (!playback) return; clearInterval(playback.iv); playback.out.gain.setTargetAtTime(0, audioCtx().currentTime, 0.03); playback = null; const b = $('#sgPlay'); if (b) b.textContent = '▶ Listen'; }
function playSong(song, seg = segment(song), onDone) {
  stopPlayback();
  const c = audioCtx(); const out = bus(); const start = c.currentTime + 0.15; const sh = song.shift || 0;
  let k = seg.a;
  const tick = () => {
    const now = c.currentTime;
    while (k <= seg.b) {
      const n = song.notes[k]; const at = start + (n.t - seg.t0) / seg.speed;
      if (at > now + 0.6) break;
      if (at >= now - 0.05) playNote(n.m + sh, Math.max(0.12, n.d / seg.speed), 0, { dest: out, at, vol: 0.5 });
      k++;
    }
    if (k > seg.b && now > start + (seg.t1 - seg.t0) / seg.speed) { stopPlayback(); onDone && onDone(); }
  };
  playback = { out, iv: setInterval(tick, 100), start }; tick();
  const b = $('#sgPlay'); if (b && !onDone) b.textContent = '■ Stop';
  return start;
}
async function singAlong(song) {
  const seg = segment(song); const guide = $('#sgGuide').checked; const sh = song.shift || 0;
  const sa0 = songSa(song) + sh; const my = ++runId; let raf = 0;
  const prevSa = tanpura.saMidi, wasOn = tanpura.on;
  openSheet(song.title, `<div class="row s mute"><span class="grow">Sa ${midiName(sa0)} · notes ${seg.a + 1}–${seg.b + 1} · ${Math.round(seg.speed * 100)}% speed</span><span class="chip" id="saScore">–</span></div>
    <div class="sing"><canvas id="saCv"></canvas></div><div class="verdict" id="saMsg">Get ready…</div><div id="saEnd"></div>`, () => {
    runId++; stopPlayback(); mic.stop(); cancelAnimationFrame(raf); tanpura.setSa(prevSa); if (!wasOn) tanpura.stop(); setDrone();
  });
  audioCtx(); tanpura.setSa(sa0); tanpura.start(); setDrone();
  if (!(await startMic())) return;
  const cv = $('#saCv'); const dpr = devicePixelRatio || 1; const g = cv.getContext('2d');
  const size = () => { const r = cv.getBoundingClientRect(); cv.width = r.width * dpr; cv.height = r.height * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  const notes = song.notes.slice(seg.a, seg.b + 1).map((n) => ({ ...n, m: n.m + sh }));
  const ms = notes.map((n) => n.m); const lo = Math.min(...ms) - 3, hi = Math.max(...ms) + 3;
  const user = [];
  // count-in
  for (let i = 3; i > 0 && my === runId; i--) { $('#saMsg').textContent = `Starting in ${i}…`; playNote(sa0, 0.25, 0, { vol: 0.35 }); await sleep(900); }
  if (my !== runId) return;
  $('#saMsg').textContent = 'Sing!';
  const c = audioCtx(); let startAt;
  if (guide) startAt = playSong(song, seg, () => {}); else startAt = c.currentTime + 0.1;
  const songT = () => seg.t0 + (c.currentTime - startAt) * seg.speed;
  const off = mic.on((f) => { const t = songT(); user.push({ t, m: f.voiced ? f.midi : NaN }); });
  const draw = () => {
    if (my !== runId) return;
    const W = cv.clientWidth, H = cv.clientHeight, now = songT();
    g.clearRect(0, 0, W, H);
    const y = drawLanes(g, W, H, lo, hi, { sa: sa0, pcs: null });
    const pps = W / 5 * seg.speed, nowX = W * 0.32, x = (t) => nowX + (t - now) * pps;
    g.textBaseline = 'middle'; g.font = '700 12px Figtree,sans-serif';
    for (const n of notes) {
      const x0 = x(n.t), x1 = x(n.t + n.d); if (x1 < 30 || x0 > W) continue;
      g.fillStyle = css('--acc'); g.globalAlpha = n.t + n.d < now ? 0.35 : 0.85;
      const hgt = Math.max(8, (H / (hi - lo)) * 0.5);
      const gx = gutter();
      g.beginPath(); g.roundRect(Math.max(gx, x0), y(n.m) - hgt / 2, Math.max(3, x1 - Math.max(gx, x0) - 2), hgt, 5); g.fill(); g.globalAlpha = 1;
      const bl = nm(n.m - sa0, sa0, false);
      if (x1 - x0 > g.measureText(bl).width + 10 && x0 > gutter()) { g.fillStyle = '#1a1206'; g.fillText(bl, x0 + 5, y(n.m)); }
    }
    g.strokeStyle = css('--ink'); g.globalAlpha = 0.4; g.lineWidth = 2; g.beginPath(); g.moveTo(nowX, 0); g.lineTo(nowX, H); g.stroke(); g.globalAlpha = 1;
    g.lineWidth = 4; g.lineCap = 'round'; let p = null;
    for (const u of user) {
      if (Number.isNaN(u.m) || x(u.t) < gutter()) { p = null; continue; }
      const tgt = notes.find((n) => u.t >= n.t && u.t < n.t + n.d);
      const mm = tgt ? fold(u.m, tgt.m) : u.m; const dev = tgt ? (mm - tgt.m) * 100 : 0;
      if (p && Math.abs(mm - p.m) < 2) { g.strokeStyle = css(!tgt ? '--mute' : Math.abs(dev) <= S.tol ? '--ok' : dev < 0 ? '--flat' : '--sharp'); g.beginPath(); g.moveTo(x(p.t), y(p.m)); g.lineTo(x(u.t), y(mm)); g.stroke(); }
      p = { t: u.t, m: mm };
    }
    if (now > seg.t1 + 0.6) { finish(); return; }
    raf = requestAnimationFrame(draw);
  };
  const finish = async () => {
    off(); mic.stop(); stopPlayback();
    let wsum = 0, hsum = 0; const judged = [];
    for (const n of notes) {
      const fr = user.filter((u) => u.t >= n.t + Math.min(0.08, n.d * 0.2) && u.t < n.t + n.d && !Number.isNaN(u.m)).map((u) => fold(u.m, n.m));
      const total = Math.max(1, user.filter((u) => u.t >= n.t && u.t < n.t + n.d).length);
      wsum += n.d;
      if (fr.length < total * 0.3) continue;
      const devs = fr.map((m) => (m - n.m) * 100); const hit = devs.filter((d) => Math.abs(d) <= 50).length / total;
      hsum += n.d * Math.min(1, hit);
      const dev = median(devs); const att = median(devs.slice(0, 4));
      const pc = (((n.m - sa0) % 12) + 12) % 12;
      judged.push({ pc, dev, att, verdict: Math.abs(dev) > S.tol ? (dev < 0 ? 'flat' : 'sharp') : att < -45 ? 'scoop' : 'clean', label: nm(n.m - sa0, sa0) });
    }
    const score = (100 * hsum) / Math.max(0.01, wsum);
    const s = summarize(judged);
    await saveSession({ type: 'song', key: 'song', name: song.title, durSec: Math.round((seg.t1 - seg.t0) / seg.speed), score, ...s });
    if (score > (song.best ?? -1)) { song.best = score; await db.saveSong(song); }
    $('#saScore').textContent = Math.round(score) + '%';
    $('#saMsg').textContent = `${Math.round(score)}% of the melody in tune · ${judged.length}/${notes.length} notes sung`;
    $('#saEnd').innerHTML = (s.notes ? summaryCard(s, judged) : '') + `<div class="grid2"><button class="btn pri" id="saAgain">Again</button><button class="btn" id="saDone">Done</button></div>`;
    $('#saAgain').onclick = () => { closeSheet(); singAlong(song); }; $('#saDone').onclick = closeSheet;
  };
  draw();
}

// ================= PROGRESS =================
function lineChart(el, pts, { band = null, zero = false, unit = '', yFmt = (v) => Math.round(v) + unit, emptyMsg = 'No data yet' } = {}) {
  el.innerHTML = '<svg></svg>'; const svg = el.firstChild;
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight; if (!W) return;
    if (!pts.length) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${css('--mute')}" font-size="14">${esc(emptyMsg)}</text>`; return; }
    let lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
    if (band) { lo = Math.min(lo, band[0]); hi = Math.max(hi, band[1]); } if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    const pad = (hi - lo) * 0.12 || 5; lo -= pad; hi += pad;
    const L = 40, R = 10, T = 10, B = 24;
    const x = (i) => L + (pts.length === 1 ? (W - L - R) / 2 : (i / (pts.length - 1)) * (W - L - R)), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    let s = '';
    if (band) s += `<rect x="${L}" y="${y(band[1])}" width="${W - L - R}" height="${y(band[0]) - y(band[1])}" fill="${css('--ok')}" opacity=".14"/>`;
    const ticks = [lo + pad, (lo + hi) / 2, hi - pad];
    ticks.forEach((tv) => { s += `<line x1="${L}" x2="${W - R}" y1="${y(tv)}" y2="${y(tv)}" stroke="${css('--line')}"/><text x="${L - 6}" y="${y(tv) + 4}" text-anchor="end" font-size="11" fill="${css('--mute')}">${esc(yFmt(tv))}</text>`; });
    if (zero) s += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="${css('--mute')}" stroke-dasharray="4 4"/>`;
    s += `<path d="${pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.v).toFixed(1)).join('')}" fill="none" stroke="${css('--acc')}" stroke-width="2.5" stroke-linejoin="round"/>`;
    pts.forEach((p, i) => { s += `<circle cx="${x(i)}" cy="${y(p.v)}" r="${p.base ? 5 : 3.5}" fill="${p.base ? css('--card') : css('--acc')}" stroke="${css('--acc')}" stroke-width="2"/>`; });
    const fd = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    s += `<text x="${L}" y="${H - 4}" font-size="11" fill="${css('--mute')}">${esc(pts[0].base ? 'Dec 6 video' : fd(pts[0].at))}</text><text x="${W - R}" y="${H - 4}" text-anchor="end" font-size="11" fill="${css('--mute')}">${esc(fd(pts.at(-1).at))}</text>`;
    svg.innerHTML = s;
  };
  draw(); new ResizeObserver(draw).observe(svg);
}
async function renderProgress() {
  const all = await db.sessions(); const real = all.filter((s) => !s.baseline);
  const sung = all.filter((s) => s.notes >= 3 && s.meanDev != null).slice(-40);
  const ear = all.filter((s) => s.key === 'intune' && s.earThreshold).slice(-30);
  const days = new Set(real.map((s) => dayKey(s.at))).size;
  const mins = Math.round(real.reduce((a, s) => a + (s.durSec || 0), 0) / 60);
  const recent = real.filter((s) => s.notes >= 3 && s.at > Date.now() - 7 * 864e5);
  const rn = recent.reduce((a, s) => a + s.notes, 0);
  const rMean = rn ? recent.reduce((a, s) => a + s.meanDev * s.notes, 0) / rn : null;
  const rSa = recent.filter((s) => s.saDev != null); const saM = rSa.length ? rSa.reduce((a, s) => a + s.saDev, 0) / rSa.length : null;
  const base = all.find((s) => s.baseline);
  $('#kpis').innerHTML = [
    [days, 'days practised'], [mins, 'minutes total'],
    [rMean == null ? '–' : `<span class="${cls(rMean, S.tol / 2)}">${fmtC(rMean)}</span>`, `avg offset, 7 days${base ? ` (was ${fmtC(base.meanDev)})` : ''}`],
    [saM == null ? '–' : `<span class="${cls(saM, S.tol / 2)}">${fmtC(saM)}</span>`, `Sa offset, 7 days${base ? ` (was ${fmtC(base.saDev)})` : ''}`],
  ].map(([v, l]) => `<div class="kpi"><b>${v}</b><span>${l}</span></div>`).join('');
  lineChart($('#chOffset'), sung.map((s) => ({ v: s.meanDev, at: s.at, base: s.baseline })), { band: [-10, 10], zero: true, unit: '¢' });
  lineChart($('#chClean'), sung.map((s) => ({ v: s.cleanPct, at: s.at, base: s.baseline })), { unit: '%' });
  lineChart($('#chEar'), ear.map((s) => ({ v: s.earThreshold, at: s.at })), { unit: '¢', emptyMsg: 'Play “Sur check” to see this' });
  // per swara
  let pool = real.filter((s) => s.perSwara && s.at > Date.now() - 14 * 864e5); let note = '';
  if (!pool.some((s) => Object.keys(s.perSwara).length)) { pool = all.filter((s) => s.baseline); note = '<p class="s mute">Showing your Dec 6 videos until you have practice data.</p>'; }
  const agg = {}; pool.forEach((s) => Object.entries(s.perSwara || {}).forEach(([pc, [n, sum]]) => { const a = agg[pc] || (agg[pc] = [0, 0]); a[0] += n; a[1] += sum; }));
  const rows = Object.entries(agg).filter(([, [n]]) => n >= 2).sort((a, b) => +a[0] - +b[0]);
  $('#swaraBars').innerHTML = rows.length ? note + rows.map(([pc, [n, sum]]) => { const v = sum / n; const w = Math.min(50, Math.abs(v)); return `<div class="bar"><b>${nm(+pc, saHz(), false)}</b><div class="track"><span class="c"></span><i style="${v < 0 ? `right:50%;width:${w}%` : `left:50%;width:${w}%`};background:var(${Math.abs(v) <= S.tol / 2 ? '--ok' : v < 0 ? '--flat' : '--sharp'})"></i></div><span class="${cls(v, S.tol / 2)}" style="text-align:right">${fmtC(v)}</span></div>`; }).join('') : '<p class="mute s">No data yet.</p>';
  const fdt = (ms) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const list = [...all].reverse().slice(0, 25);
  $('#sessTable').innerHTML = `<thead><tr><th>When</th><th>Activity</th><th class="n">Result</th></tr></thead><tbody>${list.map((s) => `<tr><td>${s.baseline ? 'Dec 6' : esc(fdt(s.at))}</td><td>${esc(s.name)}</td><td class="n">${s.score != null ? Math.round(s.score) + (s.type === 'song' ? '%' : '') : s.meanDev != null ? fmtC(s.meanDev) : '–'}${s.earThreshold ? ` · ${Math.round(s.earThreshold)}¢` : ''}</td></tr>`).join('')}</tbody>`;
}
$('#exportBtn').onclick = async () => {
  const data = await db.exportAll();
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `sur-backup-${new Date().toLocaleDateString('en-CA')}.json`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000); toast('Backup saved to Downloads');
};
$('#importFile').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { await db.importAll(JSON.parse(await f.text())); S = { ...S, ...(await db.get('settings', {})) }; applyS(); renderProgress(); toast('Backup restored'); }
  catch (err) { toast(err.message || 'Couldn’t read that backup'); }
};

// ================= DRONE BUTTON + INIT =================
function setDrone() { $('#droneBtn').setAttribute('aria-pressed', tanpura.on); }
$('#droneBtn').onclick = () => { audioCtx(); tanpura.setSa(saHz()); tanpura.on ? tanpura.stop() : tanpura.start(); setDrone(); };
$('#saBtn').onclick = openSettings;
$('#lvStart').onclick = () => (live.running ? stopLive() : startLive());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#sheet').classList.contains('on')) closeSheet(); });

async function seedBaseline() {
  if (await db.get('seeded')) return;
  const at = new Date(2026, 11, 6, 21, 0).getTime();
  // measured by this app's engine on the vocals separated from the two Dec 6 videos
  const take = (id, name, sa, c, meanDev, saDev, per) => ({ id, at, baseline: true, type: 'video', key: 'video', name, sa, tol: 20, notes: c.n, clean: c.clean, scoop: c.scoop, overshoot: c.over, flat: c.flat, sharp: c.sharp, cleanPct: (100 * c.clean) / c.n, meanDev, saDev, perSwara: per, durSec: 0 });
  await db.addSession(take('base1', 'Video 1 (F♯ minor) baseline', 54, { n: 109, clean: 25, scoop: 4, over: 5, flat: 48, sharp: 27 }, -8.4, -24.0,
    { 0: [30, -719], 2: [34, -413], 3: [19, 43], 5: [8, -120], 7: [6, 45], 8: [8, 341], 10: [4, -92] }));
  await db.addSession({ ...take('base2', 'Video 2 (B major) baseline', 59, { n: 81, clean: 18, scoop: 12, over: 4, flat: 24, sharp: 23 }, 0.5, -1.2,
    { 0: [9, -12], 2: [3, 90], 4: [9, -12], 5: [25, -103], 7: [18, 177], 9: [14, 34], 11: [3, -130] }), at: at + 1000 });
  await db.set('seeded', true);
}

(async function init() {
  S = { ...S, ...(await db.get('settings', {})) };
  applyS();
  // (Sheri's Dec 6 baseline was seeded on his own devices in the first version; new devices start clean.)
  window.addEventListener('hashchange', route);
  route();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
