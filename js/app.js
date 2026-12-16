// 介面：讀檔、解碼、呼叫分析、呈現和弦譜 / 和弦圖 / TAB、播放同步、匯出。
import { analyzeSong, buildMeasures, BEATS_PER_MEASURE, SLOTS_PER_BEAT } from './analyze.js';
import { chordName, keyName, parseChord, transposeChord, transposeKey, noteName } from './theory.js';
import { chordDiagramSVG, chordShape, mapToFretboard, renderTabText, suggestCapo } from './guitar.js';

const ANALYSIS_SR = 22050;
const $ = (sel) => document.querySelector(sel);

const state = {
  file: null,
  result: null,
  transpose: 0,
  capo: 0,
  capoOptions: [],
  editMode: false,
  objectUrl: null,
};

// ---------- 檔案輸入 ----------
const drop = $('#drop');
const fileInput = $('#file');
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) setFile(fileInput.files[0]); });

function setFile(file) {
  state.file = file;
  $('#file-name').textContent = `${file.name}（${(file.size / 1048576).toFixed(1)} MB）`;
  $('#analyze').disabled = false;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(file);
  $('#player').src = state.objectUrl;
}

$('#analyze').addEventListener('click', run);

function setProgress(p, stage) {
  $('#progress').hidden = false;
  $('#progress-bar').style.width = `${Math.round(p * 100)}%`;
  $('#progress-text').textContent = `${stage}（${Math.round(p * 100)}%）`;
}

async function decode(file) {
  const buf = await file.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let audio;
  try {
    audio = await ctx.decodeAudioData(buf);
  } finally {
    ctx.close();
  }
  // 重新取樣到 22.05 kHz 單聲道，分析更快
  const length = Math.ceil(audio.duration * ANALYSIS_SR);
  const off = new OfflineAudioContext(1, length, ANALYSIS_SR);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  return rendered.getChannelData(0).slice();
}

function analyzeInWorker(samples, options) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(err);
      return;
    }
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') setProgress(0.1 + m.progress * 0.9, m.stage);
      else if (m.type === 'done') { worker.terminate(); resolve(m.result); }
      else if (m.type === 'error') { worker.terminate(); reject(new Error(m.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(e); };
    worker.postMessage({ samples, sampleRate: ANALYSIS_SR, options }, [samples.buffer]);
  });
}

async function run() {
  if (!state.file) return;
  const btn = $('#analyze');
  btn.disabled = true;
  $('#error').hidden = true;
  try {
    setProgress(0.02, '解碼音訊…');
    const samples = await decode(state.file);
    const options = { extended: $('#opt-extended').checked, melody: $('#opt-melody').checked };
    setProgress(0.1, '開始分析…');
    let result;
    try {
      result = await analyzeInWorker(samples.slice(), options);
    } catch (err) {
      console.warn('Worker 無法使用，改在主執行緒分析：', err);
      await new Promise((r) => setTimeout(r, 30));
      result = analyzeSong(samples, ANALYSIS_SR, options, () => {});
    }
    state.result = result;
    state.transpose = 0;
    state.capoOptions = suggestCapo(usageOf(result));
    state.capo = state.capoOptions[0].capo;
    $('#transpose').value = '0';
    $('#progress').hidden = true;
    $('#results').hidden = false;
    renderAll();
    $('#results').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    console.error(err);
    $('#progress').hidden = true;
    $('#error').hidden = false;
    $('#error').textContent = `分析失敗：${err.message || err}。請確認檔案是瀏覽器支援的音訊格式（mp3 / wav / m4a / ogg / flac）。`;
  } finally {
    btn.disabled = false;
  }
}

// ---------- 和弦換算 ----------
function usageOf(result) {
  return result.beatChords.map((b, i) => ({ chord: b.chord, duration: result.grid[i].end - result.grid[i].start }));
}

/** 原始（實際音高）和弦 → 目前移調、Capo 下的「按法」和弦 */
const shapeOf = (chord) => transposeChord(chord, state.transpose - state.capo);
const soundOf = (chord) => transposeChord(chord, state.transpose);
const shapeKey = () => transposeKey(state.result.key, state.transpose - state.capo);
const soundKey = () => transposeKey(state.result.key, state.transpose);
const shapeName = (chord) => chordName(shapeOf(chord), shapeKey());
const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// ---------- 呈現 ----------
function renderAll() {
  renderSummary();
  renderCapoSelect();
  renderSheet();
  renderDiagrams();
  renderTab();
}

function renderSummary() {
  const r = state.result;
  $('#sum-key').textContent = keyName(soundKey());
  $('#sum-bpm').textContent = `${Math.round(r.bpm)}${r.beatsDetected ? '' : '（未偵測到明確節拍）'}`;
  $('#sum-dur').textContent = fmtTime(r.duration);
  const cents = Math.round(r.tuning * 100);
  $('#sum-tuning').textContent = cents === 0 ? '標準 A440' : `${cents > 0 ? '+' : ''}${cents} 音分`;
  const capoText = state.capo
    ? `Capo ${state.capo}，用 ${noteName(shapeKey().tonic, shapeKey())}${shapeKey().mode === 'minor' ? 'm' : ''} 調指法`
    : '不用 Capo';
  $('#sum-capo').textContent = capoText;
}

