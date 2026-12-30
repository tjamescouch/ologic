// The page: keeps what the user chose, asks the worker for results, and draws them.
import { PRESETS, presetSource } from './presets.mjs';
import { readRun, laneOfFault } from './sim.mjs';
import { included, includes } from './parse.mjs';
import { readVcd, writeVcd } from './vcd.mjs';
import { draw, curve, valueOf, format } from './scope.mjs';

const $ = id => document.getElementById(id), HEAD = 20, el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }, num = n => n.toLocaleString('en-US'), clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const S = { preset: null, source: '', files: {}, mode: 'single', backend: 'auto', states: 4, lanes: 1024, cycles: 64, seed: 1, lane: 0, pins: null, open: new Set(['']), radix: 'hex', divergence: false, curve: null, cursors: { A: null, B: null }, view: { t0: 0, t1: 64 }, fitted: true };
const LIMITS = { lanes: [1, 65536], cycles: [1, 16384], seed: [0, 4294967295], lane: [0, 1048575] };
let worker = null, id = 0, busy = false, design = null, trace = null, run = null, fault = null, file = null, items = [], changes = new Map(), bands = new Map(), sent = 0, dirty = false;

// ---- jobs ----
function start() { worker = new Worker(new URL('worker.mjs', import.meta.url), { type: 'module' }); worker.onmessage = ({ data }) => { if (data.id === id) receive[data.type](data); }; worker.onerror = e => { e.preventDefault(); receive.refused({ error: { name: 'Error', message: e.message || 'the simulation worker stopped', line: 0 } }); worker.terminate(); worker = null; }; }
function submit() {
  id++; if (busy === 'cpu') { worker?.terminate(); worker = null; } if (!worker) start();    // a long CPU run cannot be interrupted, only dropped
  const viewed = file; busy = true; file = null; sent = performance.now(); if (trace) { if (viewed) { items = signals(design.meta); scale(); } build(); paint(); }    // what stays on screen meanwhile is the last run, under its own names
  document.body.classList.add('stale-wave', 'stale-run'); status('compiling');
  worker.postMessage({ type: 'job', id, source: S.source, files: used(), mode: S.mode, states: S.states, lanes: S.lanes, cycles: S.cycles, seed: S.seed, lane: S.lane, backend: S.backend }); link();
}
const status = t => { $('status').textContent = t; document.body.dataset.state = busy ? 'busy' : 'idle'; };
const cautions = list => list.map(w => { const p = el('p', { textContent: `line ${w.line}: ${w.message}` }); p.dataset.warning = w.line; return p; });
const receive = {
  refused({ error }) {
    busy = false; document.body.classList.remove('stale-wave', 'stale-run'); const old = !!trace; for (const c of old ? ['stale-wave', 'stale-run'] : []) document.body.classList.add(c); mark(error.line); const b = $('banner'); b.hidden = false; const at = error.line && !error.message.startsWith('line ') ? `line ${error.line}: ` : ''; b.replaceChildren(el('b', { textContent: error.name }), ` ${at}${error.message}${/[.?!]$/.test(error.message) ? '' : '.'}${old ? ' The waveform on screen is from the last design that compiled.' : ''}`); if (error.line) b.append(el('button', { textContent: `GO TO LINE ${error.line}`, onclick: () => goto(error.line) }));
    status(old ? 'refused; showing the last good result' : 'refused');
  },
  compiled(m) {
    $('banner').hidden = true; mark(0); design = m; S.lane = m.lane; $('lane').value = m.lane; $('wgsl').textContent = m.wgsl; const text = m.ms ? `${m.ms.toFixed(1)} ms` : 'cached'; $('compiled').replaceChildren('Verilog → WGSL ', el('b', { textContent: text }));
    const f = $('facts'); f.replaceChildren(el('p', { textContent: `${m.top}: ${num(m.meta.gates)} gates in ${m.depth} levels, ${num(m.stateWords)} state words, ${num(m.wgsl.split('\n').length)} lines of WGSL` }), ...cautions(m.warnings), el('p', { className: 'quiet', textContent: `Inputs: ${m.stimulus.map(s => `${s.name} ${s.text}${s.auto ? ' (default)' : ''}`).join(' · ')}` }), ...(Object.keys(used()).length ? [el('p', { className: 'quiet', textContent: `Includes: ${Object.keys(used()).join(' · ')}` })] : []));
    items = signals(m.meta); build(); status('replaying the lane');
  },
  warned(m) { $('facts').querySelectorAll('[data-warning]').forEach(e => e.remove()); $('facts').firstChild.after(...cautions(m.warnings)); },
  trace(m) { trace = readRun(design.meta, m.run); trace.lane = S.lane = m.lane; changes = new Map(); document.body.dataset.lane = m.lane; document.body.classList.remove('stale-wave'); scale(); $('lane').value = m.lane; if (!busy) status(idle()); else document.body.dataset.first = (performance.now() - sent).toFixed(1); paint(); },
  stage(m) { if (m.text === 'running on the CPU') busy = 'cpu'; status(m.text); },
  done(m) {
    busy = !!m.early; run = readRun(design.meta, m.run); run.mode = S.mode; run.note = m.note; run.pipelineMs = m.pipelineMs; fault = m.fault; bands = new Map(); document.body.classList.remove('stale-run'); const gpu = run.backend === 'WebGPU', t = run.telemetry;
    $('badge').textContent = m.early ? 'CPU 32-BIT SWAR, SHADER BUILDING' : gpu ? `WEBGPU ${m.adapter}`.trim() : S.backend === 'cpu' ? 'CPU 32-BIT SWAR' : 'CPU 32-BIT SWAR FALLBACK'; $('badge').title = m.note || '';
    $('speed').replaceChildren(el('b', { textContent: `${t.geps >= 10 ? t.geps.toFixed(0) : t.geps.toFixed(2)} GEPS` }), ` · ${num(t.evaluations)} gate evaluations in ${t.ms.toFixed(1)} ms${gpu && m.pipelineMs > 1 ? ` · shader build ${m.pipelineMs.toFixed(0)} ms` : ''}`); $('speed').title = 'Gate evaluations per second, in billions, counted per lane';
    status(m.early ? `shown from the CPU; building the GPU pipeline${m.big}` : idle()); lower(); paint(); if (!m.early) $('live').textContent = `${run.backend} finished. ${$('figures').innerText.replace(/\s+/g, ' ').slice(0, 160)}`;
  },
};
const idle = () => `ready · ${{ single: 'one lane', ensemble: `${num(S.lanes)} lanes`, fault: `${num(fault?.total || 0)} faults` }[S.mode]} × ${num(S.cycles)} cycles${run?.note ? ` · ${run.note}, so the CPU ran it` : ''}`;
function lane(n) { S.lane = clamp(n, 0, S.mode === 'ensemble' ? S.lanes - 1 : S.mode === 'fault' && run ? run.lanes - 1 : 65535); $('lane').value = S.lane; if (trace && !file && S.lane >= trace.tracedLanes[0] && S.lane < trace.tracedLanes[1]) { trace.lane = S.lane; changes = new Map(); document.body.dataset.lane = S.lane; lower(); paint(); } if (file || (S.mode === 'single' && run)) submit(); else if (worker && !busy) worker.postMessage({ type: 'lane', id, lane: S.lane }); else submit(); lower(); link(); }

