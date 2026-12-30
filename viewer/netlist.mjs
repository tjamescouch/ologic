// From raw logic to a levelized program: one acyclic graph that maps (state, inputs, cycle) to (every signal, next state).
// Each cycle runs: inputs change, logic settles, SAMPLE, posedge registers load, logic settles, negedge registers load.
import { elaborate, NET, SELF, Q, FIRE } from './elaborate.mjs';
import { parse, CombinationalLoopError, VerilogSyntaxError, UnsupportedConstructError } from './parse.mjs';
import { Graph, LEAF, NOT, AND, OR, XOR, MUX, SA } from './gates.mjs';
import { planStimulus } from './stimulus.mjs';
export { VerilogSyntaxError, UnsupportedConstructError, CombinationalLoopError, parse };

export const INPUT = 1, STATE = 2;    // leaves of the final graph
const LEAVES = LEAF, planes = p => (p ? 'x' : 'v');

class Lowering {
  constructor(design, faults) { this.d = design; this.g = new Graph(); this.faults = faults; this.states = []; this.stateAt = new Map(); this.shallow = false; this.reset(); }
  reset() { this.contexts = []; this.latches = new Set(); this.fired = new Set(); }
  state(key, init) { let i = this.stateAt.get(key); if (i === undefined) { i = this.states.length; this.stateAt.set(key, i); this.states.push({ key, init, node: this.g.leaf(STATE, i), next: null }); } return this.states[i].node; }
  initial(bit, plane) { const r = this.d.init.get(bit); return r ? r[plane] : this.d.four ? 1 : 0; }

  /** What a raw leaf stands for: another raw node, or a finished node written as ~n. */
  leaf(kind, b, extra, ctx) {
    const d = this.d;
    if (kind === SELF) { const p = extra >> 1, plane = extra & 1; if (d.bitProc[b] !== p) return this.raw.leaf(NET, b, plane); this.latches.add(b); return ~ctx.old(b, plane); }
    if (kind === Q) return ~ctx.q(b, extra);
    if (kind === FIRE) return this.fire(b);
    // NET
    const r = d.resolved[b]; if (r === null) return ~ctx.input(b, extra); if (r === undefined) return ~(d.four ? 1 : 0);
    if (r.inout) { const v = this.raw.leaf(5, b, 0), x = d.four ? this.raw.leaf(5, b, 1) : 0; return r.meet([v, x])[extra]; }
    if (d.kind[b] === 2) { const q = d.procs[d.bitProc[b] - 1]; if (!q.sens.length && !q.self.length) return this.initial(b, extra); }    // it reads nothing, so it never runs
    const p = d.kind[b] === 2 && d.four ? d.bitProc[b] : 0; if (!p) return r[extra];
    return this.raw.mux(this.raw.leaf(FIRE, p), r[extra], this.initial(b, extra));    // an always @* that nothing has woken yet still holds its first value
  }
  fire(p) {
    const proc = this.d.procs[p - 1], g = this.raw; if (proc.fireRoot !== undefined) return proc.fireRoot; const cheap = [], rest = []; if (proc.own.some(b => { const v = this.d.init.get(b); return v && !(v[0] === 1 && v[1] === 1); })) return proc.fireRoot = 1;
    for (const b of proc.sens) (this.d.resolved[b] === null || this.d.kind[b] === 3 ? cheap : rest).push(b); let r = 0;
    for (const b of [...cheap, ...(this.shallow ? [] : rest)]) { r = g.or(r, g.not(g.and(g.leaf(NET, b, 0), g.leaf(NET, b, 1)))); }
    if (this.shallow && rest.length) r = 1; r = proc.sens.length ? g.or(r, g.leaf(6, p, 0)) : 0; return proc.fireRoot = r;
  }
  get raw() { return this.d.raw; }
  evaluate(root, ctx) {
    const g = this.g, R = this.raw, memo = ctx.memo, get = n => (n < 2 ? n : memo.get(n)); if (root < 2) return root; if (memo.has(root)) return memo.get(root);
    const stack = [root], open = ctx.open;
    const need = n => { if (n < 2 || memo.has(n)) return false; if (open.has(n)) this.loop(stack, n); stack.push(n); return true; };
    while (stack.length) {
      const n = stack.at(-1); if (memo.has(n)) { stack.pop(); continue; } let r;
      switch (R.op[n]) {
        case LEAVES: {
          const kind = R.a[n], b = R.b[n], extra = R.c[n]; if (kind === 5) { r = ctx.input(b, extra); break; } if (kind === 6) { this.fired.add(b); r = ctx.fired(b); break; }
          open.add(n); const t = this.leaf(kind, b, extra, ctx); if (t < 0) r = ~t; else { if (need(t)) continue; r = get(t); }
          if (kind === NET && this.faults) { const s = this.faults.siteOf.get(b); if (s !== undefined) r = g.stuck(r, s, extra); } open.delete(n); break;
        }
        case NOT: if (need(R.a[n])) continue; r = g.not(get(R.a[n])); break;
        case AND: case OR: { const zero = R.op[n] === AND ? 0 : 1; if (need(R.a[n])) continue; const a = get(R.a[n]); if (a === zero) { r = zero; break; } if (need(R.b[n])) continue; r = zero ? g.or(a, get(R.b[n])) : g.and(a, get(R.b[n])); break; }
        case XOR: if (need(R.a[n]) || need(R.b[n])) continue; r = g.xor(get(R.a[n]), get(R.b[n])); break;
        case MUX: { if (need(R.a[n])) continue; const s = get(R.a[n]); if (s !== 0 && need(R.b[n])) continue; if (s !== 1 && need(R.c[n])) continue; r = s === 1 ? get(R.b[n]) : s === 0 ? get(R.c[n]) : g.mux(s, get(R.b[n]), get(R.c[n])); break; }
      }
      memo.set(n, r); stack.pop();
    }
    return get(root);
  }
  loop(stack, n) {
    const R = this.raw, d = this.d, names = []; let fire = false;
    for (const m of stack.slice(stack.indexOf(n))) if (R.op[m] === LEAF) { if (R.a[m] === FIRE) fire = true; else if (R.a[m] === NET) { const b = R.b[m], s = d.signals[d.owner[b]], t = label(s, b - s.base); if (names.at(-1) !== t) names.push(t); } }
    const e = new CombinationalLoopError(names.length > 1 && names[0] === names.at(-1) ? names.slice(0, -1) : names, d.signals[d.owner[R.b[n]]]?.line); e.fire = fire; throw e;
  }
}

