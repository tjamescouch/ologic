// What drives each input, lane by lane and cycle by cycle. A plan is written in the source as // @stim comments, and one
// integer hash of (seed, word group, cycle, bit) supplies every random word, so any lane replays alone on any backend.
import { VerilogSyntaxError, parse } from './parse.mjs';

export const KINDS = ['random', 'rare', 'seed', 'lane', 'const', 'pulse', 'count', 'list', 'loop', 'data'];
const fmix = h => { h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35); return (h ^ (h >>> 16)) | 0; };
export const mix = (h, k) => fmix(h ^ Math.imul(k + 1 | 0, 0x9E3779B1));
/** 32 random lanes: bit `bit` of cycle t in word group g. */
export const randomWord = (seed, g, t, bit) => mix(mix(mix(seed | 0, g), t), bit);
const LANES = [0xAAAAAAAA | 0, 0xCCCCCCCC | 0, 0xF0F0F0F0 | 0, 0xFF00FF00 | 0, 0xFFFF0000 | 0];
export const lanePattern = i => LANES[i];

function literal(text, w, signed, line) {
  const neg = text[0] === '-', t = neg ? text.slice(1) : text; let v, x = 0n;
  if (/^\d+$/.test(t)) v = BigInt(t); else if (/^0x[0-9a-f]+$/i.test(t)) v = BigInt(t);
  else { let n; try { n = parse(`module m; localparam P = ${t}; endmodule`).modules.get('m').items[0].e; } catch { n = null; } if (n?.k !== 'num') throw new VerilogSyntaxError(`"${text}" is not a number`, line); v = n.v; x = n.x; }
  if (neg) v = -v; return [BigInt.asUintN(w, v), BigInt.asUintN(w, x)];
}

/** Reads one stimulus description: "random every 4", "pulse 2", "list 1 2 8'hzz". */
export function parseStimulus(text, w, line = 0) {
  const [kind, ...a] = text.trim().split(/[\s,]+/), bad = m => { throw new VerilogSyntaxError(m, line); }, whole = (s, what, lo = 0) => { const n = Number(s); if (!/^\d+$/.test(s || '') || n < lo) bad(`${what} needs a whole number${lo ? ` of at least ${lo}` : ''}`); return n; };
  let every = 1; const i = a.indexOf('every'); if (i >= 0) { every = whole(a[i + 1], 'every', 1); a.splice(i, 2); }
  const none = r => { if (a.length) bad(`"${kind}" does not take "${a[0]}"`); return r; };
  switch (kind) {
    case 'random': return none({ kind, every }); case 'seed': return none({ kind: 'random', every: 0 });
    case 'rare': { const n = whole(a.shift() ?? '3', 'rare', 1); if (n > 16) bad('rare goes up to 16: one cycle in 2^16'); return none({ kind, every, n }); }
    case 'lane': return none({ kind, shift: whole(a.shift() ?? '0', 'lane') }); case 'count': return none({ kind, every });
    case 'pulse': case 'pulse_n': return none({ kind: 'pulse', n: whole(a.shift() ?? '2', kind), low: kind === 'pulse_n' });
    case 'const': { if (a.length !== 1) bad('const takes one value'); const [v, x] = literal(a[0], w, false, line); return { kind, v, x }; }
    case 'list': case 'loop': if (!a.length) bad(`${kind} needs values`); return { kind, every, values: a.map(s => literal(s, w, false, line)) };
    case 'data': return none({ kind });
  }
  return bad(`"${kind}" is not a stimulus; use ${KINDS.join(', ')}`);
}