function renderCapoSelect() {
  const sel = $('#capo');
  sel.innerHTML = '';
  const usage = usageOf(state.result).map((u) => ({ ...u, chord: soundOf(u.chord) }));
  state.capoOptions = suggestCapo(usage);
  const bestCapo = state.capoOptions[0].capo;
  for (let c = 0; c <= 7; c++) {
    const opt = state.capoOptions.find((o) => o.capo === c);
    const o = document.createElement('option');
    o.value = String(c);
    const barre = Math.round(opt.barreRatio * 100);
    o.textContent = `${c === 0 ? '不夾' : `Capo ${c}`}${c === bestCapo ? ' ★推薦' : ''}（橫按 ${barre}%）`;
    if (c === state.capo) o.selected = true;
    sel.appendChild(o);
  }
}

function renderSheet() {
  const measures = buildMeasures(state.result);
  const sheet = $('#sheet');
  sheet.innerHTML = '';
  let prev;
  for (const m of measures) {
    const box = document.createElement('div');
    box.className = 'measure';
    box.dataset.start = m.start;
    box.dataset.end = m.end;
    box.title = `第 ${m.index + 1} 小節・${fmtTime(m.start)}`;
    const num = document.createElement('span');
    num.className = 'mnum';
    num.textContent = m.index + 1;
    box.appendChild(num);
    m.beats.forEach((b) => {
      const cell = document.createElement('div');
      cell.className = 'beat';
      if (b) {
        const name = shapeName(b.chord);
        const changed = prev === undefined || name !== prev;
        cell.textContent = changed ? name : '/';
        if (changed) cell.classList.add('change');
        if (!b.chord) cell.classList.add('nc');
        cell.dataset.gi = b.gi;
        cell.dataset.start = b.start;
        prev = name;
      } else {
        cell.classList.add('empty');
      }
      box.appendChild(cell);
    });
    sheet.appendChild(box);
  }
}

function renderDiagrams() {
  const seen = new Map();
  for (const b of state.result.beatChords) {
    if (!b.chord) continue;
    const s = shapeOf(b.chord);
    const k = `${s.root}:${s.type}`;
    seen.set(k, { chord: s, count: (seen.get(k)?.count || 0) + 1 });
  }
  const list = [...seen.values()].sort((a, b) => b.count - a.count);
  const wrap = $('#diagrams');
  wrap.innerHTML = '';
  for (const { chord } of list) {
    const div = document.createElement('div');
    div.className = 'diagram';
    div.innerHTML = chordDiagramSVG(chord, { key: shapeKey() });
    const sh = chordShape(chord);
    const tag = document.createElement('span');
    tag.className = `tag ${sh.kind}`;
    tag.textContent = sh.kind === 'open' ? '開放和弦' : '橫按';
    div.appendChild(tag);
    wrap.appendChild(div);
  }
}

/** 產生 TAB 所需的小節資料（含和弦名稱與旋律音符位置）。 */
function tabMeasures() {
  const r = state.result;
  const measures = buildMeasures(r);
  const pad = measures.length ? measures[0].pad : 0;
  const notes = r.notes.map((n) => ({ ...n, midi: n.midi + state.transpose }));
  const pos = mapToFretboard(notes.map((n) => n.midi), { capo: state.capo });
  const out = measures.map(() => ({ chords: [], notes: [] }));
  let prev;
  measures.forEach((m, mi) => {
    m.beats.forEach((b, bi) => {
      if (!b) return;
      const name = shapeName(b.chord);
      if (name !== prev) out[mi].chords.push({ beat: bi, name });
      prev = name;
    });
  });
  const perMeasure = BEATS_PER_MEASURE * SLOTS_PER_BEAT;
  notes.forEach((n, i) => {
    const g = n.slot + pad * SLOTS_PER_BEAT;
    const mi = Math.floor(g / perMeasure);
    if (out[mi] && pos[i]) out[mi].notes.push({ slot: g % perMeasure, string: pos[i].string, fret: pos[i].fret });
  });
  return out;
}

function renderTab() {
  const r = state.result;
  const section = $('#tab-section');
  if (!r.notes.length) {
    section.hidden = false;
    $('#tab').textContent = '（沒有擷取到旋律。勾選「擷取旋律」後重新分析；旋律擷取在人聲或單一樂器清楚的音檔效果最好。）';
    return;
  }
  section.hidden = false;
  const pre = $('#tab');
  // 依容器寬度決定每行幾小節（每小節約 36 個等寬字元）
  const probe = document.createElement('span');
  probe.textContent = '0'.repeat(40);
  probe.style.visibility = 'hidden';
  pre.textContent = '';
  pre.appendChild(probe);
  const charW = probe.getBoundingClientRect().width / 40 || 8;
  const perLine = Math.max(1, Math.min(4, Math.floor((pre.clientWidth - 40) / (charW * 36))));
  pre.textContent = renderTabText(tabMeasures(), { measuresPerLine: perLine });
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.result) renderTab(); }, 200);
});