/** a[3], mem[2][0], or just a: the name of one bit of a signal. */
export function label(s, i) {
  let word = '', b = i; if (s.dims.length) { let n = Math.floor(i / s.w); b = i % s.w; const idx = []; for (let j = s.dims.length - 1; j >= 0; j--) { idx.unshift(n % s.dims[j].n + s.dims[j].lo); n = Math.floor(n / s.dims[j].n); } word = idx.map(q => `[${q}]`).join(''); }
  return s.path + word + (s.scalar ? '' : `[${s.msb >= s.lsb ? s.lsb + b : s.lsb - b}]`);
}

/** Lowers an elaborated design to a program. options: keep ('all' or signal paths), faults (true to add stuck-at sites). */
export function lower(design, options = {}) {
  const d = design, four = d.four, visible = d.signals.filter(s => !s.local), clocks = findClocks(d);
  const isClock = b => clocks.bits.has(b), sites = []; let faults = null;
  if (options.faults) { const siteOf = new Map(); for (const s of visible) for (let i = 0, n = s.w * s.dims.reduce((m, q) => m * q.n, 1); i < n; i++) if (!clocks.nets.has(s.base + i)) { siteOf.set(s.base + i, sites.length); sites.push({ signal: s.path, bit: i, name: label(s, i) }); } faults = { siteOf }; }
  const run = shallow => {
    for (const p of d.procs) delete p.fireRoot; const L = new Lowering(d, faults); L.shallow = shallow; const g = L.g, inputs = [], inputAt = new Map(); let k = 0;
    for (const s of d.inputs) { const clock = isClock(s.base); inputs.push({ name: s.name, w: s.w, signed: s.signed, offset: k, clock, inout: s.dir === 'inout', signal: s }); for (let i = 0; i < s.w; i++) inputAt.set(s.base + i, k++); }
    const plan = planStimulus(d, inputs, options); const input = (b, plane, clk) => { if (isClock(b)) return plane ? 0 : clk; const i = inputAt.get(b), p = plan.bits[i]; if (plane && !p.x) return 0; if (p.kind === 'const') return plane ? p.xv : p.v; return g.leaf(INPUT, i, plane); };
    const procOf = b => d.procs[d.bitProc[b] - 1], context = (q, old, fired, clk) => ({ memo: new Map(), open: new Set(), q, old, fired, input: (b, p) => input(b, p, clk) });
    const stateQ = (b, p) => L.state(b * 2 + p, L.initial(b, p)), latch = (b, p) => L.state(b * 2 + p, L.initial(b, p)), firedAt = p => L.state(-p, 0);
    const first = context(stateQ, latch, firedAt, 0), netOf = (b, p) => L.evaluate(L.raw.leaf(NET, b, p), first), fireNow = p => L.evaluate(L.raw.leaf(FIRE, p), first);
    const next = ctx => (b, p) => L.evaluate(procOf(b).next.get(b)[p], ctx), held = ctx => (b, p) => L.evaluate(L.raw.leaf(NET, b, p), { ...ctx, bare: true });
    const edge = b => clocks.edge.get(procOf(b).id);
    const afterPos = context((b, p) => (edge(b) === 'posedge' ? next(first)(b, p) : stateQ(b, p)), (b, p) => plain(b, p, first), fireNow, 1);
    const afterNeg = context((b, p) => (edge(b) === 'posedge' ? next(first)(b, p) : next(afterPos)(b, p)), (b, p) => plain(b, p, afterPos), fireNow, 0);
    const plain = (b, p, ctx) => L.evaluate(L.raw.leaf(NET, b, p), ctx), hasNeg = d.procs.some(p => p.kind === 'ff' && clocks.edge.get(p.id) === 'negedge');
    const keep = options.keep === 'all' || !options.keep ? visible : visible.filter(s => options.keep.includes(s.path) || s.dir && s.scope === d.outputs[0]?.scope || /^assert_/.test(s.name)), signals = [];
    for (const s of keep) { const v = [], x = [], n = s.w * s.dims.reduce((m, q) => m * q.n, 1); if (s.dims.length && n > (options.memoryBits ?? Infinity)) continue; for (let i = 0; i < n; i++) { v.push(netOf(s.base + i, 0)); x.push(four ? netOf(s.base + i, 1) : 0); } signals.push({ name: s.name, path: s.path, w: s.w, msb: s.msb, lsb: s.lsb, signed: s.signed, scalar: s.scalar, dims: s.dims, dir: s.scope === d.inputs[0]?.scope || s.scope === d.outputs[0]?.scope ? s.dir : null, reg: s.reg && [2, 3].includes(d.kind[s.base]) && d.kind[s.base] === 3, clock: isClock(s.base) || clocks.nets.has(s.base), line: s.line, v, x, signal: s }); }
    // Next states, discovered as they are needed: a register nothing reads costs nothing.
    for (let i = 0; i < L.states.length; i++) { const st = L.states[i]; if (st.key < 0) { st.next = fireNow(-st.key); continue; } const b = st.key >> 1, p = st.key & 1; if (d.kind[b] === 3) st.next = edge(b) === 'posedge' ? next(first)(b, p) : next(afterPos)(b, p); else st.next = plain(b, p, hasNeg ? afterNeg : afterPos); }
    return { L, g, inputs, plan, signals };
  };
  let r; try { r = run(false); } catch (e) { if (!e.fire) throw e; r = run(true); }
  const { L, g, inputs, plan, signals } = r, latches = new Set([...L.latches].map(b => d.owner[b]));
  const states = L.states.map((s, i) => { const b = s.key >> 1; return { init: s.init, next: s.next, node: s.node, bit: s.key < 0 ? -1 : b, plane: s.key < 0 ? 0 : s.key & 1, given: s.key > 0 && !!d.init.get(b)?.[1], name: s.key < 0 ? `always@${d.procs[-s.key - 1].line}.woken` : `${label(d.signals[d.owner[b]], b - d.signals[d.owner[b]].base)}.${planes(s.key & 1)}` }; });
  return finish({ four, g, inputs, plan, signals, states, sites, latches: [...latches].map(i => d.signals[i]), clock: clocks.name, top: d.top, initial: d.init });
}

