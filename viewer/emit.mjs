// One program, two texts: a WGSL compute shader and a JavaScript function. Both walk the same nodes with the same 32-bit
// operators over the same buffers, so their results are the same words.
import { LEAF, NOT, AND, OR, XOR, MUX, SA } from './gates.mjs';
import { INPUT, STATE } from './netlist.mjs';
import { lanePattern } from './stimulus.mjs';

const hex = n => `0x${(n >>> 0).toString(16)}u`;
export const GROUPS = 2048, LANES = 65536;

/** What a kernel reports besides its state: probes for traces, watched bits for statistics, and channels for pass or fail. */
export function plan(p, options = {}) {
  const probes = [], at = new Map(), g = p.g;
  // A probe is ~k for constant k, or index * 2 + inverted into the traced words.
  const probe = n => { if (n < 2) return ~n; let inv = 0; if (g.op[n] === NOT) { n = g.a[n]; inv = 1; } if (!at.has(n)) { at.set(n, probes.length); probes.push(n); } return at.get(n) * 2 + inv; };
  const signals = p.signals.map(s => ({ name: s.name, path: s.path, w: s.w, msb: s.msb, lsb: s.lsb, signed: s.signed, scalar: s.scalar, dims: s.dims, dir: s.dir, reg: s.reg, clock: s.clock, line: s.line, v: s.v.map(probe), x: s.x.map(probe) }));
  const outs = p.signals.filter(s => s.dir && s.dir !== 'input'), asserts = p.signals.filter(s => /^assert_/.test(s.name) && s.w === 1 && !s.dims.length), want = options.watch || [], watch = [], channels = [], flags = [];
  const stats = []; for (const s of p.signals) if (!s.dims.length && !s.clock && (want.includes(s.path) || (!options.watch && outs.includes(s)))) { watch.push({ path: s.path, w: s.w, signed: s.signed, offset: stats.length }); s.v.forEach((v, i) => stats.push([v, s.x[i]])); }
  if (p.sites.length) channels.push({ name: 'detected', kind: 'detected', bits: outs.filter(s => !s.clock).flatMap(s => s.v.map((v, i) => [v, s.x[i]])) }, { name: 'possibly detected', kind: 'potential' }); else for (const s of asserts) channels.push({ name: s.path, kind: 'assert', v: s.v[0], x: s.x[0], line: s.line });
  // Each flag is a word of lanes it has happened in; one with `first` is followed by 32 words that hold, bit by bit, the cycle it first happened in.
  const flag = (kind, first, bit = {}) => { flags.push({ kind, first, row: flags.reduce((n, f) => n + (f.first ? 33 : 1), 0), ...bit }); return flags.length - 1; };
  if (p.sites.length) { channels[0].flag = flag('hard', true); channels[1].flag = flag('soft', false); } else for (const c of channels) { c.flag = flag('fail', true, { v: g.not(c.v), x: c.x ? g.not(c.x) : 1 }); c.unknown = c.x ? flag('unknown', true, { v: c.x, x: 1 }) : -1; }
  return { probes, signals, watch, stats, channels, flags, flagWords: flags.reduce((n, f) => n + (f.first ? 33 : 1), 0) };
}

function body(p, k, L) {
  // L: { ref, let_, inputs, and, not ... } turns nodes into the target language; the shape of the work is decided here once.
  const g = p.g, out = [], r = L.ref;
  const node = n => { switch (g.op[n]) { case AND: return `${r(g.a[n])} & ${r(g.b[n])}`; case OR: return `${r(g.a[n])} | ${r(g.b[n])}`; case XOR: return `${r(g.a[n])} ^ ${r(g.b[n])}`; case MUX: return `${r(g.c[n])} ^ (${r(g.a[n])} & (${r(g.b[n])} ^ ${r(g.c[n])}))`; case SA: { const lo = L.mask(g.b[n], 0), hi = L.mask(g.b[n], 1); return g.c[n] ? `${r(g.a[n])} & ~(${lo} | ${hi})` : `(${r(g.a[n])} | ${hi}) & ~${lo}`; } } };
  return { node, out };
}

