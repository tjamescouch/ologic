// Elaboration: parameters, generate blocks and instances become one flat set of signal bits, and every assign, always
// and gate becomes the raw logic that drives those bits. The raw graph may be cyclic through nets; netlist.mjs orders it.
import { parse, VerilogSyntaxError, UnsupportedConstructError } from './parse.mjs';
import { Graph, Words, isConst, isKnown, toBig, LEAF } from './gates.mjs';

// Raw leaves. NET: a bit as everyone sees it. SELF: a bit as its own always @* sees it, which is its old value. Q: a register's stored bit.
export const NET = 1, SELF = 2, Q = 3, FIRE = 4;
const append = (to, from) => { for (const n of from) to.push(n); };    // push(...from) puts every item on the stack, which 131,072 bits overflow
const MAX_BITS = 1 << 18, MAX_LOOP = 1 << 16;

class Scope {
  constructor(name, parent, kind) { this.name = name; this.parent = parent; this.kind = kind; this.syms = new Map(); this.path = parent && parent.path ? `${parent.path}.${name}` : parent ? name : ''; this.gen = 0; this.implicit = parent?.implicit ?? true; }
  find(name) { for (let s = this; s; s = s.parent) { const r = s.syms.get(name); if (r) return r; if (s.kind === 'module') return null; } return null; }
}
class Env {
  constructor(up, base) { this.up = up; this.base = base; this.m = new Map(); }
  get(b) { for (let e = this; e; e = e.up) { const r = e.m.get(b); if (r) return r; if (!e.up) return e.base(b); } }
  has(b) { for (let e = this; e; e = e.up) if (e.m.has(b)) return true; return false; }
  set(b, v, x) { this.m.set(b, [v, x]); }
}