/** Which input clocks each clocked block, through any number of wires and inverters. */
function findClocks(d) {
  const L = new Lowering(d, null), g = L.g, ff = d.procs.filter(p => p.kind === 'ff'), bits = new Set(), nets = new Set(), edge = new Map(); let name = null, first = null;
  const ctx = { memo: new Map(), open: new Set(), q: (b, p) => L.state(b * 2 + p, 0), old: (b, p) => L.state(b * 2 + p, 0), fired: () => 1, input: (b, p) => (p ? 0 : g.leaf(INPUT, b)) }, asked = d.notes.filter(n => n.kind === 'clock').map(n => n.text.split(/\s+/)[0]);
  for (const p of ff) {
    let n = L.evaluate(p.clock, ctx), inv = false; if (g.op[n] === NOT) { n = g.a[n]; inv = true; }
    if (g.op[n] !== LEAF || g.a[n] !== INPUT) throw new UnsupportedConstructError(n < 2 ? 'a clock that never changes' : 'a clock made by logic or by a register', p.line, 'every clocked block must run from one clock input, directly or inverted; use an enable');
    const b = g.b[n]; if (first === null) { first = b; name = d.signals[d.owner[b]].name; } else if (first !== b) throw new UnsupportedConstructError(`a second clock (${d.signals[d.owner[b]].name} beside ${name})`, p.line, 'one clock drives a design');
    bits.add(b); edge.set(p.id, (p.edge === 'posedge') !== inv ? 'posedge' : 'negedge');
  }
  for (const n of asked) { const s = d.inputs.find(q => q.name === n); if (!s) throw new VerilogSyntaxError(`// @clock names ${n}, which is not an input`, d.notes.find(q => q.kind === 'clock').line); if (first === null) { first = s.base; bits.add(s.base); name = n; } else if (first !== s.base) throw new VerilogSyntaxError(`// @clock names ${n}, but the design is clocked by ${name}`, d.notes.find(q => q.kind === 'clock').line); }
  if (first === null) { const s = d.inputs.find(q => q.w === 1 && /^(clk|clock)$/i.test(q.name)); if (s) { bits.add(s.base); name = s.name; } }
  if (bits.size) for (const s of d.signals) if (!s.local && !s.reg && s.w === 1 && !s.dims.length) { let n = null; try { n = L.evaluate(d.raw.leaf(NET, s.base, 0), ctx); } catch { continue; } if (g.op[n] === LEAF && g.a[n] === INPUT && bits.has(g.b[n])) nets.add(s.base); }
  return { bits, nets, edge, name };
}