// ---- signals ----
function signals(meta) { const r = []; for (const s of meta.signals) { if (!s.dims.length) { r.push(s); continue; } const n = s.v.length / s.w; for (let i = 0; i < n; i++) { let k = i; const at = []; for (let j = s.dims.length - 1; j >= 0; j--) { at.unshift(k % s.dims[j].n + s.dims[j].lo); k = Math.floor(k / s.dims[j].n); } r.push({ ...s, dims: [], word: true, group: n > 256 ? `${s.path}[${i - i % 256}\u2013${Math.min(n, i - i % 256 + 256) - 1}]` : null, path: s.path + at.map(q => `[${q}]`).join(''), name: s.name + at.map(q => `[${q}]`).join(''), v: s.v.slice(i * s.w, (i + 1) * s.w), x: s.x.slice(i * s.w, (i + 1) * s.w) }); } } return r; }
function pinned() {
  const by = new Map(items.map(s => [s.path, s])), have = (S.pins || []).filter(p => by.has(p)); if (have.length) return have.map(p => by.get(p)); if (S.pins && !S.pins.length) return [];
  const p = PRESETS.find(q => q.id === S.preset)?.pins?.filter(q => by.has(q)); if (p?.length && !file) return p.map(q => by.get(q)); return items.filter(s => file || (s.dir && !s.path.includes('.'))).slice(0, file ? 40 : 200);
}
function toggle(path) { const now = pinned().map(s => s.path); S.pins = now.includes(path) ? now.filter(p => p !== path) : [...now, path]; build(path); paint(); }
function change(s, lane) {
  if (s.times) return s; const key = `${lane} ${s.path}`; if (changes.has(key)) return changes.get(key); const times = [], values = []; let last = null;
  for (let t = 0; t < trace.cycles; t++) { const v = trace.text(s, lane, t); if (v !== last) { times.push(t); values.push(v); last = v; } } const c = { times, values }; changes.set(key, c); return c;
}