function inputCode(p, L, wgsl) {
  const { bits } = p.plan, split = p.sites.length > 0, lines = new Map(), rnd = (every, id) => { const t = every === 0 ? '0' : every === 1 ? 't' : wgsl ? `(t / ${every}u)` : `(t / ${every} | 0)`; const h = every === 1 ? 'ht' : `mix(hg, ${every === 0 && wgsl ? '0u' : t})`; return `mix(${h}, ${id}${wgsl ? 'u' : ''})`; };
  const u = n => (wgsl ? `${n}u` : `${n}`), all = c => (wgsl ? `select(0u, 0xffffffffu, ${c})` : `(${c} ? -1 : 0)`), spread = e => (wgsl ? `(0u - ((${e}) & 1u))` : `(-((${e}) & 1))`), shr = (e, n) => (wgsl ? `(${e} >> ${n}u)` : `(${e} >>> ${n})`), div = (t, e) => (e === 1 ? t : wgsl ? `(${t} / ${e}u)` : `(${t} / ${e} | 0)`);
  const lane = e => (split ? spread(wgsl ? `(${e}) >> (u.lane & 31u)` : `(${e}) >>> (u.lane & 31)`) : e);
  return (index, plane) => {
    const b = bits[index];
    switch (b.kind) {
      case 'random': return lane(rnd(b.every, b.id));
      case 'rare': return lane(Array.from({ length: b.n }, (_, i) => rnd(b.every, b.id + 65536 * (i + 1))).join(' & '));
      case 'lane': return lane(b.bit < 5 ? (wgsl ? hex(lanePattern(b.bit)) : lanePattern(b.bit)) : spread(shr('gs', b.bit - 5)));
      case 'count': return spread(shr(div('t', b.every), b.bit));
      case 'pulse': return all(`t ${b.low ? '>=' : '<'} ${u(b.n)}`);
      case 'list': { const t = div('t', b.every), i = b.loop ? `${b.every === 1 ? t : `(${t})`} % ${u(b.len)}` : `${wgsl ? 'min' : 'Math.min'}(${t}, ${u(b.len - 1)})`; return spread(shr(`stim[${u(plane ? b.xat : b.at)} + (${i}) * ${u(b.stride)}]`, b.bit)); }
      case 'data': return lane(wgsl ? `stim[u.data + ((t * 2u + ${plane}u) * ${bits.length}u + ${b.id}u) * u.groups + gs]` : `stim[u.data + ((t * 2 + ${plane}) * ${bits.length} + ${b.id}) * u.groups + gs]`);
    }
    throw new Error(`stimulus ${b.kind}`);
  };
}