// ---------- 文字匯出 ----------
function chordSheetText() {
  const measures = buildMeasures(state.result);
  const lines = [];
  let prev;
  let row = [];
  measures.forEach((m, i) => {
    const cells = m.beats.map((b) => {
      if (!b) return ' ';
      const n = shapeName(b.chord);
      const out = n !== prev ? n : '/';
      prev = n;
      return out;
    });
    row.push(cells.map((c) => c.padEnd(5)).join(''));
    if (row.length === 4 || i === measures.length - 1) {
      lines.push(`| ${row.join('| ')}|`);
      row = [];
    }
  });
  return lines.join('\n');
}

function exportText() {
  const r = state.result;
  const title = state.file ? state.file.name.replace(/\.[^.]+$/, '') : 'song';
  const head = [
    title,
    `調性：${keyName(soundKey())}　速度：約 ${Math.round(r.bpm)} BPM　拍號：4/4`,
    state.capo ? `Capo：第 ${state.capo} 格（以下為按法和弦）` : 'Capo：不用',
    state.transpose ? `移調：${state.transpose > 0 ? '+' : ''}${state.transpose} 半音` : '',
    '',
    '【和弦譜】（/ 表示延續前一個和弦，每格一拍）',
    chordSheetText(),
    '',
  ].filter((l, i) => l !== '' || i > 3);
  if (r.notes.length) head.push('【旋律 TAB】', renderTabText(tabMeasures()));
  head.push('', '由 SongtoGuitar 自動產生，僅供參考，請以耳朵校正。');
  const blob = new Blob([head.join('\n')], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${title}-吉他譜.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- 控制項 ----------
$('#transpose').addEventListener('change', (e) => {
  state.transpose = Number(e.target.value);
  // 移調後重新推薦 Capo
  const usage = usageOf(state.result).map((u) => ({ ...u, chord: soundOf(u.chord) }));
  state.capo = suggestCapo(usage)[0].capo;
  renderAll();
});
$('#capo').addEventListener('change', (e) => {
  state.capo = Number(e.target.value);
  renderAll();
});
$('#export').addEventListener('click', exportText);
$('#print').addEventListener('click', () => window.print());
$('#edit-mode').addEventListener('change', (e) => {
  state.editMode = e.target.checked;
  $('#sheet').classList.toggle('editing', state.editMode);
});

// 點小節：跳到該處播放；編輯模式下點拍子：修改和弦
$('#sheet').addEventListener('click', (e) => {
  const cell = e.target.closest('.beat');
  const box = e.target.closest('.measure');
  if (!box) return;
  if (state.editMode && cell && cell.dataset.gi !== undefined) {
    const gi = Number(cell.dataset.gi);
    const current = shapeName(state.result.beatChords[gi].chord);
    const input = prompt('輸入這一拍開始的和弦（按法名稱，例如 C、Am、G7、Fmaj7、Dsus4；N.C. 表示無和弦）。\n會套用到這拍起、直到原本和弦改變為止。', current);
    if (input === null) return;
    let parsed;
    try {
      parsed = parseChord(input.trim());
    } catch {
      alert('看不懂這個和弦名稱，支援：C、Cm、C7、Cm7、Cmaj7、Csus4（可加 # 或 b）');
      return;
    }
    const original = transposeChord(parsed, -(state.transpose - state.capo));
    const bc = state.result.beatChords;
    const old = bc[gi].chord;
    const same = (a, b) => (a && b ? a.root === b.root && a.type === b.type : a === b);
    for (let i = gi; i < bc.length && same(bc[i].chord, old); i++) bc[i] = { chord: original, confidence: 1 };
    renderAll();
    return;
  }
  const player = $('#player');
  const t = cell && cell.dataset.start ? Number(cell.dataset.start) : Number(box.dataset.start);
  player.currentTime = t;
  player.play();
});

// 播放時高亮目前小節與拍子
let lastActive = null;
function tick() {
  const player = $('#player');
  if (state.result && !player.paused) {
    const t = player.currentTime;
    const cells = document.querySelectorAll('#sheet .beat[data-start]');
    let active = null;
    for (const c of cells) {
      if (Number(c.dataset.start) <= t) active = c; else break;
    }
    if (active !== lastActive) {
      lastActive?.classList.remove('now');
      lastActive?.closest('.measure').classList.remove('playing');
      if (active) {
        active.classList.add('now');
        const box = active.closest('.measure');
        box.classList.add('playing');
        if ($('#follow').checked) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      lastActive = active;
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