/**
 * The always @* blocks whose result hangs on the order in which Icarus Verilog runs its events, as { line, message }: those
 * that read what they write, and latches whose enable changes after their data, through logic or an asynchronous reset.
 */
function orderWarnings(d) {
  const g = d.raw, out = [], source = b => { for (let r; ; b = g.b[r]) { r = d.resolved[b]?.[0]; if (!(r > 1 && g.op[r] === LEAF && g.a[r] === NET && r !== undefined)) return b; } };    // through nets that only rename another
  const names = bs => { const n = [...new Set(bs.map(b => d.signals[d.owner[b]].path))]; return n.length > 3 ? `${n.slice(0, 3).join(', ')} and ${n.length - 3} more` : n.join(', '); };
  for (const p of d.procs) {
    if (p.kind !== 'comb') continue; if (p.self.length) { out.push({ line: p.line, message: `this block reads ${names(p.self)} before writing it, so results may differ from Icarus Verilog, which runs it once for every event` }); continue; }
    const own = n => g.a[n] === SELF && d.bitProc[g.b[n]] === p.id;    // a block reads everything through SELF leaves; only those of its own bits are old values
    // hold[n] is 1 where node n passes an old value on. What it depends on is the latch's enable.
    const seen = new Set(), stack = p.writes.flatMap(b => d.resolved[b]), hold = new Map(), get = n => hold.get(n) ?? 0; let latch = false;
    while (stack.length) { const n = stack.pop(); if (n < 2 || seen.has(n)) continue; seen.add(n); if (g.op[n] === LEAF) latch ||= own(n); else for (const q of [g.a[n], ...(g.op[n] === NOT ? [] : [g.b[n]]), ...(g.op[n] === MUX ? [g.c[n]] : [])]) stack.push(q); } if (!latch) continue;
    for (const n of [...seen].sort((a, b) => a - b)) {
      const a = g.a[n], b = g.b[n], c = g.c[n]; let h = 0;
      switch (g.op[n]) { case LEAF: h = own(n) ? 1 : 0; break; case NOT: h = get(a); break; case XOR: h = g.or(get(a), get(b)); break; case AND: h = g.or(g.and(get(a), get(b) ? 1 : b), g.and(get(b), get(a) ? 1 : a)); break; case OR: h = g.or(g.and(get(a), get(b) ? 1 : g.not(b)), g.and(get(b), get(a) ? 1 : g.not(a))); break; case MUX: h = g.or(get(a), g.mux(a, get(b), get(c))); break; }
      if (h) hold.set(n, h);
    }
    const late = new Set(), wires = [], resets = [], held = []; for (const b of p.writes) {
      const near = new Set(), next = d.resolved[b].map(get), bits = []; while (next.length) { const n = next.pop(); if (n < 2 || near.has(n)) continue; near.add(n); if (g.op[n] === LEAF) { if (!own(n)) bits.push(g.b[n]); } else next.push(g.a[n], ...(g.op[n] === NOT ? [] : [g.b[n]]), ...(g.op[n] === MUX ? [g.c[n]] : [])); }
      for (const q of bits) { const s = source(q); if (d.resolved[s] === null) continue; if (d.kind[s] === 3) { if (!d.procs[d.bitProc[s] - 1].async) continue; resets.push(q); } else if (d.resolved[s] && !d.resolved[s].inout && d.resolved[s][0] < 2) continue; else wires.push(q); late.add(b); }
    }
    for (const b of p.writes) if (late.has(b)) held.push(b); if (!held.length) continue;
    const from = [wires.length ? `comes through a wire (${names(wires)})` : '', resets.length ? `comes from a register with an asynchronous reset (${names(resets)})` : ''].filter(Boolean).join(' and ');
    out.push({ line: p.line, message: `${names(held)} may differ from Icarus Verilog: it is a latch whose enable ${from}, so its value depends on the order of events` });
  }
  return out;
}

