// IEEE 1364 value change dump: a writer for simulated lanes, and a reader for files from Icarus, Verilator, GTKWave or owaveform.

const id = n => { let s = ''; do { s += String.fromCharCode(33 + n % 94); n = Math.floor(n / 94); } while (n--); return s; };
const nameOf = s => (/^[A-Za-z_][\w$]*$/.test(s) ? s : `\\${s}`);

/** signals: [{ path, w, msb, lsb, scalar, reg, clock }]; text(signal, t) gives its bits, most significant first. A cycle is 10 ns with the clock high for the first half. */
export function writeVcd({ top, signals, cycles, text, comment = '', period = 10 }) {
  const out = ['$date', '  (ologic)', '$end', '$version', '  ologic', '$end'], root = { kids: new Map(), vars: [] }, ids = new Map(); if (comment) out.push('$comment', `  ${comment.replace(/\$end/g, '')}`, '$end'); out.push('$timescale 1ns $end');
  signals.forEach((s, n) => { ids.set(s, id(n)); const parts = s.path.split('.'); let node = root; for (const p of parts.slice(0, -1)) { if (!node.kids.has(p)) node.kids.set(p, { kids: new Map(), vars: [] }); node = node.kids.get(p); } node.vars.push(s); });
  const scope = (name, n) => { out.push(`$scope module ${name} $end`); for (const s of n.vars) out.push(`$var ${s.reg ? 'reg' : 'wire'} ${s.w} ${ids.get(s)} ${nameOf(s.path.split('.').at(-1))}${s.scalar ? '' : ` [${s.msb}:${s.lsb}]`} $end`); for (const [k, q] of n.kids) scope(k, q); out.push('$upscope $end'); };
  scope(top, root); out.push('$enddefinitions $end'); const last = new Map(), brief = v => { const m = /^(0+(?=[01])|x+(?=x)|z+(?=z))/.exec(v); return m ? v.slice(m[1].length) : v; }, line = (s, v) => (s.w === 1 ? `${v}${ids.get(s)}` : `b${brief(v)} ${ids.get(s)}`), clocks = signals.filter(s => s.clock);
  for (let t = 0; t < cycles; t++) {
    const rows = []; for (const s of signals) { if (s.clock) { if (t) rows.push(line(s, '1')); else rows.push(line(s, '0')); continue; } const v = text(s, t); if (last.get(s) !== v) { last.set(s, v); rows.push(line(s, v)); } }
    if (rows.length || !t) { out.push(`#${t * period}`); if (!t) out.push('$dumpvars'); for (const r of rows) out.push(r); if (!t) out.push('$end'); } if (t && clocks.length) out.push(`#${t * period + period / 2}`, ...clocks.map(s => line(s, '0')));
  }
  out.push(`#${cycles * period}`); return out.join('\n') + '\n';
}

/** Signals with each memory replaced by its words, m[0], m[1] and on: what a waveform or a VCD file, which know no memories, can show. */
export function words(signals) { const r = []; for (const s of signals) { if (!s.dims.length) { r.push(s); continue; } const n = s.v.length / s.w; for (let i = 0; i < n; i++) { let k = i; const at = []; for (let j = s.dims.length - 1; j >= 0; j--) { at.unshift(k % s.dims[j].n + s.dims[j].lo); k = Math.floor(k / s.dims[j].n); } r.push({ ...s, dims: [], word: true, group: n > 256 ? `${s.path}[${i - i % 256}\u2013${Math.min(n, i - i % 256 + 256) - 1}]` : null, path: s.path + at.map(q => `[${q}]`).join(''), name: s.name + at.map(q => `[${q}]`).join(''), v: s.v.slice(i * s.w, (i + 1) * s.w), x: s.x.slice(i * s.w, (i + 1) * s.w) }); } } return r; }