/** The signal tree: modules open and close, signals pin and unpin, and arrow keys walk it. */
function build(focus) {
  const root = $('tree'), pins = new Set(pinned().map(s => s.path)), hold = root.contains(document.activeElement), node = n => ({ ...n, kids: [], own: [] }), all = new Map();
  const top = { name: file ? file.name : design.top, path: '', module: '', kids: [], own: [] }; all.set('', top);
  const place = path => { if (all.has(path)) return all.get(path); const cut = path.lastIndexOf('.'), up = place(cut < 0 ? '' : path.slice(0, cut)), n = node({ name: path.slice(cut + 1), path, module: '' }); up.kids.push(n); all.set(path, n); return n; };
  if (!file) { const visit = (t, first) => { if (!first) place(t.path).module = t.module || ''; t.children.forEach(c => visit(c)); }; visit(design.tree, true); }
  for (const s of items) { const cut = s.path.lastIndexOf('.'); place(s.group || (cut < 0 ? '' : s.path.slice(0, cut))).own.push(s); }    // a long memory opens 256 words at a time
  const render = (n, level) => {
    const open = S.open.has(n.path), group = el('div'); group.setAttribute('role', 'group'); if (open) { group.append(...n.own.map(s => leaf(s, level + 1)), ...n.kids.map(k => render(k, level + 1))); }
    const row = el('div', { className: 'row' }, open ? '▾' : '▸', el('span', { textContent: n.name })); if (n.module && n.module !== n.name) row.append(el('small', { textContent: n.module })); row.style.paddingLeft = `${10 + level * 12}px`; const e = el('div', {}, row, group); e.dataset.module = n.path || n.name; e.dataset.key = `m ${n.path}`; attrs(e, { role: 'treeitem', tabindex: -1, 'aria-expanded': open, 'aria-level': level + 1, 'aria-label': `module ${n.name}` }); row.onclick = () => { S.open[open ? 'delete' : 'add'](n.path); build(`m ${n.path}`); }; e.act = row.onclick; return e;
  };
  const leaf = (s, level) => { const on = pins.has(s.path), row = el('div', { className: 'row' }, el('span', { className: 'dot' }), el('span', { textContent: s.name || s.path.split('.').at(-1) })); if (s.w > 1) row.append(el('small', { textContent: `[${s.msb}:${s.lsb}]` })); row.style.paddingLeft = `${10 + level * 12}px`; const e = el('div', {}, row); e.dataset.signal = s.path; e.dataset.key = `s ${s.path}`; attrs(e, { role: 'treeitem', tabindex: -1, 'aria-checked': on, 'aria-level': level + 1, 'aria-label': `${s.path}, ${s.w} bit${s.w > 1 ? 's' : ''}` }); row.onclick = () => toggle(s.path); e.act = row.onclick; return e; };
  const at = root.scrollTop; root.replaceChildren(render(top, 0)); root.scrollTop = at; const list = [...root.querySelectorAll('[role=treeitem]')], target = list.find(e => e.dataset.key === focus || e.dataset.key === `s ${focus}`) || list[0]; target.tabIndex = 0; if (hold) target.focus({ preventScroll: true }); names();
}
const attrs = (e, a) => { for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); };
$('tree').onkeydown = e => {
  const list = [...$('tree').querySelectorAll('[role=treeitem]')], now = e.target.closest('[role=treeitem]'), i = list.indexOf(now), go = n => { if (!n) return; now.tabIndex = -1; n.tabIndex = 0; n.focus(); }, open = now?.getAttribute('aria-expanded'); let used = true;
  if (e.key === 'ArrowDown') go(list[i + 1]); else if (e.key === 'ArrowUp') go(list[i - 1]); else if (e.key === 'Home') go(list[0]); else if (e.key === 'End') go(list.at(-1)); else if (e.key === 'Enter' || e.key === ' ') now.act(); else if (e.key === 'ArrowRight') { if (open === 'false') now.act(); else if (open) go(list[i + 1]); } else if (e.key === 'ArrowLeft') { if (open === 'true') now.act(); else go(now.parentElement.closest('[role=treeitem]')); } else used = false; if (used) e.preventDefault();
};

const banded = () => !file && S.mode !== 'single' && run && run.mode === S.mode && run.cycles === S.cycles && !document.body.classList.contains('stale-run'), sizes = () => (!file && S.mode !== 'single' ? [40, 13] : [26, 0]);
function names() { const [h] = sizes(); $('names').replaceChildren(...pinned().map(s => { const r = el('div', { className: 'row', title: `${s.path}${s.line ? `, line ${s.line}` : ''}` }, el('span', { textContent: `\u200e${s.path}` }), el('output')); r.style.height = `${h}px`; r.dataset.signal = s.path; r.tabIndex = 0; r.setAttribute('role', 'listitem'); r.ondblclick = () => s.line && goto(s.line); r.onkeydown = e => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); toggle(s.path); } }; return r; })); const e = $('empty'); e.hidden = pinned().length > 0; e.textContent = 'No signal is pinned. Pick some in the signal list.'; }

/** Fraction of lanes per cycle and bit as an image: ones, disagreement, or in fault mode lanes that left the fault-free value. */
function band(s) {
  if (!banded()) return null; const key = `${s.path} ${S.divergence}`; if (bands.has(key)) return bands.get(key); const w = run.watch.find(q => q.path === s.path); if (!w) { bands.set(key, null); return null; }
  const T = run.cycles, c = el('canvas', { width: T, height: w.w }), g = c.getContext('2d'), im = g.createImageData(T, w.w), total = S.mode === 'fault' ? run.faults : run.lanes, gold = S.mode === 'fault' && trace.tracedLanes ? trace.tracedLanes[0] : 0;
  for (let t = 0; t < T; t++) { const { ones, unknown } = run.statistic(s.path, t); for (let i = 0; i < w.w; i++) { const p = ones[i] / total; let v; if (S.mode === 'fault') { const b = trace.bits(s, gold, t)[i]; v = Math.min(1, b === 1 ? (run.lanes - ones[i]) / total : p) ** .4; } else v = S.divergence ? 4 * p * (1 - p) : p; const at = ((w.w - 1 - i) * T + t) * 4, q = Math.round(18 + 232 * clamp(v, 0, 1)); im.data[at] = im.data[at + 1] = q; im.data[at + 2] = q; im.data[at + 3] = unknown[i] ? 90 : 255; } }
  g.putImageData(im, 0, 0); bands.set(key, c); return c;
}