/**
 * For a 2-state design, the signals that can be x or z in 4-state when every register starts at 0. A register's unknown
 * plane is taken to be 0 until some path is found that can set it; whatever does not then fold to 0 can be unknown.
 */
function unknownSignals(p) {
  const { g } = p, STEPS = 32, clean = new Set(), at = new Int32Array(g.length); at[1] = 1; let h; const or = (a, b) => h.not(h.and(h.not(a), h.not(b)));    // from AND and NOT alone, so that a value and its opposite, built separately, meet in one node
  p.states.forEach((s, i) => { if (s.plane === 1 && !s.given) clean.add(i); });
  for (let step = 0; ; step++) {
    h = new Graph(); for (let n = 2; n < g.length; n++) {
      if (!p.live[n]) continue; const a = at[g.a[n]], b = at[g.b[n]], c = at[g.c[n]];
      switch (g.op[n]) {
        case LEAF: at[n] = g.a[n] === STATE ? (clean.has(g.b[n]) ? 0 : h.leaf(STATE, g.b[n])) : g.c[n] && p.plan.bits[g.b[n]].kind === 'data' ? 0 : h.leaf(INPUT, g.b[n], g.c[n]); break;
        case NOT: at[n] = h.not(a); break; case AND: at[n] = h.and(a, b); break; case OR: at[n] = or(a, b); break; case XOR: at[n] = h.xor(a, b); break; case MUX: at[n] = b === c ? b : or(h.and(a, b), h.and(h.not(a), c)); break;
      }
    }
    const found = [...clean].filter(i => at[p.states[i].next] !== 0); if (!found.length) break; for (const i of found) clean.delete(i);
    if (step >= STEPS) {    // a long chain: whatever a found register can reach may be unknown
      const reach = new Uint8Array(g.length), hit = i => !clean.has(i) && p.states[i].plane === 1; for (let more = true; more; ) { more = false; for (let n = 2; n < g.length; n++) if (p.live[n] && !reach[n]) reach[n] = g.op[n] === LEAF ? +(g.a[n] === STATE && hit(g.b[n])) : +!!(reach[g.a[n]] || (g.op[n] !== NOT && reach[g.b[n]]) || (g.op[n] === MUX && reach[g.c[n]])); for (const i of [...clean]) if (reach[p.states[i].next]) { clean.delete(i); more = true; } }
    }
  }
  return p.signals.filter(s => !s.clock && s.x.some(n => at[n] !== 0));
}