/** The WGSL compute shader of a program, one invocation per 32 lanes, T cycles per dispatch. */
export function wgslOf(p, k) {
  const g = p.g, name = n => (g.op[n] === LEAF ? (g.a[n] === STATE ? `s${g.b[n]}` : `${g.c[n] ? 'z' : 'i'}${g.b[n]}`) : `n${n}`), ref = n => (n === 0 ? '0u' : n === 1 ? '0xffffffffu' : g.op[n] === NOT ? `~${name(g.a[n])}` : name(n));
  const { node } = body(p, k, { ref, mask: (s, v) => `masks[${s * 2 + v}u * u.count + i]` }), input = inputCode(p, null, true), o = [], S = p.states.length;
  o.push(`// ologic: ${p.top}, ${p.four ? '4-state (value and unknown planes)' : '2-state'}${p.sites.length ? `, ${p.sites.length} stuck-at sites` : ''}`, `// ${p.gates} gates in ${p.depth} levels, ${S} state words. Each u32 carries 32 lanes; each invocation runs one word of them.`,
    'struct U { count: u32, base: u32, groups: u32, lanes: u32, seed: u32, t0: u32, cycles: u32, lane: u32, tracebase: u32, tracecount: u32, data: u32, pad: u32 }',
    '@group(0) @binding(0) var<uniform> u: U;', '@group(0) @binding(1) var<storage, read_write> state: array<u32>;    // [state word][word group]', '@group(0) @binding(2) var<storage, read_write> trace: array<u32>;    // [cycle][probe][traced group]', '@group(0) @binding(3) var<storage, read_write> stats: array<atomic<u32>>;    // [cycle][watched bit][ones, unknowns]',
    '@group(0) @binding(4) var<storage, read_write> flags: array<u32>;    // [flag, then 32 bits of its first cycle][word group]', '@group(0) @binding(5) var<storage, read> stim: array<u32>;', '@group(0) @binding(6) var<storage, read> masks: array<u32>;    // [site][stuck at 0, stuck at 1][word group]',
    'fn mix(h: u32, k: u32) -> u32 { var x = h ^ ((k + 1u) * 0x9e3779b1u); x = (x ^ (x >> 16u)) * 0x85ebca6bu; x = (x ^ (x >> 13u)) * 0xc2b2ae35u; return x ^ (x >> 16u); }', ...(k.flags.length ? ['fn note(at: u32, t: u32, news: u32) { if (news == 0u) { return; } for (var b = 0u; b < 32u; b++) { if (((t >> b) & 1u) == 1u) { flags[at + b * u.count] |= news; } } }'] : []), '',
    '@compute @workgroup_size(64)', 'fn main(@builtin(global_invocation_id) id: vec3<u32>) {', '  let i = id.x;', '  if (i >= u.count) { return; }', `  let g = u.base + i; let gs = ${p.sites.length ? 'u.lane >> 5u' : 'g'}; let hg = mix(u.seed, gs); let fresh = u.t0 == 0u;`, '  let live = select(0xffffffffu, (1u << (u.lanes & 31u)) - 1u, g == (u.lanes >> 5u)); let traced = g - u.tracebase;');
  p.states.forEach((s, j) => o.push(`  var s${j} = ${`select(state[${j}u * u.count + i], ${s.init ? '0xffffffffu' : '0u'}, fresh);`}`));
  k.flags.forEach((f, j) => o.push(`  var f${j} = select(flags[${f.row}u * u.count + i], 0u, fresh);`));
  o.push('  for (var t = u.t0; t < u.t0 + u.cycles; t++) {', '    let ht = mix(hg, t);', '    // primary inputs');
  for (const n of p.leaves) if (g.a[n] === INPUT) o.push(`    let ${name(n)} = ${input(g.b[n], g.c[n])};`);
  p.levels.forEach((ns, l) => { o.push(`    // level ${l}`); for (const n of ns) o.push(`    let n${n} = ${node(n)};`); });
  if (k.probes.length) { o.push('    // sample', '    if (traced < u.tracecount) {', `      let at = t * ${k.probes.length}u;`); k.probes.forEach((n, j) => o.push(`      trace[(at + ${j}u) * u.tracecount + traced] = ${ref(n)};`)); o.push('    }'); }
  k.stats.forEach(([v, x], j) => { const one = x === 0 ? ref(v) : `${ref(v)} & ${paren(ref, g, g.not(x))}`; if (v !== 0) o.push(`    atomicAdd(&stats[t * ${k.stats.length * 2}u + ${j * 2}u], countOneBits((${one}) & live));`); if (x !== 0) o.push(`    atomicAdd(&stats[t * ${k.stats.length * 2}u + ${j * 2 + 1}u], countOneBits(${ref(x)} & live));`); });
  if (k.channels.length) for (const l of channelCode(p, k, ref, true)) o.push(l);
  if (S) { o.push('    // next state'); p.states.forEach((s, j) => o.push(`    let d${j} = ${ref(s.next)};`)); p.states.forEach((s, j) => o.push(`    s${j} = d${j};`)); }
  o.push('  }'); p.states.forEach((s, j) => o.push(`  state[${j}u * u.count + i] = s${j};`)); k.flags.forEach((f, j) => o.push(`  flags[${f.row}u * u.count + i] = f${j};`)); o.push('}', '');
  return o.join('\n');
}
const paren = (ref, g, n) => ref(n);