// ---- drawing ----
const end = () => (file ? file.end : trace ? trace.cycles : S.cycles);
function scale() { const n = end(); if (S.fitted || S.view.t0 >= n) S.view = { t0: 0, t1: n }; for (const k of ['A', 'B']) if (S.cursors[k] !== null) S.cursors[k] = Math.min(S.cursors[k], n - 1); if (S.cursors.A === null) S.cursors.A = 0; }
const paint = () => { if (!dirty) { dirty = true; requestAnimationFrame(render); } };
function render() {
  dirty = false; if (!trace && !file) return; const [rowHeight, bandHeight] = sizes(), wave = $('wave'), view = { ...S.view, end: end(), cursors: S.cursors }, list = pinned(), first = Math.floor(wave.scrollTop / rowHeight) - 1, last = first + wave.clientHeight / rowHeight + 3, gold = !file && S.mode === 'fault' && trace.lane & 31 ? trace.lane & ~31 : -1;
  $('scope').style.height = `${wave.clientHeight}px`; const rows = list.map((s, i) => (i < first || i > last ? null : { w: s.w, clock: s.clock, change: s.clock ? null : change(s, trace?.lane), base: gold >= 0 && !s.clock ? change(s, gold) : null, band: bandHeight ? band(s) : null }));
  draw($('scope'), { rows, view, top: wave.scrollTop, rowHeight, bandHeight, radix: S.radix, head: HEAD });
  const cells = $('names').children, at = S.cursors.A ?? 0; list.forEach((s, i) => { if (!cells[i]) return; const v = s.clock ? '' : valueOf(change(s, trace?.lane), at); cells[i].lastChild.textContent = v === null ? '–' : v && format(v, S.radix); attrs(cells[i], { 'aria-label': `${s.path} ${s.clock ? 'clock' : v === null ? 'no value' : format(v, S.radix)} at ${at}` }); });
  const unit = file ? file.timescale || 'units' : 'cycles'; for (const k of ['A', 'B']) { const e = $(`cursor${k}`), t = S.cursors[k]; e.replaceChildren(`${k} `, el('b', { textContent: t === null ? '–' : num(t) })); attrs(e, { 'aria-valuemin': 0, 'aria-valuemax': Math.max(0, end() - 1), 'aria-valuenow': t ?? 0, 'aria-valuetext': t === null ? 'not placed' : `${t} ${unit}` }); }
  $('delta').replaceChildren('Δt ', el('b', { textContent: S.cursors.B === null ? '–' : `${num(Math.abs(S.cursors.B - S.cursors.A))} ${unit}` }));
  $('viewing').textContent = file ? `viewing ${file.name}` : `lane #${trace.lane}${S.mode === 'fault' ? (trace.lane & 31 ? '' : ' (fault-free)') : ''}`; $('scope').setAttribute('aria-label', `Logic analyzer, ${file ? file.name : `lane ${trace.lane}`}, ${list.length} signals, ${Math.floor(view.t0)} to ${Math.ceil(view.t1)} ${unit}`);
  if (S.mode === 'ensemble' && run && !file) plot(view);
}
const wideMean = (path, t) => { const { ones } = run.statistic(path, t); let s = 0; ones.forEach((n, i) => { s += n * 2 ** i; }); return s / run.lanes; };
function plot(view) { if (run.mode !== 'ensemble') return; const w = run.watch.find(q => q.path === S.curve); if (!w) return; const values = Array.from({ length: run.cycles }, (_, t) => (run.statistic(w.path, t).unknown.some(Boolean) ? null : wideMean(w.path, t))), max = w.w === 1 ? 1 : Math.max(1e-9, ...values.filter(v => v !== null)); curve($('plot'), { values, view, max, label: v => (w.w === 1 ? `${Math.round(v * 100)}%` : v >= 1e5 ? v.toExponential(1) : num(Math.round(v * 10) / 10)) }); const last = values.at(-1); $('plot').setAttribute('aria-label', `${w.w === 1 ? 'Share of lanes with' : 'Mean of'} ${w.path}; at the last cycle ${last === null ? 'unknown' : w.w === 1 ? `${(last * 100).toFixed(1)}%` : last.toFixed(2)}`); }