/**
 * For a 2-state design, the registers, latches and memories that start as x in 4-state and are not simply reset or loaded.
 * `stuck` are x for good; `unset` are x until something writes them. A register counts as reset when one 1-bit input, held
 * at 0 or 1, or the first values of other registers give it a constant, and as loaded when every clock edge gives it a known value.
 */
function unsetSignals(p, d) {
  const { g } = p, n = g.length, U = 2, starts = p.states.map(s => s.plane === 1 && s.init === 1), pair = new Map(p.states.map((s, i) => [s.bit * 2 + s.plane, i])); if (!starts.includes(true)) return { stuck: [], unset: [] };
  // Who reads each node, as one flat list, so that a change visits only what it can alter.
  const args = m => (g.op[m] === LEAF ? [] : g.op[m] === NOT ? [g.a[m]] : g.op[m] === MUX ? [g.a[m], g.b[m], g.c[m]] : [g.a[m], g.b[m]]), from = new Int32Array(n + 1), leaves = new Map(), users = new Map();
  for (let m = 2; m < n; m++) if (p.live[m]) { for (const a of args(m)) from[a + 1]++; if (g.op[m] === LEAF && g.a[m] === STATE) leaves.set(g.b[m], m); } for (let m = 0; m < n; m++) from[m + 1] += from[m];
  const at = from.slice(), readers = new Int32Array(from[n]); for (let m = 2; m < n; m++) if (p.live[m]) for (const a of args(m)) readers[at[a]++] = m; p.states.forEach((s, i) => { if (!users.has(s.next)) users.set(s.next, []); users.get(s.next).push(i); });
  const gate = (v, m) => { const a = v[g.a[m]], b = v[g.b[m]]; switch (g.op[m]) { case NOT: return a === U ? U : 1 - a; case AND: return a === 0 || b === 0 ? 0 : a === 1 && b === 1 ? 1 : U; case OR: return a === 1 || b === 1 ? 1 : a === 0 && b === 0 ? 0 : U; case XOR: return a === U || b === U ? U : a ^ b; case MUX: { const c = v[g.c[m]]; return a === 1 ? b : a === 0 ? c : b === c ? b : U; } } };
  /** Sets leaves and carries the change on, in values 0, 1 and U for either. moved(i, value) hears of each changed next state and may return a leaf to set. */
  const carry = (v, set, moved = () => null) => { const work = []; const put = (m, x) => { if (m === undefined || v[m] === x) return; v[m] = x; work.push(m); }; for (const [m, x] of set) put(m, x); while (work.length) { const m = work.pop(); for (const i of users.get(m) || []) { const q = moved(i, v[m]); if (q) put(...q); } for (let j = from[m]; j < from[m + 1]; j++) { const r = readers[j], x = gate(v, r); if (x !== v[r]) { v[r] = x; work.push(r); } } } return v; };
  const all = leaf => { const v = new Int8Array(n); v[1] = 1; for (let m = 2; m < n; m++) if (p.live[m]) v[m] = g.op[m] === LEAF ? leaf(m) : gate(v, m); return v; }, input = m => g.a[m] !== STATE;
  // x for good: suppose every such register holds x, and give up those whose next value could be another.
  const held = new Set(p.states.flatMap((s, i) => (s.bit >= 0 && starts[pair.get(s.bit * 2 + 1)] ? [i] : []))), v = all(m => (!input(m) && held.has(g.b[m]) ? 1 : U)), free = (i, x) => (x !== 1 && held.delete(i) ? [leaves.get(i), U] : null); carry(v, [...held].flatMap(i => { const q = free(i, v[p.states[i].next]); return q ? [q] : []; }), free);
  // Known from some cycle on: loaded at every edge from known values, or given a constant by one input or by registers that have first values.
  const known = new Set(starts.flatMap((s, i) => (!s && p.states[i].plane === 1 ? [i] : []))), learn = (i, x) => (x === 0 && p.states[i].plane === 1 && !known.has(i) ? (known.add(i), [leaves.get(i), 0]) : null);
  const w = all(m => (input(m) ? (g.c[m] ? 0 : U) : known.has(g.b[m]) ? 0 : U)), sweep = () => { const q = []; p.states.forEach((s, i) => { const l = learn(i, w[s.next]); if (l) q.push(l); }); carry(w, q, learn); }; sweep();
  const pins = p.inputs.filter(i => i.w === 1 && !i.clock).map(i => i.offset), pinned = []; for (let m = 2; m < n; m++) if (p.live[m] && g.op[m] === LEAF && g.a[m] === INPUT && !g.c[m] && pins.includes(g.b[m])) pinned.push([[m, 0]], [[m, 1]]);
  pinned.push([...leaves].map(([i, m]) => [m, p.states[i].init]));    // the first cycle, as it is
  for (let more = true; more; ) {
    more = false; for (const set of pinned) { const r = carry(w.slice(), set), found = []; for (const [i, s] of p.states.entries()) { if (s.plane !== 1 || known.has(i) || r[s.next] !== 0) continue; const o = pair.get(s.bit * 2); if (o !== undefined && r[p.states[o].next] === U) continue; known.add(i); found.push([leaves.get(i), 0]); } if (found.length) { more = true; carry(w, found, learn); sweep(); } }
  }
  // The variable of a for loop keeps a last value that is no part of the design, unless something else reads it.
  let shown = null; const idle = q => {
    if (!q.loop) return false; const mine = d.owner[q.base] + 1; if (!shown) { shown = new Int32Array(n); const mark = (m, o) => { shown[m] = shown[m] === 0 || shown[m] === o ? o : -1; }; for (const s of p.signals) for (const m of [...s.v, ...s.x]) if (m > 1) mark(m, d.owner[s.signal.base] + 1); for (const s of p.states) if (s.next > 1) mark(s.next, s.bit < 0 ? -1 : d.owner[s.bit] + 1); }
    const seen = new Set(), work = []; for (let b = q.base; b < q.base + q.w; b++) for (const k of [0, 1]) { const m = leaves.get(pair.get(b * 2 + k)); if (m !== undefined) work.push(m); }
    while (work.length) { const m = work.pop(); if (seen.has(m)) continue; seen.add(m); if (shown[m] !== 0 && shown[m] !== mine) return false; for (let j = from[m]; j < from[m + 1]; j++) work.push(readers[j]); } return true;
  };
  const stuck = new Set(), unset = new Set(); p.states.forEach((s, i) => { if (!starts[i] || known.has(i)) return; const q = d.signals[d.owner[s.bit]]; if (!q.local) (held.has(i) ? stuck : unset).add(q); }); for (const q of stuck) unset.delete(q); for (const set of [stuck, unset]) for (const q of set) if (idle(q)) set.delete(q);
  const list = q => [...q].sort((a, b) => a.line - b.line); return { stuck: list(stuck), unset: list(unset) };
}