/** Reads a VCD into { timescale, end, signals: [{ path, w, msb, lsb, scalar, kind, times, values }] }. values are bit strings of full width. */
export function readVcd(text) {
  const signals = [], byId = new Map(), scope = []; let i = 0, line = 1, time = 0, timescale = '', done = false, end = 0; const n = text.length, real = new Set();
  const fail = m => { const e = new Error(`VCD line ${line}: ${m}`); e.line = line; throw e; };
  const word = () => { while (i < n && text.charCodeAt(i) <= 32) { if (text[i] === '\n') line++; i++; } const s = i; while (i < n && text.charCodeAt(i) > 32) i++; return i > s ? text.slice(s, i) : null; };
  const until = () => { const r = []; for (let w; (w = word()) !== '$end';) { if (w === null) fail('a section has no $end'); r.push(w); } return r; };
  const set = (key, v) => { const s = byId.get(key); if (!s) { if (real.has(key)) return; fail(`the change of "${key}" has no $var`); } if (v.length < s.w) v = (v[0] === 'x' || v[0] === 'z' ? v[0] : '0').repeat(s.w - v.length) + v; else if (v.length > s.w) v = v.slice(-s.w); if (s.times.at(-1) === time) { s.values[s.values.length - 1] = v; if (s.values.length > 1 && s.values.at(-2) === v) { s.times.pop(); s.values.pop(); } } else if (s.values.at(-1) !== v) { s.times.push(time); s.values.push(v); } };
  for (let w; (w = word()) !== null;) {
    const c = w[0];
    if (c === '$') {
      if (w === '$scope') { const r = until(); if (r.length < 2) fail('$scope needs a type and a name'); scope.push(r[1]); } else if (w === '$upscope') { until(); scope.pop(); } else if (w === '$timescale') timescale = until().join('');
      else if (w === '$enddefinitions') { until(); done = true; } else if (w === '$var') {
        const r = until(); if (r.length < 4) fail('$var needs a type, a width, a code and a name'); const wide = Number(r[1]), code = r[2]; if (!(wide >= 1 && wide <= 1e6)) fail(`bad width ${r[1]}`); if (r[0] === 'real' || r[0] === 'realtime' || r[0] === 'event') { real.add(code); continue; }
        let name = r.slice(3).join(''), m = /\[(-?\d+)(?::(-?\d+))?\]$/.exec(name), msb = wide - 1, lsb = 0, scalar = wide === 1; if (m && m[2] !== undefined) { msb = +m[1]; lsb = +m[2]; scalar = false; name = name.slice(0, m.index); } if (name[0] === '\\') name = name.slice(1);
        const same = byId.get(code), s = { path: [...scope, name].join('.'), w: wide, msb, lsb, scalar, kind: r[0], times: same ? same.times : [], values: same ? same.values : [] }; if (!same) byId.set(code, s); signals.push(s);
      } else if (w === '$comment' || w === '$date' || w === '$version') until(); else if (/^\$(dumpvars|dumpall|dumpon|dumpoff|end)$/.test(w)) continue; else fail(`unknown keyword ${w}`);
    } else if (c === '#') { const t = Number(w.slice(1)); if (!Number.isFinite(t) || t < time) fail(`bad time ${w}`); time = t; end = t; }
    else if (!done) fail(`"${w.slice(0, 20)}" before $enddefinitions; is this a VCD file?`);
    else if (/^[01xXzZ]/.test(c)) set(w.slice(1), c.toLowerCase()); else if (c === 'b' || c === 'B') { const v = w.slice(1).toLowerCase(), k = word(); if (!/^[01xz]+$/.test(v) || k === null) fail(`bad vector change ${w}`); set(k, v); } else if (c === 'r' || c === 'R') word(); else fail(`unexpected "${w.slice(0, 20)}"`);
  }
  if (!done) fail('the file ends before $enddefinitions'); if (!signals.length) fail('the file declares no signals'); return { timescale, end, signals };
}
/** Value of a read signal at a time, or all x before its first change. */
export function valueAt(s, t) { let a = 0, b = s.times.length; while (a < b) { const m = a + b >> 1; if (s.times[m] <= t) a = m + 1; else b = m; } return a ? s.values[a - 1] : 'x'.repeat(s.w); }