/** The panel under the waveform: assertions always, then a curve or the fault matrix. */
function lower() {
  const m = S.mode, box = $('figures'), out = []; $('lower').dataset.mode = m; $('curvebox').hidden = m !== 'ensemble'; $('curvebox').style.display = m === 'ensemble' ? '' : 'none'; $('showbox').style.display = m === 'fault' ? '' : 'none'; $('plot').hidden = m !== 'ensemble'; $('faults').hidden = m !== 'fault'; $('lowertitle').textContent = { single: 'ASSERTIONS', ensemble: 'ENSEMBLE', fault: 'STUCK-AT FAULTS' }[m]; for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.mode === m); $('lanesbox').style.display = m === 'ensemble' ? '' : 'none'; $('band').style.display = m === 'ensemble' ? '' : 'none'; $('band').textContent = S.divergence ? 'BAND: DIVERGENCE' : 'BAND: DENSITY';
  if (!run || run.mode !== m) { box.replaceChildren(); return; }
  if (m === 'fault' && fault) { out.push(el('p', {}, el('strong', { id: 'coverage', textContent: `${(fault.coverage * 100).toFixed(1)}%` }), `${num(fault.detected)} of ${num(fault.total)} faults detected in ${num(run.cycles)} cycles`)); if (fault.possible) out.push(el('p', { textContent: `${num(fault.possible)} more only make an output unknown` })); out.push(el('p', { textContent: 'Each square is one fault: white is detected, grey is not. The top row of each pair is stuck at 0, the bottom row stuck at 1.' })); faults(); }
  if (m === 'ensemble') { const old = [...$('curve').options].map(o => o.value).join(), want = run.watch.map(w => w.path); if (old !== want.join()) $('curve').replaceChildren(...want.map(v => el('option', { value: v, textContent: v }))); if (!want.includes(S.curve)) S.curve = [PRESETS.find(p => p.id === S.preset)?.curve, run.watch.find(w => w.w === 1)?.path, want[0]].find(v => want.includes(v)) ?? null; $('curve').value = S.curve; if (S.curve) { const w = run.watch.find(q => q.path === S.curve), t = run.cycles - 1, x = run.statistic(S.curve, t).unknown.some(Boolean), v = wideMean(S.curve, t); out.push(el('p', {}, el('strong', { id: 'curvevalue', textContent: x ? 'x' : w.w === 1 ? `${(v * 100).toFixed(1)}%` : num(Math.round(v * 100) / 100) }), w.w === 1 ? `of lanes have ${S.curve} at the last cycle` : `mean of ${S.curve} at the last cycle`)); } }
  if (m !== 'fault') { if (!run.channels.length) out.push(el('p', { textContent: 'No assertions. Name a 1-bit signal assert_… and every lane checks that it is never 0. In 4-state, x is reported as unknown.' })); for (const c of run.channels) { const p = el('p'), here = l => (m === 'single' ? l.filter(n => n === S.lane) : l), part = (sign, words, l, when) => { p.append(el('b', { textContent: sign }), `${c.name} ${words}${l.length && m !== 'single' ? ` in ${num(l.length)} lane${l.length > 1 ? 's' : ''}` : ''}`); if (l.length) p.append(el('br')); for (const n of l.slice(0, 8)) p.append(el('button', { textContent: m === 'single' ? `cycle ${when.get(n)}` : `#${n} @${when.get(n)}`, onclick: () => { S.cursors.A = when.get(n); show(S.cursors.A); if (n !== S.lane) lane(n); paint(); } })); }, bad = here(c.lanes()), odd = here(c.unknown()); p.dataset.assertion = c.name; if (bad.length) part('✕ ', 'fails', bad, c.first()); if (bad.length && odd.length) p.append(el('br')); if (odd.length) part('? ', 'is unknown (x or z)', odd, c.firstUnknown()); if (!bad.length && !odd.length) part('✓ ', 'holds', []); out.push(p); } }
  box.replaceChildren(...out);
}
function faults() {
  const rows = fault.rows, sites = rows.length / 2, canvas = $('matrix'), room = Math.max(120, $('cells').clientWidth - 24), tall = $('cells').clientHeight - 20, fits = c => Math.ceil(sites / Math.floor(room / c)) * (2 * c + 5) <= tall;
  let CELL = 7; while (CELL < 22 && fits(CELL + 1)) CELL++; const across = Math.max(8, Math.floor(room / CELL)), down = Math.ceil(sites / across), d = 2, gap = 5; canvas.width = across * CELL * d; canvas.height = Math.max(1, down * (2 * CELL + gap)) * d; canvas.style.width = `${across * CELL}px`; canvas.style.height = `${down * (2 * CELL + gap)}px`; const g = canvas.getContext('2d'); g.scale(d, d);
  rows.forEach((r, i) => { const s = i >> 1, x = s % across * CELL, y = Math.floor(s / across) * (2 * CELL + gap) + (i & 1) * CELL; g.fillStyle = r.status === 'detected' ? '#fff' : r.status === 'possible' ? '#8a8a90' : '#2c2c30'; g.fillRect(x, y, CELL - 1, CELL - 1); if (r.lane === S.lane) { g.strokeStyle = r.status === 'detected' ? '#000' : '#fff'; g.lineWidth = 1.5; g.strokeRect(x + 1, y + 1, CELL - 3, CELL - 3); } });
  canvas.pick = (x, y) => { const c = Math.floor(x / CELL), q = Math.floor(y / (2 * CELL + gap)), b = Math.floor((y - q * (2 * CELL + gap)) / CELL); return b < 2 && c < across ? rows[(q * across + c) * 2 + b] : null; }; canvas.setAttribute('aria-label', `Fault matrix: ${fault.detected} of ${fault.total} detected`);
  const want = $('show').value, list = rows.filter(r => want === 'all' || (r.status === 'detected') === (want === 'detected')), body = el('tbody'); for (const r of list.slice(0, 300)) { const tr = el('tr', { onclick: () => pick(r), tabIndex: 0, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(r); } } }, el('td', { textContent: r.name, title: r.name }), el('td', { textContent: r.stuck }), el('td', { textContent: r.status === 'detected' ? `cycle ${r.cycle}` : r.status === 'possible' ? 'unknown' : 'no' })); tr.dataset.fault = `${r.name}/${r.stuck}`; tr.setAttribute('aria-selected', r.lane === S.lane); body.append(tr); }
  if (list.length > 300) body.append(el('tr', {}, el('td', { colSpan: 3, textContent: `and ${num(list.length - 300)} more` }))); if (!list.length) body.append(el('tr', {}, el('td', { colSpan: 3, textContent: want === 'missed' ? 'every fault is detected' : 'none' }))); $('list').replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...['Signal bit', 'Stuck at', 'Detected'].map(t => el('th', { textContent: t })))), body));
}
function pick(r) { if (r.cycle !== null) { S.cursors.A = r.cycle; show(r.cycle); } lane(r.lane); }
$('matrix').onclick = e => { const r = $('matrix').pick?.(e.offsetX, e.offsetY); if (r) pick(r); }; $('matrix').onmousemove = e => { const r = $('matrix').pick?.(e.offsetX, e.offsetY); $('matrix').title = r ? `${r.name} stuck at ${r.stuck}: ${r.status}${r.cycle === null ? '' : ` at cycle ${r.cycle}`}` : ''; };