/** Drops dead nodes and assigns levels: every operand of a gate at level k sits below k, looking through inverters. */
function finish(p) {
  const { g } = p, live = new Uint8Array(g.length), stack = [], mark = n => { if (n > 1 && !live[n]) { live[n] = 1; stack.push(n); } };
  for (const s of p.signals) { s.v.forEach(mark); s.x.forEach(mark); } for (const s of p.states) mark(s.next);
  while (stack.length) { const n = stack.pop(); switch (g.op[n]) { case MUX: mark(g.c[n]); case AND: case OR: case XOR: mark(g.b[n]); case NOT: case SA: mark(g.a[n]); } }
  const level = new Int32Array(g.length), levels = [], leaves = []; let gates = 0;
  for (let n = 2; n < g.length; n++) {
    if (!live[n]) continue; const op = g.op[n], a = g.a[n]; if (op === LEAF) { leaves.push(n); continue; } if (op === NOT) { level[n] = level[a]; continue; }
    const l = 1 + Math.max(level[a], op === SA ? 0 : level[g.b[n]], op === MUX ? level[g.c[n]] : 0); level[n] = l; (levels[l - 1] ||= []).push(n); if (op !== SA) gates++;
  }
  return { ...p, live, level, levels, leaves, gates, depth: levels.length };
}