function channelCode(p, k, ref, wgsl) {
  const o = [], zero = wgsl ? '0u' : '0', V = wgsl ? 'var' : 'let', C = wgsl ? 'let' : 'const', note = (f, news) => (wgsl ? `note(${f.row + 1}u * u.count + i, t, ${news});` : `if (${news}) note(flags, ${f.row + 1} * count + i, t, ${news});`), gold = e => (wgsl ? `(0u - (${e} & 1u))` : `(-(${e} & 1))`);
  if (p.sites.length) {
    o.push(`    ${V} hard = ${zero}; ${V} soft = ${zero};    // against lane 0 of this word, which has no fault`);
    for (const [v, x] of k.channels[0].bits) { if (v < 2 && x < 2) continue; o.push(x === 0 ? `    hard |= ${ref(v)} ^ ${gold(ref(v))};` : `    hard |= (${ref(v)} ^ ${gold(ref(v))}) & ~(${ref(x)} | ${gold(ref(x))}); soft |= ${ref(x)} & ~${gold(ref(x))};`); }
    o.push(`    hard &= live; soft &= live; ${note(k.flags[0], 'hard & ~f0')} f0 |= hard; f1 |= soft;`);
  } else k.flags.forEach((f, j) => { o.push(`    ${C} b${j} = ${ref(f.v)}${f.x === 1 ? '' : ` & ${ref(f.x)}`} & live; ${note(f, `b${j} & ~f${j}`)} f${j} |= b${j};`); });
  return o;
}