// ---- view and cursors ----
function zoom(k, at) { const v = S.view, n = end(), c = at ?? (v.t0 + v.t1) / 2, span = clamp((v.t1 - v.t0) * k, Math.min(4, n), n), t0 = clamp(c - (c - v.t0) * span / (v.t1 - v.t0), 0, n - span); S.view = { t0, t1: t0 + span }; S.fitted = span >= n; paint(); }
function pan(d) { const v = S.view, span = v.t1 - v.t0, t0 = clamp(v.t0 + d, 0, Math.max(0, end() - span)); S.view = { t0, t1: t0 + span }; paint(); }
function show(t) { const v = S.view, span = v.t1 - v.t0; if (t < v.t0 || t >= v.t1) pan(t - span / 2 - v.t0); }
function cursor(k, t) { S.cursors[k] = clamp(Math.floor(t), 0, Math.max(0, end() - 1)); show(S.cursors[k]); paint(); }
for (const target of [$('scope'), $('plot')]) {
  const at = e => { const r = target.getBoundingClientRect(); return S.view.t0 + (e.clientX - r.left) / r.width * (S.view.t1 - S.view.t0); }; let held = null; const touches = new Map(); let pinch = 0;
  target.onpointerdown = e => { target.setPointerCapture(e.pointerId); touches.set(e.pointerId, e.clientX); held = { x: e.clientX, moved: false }; if (touches.size === 2) { const [a, b] = touches.values(); pinch = Math.abs(a - b); } };
  target.onpointermove = e => { if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, e.clientX); if (touches.size === 2) { const [a, b] = touches.values(), d = Math.abs(a - b); if (pinch > 8 && d > 8) zoom(pinch / d, at({ clientX: (a + b) / 2 })); pinch = d; held.moved = true; return; } const d = e.clientX - held.x; if (Math.abs(d) > 3 || held.moved) { held.moved = true; pan(-d / target.clientWidth * (S.view.t1 - S.view.t0)); held.x = e.clientX; } };
  target.onpointerup = e => { if (held && !held.moved && touches.size === 1) cursor(e.shiftKey || e.altKey ? 'B' : 'A', at(e)); touches.delete(e.pointerId); }; target.onpointercancel = e => touches.delete(e.pointerId);
  target.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoom(Math.exp(e.deltaY * .01), at(e)); } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) { e.preventDefault(); pan(e.deltaX / target.clientWidth * (S.view.t1 - S.view.t0)); } }, { passive: false });
}
$('scope').onkeydown = e => { const span = S.view.t1 - S.view.t0; const f = { ArrowLeft: () => cursor(e.shiftKey ? 'B' : 'A', (S.cursors[e.shiftKey ? 'B' : 'A'] ?? 0) - 1), ArrowRight: () => cursor(e.shiftKey ? 'B' : 'A', (S.cursors[e.shiftKey ? 'B' : 'A'] ?? -1) + 1), '+': () => zoom(.5, S.cursors.A), '=': () => zoom(.5, S.cursors.A), '-': () => zoom(2, S.cursors.A), 0: () => fitAll(), PageUp: () => pan(-span / 2), PageDown: () => pan(span / 2) }[e.key]; if (f && !e.metaKey && !e.ctrlKey) { e.preventDefault(); f(); } };
for (const k of ['A', 'B']) $(`cursor${k}`).onkeydown = e => { const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 10, PageDown: -10 }[e.key]; if (d) { e.preventDefault(); cursor(k, (S.cursors[k] ?? (d > 0 ? -d : 0)) + d); } else if (k === 'B' && e.key === 'Delete') { S.cursors.B = null; paint(); } };
const fitAll = () => { S.fitted = true; scale(); paint(); };
$('in').onclick = () => zoom(.5, S.cursors.A >= S.view.t0 && S.cursors.A < S.view.t1 ? S.cursors.A : undefined); $('out').onclick = () => zoom(2); $('fit').onclick = fitAll; $('wave').onscroll = paint; new ResizeObserver(() => { if (S.mode === 'fault' && fault && run?.mode === 'fault') faults(); paint(); }).observe($('right'));