/** Per input bit: how its word is made. Options may carry stimulus: { name: 'text' }, which beats the source's comments. */
export function planStimulus(design, inputs, options = {}) {
  const given = new Map(), bits = [], table = [], described = [];
  for (const n of design.notes) if (n.kind === 'stim') { const m = /^(\S+)\s+(.+)$/.exec(n.text); if (!m) throw new VerilogSyntaxError('write // @stim input kind', n.line); if (!inputs.some(i => i.name === m[1])) throw new VerilogSyntaxError(`// @stim names ${m[1]}, which is not an input of ${design.top}`, n.line); given.set(m[1], { text: m[2], line: n.line }); }
  for (const [k, text] of Object.entries(options.stimulus || {})) given.set(k, { text, line: 0 });
  for (const inp of inputs) {
    if (inp.clock) { for (let i = 0; i < inp.w; i++) bits.push({ kind: 'const', v: 0, xv: 0, x: false }); described.push({ name: inp.name, text: 'clock' }); continue; }
    const auto = inp.inout ? `const ${inp.w}'bz` : inp.w === 1 && /(^|_)a?(rst|reset)n?(_|$)/i.test(inp.name) ? /n$|_n(_|$)|_b$/i.test(inp.name) ? 'pulse_n 2' : 'pulse 2' : 'random', q = given.get(inp.name) || { text: auto, line: 0 }, s = parseStimulus(q.text, inp.w, q.line);
    described.push({ name: inp.name, text: q.text, auto: !given.has(inp.name) }); const at = table.length, words = Math.ceil(inp.w / 32), x = s.kind === 'data' ? design.four : design.four && s.values?.some(v => v[1]);
    if (s.values) for (const [v, xv] of s.values) { for (let k = 0; k < words; k++) table.push(Number(v >> BigInt(32 * k) & 0xFFFFFFFFn) | 0); if (x) for (let k = 0; k < words; k++) table.push(Number(xv >> BigInt(32 * k) & 0xFFFFFFFFn) | 0); }
    for (let i = 0; i < inp.w; i++) {
      const id = bits.length;
      if (s.kind === 'const') { const v = Number(s.v >> BigInt(i) & 1n), xv = Number(s.x >> BigInt(i) & 1n); bits.push({ kind: 'const', v: xv && !design.four ? 0 : v, xv: design.four ? xv : 0, x: design.four && !!xv }); }
      else if (s.kind === 'lane') bits.push(i + s.shift > 15 ? { kind: 'const', v: 0, xv: 0, x: false } : { kind: 'lane', bit: i + s.shift, x: false });
      else if (s.kind === 'count') bits.push(i > 31 ? { kind: 'const', v: 0, xv: 0, x: false } : { kind: 'count', bit: i, every: s.every, x: false });
      else if (s.kind === 'pulse') bits.push(i ? { kind: 'const', v: 0, xv: 0, x: false } : { kind: 'pulse', n: s.n, low: s.low, x: false });
      else if (s.values) bits.push({ kind: 'list', loop: s.kind === 'loop', every: s.every, len: s.values.length, at: at + (i >> 5), stride: words * (x ? 2 : 1), xat: at + words + (i >> 5), bit: i & 31, x });
      else if (s.kind === 'data') bits.push({ kind: 'data', id, x });
      else bits.push({ kind: s.kind, every: s.every, n: s.n, id, x: false });
    }
  }
  return { bits, table, described, usesData: bits.some(b => b.kind === 'data') };
}

/** The word a plan gives one input bit: the reference that both generated backends must equal. */
export function inputWord(p, plane, { seed, g, t, table, data, groups, count, broadcast = -1 }) {
  const lane = broadcast >= 0, gg = lane ? broadcast >> 5 : g, splat = w => (lane ? -(w >>> (broadcast & 31) & 1) : w);
  switch (p.kind) {
    case 'const': return -(plane ? p.xv : p.v);
    case 'random': return splat(randomWord(seed, gg, p.every ? Math.floor(t / p.every) : 0, p.id));
    case 'rare': { let r = -1; for (let i = 0; i < p.n; i++) r &= randomWord(seed, gg, Math.floor(t / p.every), p.id + 65536 * (i + 1)); return splat(r); }
    case 'lane': return splat(p.bit < 5 ? LANES[p.bit] : -(gg >>> (p.bit - 5) & 1));
    case 'count': return -(Math.floor(t / p.every) >>> p.bit & 1);
    case 'pulse': return -((t < p.n) !== p.low);
    case 'list': { let i = Math.floor(t / p.every); i = p.loop ? i % p.len : Math.min(i, p.len - 1); return -(table[(plane ? p.xat : p.at) + i * p.stride] >>> p.bit & 1); }
    case 'data': return splat(data[((t * 2 + plane) * count + p.id) * groups + gg]);
  }
}