export function elaborate(source, top, options = {}) {
  const four = (options.states ?? 4) === 4, { modules, notes, warnings } = parse(source, options);
  const g = new Graph(), W = new Words(g, four), signals = [], tree = [], work = [], procs = [];
  const owner = [], kind = [], drivers = [], init = new Map();    // per bit: signal, how it is driven, by what
  const fail = (m, l) => { throw new VerilogSyntaxError(m, l); }, refuse = (c, l, why) => { throw new UnsupportedConstructError(c, l, why); };
  const warn = (line, message) => { if (!warnings.some(w => w.line === line && w.message === message)) warnings.push({ line, message }); };

  // ---- Types and values of expressions -------------------------------------------------------------------------------
  const integer = (e, scope, what, l) => { const t = size(e, scope), r = value(e, t.w, t.signed, { scope }); if (!isKnown(r)) { if (isConst(r)) fail(`${what} is unknown (x or z)`, l ?? e.line); fail(`${what} must be a constant`, l ?? e.line); } const n = W.signed(r, t.signed); return Number(n); };
  const paramValue = s => {
    if (s.val) return s; if (s.busy) fail(`the parameter ${s.name} depends on itself`, s.line); s.busy = true;
    const from = s.given ? s.givenScope : s.scope, e = s.given || s.e, t = size(e, from); let w = t.w, signed = t.signed;
    if (s.range) { const a = integer(s.range.a, s.scope, 'a parameter range'), b = integer(s.range.b, s.scope, 'a parameter range'); w = Math.abs(a - b) + 1; signed = s.signed; s.msb = a; s.lsb = b; } else if (s.integer) { w = 32; signed = true; } else if (s.signed) signed = true;
    const r = value(e, Math.max(w, t.w), t.signed, { scope: from }); if (!isConst(r)) fail(`the parameter ${s.name} must be a constant`, s.line);
    s.val = W.extend(r, w, t.signed); s.w = w; s.signedValue = signed; s.msb ??= w - 1; s.lsb ??= 0; s.busy = false; return s;
  };
  /** Follows a.b[2].c to a symbol. Returns the symbol and the selects left over. */
  const resolve = (ref, scope, quiet) => {
    const { parts, line } = ref; let s = null, i = 0;
    const [first] = parts;
    if (parts.length === 1) s = scope.find(first.name);
    else for (let q = scope; q && !s; q = q.parent) { const r = q.syms.get(first.name); if (r instanceof Scope || r?.byIndex) s = r; else if (q.kind === 'module' && q.module === first.name) s = q; }
    if (s && parts.length > 1) for (i = 0; ; ) {
      if (s.byIndex) { const sel = parts[i].sels; if (sel.length !== 1 || sel[0].t !== 'i') fail(`${parts[i].name} is an array of scopes and needs one index`, line); const n = integer(sel[0].a, scope, 'a scope index'); s = s.byIndex.get(n); if (!s) fail(`${parts[i].name}[${n}] does not exist`, line); } else if (parts[i].sels.length) fail(`${parts[i].name} is not an array of scopes`, line);
      s = s.syms.get(parts[++i].name); if (!s) break; if (i === parts.length - 1) break; if (!(s instanceof Scope || s.byIndex)) { s = null; break; }
    }
    if (!s || s instanceof Scope || s.byIndex) { if (quiet) return null; fail(s ? `${parts.map(q => q.name).join('.')} names a block, not a signal` : `${parts.map(q => q.name).join('.')} is not declared`, line); }
    return { s, sels: parts.at(-1).sels };
  };
  const wideOf = (sel, scope) => { if (sel.t === 'i') return 1; if (sel.t === ':') return Math.abs(integer(sel.a, scope, 'a part-select bound') - integer(sel.b, scope, 'a part-select bound')) + 1; const n = integer(sel.b, scope, 'the width of a part-select'); if (n < 1) fail('a part-select needs a positive width', sel.b.line); return n; };
  const refType = (e, scope) => {
    const { s, sels } = resolve(e, scope);
    if (s.k === 'genvar') return { w: 32, signed: true }; if (s.k === 'param') { paramValue(s); return sels.length ? { w: wideOf(sels.at(-1), scope), signed: false } : { w: s.w, signed: s.signedValue }; }
    const d = s.dims.length; if (sels.length < d) fail(`the memory ${s.name} needs ${d === 1 ? 'an index' : `${d} indexes`} here`, e.line); if (sels.length > d + 1) fail(`too many selects on ${s.name}`, e.line);
    return sels.length === d ? { w: s.w, signed: s.signed } : { w: wideOf(sels[d], scope), signed: false };
  };
  const callee = (name, scope, line) => { const f = scope.find(name); if (!f || f.k !== 'function') fail(`the function ${name} is not declared`, line); if (!f.type) { if (f.range) { const a = integer(f.range.a, f.scope, 'a range'), b = integer(f.range.b, f.scope, 'a range'); f.type = { w: Math.abs(a - b) + 1, signed: f.signed, msb: a, lsb: b }; } else f.type = { w: f.integer ? 32 : 1, signed: f.signed, msb: f.integer ? 31 : 0, lsb: 0 }; } return f; };
  const size = (e, scope) => {
    switch (e.k) {
      case 'num': return { w: e.w, signed: e.signed };
      case 'paren': return size(e.a, scope);
      case 'ref': return refType(e, scope);
      case 'un': return e.op === '+' || e.op === '-' || e.op === '~' ? size(e.a, scope) : { w: 1, signed: false };
      case 'bin': {
        if (/^([=!]==?|[<>]=?|&&|\|\|)$/.test(e.op)) return { w: 1, signed: false };
        const a = size(e.a, scope); if (/^(<<<?|>>>?|\*\*)$/.test(e.op)) { if (e.op === '**') { const b = size(e.b, scope); return { w: a.w, signed: a.signed && b.signed }; } return a; }
        const b = size(e.b, scope); return { w: Math.max(a.w, b.w), signed: a.signed && b.signed };
      }
      case 'cond': { const a = size(e.a, scope), b = size(e.b, scope); return { w: Math.max(a.w, b.w), signed: a.signed && b.signed }; }
      case 'cat': return { w: e.items.reduce((n, i) => n + size(i, scope).w, 0), signed: false };
      case 'rep': { const n = integer(e.n, scope, 'a replication count'); if (n < 0) fail('a replication count cannot be negative', e.line); return { w: n * e.items.reduce((m, i) => m + size(i, scope).w, 0), signed: false }; }
      case 'call': { const f = callee(e.name, scope, e.line); return { w: f.type.w, signed: f.type.signed }; }
      case 'sys':
        if (e.name === '$signed' || e.name === '$unsigned') { if (e.args.length !== 1) fail(`${e.name} takes one argument`, e.line); return { w: size(e.args[0], scope).w, signed: e.name === '$signed' }; }
        if (e.name === '$clog2') return { w: 32, signed: true };
        return refuse(`the system function ${e.name}`, e.line);
    }
    throw new Error(`size: ${e.k}`);
  };
  const net = (b, X) => X.env ? X.env.get(b) : [g.leaf(NET, b, 0), four ? g.leaf(NET, b, 1) : 0];
  const bitsOf = (ids, X) => { const v = [], x = []; for (const b of ids) { if (b < 0) W.lost = true; const r = b < 0 ? (four ? [1, 1] : [0, 0]) : net(b, X); v.push(r[0]); x.push(r[1]); } return { v, x }; };
  /** Value of an index expression with its sign, as { r, signed, n: number when constant and known, or null }. */
  const index = (e, X) => { const t = size(e, X.scope), r = value(e, t.w, t.signed, X); return { r, signed: t.signed, n: isKnown(r) ? Number(W.signed(r, t.signed)) : null, x: isConst(r) && !isKnown(r) }; };
  /** Node that is 1 where index i equals the known integer n. */
  const hits = (i, n) => { if (n < 0 && !i.signed) return 0; const w = i.r.v.length, lim = 2 ** Math.min(w, 60); if (i.signed ? n < -lim / 2 || n >= lim / 2 : n >= lim) return 0; return g.and(W.same({ v: i.r.v, x: W.zeros(w).x }, W.number(n, w)), g.not(W.anyX(i.r))); };
  const position = (s, i) => (s.msb >= s.lsb ? i - s.lsb : s.lsb - i);
  /** Reads count bits whose lowest position is offset(index): a mux tree over every position the index can reach. */
  const gather = (i, n, unit, count, at) => {
    // at(index value) gives the ids or nodes of that choice; n choices starting at index value `unit`
    const w = i.r.v.length, k = Math.max(1, Math.ceil(Math.log2(n))), leaves = [], miss = four ? [1, 1] : [0, 0]; let r = i.r; if (n !== 1 << k) W.lost = true;
    if (unit !== 0) { const wide = Math.max(w + 1, k + 2); r = W.sub(W.extend(i.r, wide, i.signed), W.number(BigInt(unit), wide)); } else if (i.signed) r = W.extend(i.r, Math.max(w, k + 1), true); else r = W.extend(i.r, Math.max(w, k), false);
    for (let j = 0; j < 1 << k; j++) leaves.push(j < n ? at(unit + j) : null);
    const bad = g.or(W.anyX(i.r), W.any(r.v.slice(k))), out = { v: [], x: [] }, sel = r.v.slice(0, k);
    for (let b = 0; b < count; b++) { out.v.push(W.select(sel, leaves.map(l => l ? l.v[b] : miss[0]))); out.x.push(W.select(sel, leaves.map(l => l ? l.x[b] : miss[1]))); }
    return W.poison(out, bad);
  };
  const cells = s => s.dims.reduce((n, d) => n * d.n, 1);
  const readRef = (e, X) => {
    const { s, sels } = resolve(e, X.scope);
    if (s.k === 'genvar') return W.number(s.value, 32);
    let word, from = 0;
    if (s.k === 'param') { paramValue(s); word = s.val; } else {
      const d = s.dims.length; from = d; if (sels.length < d) refType(e, X.scope);
      if (!d) word = null; else {
        const idx = sels.slice(0, d).map(q => { if (q.t !== 'i') fail(`the memory ${s.name} is read one word at a time`, e.line); return index(q.a, X); });
        const pick = (level, base) => {
          const dim = s.dims[level], i = idx[level], stride = s.dims.slice(level + 1).reduce((n, q) => n * q.n, 1) * s.w, inner = n => level === d - 1 ? bitsOf(range(s.base + base + n * stride, s.w), X) : pick(level + 1, base + n * stride);
          if (i.x) return W.unknown(s.w); if (i.n !== null) return i.n < dim.lo || i.n >= dim.lo + dim.n ? W.unknown(s.w) : inner(i.n - dim.lo);
          return gather(i, dim.n, dim.lo, s.w, n => inner(n - dim.lo));
        };
        word = pick(0, 0);
      }
    }
    const sel = sels[from]; if (sels.length > from + 1) fail(`too many selects on ${s.name}`, e.line);
    const all = () => word || bitsOf(range(s.base, s.w), X); if (!sel) return all();
    if (s.scalar) fail(`${s.name} is one bit wide and cannot be selected from`, e.line);
    const take = ps => { if (ps.some(q => q < 0 || q >= s.w)) W.lost = true; if (word) return { v: ps.map(q => q >= 0 && q < s.w ? word.v[q] : four ? 1 : 0), x: ps.map(q => q >= 0 && q < s.w ? word.x[q] : four ? 1 : 0) }; return bitsOf(ps.map(q => q >= 0 && q < s.w ? s.base + q : -1), X); };
    if (sel.t === ':') { const a = integer(sel.a, X.scope, 'a part-select bound', e.line), b = integer(sel.b, X.scope, 'a part-select bound', e.line), pa = position(s, a), pb = position(s, b); if (pa < pb) fail(`the part-select [${a}:${b}] runs against the declared range of ${s.name}`, e.line); return take(range(pb, pa - pb + 1)); }
    const n = sel.t === 'i' ? 1 : wideOf(sel, X.scope), i = index(sel.a, X); if (i.x) return W.unknown(n);
    const low = q => { const a = sel.t === '-:' ? q - n + 1 : q, b = sel.t === '+:' ? q + n - 1 : q; return Math.min(position(s, a), position(s, b)); };
    if (i.n !== null) { if (n === 1 && (low(i.n) < 0 || low(i.n) >= s.w)) warn(e.line, `the index ${i.n} is outside ${s.name}`); return take(range(low(i.n), n)); }
    const lo = Math.min(s.msb, s.lsb), hi = Math.max(s.msb, s.lsb), first = sel.t === '+:' ? lo - n + 1 : lo, last = sel.t === '-:' ? hi + n - 1 : hi, start = i.signed ? first : Math.max(0, first);
    return gather(i, last - start + 1, start, n, q => take(range(low(q), n)));
  };
  const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
  const selfValue = (e, X) => { const t = size(e, X.scope); return value(e, t.w, t.signed, X); };
  /** Value of e in a context w bits wide with the given signedness: IEEE 1364-2005 section 5.4. */
  const value = (e, w, signed, X) => {
    const fit = (r, s) => W.extend(r, w, s);
    switch (e.k) {
      case 'num': return fit(e.x && !e.sized && w > e.w && e.x >> BigInt(e.w - 1) ? W.literal(e.v | (e.v >> BigInt(e.w - 1) & 1n ? ((1n << BigInt(w)) - 1n) ^ ((1n << BigInt(e.w)) - 1n) : 0n), e.x | ((1n << BigInt(w)) - 1n) ^ ((1n << BigInt(e.w)) - 1n), w) : W.literal(e.v, e.x, e.w), signed);
      case 'paren': return value(e.a, w, signed, X);
      case 'ref': return fit(readRef(e, X), signed);
      case 'un': {
        if (e.op === '+' || e.op === '-' || e.op === '~') { const a = value(e.a, w, signed, X); return e.op === '+' ? a : e.op === '-' ? W.neg(a) : W.not(a); }
        const a = selfValue(e.a, X); let r;
        if (e.op === '!') { const { t, f } = W.truth(a); r = W.bool(f, t); } else { const op = e.op.replace('~', ''); r = W.fold(a, op === '&' ? (p, q) => W.and(p, q) : op === '|' ? (p, q) => W.or(p, q) : (p, q) => W.xor(p, q)); if (e.op.includes('~')) r = W.not(r); }
        return fit(r, false);
      }
      case 'bin': {
        const op = e.op;
        if (op === '&&' || op === '||') { const a = W.truth(selfValue(e.a, X)), b = W.truth(selfValue(e.b, X)); return fit(op === '&&' ? W.bool(g.and(a.t, b.t), g.or(a.f, b.f)) : W.bool(g.or(a.t, b.t), g.and(a.f, b.f)), false); }
        if (/^([=!]==?|[<>]=?)$/.test(op)) {
          const s = size(e.a, X.scope), t = size(e.b, X.scope), n = Math.max(s.w, t.w), sg = s.signed && t.signed, a = value(e.a, n, sg, X), b = value(e.b, n, sg, X); let r;
          if (op === '==' ) r = W.equal(a, b); else if (op === '!=') r = W.not(W.equal(a, b)); else if (op === '===') r = { v: [W.same(a, b)], x: [0] }; else if (op === '!==') r = { v: [g.not(W.same(a, b))], x: [0] };
          else if (op === '<') r = W.less(a, b, sg); else if (op === '>') r = W.less(b, a, sg); else if (op === '>=') r = W.not(W.less(a, b, sg)); else r = W.not(W.less(b, a, sg));
          return fit(r, false);
        }
        if (op === '**') return power(e, w, signed, X);
        if (/^(<<<?|>>>?)$/.test(op)) return W.shift(value(e.a, w, signed, X), selfValue(e.b, X), op[0] === '<', op === '>>>' && signed);
        const a = value(e.a, w, signed, X), b = value(e.b, w, signed, X);
        switch (op) { case '+': return W.add(a, b); case '-': return W.sub(a, b); case '*': return W.mul(a, b); case '/': return W.divmod(a, b, signed, false); case '%': return W.divmod(a, b, signed, true); case '&': return W.and(a, b); case '|': return W.or(a, b); case '^': return W.xor(a, b); default: return W.not(W.xor(a, b)); }
      }
      case 'cond': { const c = selfValue(e.c, X), { t, f } = W.truth(c); if (t === 1) return value(e.a, w, signed, X); if (f === 1) return value(e.b, w, signed, X); return W.choose(c, value(e.a, w, signed, X), value(e.b, w, signed, X)); }
      case 'cat': { const v = [], x = []; for (let i = e.items.length - 1; i >= 0; i--) { const q = e.items[i]; if (q.k === 'num' && !q.sized) fail('a number inside {...} needs a size, such as 8\'d1', q.line); const r = selfValue(q, X); append(v, r.v); append(x, r.x); } return fit({ v, x }, false); }
      case 'rep': { const n = integer(e.n, X.scope, 'a replication count'), r = selfValue({ k: 'cat', items: e.items, line: e.line }, X), v = [], x = []; if (n * r.v.length > MAX_BITS) fail('this replication is too large', e.line); for (let i = 0; i < n; i++) { append(v, r.v); append(x, r.x); } return fit({ v, x }, false); }
      case 'call': return fit(call(callee(e.name, X.scope, e.line), e.args, X, e.line), signed);
      case 'sys': if (e.name === '$clog2') { const n = selfValue(e.args[0], X); if (!isKnown(n)) refuse('$clog2 of a signal', e.line); let k = 0; for (let m = toBig(n.v) - 1n; m > 0n; m >>= 1n) k++; return fit(W.number(k, 32), signed); } return fit(selfValue(e.args[0], X), signed);
    }
    throw new Error(`value: ${e.k}`);
  };
  const power = (e, w, signed, X) => {
    const a = value(e.a, w, signed, X), tb = size(e.b, X.scope), b = value(e.b, tb.w, tb.signed, X);
    if (isKnown(b)) {
      let n = W.signed(b, tb.signed); if (n < 0n) { if (!isKnown(a)) refuse('** with a negative exponent', e.line); const v = W.signed(a, signed); return v === 0n ? W.unknown(w) : W.number(v === 1n ? 1 : v === -1n ? (n % 2n ? -1 : 1) : 0, w); }
      let r = W.number(1, w), q = a; if (n > 0n && four) r = W.poison(r, W.anyX(a)); for (; n > 0n; n >>= 1n) { if (n & 1n) r = W.mul(r, q); if (n > 1n) q = W.mul(q, q); } return r;
    }
    if (isKnown(a) && toBig(a.v) === 2n && !tb.signed) return W.shift(W.number(1, w), b, true, false);
    return refuse('** with a variable exponent', e.line, 'only a constant exponent, or 2 ** n with unsigned n, becomes logic');
  };

  // ---- Signals -------------------------------------------------------------------------------------------------------
  const addSignal = (d, scope, extra = {}) => {
    const old = scope.syms.get(d.name); let msb = 0, lsb = 0;
    if (d.integer) msb = 31; else if (d.range) { msb = integer(d.range.a, scope, 'a range bound', d.line); lsb = integer(d.range.b, scope, 'a range bound', d.line); }
    const dims = (d.dims || []).map(q => { const a = integer(q.a, scope, 'a memory bound', d.line), b = integer(q.b, scope, 'a memory bound', d.line); return { lo: Math.min(a, b), n: Math.abs(a - b) + 1, down: a > b }; }), w = Math.abs(msb - lsb) + 1;
    if (old) {    // the second half of "output q; reg q;"
      if (!old.dir || d.k === 'port' || dims.length) fail(`${d.name} is declared twice`, d.line); if (d.range && (old.msb !== msb || old.lsb !== lsb)) fail(`${d.name} is declared with two different ranges`, d.line);
      if (d.k === 'var') { if (old.dir === 'input') fail(`the input ${d.name} cannot be a reg`, d.line); old.reg = true; } else old.net = d.net; old.signed ||= !!d.signed; return old;
    }
    const count = dims.reduce((n, q) => n * q.n, w); if (owner.length + count > MAX_BITS) fail(`${d.name} takes the design past ${MAX_BITS} signal bits`, d.line);
    const s = { k: 'signal', name: d.name, scope, path: scope.path ? `${scope.path}.${d.name}` : d.name, w, msb, lsb, signed: !!d.signed, integer: !!d.integer, scalar: !d.range && !d.integer, reg: d.k === 'var' || !!d.reg, net: d.net || 'wire', dims, base: owner.length, line: d.line, dir: d.dir || null, ...extra };
    const id = signals.length; signals.push(s); for (let i = 0; i < count; i++) { owner.push(id); kind.push(0); }
    scope.syms.set(d.name, s); return s;
  };
  const declare = (d, scope) => { const s = addSignal(d, scope); if (!d.init) return; if (d.k === 'net') work.push(() => drive({ k: 'ref', parts: [{ name: d.name, sels: [] }], line: d.line }, d.init, scope, d.line)); else { if (!s.reg) fail(`${d.name} is a wire and cannot have an initial value here`, d.line); initials.unshift(() => { const t = size(d.init, scope), r = W.extend(value(d.init, Math.max(t.w, s.w), t.signed, { scope }), s.w, t.signed); if (!isConst(r)) fail(`the initial value of ${s.name} must be a constant`, d.line); r.v.forEach((v, i) => init.set(s.base + i, [v, r.x[i]])); }); } };
  const initials = [];

  // ---- Drivers -------------------------------------------------------------------------------------------------------
  const connect = (b, v, x) => { (drivers[b] ||= []).push([v, x]); };
  const wires = (e, scope, line) => {    // bit ids of a net lvalue, least significant first
    if (e.k === 'paren') return wires(e.a, scope, line);
    if (e.k === 'cat') return e.items.slice().reverse().flatMap(i => wires(i, scope, line));
    if (e.k !== 'ref') fail('this port or assign needs a net on its left side', e.line || line);
    let r = resolve(e, scope, true); if (!r) { if (e.parts.length > 1 || !scope.implicit) resolve(e, scope); let m = scope; while (m.kind !== 'module') m = m.parent; addSignal({ k: 'net', name: e.parts[0].name, line: e.line, net: 'wire' }, m); warn(e.line, `${e.parts[0].name} is not declared; it becomes a one-bit wire`); r = resolve(e, scope); }
    const { s, sels } = r; if (s.k !== 'signal') fail(`${s.name} is not a net`, e.line); if (s.dims.length && sels.length < s.dims.length) fail(`${s.name} is an array and needs an index`, e.line);
    let base = s.base; s.dims.forEach((d, j) => { const n = integer(sels[j].a, scope, 'an index on the left of an assign', e.line) - d.lo; if (n < 0 || n >= d.n) fail(`the index is outside ${s.name}`, e.line); base += n * s.dims.slice(j + 1).reduce((m, q) => m * q.n, 1) * s.w; });
    const sel = sels[s.dims.length]; let ps = range(0, s.w);
    if (sel) { const a = integer(sel.a, scope, 'a select on the left of an assign', e.line); if (sel.t === 'i') ps = [position(s, a)]; else { const b = integer(sel.b, scope, 'a part-select bound', e.line), q = sel.t === ':' ? b : sel.t === '+:' ? a + b - 1 : a - b + 1, lo = Math.min(position(s, a), position(s, q)); ps = range(lo, Math.abs(a - q) + 1); } }
    return ps.map(q => (q >= 0 && q < s.w ? base + q : -1));
  };
  const drive = (lhs, rhs, scope, line) => {
    const ids = wires(lhs, scope, line), t = size(rhs, scope), w = Math.max(ids.length, t.w), r = value(rhs, w, t.signed, { scope });
    ids.forEach((b, i) => { if (b < 0) return; if (signals[owner[b]].reg) fail(`${signals[owner[b]].name} is a reg and cannot be driven by an assign`, line); connect(b, r.v[i], r.x[i]); });
  };

  // ---- Procedures ----------------------------------------------------------------------------------------------------
  let holding = 0;    // above 0 while a branch that does not assign a variable passes its old value on, which is not a read
  const merge = (P, cond, branches) => {
    holding++;
    // branches: [{env, nba}], cond.length + 1 of them; the first whose condition holds wins, the last is the default
    for (const which of ['env', 'nba']) {
      const target = P[which], keys = new Set(); for (const b of branches) for (const k of b[which].m.keys()) keys.add(k);
      for (const k of keys) { let [v, x] = branches.at(-1)[which].get(k); for (let i = cond.length - 1; i >= 0; i--) { const r = branches[i][which].get(k); v = g.mux(cond[i], r[0], v); x = g.mux(cond[i], r[1], x); } target.set(k, v, x); }
    }
    holding--;
  };
  const fork = P => ({ ...P, env: new Env(P.env), nba: new Env(P.nba) });
  const absorb = (P, q) => { for (const which of ['env', 'nba']) for (const [k, r] of q[which].m) P[which].set(k, ...r); };
  /** Every place an lvalue can write: [{cond, ids}], conditions exclusive. */
  const targets = (e, P) => {
    const { s, sels } = resolve(e, P.scope), l = e.line; if (s.k !== 'signal') fail(`${s.name} is not a variable`, l); if (!s.reg) fail(`${s.name} is a net; only a reg can be assigned in a procedure`, l);
    const d = s.dims.length; if (sels.length < d) fail(`the memory ${s.name} is written one word at a time`, l); if (sels.length > d + 1) fail(`too many selects on ${s.name}`, l);
    let places = [{ cond: 1, base: s.base }];
    for (let j = 0; j < d; j++) { const dim = s.dims[j], i = index(sels[j].a, P), stride = s.dims.slice(j + 1).reduce((m, q) => m * q.n, 1) * s.w; places = places.flatMap(q => i.x ? [] : i.n !== null ? (i.n < dim.lo || i.n >= dim.lo + dim.n ? [] : [{ cond: q.cond, base: q.base + (i.n - dim.lo) * stride }]) : range(0, dim.n).map(n => ({ cond: g.and(q.cond, hits(i, dim.lo + n)), base: q.base + n * stride }))).filter(q => q.cond !== 0); }
    const sel = sels[d]; if (!sel) return { w: s.w, s, places: places.map(q => ({ cond: q.cond, ids: range(q.base, s.w) })) };
    const n = wideOf(sel, P.scope), at = low => places.map(q => ({ cond: q.cond, ids: range(low, n).map(b => (b >= 0 && b < s.w ? q.base + b : -1)) }));
    if (sel.t === ':') return { w: n, s, places: at(Math.min(position(s, integer(sel.a, P.scope, 'a bound')), position(s, integer(sel.b, P.scope, 'a bound')))) };
    const i = index(sel.a, P), low = q => { const a = sel.t === '-:' ? q - n + 1 : q, b = sel.t === '+:' ? q + n - 1 : q; return Math.min(position(s, a), position(s, b)); };
    if (i.x) return { w: n, s, places: [] }; if (i.n !== null) return { w: n, s, places: at(low(i.n)) };
    const lo = Math.min(s.msb, s.lsb) - (sel.t === '+:' ? n - 1 : 0), hi = Math.max(s.msb, s.lsb) + (sel.t === '-:' ? n - 1 : 0), out = [];
    for (let q = lo; q <= hi; q++) { const h = hits(i, q); if (h !== 0) for (const t of at(low(q))) out.push({ cond: g.and(h, t.cond), ids: t.ids }); }
    return { w: n, s, places: out };
  };
  const store = (lhs, r, P, nb, line) => {
    const items = lhs.k === 'cat' ? flat(lhs) : [lhs], ts = items.map(i => targets(i, P)); let at = 0;
    for (const t of ts.reverse()) {
      if (nb && t.s.local) fail(`${t.s.name} is local to a function or task and needs "="`, line);
      if (!t.s.local) { const mode = P.modes.get(t.s) ?? nb; if (mode !== nb) refuse(`mixing = and <= on ${t.s.name}`, line, 'the order of the two writes would matter'); P.modes.set(t.s, nb); }
      const env = nb ? P.nba : P.env;
      for (const { cond, ids } of t.places) ids.forEach((b, i) => { if (b < 0) return; const v = r.v[at + i], x = r.x[at + i]; if (!t.s.local || t.s.hold) P.writes?.add(b); if (cond === 1) env.set(b, v, x); else { holding++; const o = env.get(b); holding--; env.set(b, g.mux(cond, v, o[0]), g.mux(cond, x, o[1])); } });
      at += t.w;
    }
  };
  const flat = e => (e.k === 'cat' ? e.items.flatMap(flat) : [e]);
  const widthOf = (e, scope) => (e.k === 'cat' ? e.items.reduce((n, i) => n + widthOf(i, scope), 0) : refType(e, scope).w);
  const exec = (s, P) => {
    switch (s.k) {
      case 'null': return;
      case 'systask': if (/^\$(readmem[hb]|fopen|fscanf|random|urandom)/.test(s.name)) refuse(s.name, s.line, 'the page has no file system; write the values in an initial block'); warn(s.line, `${s.name} is ignored: ologic simulates logic, not test-bench output`); return;
      case 'block': {
        let scope = P.scope; if (s.name) { scope = P.scope.blocks?.get(s) || null; if (!scope) { scope = new Scope(s.name, P.scope, 'block'); (P.scope.blocks ||= new Map()).set(s, scope); P.scope.syms.set(s.name, scope); for (const d of s.decls) if (d.k === 'param') addParam(d, scope); else addSignal(d, scope, P.localScope ? { local: true, reg: true, hold: !!P.holdLocals } : { block: true }); } }
        const q = scope === P.scope ? P : { ...P, scope }; for (const c of s.body) exec(c, q); return;
      }
      case 'assign': { const w = widthOf(s.lhs, P.scope), t = size(s.rhs, P.scope); if (s.nb && P.kind === 'function') refuse('<= inside a function', s.line); if (s.delayed && P.kind !== 'ff') refuse('a # delay outside a clocked block', s.line); store(s.lhs, value(s.rhs, Math.max(w, t.w), t.signed, P), P, s.nb && P.kind !== 'initial', s.line); return; }
      case 'if': { const { t } = W.truth(selfValue(s.c, P)); if (t === 1) return exec(s.a, P); if (t === 0) return s.b ? exec(s.b, P) : undefined; const a = fork(P), b = fork(P); exec(s.a, a); if (s.b) exec(s.b, b); return merge(P, [t], [a, b]); }
      case 'case': return execCase(s, P);
      case 'for': case 'while': case 'repeat': {
        let n = 0, left = Infinity; if (s.k === 'for') { exec(s.init, P); if (s.init.lhs.k !== 'cat') targets(s.init.lhs, P).s.loop = true; } if (s.k === 'repeat') { const r = selfValue(s.n, P), t = size(s.n, P.scope); if (!isConst(r)) refuse('a repeat count that is a signal', s.line); left = isKnown(r) ? Number(W.signed(r, t.signed)) : 0; }
        for (;; n++) {
          if (n > MAX_LOOP) fail(`this loop runs more than ${MAX_LOOP} times`, s.line); if (n >= left) return;
          if (s.c) { const { t } = W.truth(selfValue(s.c, P)); if (t > 1) refuse('a loop whose end depends on a signal', s.line, 'a loop has to unroll at compile time'); if (!t) return; }
          exec(s.body, P); if (s.step) exec(s.step, P);
        }
      }
      case 'task': {
        const f = P.scope.find(s.name); if (!f || f.k !== 'taskdef') fail(`the task ${s.name} is not declared`, s.line); const ports = f.decls.filter(d => d.k === 'port'); if (ports.length !== s.args.length) fail(`${s.name} takes ${ports.length} arguments, not ${s.args.length}`, s.line);
        const L = locals(f, P), vals = ports.map((d, i) => d.dir === 'output' ? null : argument(s.args[i], L.get(d.name), P)); vals.forEach((r, i) => { if (r) setLocal(L.get(ports[i].name), r, P); });
        exec(f.body, { ...P, scope: L.scope, localScope: true, holdLocals: !f.automatic }); P.depth--;
        ports.forEach((d, i) => { if (d.dir === 'input') return; const q = L.get(d.name), r = bitsOf(range(q.base, q.w), P); store(s.args[i], W.extend(r, Math.max(q.w, widthOf(s.args[i], P.scope)), q.signed), P, false, s.line); }); return;
      }
    }
    throw new Error(`exec: ${s.k}`);
  };
  const execCase = (s, P) => {
    const types = [size(s.e, P.scope), ...s.items.flatMap(i => (i.labels || []).map(l => size(l, P.scope)))], w = Math.max(...types.map(t => t.w)), signed = types.every(t => t.signed), e = value(s.e, w, signed, P), wild = s.kind !== 'case';
    const items = s.items.filter(i => i.labels), other = s.items.find(i => !i.labels), full = new Words(g, true);
    const labels = items.map(i => i.labels.map(l => { let q = l; while (q.k === 'paren') q = q.a; const r = q.k === 'num' ? full.extend(full.literal(q.v, q.x, q.w), w, signed) : value(l, w, signed, P); return r; }));
    const run = body => { const q = fork(P); if (body) exec(body, q); return q; };
    if (isConst(e) && labels.every(ls => ls.every(isConst))) {    // a constant case, as in generate-time code and unrolled loops
      const eq = l => e.v.every((v, i) => { const lz = l.x[i] && !l.v[i], ez = e.x[i] && !v, skip = wild && (lz || ez || (s.kind === 'casex' && (l.x[i] || e.x[i]))); return skip || (v === l.v[i] && e.x[i] === l.x[i]); }), i = labels.findIndex(ls => ls.some(eq)); const b = i < 0 ? other?.body : items[i].body; return b ? exec(b, P) : undefined;
    }
    const lowBits = e.v.findLastIndex((v, i) => v !== 0 || e.x[i] !== 0) + 1;
    if (!wild && lowBits <= 12 && items.length > 2 && labels.every(ls => ls.every(isKnown))) {    // a table: a balanced tree on the selector's bits, not a chain
      const n = 1 << lowBits, slot = new Int32Array(n).fill(items.length); for (let i = items.length - 1; i >= 0; i--) for (const l of labels[i]) { const k = toBig(l.v); if (k < BigInt(n)) slot[Number(k)] = i; }
      const used = new Set(slot), branches = items.map((i, j) => used.has(j) ? run(i.body) : null); branches.push(run(other?.body)); const bad = W.anyX(e), sel = e.v.slice(0, lowBits); holding++;
      for (const which of ['env', 'nba']) {
        const keys = new Set(); for (const b of branches) if (b) for (const k of b[which].m.keys()) keys.add(k);
        for (const k of keys) { const r = branches.map(b => b && b[which].get(k)), d = r.at(-1), pick = p => g.mux(bad, d[p], W.select(sel, Array.from(slot, j => r[j][p]))); P[which].set(k, pick(0), pick(1)); }
      }
      holding--; return;
    }
    const conds = labels.map(ls => W.any(ls.map(l => {
      if (!four && l.x.some((x, i) => x === 1 && (!wild || (l.v[i] && s.kind === 'casez')))) { warn(s.line, 'a case label with x never matches in 2-state mode'); return 0; }
      const skip = wild && l.v.map((v, i) => { const lx = l.x[i], ex = e.x[i]; return s.kind === 'casex' ? g.or(lx, ex) : g.or(g.and(lx, g.not(v)), g.and(ex, g.not(e.v[i]))); }); return W.same(e, l, skip);
    })));
    const keep = conds.map((c, i) => i).filter(i => conds[i] !== 0), cut = keep.findIndex(i => conds[i] === 1), use = cut < 0 ? keep : keep.slice(0, cut), last = cut < 0 ? other?.body : items[keep[cut]].body;
    if (cut >= 0 && P.kind === 'comb') for (const i of [...keep.slice(cut + 1).map(i => items[i]), other]) if (i) run(i.body);    // never taken, but @* still waits for what they read
    if (!use.length) return last ? exec(last, P) : undefined; merge(P, use.map(i => conds[i]), [...use.map(i => run(items[i].body)), run(last)]);
  };
  const locals = (f, P) => {
    P.depth = (P.depth || 0) + 1; if (P.depth > 200) fail(`${f.name} calls itself without end`, f.line);
    const fresh = f.automatic || !f.held, scope = fresh ? new Scope(f.name, f.scope, 'function') : f.held;
    if (fresh) {
      if (f.k === 'function') addSignal({ k: 'var', name: f.name, line: f.line, signed: f.type.signed, integer: f.integer, range: f.range }, scope, { local: true });
      for (const d of f.decls) if (d.k === 'param') addParam(d, scope); else if (scope.syms.has(d.name)) { const s = scope.syms.get(d.name); if (d.integer) s.signed = true; } else addSignal({ ...d, reg: true }, scope, { local: true, dir: null, hold: !f.automatic && d.dir !== 'input' });
      if (!f.automatic) f.held = scope;
    }
    for (const s of scope.syms.values()) if (s.k === 'signal' && !s.hold) { const u = W.unknown(1); for (let i = 0; i < s.w * cells(s); i++) P.env.set(s.base + i, u.v[0], u.x[0]); }
    return { scope, get: n => scope.syms.get(n) };
  };
  const argument = (e, s, P) => { const t = size(e, P.scope); return W.extend(value(e, Math.max(t.w, s.w), t.signed, P), s.w, t.signed); };
  const setLocal = (s, r, P) => r.v.forEach((v, i) => P.env.set(s.base + i, v, r.x[i]));
  const call = (f, args, X, line) => {
    const ports = f.decls.filter(d => d.k === 'port'); if (ports.some(d => d.dir !== 'input')) refuse('a function with an output', line); if (ports.length !== args.length) fail(`${f.name} takes ${ports.length} arguments, not ${args.length}`, line);
    const outer = X.env || new Env(null, b => net(b, {})), P = { ...X, env: new Env(outer), nba: new Env(null, () => [0, 0]), modes: new Map(), kind: 'function', localScope: true, holdLocals: !f.automatic, writes: X.writes ?? null, depth: X.depth || 0 };
    const L = locals(f, P), vals = args.map((a, i) => argument(a, L.get(ports[i].name), X)); vals.forEach((r, i) => setLocal(L.get(ports[i].name), r, P));
    P.scope = L.scope; exec(f.body, P); const s = L.get(f.name); if ([...P.modes.keys()].length) refuse(`the function ${f.name} writes a signal outside itself`, line);
    if (!f.automatic) for (const q of L.scope.syms.values()) if (q.hold) for (let i = 0; i < q.w * cells(q); i++) { const b = q.base + i; if (P.env.m.has(b)) outer.set(b, ...P.env.m.get(b)); }
    return bitsOf(range(s.base, s.w), P);
  };
  const claim = (b, p, what, line) => { if (kind[b]) { const s = signals[owner[b]]; fail(`${s.path} is driven from two always blocks`, line); } kind[b] = p; };
  const always = (it, scope) => {
    const edges = it.sens && it.sens.filter(s => s.edge); if (edges?.length && edges.length !== it.sens.length) refuse('mixing edges and levels in one sensitivity list', it.line);
    const id = procs.length + 1, reads = new Set(), asked = new Set(), P = { scope, modes: new Map(), writes: new Set(), kind: edges?.length ? 'ff' : 'comb' };
    if (!edges?.length) {
      const own = b => { reads.add(b); if (!holding) asked.add(b); return [g.leaf(SELF, b, id * 2), four ? g.leaf(SELF, b, id * 2 + 1) : 0]; }, old = b => [g.leaf(SELF, b, id * 2), four ? g.leaf(SELF, b, id * 2 + 1) : 0];
      P.env = new Env(null, own); P.nba = new Env(null, old); exec(it.body, P); const sens = [...reads].filter(b => !P.writes.has(b));
      let wake = [...new Set([...reads].map(b => signals[owner[b]]))].filter(s => !s.dims.length && !s.local).flatMap(s => range(s.base, s.w)).filter(b => !P.writes.has(b)); for (const b of sens) if (signals[owner[b]].dims.length) wake.push(b);    // @* waits for whole vectors, not for the bits it reads
      if (it.sens) { const have = new Set(it.sens.flatMap(s => { const r = new Set(), X = { scope, env: new Env(null, b => (r.add(b), [g.leaf(NET, b, 0), four ? g.leaf(NET, b, 1) : 0])) }; selfValue(s.e, X); return [...r]; })), miss = sens.filter(b => !have.has(b)); if (miss.length) refuse('an incomplete sensitivity list', it.line, `it reads ${[...new Set(miss.map(b => signals[owner[b]].name))].slice(0, 4).join(', ')} without waiting for it; use always @*`); wake = [...have]; }
      const self = [...asked].filter(b => P.writes.has(b)); if (!wake.length && !self.length) { warn(it.line, 'this always block reads nothing, so in Verilog it never runs'); W.lost = true; }
      procs.push({ id, kind: 'comb', line: it.line, sens: wake, own: it.sens ? [] : [...reads].filter(b => P.writes.has(b)), self, writes: [...P.writes] }); for (const b of P.writes) { claim(b, 2, 'always', it.line); const r = (P.modes.get(signals[owner[b]]) ? P.nba : P.env).get(b); drivers[b] = [[r[0], r[1]]]; bitProc[b] = id; }
      return;
    }
    // Clocked. With more than one edge, the ones tested first in the body are asynchronous sets and resets.
    const signalOf = e => { while (e.k === 'paren') e = e.a; if (e.k !== 'ref') refuse('an edge of an expression', it.line, 'name one signal'); const r = value(e, 1, false, { scope }); if (size(e, scope).w !== 1) warn(it.line, 'only the lowest bit of this edge signal counts'); return r.v[0]; };
    const nodes = edges.map(s => ({ ...s, node: signalOf(s.e), line: it.line })), base = b => [g.leaf(NET, b, 0), four ? g.leaf(NET, b, 1) : 0]; let body = it.body, clocks = nodes.slice(); const asyncs = [];
    const strip = s => { while (s && s.k === 'block' && !s.name && s.body.filter(q => q.k !== 'null').length === 1) s = s.body.find(q => q.k !== 'null'); return s; };
    if (nodes.length > 1) for (let s = strip(body); clocks.length > 1; s = strip(s.b)) {
      if (!s || s.k !== 'if') refuse('an always block with several edges but no matching if', it.line, 'write if (reset) ... else ... first');
      const test = (n, on) => { const X = { scope, env: new Env(null, b => { const l = g.leaf(NET, b, 0); return l === n ? [on, 0] : base(b); }) }; return W.truth(selfValue(s.c, X)).t; };
      const hit = clocks.find(c => { const on = c.edge === 'posedge' ? 1 : 0; return test(c.node, on) === 1 && test(c.node, 1 - on) === 0; }); if (!hit) refuse('an always block whose first if does not test one of its reset edges', s.line ?? it.line);
      clocks = clocks.filter(c => c !== hit); const R = { scope, modes: new Map(), writes: new Set(), kind: 'ff', env: new Env(null, base), nba: new Env(null, base) }; exec(s.a, R);
      const set = new Map(); for (const b of R.writes) { const r = (R.modes.get(signals[owner[b]]) ? R.nba : R.env).get(b); if (r[0] > 1 || r[1] > 1) refuse(`an asynchronous reset of ${signals[owner[b]].name} to a value that is not constant`, s.line); set.set(b, r); }
      asyncs.push({ cond: W.truth(selfValue(s.c, { scope })).t, set });
    }
    P.env = new Env(null, base); P.nba = new Env(null, base); exec(body, P); const { edge, node } = clocks[0], proc = { id, kind: 'ff', edge, clock: node, async: asyncs.length > 0, line: it.line, writes: [...P.writes], next: new Map(), modes: P.modes }; procs.push(proc);
    for (const b of P.writes) {
      claim(b, 3, 'always', it.line); proc.next.set(b, (P.modes.get(signals[owner[b]]) ? P.nba : P.env).get(b)); bitProc[b] = id; let v = g.leaf(Q, b, 0), x = four ? g.leaf(Q, b, 1) : 0;
      for (const a of asyncs.slice().reverse()) { const r = a.set.get(b); if (r) { v = g.mux(a.cond, r[0], v); x = g.mux(a.cond, r[1], x); } } drivers[b] = [[v, x]];
    }
  };
  const bitProc = [];
  const gate = (it, scope) => {
    const n = it.range ? Math.abs(integer(it.range.a, scope, 'a range') - integer(it.range.b, scope, 'a range')) + 1 : 1, many = it.gate === 'buf' || it.gate === 'not', outs = it.gate.startsWith('pull') ? it.args : many ? it.args.slice(0, -1) : it.args.slice(0, 1);
    const ins = it.gate.startsWith('pull') ? [] : (many ? it.args.slice(-1) : it.args.slice(1)).map(e => { const t = size(e, scope); if (t.w !== 1 && t.w !== n) fail(`a gate input is ${t.w} bits wide`, it.line); const r = selfValue(e, { scope }); return i => ({ v: [r.v[t.w === 1 ? 0 : i]], x: [r.x[t.w === 1 ? 0 : i]] }); }), ids = outs.map(e => wires(e, scope, it.line));
    for (let i = 0; i < n; i++) {
      const a = ins.map(f => f(i)); let r;
      switch (it.gate) {
        case 'and': case 'nand': r = a.reduce((p, q) => W.and(p, q)); break; case 'or': case 'nor': r = a.reduce((p, q) => W.or(p, q)); break; case 'xor': case 'xnor': r = a.reduce((p, q) => W.xor(p, q)); break;
        case 'buf': case 'not': r = W.or(a[0], W.zeros(1)); break;
        case 'pullup': case 'pulldown': for (const id of ids) (pulls[id[i] ?? id[0]] = it.gate === 'pullup' ? 1 : 0); continue;
        default: { const on = W.truth(it.gate.endsWith('1') ? a[1] : W.not(a[1])), d = it.gate.startsWith('not') ? W.not(a[0]) : W.or(a[0], W.zeros(1)), z = W.floating(1), u = g.and(g.not(on.t), g.not(on.f)); r = { v: [g.or(g.mux(on.t, d.v[0], z.v[0]), u)], x: [g.or(g.mux(on.t, d.x[0], z.x[0]), four ? u : 0)] }; if (!four) r.v[0] = g.and(on.t, d.v[0]); }
      }
      if (/^(nand|nor|xnor|not)$/.test(it.gate)) r = W.not(r); for (const id of ids) { const b = id.length === 1 ? id[0] : id[i]; if (b >= 0) connect(b, r.v[0], r.x[0]); }
    }
  };
  const pulls = [];

  // ---- Hierarchy -----------------------------------------------------------------------------------------------------
  const addParam = (d, scope, given, givenScope) => { if (scope.syms.has(d.name)) fail(`${d.name} is declared twice`, d.line); const s = { ...d, k: 'param', scope, given: given || null, givenScope }; scope.syms.set(d.name, s); return s; };
  const walk = (items, scope, node) => {
    for (const it of items) if (it.k === 'param') { if (!scope.syms.has(it.name)) addParam(it, scope); } else if (it.k === 'function' || it.k === 'taskdef') { if (scope.syms.has(it.name)) fail(`${it.name} is declared twice`, it.line); scope.syms.set(it.name, { ...it, scope }); }
    for (const it of items) if (it.k === 'port' || it.k === 'var' || it.k === 'net') declare(it, scope); else if (it.k === 'genvar') scope.syms.set(it.name, { k: 'genvar', name: it.name, value: null });
    const inner = (name, body, line, setup) => { const s = new Scope(name, scope, 'generate'); setup?.(s); const n = { name, path: s.path, kind: 'generate', children: [], signals: [], scope: s, line }; node.children.push(n); walk(body.items, s, n); return s; };
    for (const it of items) {
      if (/^gen(for|if|case|block)$/.test(it.k)) scope.gen++; const auto = `genblk${scope.gen}`;
      if (it.k === 'genfor') {
        const t = new Scope('', scope, 'generate'), v = { k: 'genvar', name: it.v, value: 0 }; t.syms.set(it.v, v); v.value = integer(it.init, scope, 'the start of a generate loop', it.line); const name = it.body.name || auto, all = new Map(); if (scope.syms.has(name)) fail(`${name} is declared twice`, it.line); scope.syms.set(name, { byIndex: all, syms: new Map() });
        for (let n = 0; integer(it.c, t, 'the condition of a generate loop', it.line); n++) { if (n > 4096) fail('this generate loop makes more than 4096 blocks', it.line); const val = v.value; if (all.has(val)) fail('this generate loop repeats a value', it.line); all.set(val, null); all.set(val, inner(`${name}[${val}]`, it.body, it.line, s => { all.set(val, s); s.syms.set(it.v, { k: 'genvar', name: it.v, value: val }); })); v.value = integer(it.step, t, 'the step of a generate loop', it.line); }
      } else if (it.k === 'genif' || it.k === 'gencase' || it.k === 'genblock') {
        let b = it.body; if (it.k === 'genif') b = integer(it.c, scope, 'a generate condition', it.line) ? it.a : it.b;
        else if (it.k === 'gencase') { const e = integer(it.e, scope, 'a generate case', it.line); b = (it.items.find(i => i.labels?.some(l => integer(l, scope, 'a generate label') === e)) || it.items.find(i => !i.labels))?.body; }
        if (!b || !b.items.length) continue; if (b.bare && b.items.length === 1 && b.items[0].k === 'genif') { scope.gen--; walk(b.items, scope, node); continue; }
        const name = b.name || auto; if (scope.syms.has(name)) fail(`${name} is declared twice`, it.line); const s = inner(name, b, it.line, q => scope.syms.set(name, q)); scope.syms.set(name, s);
      } else if (it.k === 'inst') instance(it, scope, node);
      else if (it.k === 'cont') work.push(() => drive(it.lhs, it.rhs, scope, it.line)); else if (it.k === 'gate') work.push(() => gate(it, scope)); else if (it.k === 'always') work.push(() => always(it, scope));
      else if (it.k === 'initial') initials.push(() => {
        const base = b => init.get(b) || (four ? [1, 1] : [0, 0]), P = { scope, modes: new Map(), writes: new Set(), kind: 'initial', env: new Env(null, base), nba: new Env(null, base) }; exec(it.body, P);
        for (const b of P.writes) { const r = P.env.get(b); if (r[0] > 1 || r[1] > 1) fail(`the initial value of ${signals[owner[b]].name} must be a constant`, it.line); init.set(b, r); }
      });
    }
  };
  let depth = 0;
  const instantiate = (m, name, parent, node, given, givenScope, line) => {
    if (++depth > 64) fail(`${m.name} contains itself`, line); const scope = new Scope(name, parent, 'module'); scope.module = m.name; scope.implicit = m.implicit; const n = { name: name || m.name, module: m.name, path: scope.path, kind: 'module', children: [], signals: [], scope, line: m.line };
    if (node) node.children.push(n); else tree.push(n); const own = m.items.filter(i => i.k === 'param' && !i.local); if (given.some(q => q.name)) for (const q of given) { const d = own.find(i => i.name === q.name); if (!d) fail(`${m.name} has no parameter ${q.name}`, q.line); if (q.e) addParam(d, scope, q.e, givenScope); } else { if (given.length > own.length) fail(`${m.name} has only ${own.length} parameters`, line); given.forEach((q, i) => { if (q.e) addParam(own[i], scope, q.e, givenScope); }); }
    walk(m.items, scope, n); const ports = m.ansi || m.order.length ? m.order.map(q => { const s = scope.syms.get(q); if (!s?.dir) fail(`the port ${q} of ${m.name} has no direction`, m.line); return s; }) : []; for (const s of scope.syms.values()) if (s.dir && !ports.includes(s)) fail(`${s.name} is declared as a port but is not in the port list of ${m.name}`, s.line); depth--; return { scope, ports };
  };
  const instance = (it, scope, node) => {
    const m = modules.get(it.module); if (!m) fail(`the module ${it.module} is not here`, it.line); let list = [null], all = null; if (it.range) { const a = integer(it.range.a, scope, 'a range'), b = integer(it.range.b, scope, 'a range'); list = range(Math.min(a, b), Math.abs(a - b) + 1); all = new Map(); }
    if (scope.syms.has(it.name)) fail(`${it.name} is declared twice`, it.line);
    list.forEach((n, k) => {
      const name = n === null ? it.name : `${it.name}[${n}]`, { scope: inner, ports } = instantiate(m, name, scope, node, it.params, scope, it.line); if (all) all.set(n, inner); scope.syms.set(it.name, all ? { byIndex: all, syms: new Map() } : inner);
      if (it.conns.some(c => c.name)) { for (const c of it.conns) if (!ports.some(q => q.name === c.name)) fail(`${m.name} has no port ${c.name}`, c.line); } else if (it.conns.length > ports.length) fail(`${m.name} has only ${ports.length} ports`, it.line);
      ports.forEach((port, i) => {
        const c = it.conns.some(q => q.name) ? it.conns.find(q => q.name === port.name) : it.conns[i], e = c?.e; if (!e) { if (port.dir === 'input') warn(it.line, `the input ${port.name} of ${it.name} is not connected`); return; }
        const own = { k: 'ref', parts: [{ name: port.name, sels: [] }], line: it.line };
        work.push(() => {
          if (e.k === 'ref' && !resolve(e, scope, true)) wires(e, scope, it.line);    // makes an implicit wire
          const w = port.dir === 'input' ? size(e, scope).w : wires(e, scope, it.line).length, slice = list.length > 1 && w === port.w * list.length ? k * port.w : -1; if (list.length > 1 && slice < 0 && w !== port.w) fail(`${it.name} connects ${w} bits to ${list.length} ports of ${port.w}`, it.line);
          if (slice < 0 && w !== port.w) warn(it.line, `the port ${port.name} of ${it.name} is ${port.w} bits wide but gets ${w}`);
          if (port.dir === 'input') { const t = size(e, scope), r = value(e, Math.max(t.w, slice < 0 ? port.w : 0), t.signed, { scope }); for (let j = 0; j < port.w; j++) connect(port.base + j, r.v[j + Math.max(0, slice)], r.x[j + Math.max(0, slice)]); return; }
          let ids = wires(e, scope, it.line); if (slice >= 0) ids = ids.slice(slice, slice + port.w);
          if (port.dir === 'inout') { if (ids.length !== port.w) fail(`the inout ${port.name} needs ${port.w} bits`, it.line); ids.forEach((b, j) => { if (b >= 0) join(b, port.base + j); }); return; }
          const r = W.extend(value(own, port.w, false, { scope: inner }), Math.max(ids.length, port.w), port.signed); ids.forEach((b, j) => { if (b < 0) return; if (signals[owner[b]].reg) fail(`the output ${port.name} of ${it.name} drives ${signals[owner[b]].name}, which is a reg`, it.line); connect(b, r.v[j], r.x[j]); });
        });
      });
    });
  };
  const alias = [], root = b => { while (alias[b] !== undefined) b = alias[b]; return b; }, join = (a, b) => { a = root(a); b = root(b); if (a !== b) alias[b] = a; };

  let name = top; const used = new Set(); for (const m of modules.values()) { const visit = items => { for (const i of items) { if (i.k === 'inst') used.add(i.module); for (const q of [i.a, i.b, i.body, ...(i.items || []).map(c => c.body)]) if (q?.items) visit(q.items); } }; visit(m.items); }
  if (name && !modules.has(name)) fail(`the top module ${name} is not here`, 1); if (!name) { const free = [...modules.keys()].filter(m => !used.has(m)); name = free.at(-1) || [...modules.keys()].at(-1); if (free.length > 1) warn(modules.get(name).line, `${free.length} modules could be the top; ${name} is used`); }
  const paramLit = v => { let n; try { n = BigInt(v); } catch { fail(`the parameter value ${v} is not an integer`, 1); } const mag = n < 0n ? -n : n; return { k: 'num', w: Math.max(32, mag.toString(2).length + 1), sized: false, signed: true, v: n, x: 0n }; };
  const m = modules.get(name), { scope: rootScope, ports } = instantiate(m, '', null, null, Object.entries(options.params || {}).map(([k, v]) => ({ name: k, e: paramLit(v) })), null, m.line);
  for (const f of initials) f(); for (const f of work) f();

  // One raw driver per bit: registers and always @* outputs have theirs; nets resolve all of theirs together.
  const count = owner.length, net4 = b => { const s = signals[owner[b]]; return s.net; };
  if (alias.length) { for (let b = 0; b < count; b++) if (alias[b] !== undefined) { const r = root(b); if (drivers[b]) { drivers[r] = (drivers[r] || []).concat(drivers[b]); drivers[b] = null; } if (pulls[b] !== undefined) pulls[r] = pulls[b]; } for (let b = 0; b < count; b++) if (alias[b] !== undefined) { const r = root(b); drivers[b] = [[g.leaf(NET, r, 0), four ? g.leaf(NET, r, 1) : 0]]; kind[b] = 1; } }
  const inputs = ports.filter(s => s.dir !== 'output'), inputBit = new Map(); inputs.forEach(s => { for (let i = 0; i < s.w; i++) inputBit.set(s.base + i, true); });
  const resolved = new Array(count);
  for (let b = 0; b < count; b++) {
    const s = signals[owner[b]]; if (s.local && !s.hold) continue; const ds = drivers[b] || [];
    if (kind[b] >= 2 || alias[b] !== undefined) { resolved[b] = ds[0]; continue; }
    if (s.reg) { if (!init.has(b)) W.lost = true; resolved[b] = init.get(b) || (four ? [1, 1] : [0, 0]); continue; }
    if (inputBit.has(b)) { if (ds.length && s.dir === 'input') fail(`the input ${s.name} is driven inside the design`, s.line); if (s.dir === 'inout') ds.push('in'); else { resolved[b] = null; continue; } }
    const type = net4(b), pull = pulls[b] ?? (type === 'tri1' ? 1 : type === 'tri0' ? 0 : null); if (type === 'supply0' || type === 'supply1') { resolved[b] = [type === 'supply1' ? 1 : 0, 0]; continue; }
    let r = null; for (const d of ds) { if (d === 'in') continue; if (!r) { r = d; continue; } r = resolvePair(r, d, type); }
    if (ds.includes('in')) { resolved[b] = { inout: r || (four ? [0, 1] : [0, 0]), meet: d => resolvePair(r || (four ? [0, 1] : [0, 0]), d, type), pull }; continue; }
    if (!r && pull === null) W.lost = true; r ||= four ? [0, 1] : [0, 0]; if (pull !== null) { if (four) { const z = g.and(g.not(r[0]), r[1]); r = [g.mux(z, pull, r[0]), g.mux(z, 0, r[1])]; } else if (!ds.length) r = [pull, 0]; } resolved[b] = r;
  }
  function resolvePair(a, b, type) {
    if (type === 'wand' || type === 'triand' || type === 'wor' || type === 'trior') { const A = { v: [a[0]], x: [a[1]] }, B = { v: [b[0]], x: [b[1]] }, q = type.endsWith('and') ? W.and(A, B) : W.or(A, B); if (!four) return [q.v[0], 0]; const za = g.and(g.not(a[0]), a[1]), zb = g.and(g.not(b[0]), b[1]); return [g.mux(za, b[0], g.mux(zb, a[0], q.v[0])), g.mux(za, b[1], g.mux(zb, a[1], q.x[0]))]; }
    if (!four) { W.lost = true; return [g.or(a[0], b[0]), 0]; }
    const za = g.and(g.not(a[0]), a[1]), zb = g.and(g.not(b[0]), b[1]), same = g.and(g.not(g.xor(a[0], b[0])), g.not(g.xor(a[1], b[1]))); return [g.mux(za, b[0], g.mux(zb, a[0], g.mux(same, a[0], 1))), g.mux(za, b[1], g.mux(zb, a[1], g.mux(same, a[1], 1)))];
  }
  for (const s of signals) if (!s.local) { let sc = s.scope; while (sc && !nodeOf(sc)) sc = sc.parent; nodeOf(sc)?.signals.push(s); }
  function nodeOf(sc) { if (!nodeOf.map) { nodeOf.map = new Map(); const visit = n => { nodeOf.map.set(n.scope, n); n.children.forEach(visit); }; tree.forEach(visit); } return nodeOf.map.get(sc); }
  return { top: name, four, raw: g, signals, owner, kind, resolved, procs, bitProc, init, inputs, outputs: ports.filter(s => s.dir !== 'input'), ports, tree: tree[0], notes, warnings, lost: W.lost, multi: b => (drivers[b] || []).length > 1 };
}