// ---- editor ----
let timer = 0, errorLine = 0;
function gutter() { const n = S.source.split('\n').length, g = $('gutter'); g.replaceChildren(); let text = ''; for (let i = 1; i <= n; i++) if (i === errorLine) { g.append(text, el('b', { textContent: i }), '\n'); text = ''; } else text += `${i}\n`; g.append(text); g.scrollTop = $('rtl').scrollTop; }
function mark(line) { errorLine = line; gutter(); }
function goto(line) { tab('rtl'); const r = $('rtl'), at = S.source.split('\n').slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0), to = S.source.indexOf('\n', at); r.focus(); r.setSelectionRange(at, to < 0 ? S.source.length : to); r.scrollTop = Math.max(0, (line - 6) * 18); }
$('rtl').onscroll = () => { $('gutter').scrollTop = $('rtl').scrollTop; };
$('rtl').oninput = () => { S.source = $('rtl').value; gutter(); clearTimeout(timer); document.body.dataset.state = 'busy'; timer = setTimeout(submit, 160); };
$('rtl').onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); clearTimeout(timer); submit(); } };
function tab(which) { for (const k of ['rtl', 'wgsl']) $(`tab${k}`).setAttribute('aria-selected', k === which); $('editor').hidden = which !== 'rtl'; $('wgsl').hidden = which !== 'wgsl'; }
$('tabrtl').onclick = () => tab('rtl'); $('tabwgsl').onclick = () => tab('wgsl');

// ---- settings ----
function controls() { for (const k of ['backend', 'states', 'lanes', 'cycles', 'seed', 'lane', 'radix']) $(k).value = S[k]; $('preset').value = S.preset || ''; lower(); }
for (const k of ['lanes', 'cycles', 'seed', 'lane']) $(k).onchange = () => { const n = Number($(k).value.replace(/[,\s]/g, '')), [a, top] = LIMITS[k], b = k === 'lane' && S.mode !== 'fault' ? 65535 : top, ok = Number.isInteger(n) && n >= a && n <= b; $(k).setAttribute('aria-invalid', !ok); $('hint').textContent = ok ? '' : `${k} must be a whole number from ${num(a)} to ${num(b)}`; if (!ok) return; if (k === 'lane') lane(n); else { S[k] = n; $(k).value = n; submit(); } };
$('backend').onchange = () => { S.backend = $('backend').value; submit(); }; $('states').onchange = () => { S.states = Number($('states').value); submit(); }; $('radix').onchange = () => { S.radix = $('radix').value; paint(); }; $('band').onclick = () => { S.divergence = !S.divergence; lower(); paint(); }; $('curve').onchange = () => { S.curve = $('curve').value; lower(); paint(); }; $('show').onchange = () => { if (fault) faults(); };
$('prev').onclick = () => lane(S.lane - 1); $('next').onclick = () => lane(S.lane + 1); $('unpin').onclick = () => { S.pins = null; build(); paint(); }; for (const b of $('modes').children) b.onclick = () => { S.mode = b.dataset.mode; if (S.mode === 'fault' && !(S.lane & 31)) S.lane = 1; lower(); names(); submit(); };
async function load(p) { const src = await presetSource(p); Object.assign(S, { preset: p.id, source: src, mode: p.mode, states: p.states, lanes: p.lanes, cycles: p.cycles, lane: p.mode === 'fault' ? 1 : 0, pins: null, curve: p.curve, cursors: { A: 0, B: null }, fitted: true, open: new Set(['']) }); $('rtl').value = src; gutter(); $('rtl').scrollTop = 0; controls(); submit(); }
$('preset').append(el('option', { value: '', textContent: 'your design', disabled: true }), ...PRESETS.map(p => el('option', { value: p.id, textContent: p.name }))); $('preset').onchange = () => load(PRESETS.find(p => p.id === $('preset').value)).catch(failed);
const failed = e => receive.refused({ error: { name: 'Error', message: e.message, line: 0 } });