/** The same program as JavaScript source: a factory for run(u, buffers). Long programs are cut into functions V8 will optimize. */
export function jsOf(p, k, chunk = 700) {
  const g = p.g, order = []; for (let n = 2; n < g.length; n++) if (p.live[n] && g.op[n] !== NOT && !(g.op[n] === LEAF && g.a[n] === STATE)) order.push(n);
  const home = new Int32Array(g.length).fill(-1), slot = new Int32Array(g.length).fill(-1), S = p.states.length; let slots = S; order.forEach((n, j) => { home[n] = j / chunk | 0; });
  const base = n => (g.op[n] === NOT ? g.a[n] : n), isState = n => g.op[n] === LEAF && g.a[n] === STATE, share = n => { n = base(n); if (n > 1 && !isState(n) && slot[n] < 0) slot[n] = slots++; }, uses = n => (g.op[n] === MUX ? [g.a[n], g.b[n], g.c[n]] : g.op[n] === LEAF ? [] : g.op[n] === SA ? [g.a[n]] : [g.a[n], g.b[n]]);
  for (const n of order) for (const q of uses(n)) if (base(q) > 1 && !isState(base(q)) && home[base(q)] !== home[n]) share(q);
  k.probes.forEach(share); k.stats.forEach(q => q.forEach(share)); p.states.forEach(s => share(s.next)); for (const c of k.channels) c.bits?.forEach(q => q.forEach(share)); for (const f of k.flags) if (f.v !== undefined) { share(f.v); share(f.x); }
  let here = -1; const loc = n => (isState(n) ? `M[${g.b[n]}]` : home[n] === here ? `n${n}` : `M[${slot[n]}]`), ref = n => (n === 0 ? '0' : n === 1 ? '-1' : g.op[n] === NOT ? `~${loc(g.a[n])}` : loc(n));
  const { node } = body(p, k, { ref, mask: (s, v) => `masks[${s * 2 + v}]` }), input = inputCode(p, null, false), o = ["'use strict';", 'const mix = (h, k) => { let x = h ^ Math.imul(k + 1, 0x9e3779b1); x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return x ^ (x >>> 16); };', 'const pop = v => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };', 'const note = (flags, at, t, news) => { for (let b = 0; t >>> b; b++) if (t >>> b & 1) flags[at + b * count] |= news; };', `const M = new Int32Array(${slots + S + 1}); let u, stim, count = 0;`, `const masks = new Int32Array(${p.sites.length * 2});    // of the word being run: 31 faults at most`];
  const parts = Math.ceil(order.length / chunk);
  for (let c = 0; c < parts; c++) { here = c; o.push(`function part${c}(i, gs, hg, t, ht) {`); for (const n of order.slice(c * chunk, (c + 1) * chunk)) { o.push(`  const n${n} = ${g.op[n] === LEAF ? input(g.b[n], g.c[n]) : node(n)};`); if (slot[n] >= 0) o.push(`  M[${slot[n]}] = n${n};`); } o.push('}'); }
  here = -1; const block = (name, lines) => { const calls = []; for (let c = 0; c * chunk < lines.length; c++) { o.push(`function ${name}${c}(a, b, t) {`, ...lines.slice(c * chunk, (c + 1) * chunk), '}'); calls.push(`${name}${c}`); } return calls; };
  const tr = block('trace', k.probes.map((n, j) => `  a[b + ${j} * t] = ${ref(n)};`)), st = block('stat', k.stats.flatMap(([v, x], j) => [v === 0 ? '' : `  a[b + ${j * 2}] += pop(${x === 0 ? ref(v) : `${ref(v)} & ${ref(g.not(x))}`} & t);`, x === 0 ? '' : `  a[b + ${j * 2 + 1}] += pop(${ref(x)} & t);`]).filter(Boolean));
  const next = block('next', p.states.map((s, j) => `  M[${slots + j}] = ${ref(s.next)};`));
  o.push('return function run(config, { state, trace, stats, flags, stim: S, faults, save = true }) {', '  u = config; stim = S; count = u.count;', '  for (let i = 0; i < count; i++) {', `    const g = u.base + i, gs = ${p.sites.length ? 'u.lane >>> 5' : 'g'}, hg = mix(u.seed | 0, gs), live = g === u.lanes >>> 5 ? (1 << (u.lanes & 31)) - 1 : -1, traced = g - u.tracebase;`);
  if (p.sites.length) o.push('    masks.fill(0); faults(g, (id, bit) => { masks[id] |= bit; });');
  if (S) o.push(`    if (u.t0) for (let j = 0; j < ${S}; j++) M[j] = state[j * count + i]; else M.set(INIT);`);
  k.flags.forEach((f, j) => o.push(`    let f${j} = u.t0 ? flags[${f.row} * count + i] : 0;`));
  o.push('    for (let t = u.t0; t < u.t0 + u.cycles; t++) {', '      const ht = mix(hg, t);'); for (let c = 0; c < parts; c++) o.push(`      part${c}(i, gs, hg, t, ht);`);
  if (tr.length) o.push(`      if (traced >= 0 && traced < u.tracecount) { const at = t * ${k.probes.length} * u.tracecount + traced; ${tr.map(f => `${f}(trace, at, u.tracecount);`).join(' ')} }`);
  if (st.length) o.push(`      ${st.map(f => `${f}(stats, t * ${k.stats.length * 2}, live);`).join(' ')}`);
  if (k.channels.length) for (const l of channelCode(p, k, ref, false)) o.push(l); if (S) o.push(`      ${next.map(f => `${f}();`).join(' ')} M.copyWithin(0, ${slots}, ${slots + S});`);
  o.push('    }'); if (S) o.push(`    if (save) for (let j = 0; j < ${S}; j++) state[j * count + i] = M[j];`); k.flags.forEach((f, j) => o.push(`    flags[${f.row} * count + i] = f${j};`)); o.push('  }', '};');
  o.splice(5, 0, `const INIT = Int32Array.from([${p.states.map(s => -s.init).join(',')}]);`); return o.join('\n');
}