/**
 * Parses, elaborates, flattens and levelizes Verilog source. Throws VerilogSyntaxError, UnsupportedConstructError or
 * CombinationalLoopError, each with a line. The netlist lowers itself again for other modes: netlist.program({ states, faults, keep }).
 */
export function compileVerilogToNetlist(source, topModule, options = {}) {
  const designs = new Map(), programs = new Map(), states = options.states ?? 4;
  const design = n => { if (!designs.has(n)) designs.set(n, elaborate(source, topModule, { ...options, states: n })); return designs.get(n); };
  const program = (o = {}) => { const q = { ...options, states, ...o }, key = JSON.stringify([q.states, !!q.faults, q.keep || 'all', q.stimulus || null, q.memoryBits]); if (!programs.has(key)) programs.set(key, lower(design(q.states), q)); return programs.get(key); };
  const d = design(states), p = program(), warnings = d.warnings.slice();
  for (const s of p.latches) warnings.push({ line: s.line, message: `${s.path} keeps its old value when no branch assigns it${states === 4 ? ', or when its select is x' : ' (a latch)'}` });
  for (const s of p.signals) if (/^assert_/.test(s.name) && (s.w > 1 || s.dims.length)) warnings.push({ line: s.line, message: `${s.path} is not checked: an assertion must be 1 bit wide, and this is ${s.dims.length ? 'a memory' : `${s.w} bits`}` });
  const byLine = (a, b) => a.line - b.line; let all = null, unknown = [], uninitialised = []; const names = n => (n.length > 4 ? `${n.slice(0, 4).join(', ')} and ${n.length - 4} more` : n.join(', ')); warnings.sort(byLine);
  /** All warnings, with the slower checks that quickWarnings leaves out. In 2-state the first use also compiles the design in 4-state, to find the signals that 2-state makes up. */
  const complete = () => {
    if (all) return all; all = [...warnings, ...orderWarnings(d)].sort(byLine); if (states !== 2 || !(d.lost || d.notes.some(n => n.kind === 'stim') || options.stimulus || p.states.some(s => s.bit >= 0 && !d.init.has(s.bit)))) return all; const by = new Map(); let found, never;
    try { const q = program({ states: 4, faults: false }); found = unknownSignals(q); never = unsetSignals(q, design(4)); } catch (e) { all.unshift({ line: e.line || 1, message: `4-state refuses this design, so 2-state may hide an x or z: ${e.message}` }); return all; }
    unknown = found.map(s => s.path); for (const s of found) by.set(s.line, [...(by.get(s.line) || []), s.path]);
    for (const [line, n] of by) all.push({ line, message: `${names(n)} can be x or z in 4-state, where 2-state gives 0 or 1` });
    // One line for the whole design each, however many there are.
    const { stuck, unset } = never, tell = (q, text) => { if (q.length) all.push({ line: q[0].line, message: `${names(q.map(s => s.path))} ${text(q.length > 1)}` }); }; uninitialised = [...stuck, ...unset].map(s => s.path);
    tell(stuck, many => `${many ? 'have' : 'has'} no initial value and nothing ever gives ${many ? 'them' : 'it'} a known one: x for good in 4-state, where 2-state starts at 0`);
    tell(unset, many => `${many ? 'have' : 'has'} no initial value and no reset found: x in 4-state until written, where 2-state starts at 0`); return all.sort(byLine);
  };
  return { top: d.top, states, clock: p.clock, inputs: p.inputs, outputs: d.outputs.map(s => s.name), signals: p.signals, registers: p.signals.filter(s => s.reg), tree: d.tree, levels: p.levels, graph: p.g, level: p.level, gates: p.gates, depth: p.depth, get warnings() { return complete(); }, get unknown() { complete(); return unknown; }, /** In 2-state, the registers and memories that 4-state starts at x and for which no reset was found. */ get uninitialised() { complete(); return uninitialised; }, quickWarnings: warnings, notes: d.notes, source, options, program };
}