// ---- links and files ----
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const pack = async s => { const b = await pipe(new TextEncoder().encode(s), new CompressionStream('deflate-raw')); let t = ''; for (const c of b) t += String.fromCharCode(c); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unpack = async s => new TextDecoder().decode(await pipe(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), new DecompressionStream('deflate-raw')));
/** The opened files that the design includes, directly or through each other. */
function used(source = S.source, files = S.files, found = {}) { for (const n of includes(source)) { const f = included(files, n); if (f !== null && !Object.hasOwn(found, f)) { found[f] = files[f]; used(files[f], files, found); } } return found; }
let linking = 0;
async function link() { const n = ++linking, extra = used(), packed = await pack(S.source), inc = Object.keys(extra).length ? await pack(JSON.stringify(extra)) : ''; if (n !== linking) return; const q = new URLSearchParams({ rtl: packed, mode: S.mode, states: S.states, lanes: S.lanes, cycles: S.cycles, seed: S.seed, lane: S.lane }); if (inc) q.set('inc', inc); if (S.backend !== 'auto') q.set('backend', S.backend); if (S.pins) q.set('pins', S.pins.join(' ')); history.replaceState(null, '', `#${q}`); }
async function open() {
  const q = new URLSearchParams(location.hash.slice(1)); if (!q.get('rtl')) { const p = PRESETS.find(p => p.id === q.get('preset')) || PRESETS[0]; await load(p); return; }
  S.source = await unpack(q.get('rtl')); S.files = q.get('inc') ? Object.fromEntries(Object.entries(JSON.parse(await unpack(q.get('inc')))).map(([n, t]) => [n, String(t)])) : {}; if (['single', 'ensemble', 'fault'].includes(q.get('mode'))) S.mode = q.get('mode'); if (/^[24]$/.test(q.get('states'))) S.states = Number(q.get('states')); for (const k of Object.keys(LIMITS)) { const n = Number(q.get(k)); if (q.has(k) && Number.isInteger(n) && n >= LIMITS[k][0] && n <= LIMITS[k][1]) S[k] = n; } if (q.get('backend') === 'cpu') S.backend = 'cpu'; if (q.has('pins')) S.pins = q.get('pins').split(' ').filter(Boolean);
  for (const p of PRESETS) if (await presetSource(p) === S.source) S.preset = p.id; $('rtl').value = S.source; gutter(); controls(); submit();
}
addEventListener('hashchange', () => open().catch(failed));
$('share').onclick = async () => { await link(); let ok = true; try { await navigator.clipboard.writeText(location.href); } catch { ok = false; } $('share').textContent = ok ? 'LINK COPIED' : 'LINK IS IN THE ADDRESS BAR'; setTimeout(() => { $('share').textContent = 'SHARE'; }, 1600); };
function vcd() { const use = file ? items : items.map(s => ({ ...s })); return writeVcd({ top: file ? 'imported' : design.top, signals: use, cycles: trace.cycles, text: (s, t) => trace.text(s, trace.lane, t), comment: `${design.top}, lane ${trace.lane}, seed ${S.seed}, ${S.states}-state` }); }
$('export').onclick = () => { if (!trace || file) return; const a = el('a', { href: URL.createObjectURL(new Blob([vcd()], { type: 'application/octet-stream' })), download: `${design.top}_lane${trace.lane}.vcd` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
/** Opens a waveform, or a design and the files it includes. A file that something includes is kept beside the design; the rest are the design. */
async function take(list) {
  const got = await Promise.all([...list].map(async f => ({ name: f.name, text: await f.text() }))), wave = got.find(f => /\.vcd$/i.test(f.name) || /^\s*\$(date|version|timescale|comment|scope)\b/.test(f.text)); if (wave) { view(wave.name, wave.text); return; }
  const base = n => n.split(/[\\/]/).at(-1), wanted = new Set([S.source, ...Object.values(S.files), ...got.map(f => f.text)].flatMap(includes).map(base)), extra = got.filter(f => wanted.has(f.name) || /\.(vh|svh|inc)$/i.test(f.name)), main = got.filter(f => !extra.includes(f));
  for (const f of extra) S.files = { ...S.files, [f.name]: f.text };
  if (main.length) { S.source = main.map(f => f.text).join('\n'); Object.assign(S, { preset: null, pins: null, fitted: true }); $('rtl').value = S.source; gutter(); controls(); }
  if (main.length || extra.some(f => Object.hasOwn(used(), f.name))) submit(); else status(`kept ${extra.map(f => f.name).join(', ')}; the design does not include it`);
}
function view(name, text) { let v; try { v = readVcd(text); } catch (e) { failed(e); return; } id++; busy = false; file = { name, end: Math.max(1, v.end), timescale: v.timescale }; items = v.signals.map(s => ({ ...s, dims: [], name: s.path.split('.').at(-1) })); S.pins = null; S.open = new Set(['', ...items.map(s => s.path.split('.').slice(0, -1)).flatMap(p => p.map((_, i) => p.slice(0, i + 1).join('.')))]); S.fitted = true; S.cursors = { A: 0, B: null }; document.body.classList.remove('stale-wave'); document.body.classList.add('stale-run'); $('banner').hidden = true; scale(); build(); status(`viewing ${name}; run or edit the design to go back to it`); paint(); }
$('import').onclick = () => $('file').click(); $('file').onchange = () => { const list = [...$('file').files]; $('file').value = ''; if (list.length) take(list).catch(failed); };
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); }); addEventListener('dragleave', () => document.body.classList.remove('drop')); addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drop'); const list = [...e.dataTransfer.files]; if (list.length) take(list).catch(failed); });

export const page = { S, vcd, view, take, render, get file() { return file; }, get trace() { return trace; }, get run() { return run; }, get fault() { return fault; }, get items() { return items; }, laneOfFault }; globalThis.ologic = page;
open().catch(failed);
