// The gate graph. A node is a 32-lane word; every operator is one bitwise instruction per word, on the GPU and the CPU alike.
// Four-state values ride on two two-state planes, as in IEEE 1364's aval/bval: 0 = (0,0), 1 = (1,0), z = (0,1), x = (1,1).

export const CONST = 0, LEAF = 1, NOT = 2, AND = 3, OR = 4, XOR = 5, MUX = 6, SA = 7;    // SA: stuck-at masks of site b applied to a, plane c
export const OPS = ['const', 'leaf', 'not', 'and', 'or', 'xor', 'mux', 'stuck'];

export class Graph {
  constructor() { this.op = [CONST, CONST]; this.a = [0, 1]; this.b = [0, 0]; this.c = [0, 0]; this.size = 1 << 12; this.table = new Int32Array(this.size).fill(-1); }
  get length() { return this.op.length; }
  node(op, a, b = 0, c = 0) {
    let h = Math.imul(op + 1, 0x9E3779B1) ^ Math.imul(a + 1, 0x85EBCA77) ^ Math.imul(b + 1, 0xC2B2AE3D) ^ Math.imul(c + 1, 0x27D4EB2F); h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D); h ^= h >>> 13;
    const m = this.size - 1; let i = h & m;
    for (let n; (n = this.table[i]) >= 0; i = i + 1 & m) if (this.op[n] === op && this.a[n] === a && this.b[n] === b && this.c[n] === c) return n;
    const n = this.op.length; this.op.push(op); this.a.push(a); this.b.push(b); this.c.push(c); this.table[i] = n;
    if (n * 2 > this.size) this.grow();
    return n;
  }
  grow() {
    this.size *= 4; this.table = new Int32Array(this.size).fill(-1); const m = this.size - 1;
    for (let n = 2; n < this.op.length; n++) { let h = Math.imul(this.op[n] + 1, 0x9E3779B1) ^ Math.imul(this.a[n] + 1, 0x85EBCA77) ^ Math.imul(this.b[n] + 1, 0xC2B2AE3D) ^ Math.imul(this.c[n] + 1, 0x27D4EB2F); h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D); h ^= h >>> 13; let i = h & m; while (this.table[i] >= 0) i = i + 1 & m; this.table[i] = n; }
  }
  leaf(kind, index, extra = 0) { return this.node(LEAF, kind, index, extra); }
  stuck(a, site, plane) { return this.node(SA, a, site, plane); }
  not(a) { return a < 2 ? 1 - a : this.op[a] === NOT ? this.a[a] : this.node(NOT, a); }
  inverse(a, b) { return a < 2 && b < 2 ? a !== b : this.op[a] === NOT ? this.a[a] === b : this.op[b] === NOT && this.a[b] === a; }
  and(a, b) { if (a > b) [a, b] = [b, a]; return a === 0 ? 0 : a === 1 || a === b ? b : this.inverse(a, b) ? 0 : this.node(AND, a, b); }
  or(a, b) { if (a > b) [a, b] = [b, a]; return a === 1 ? 1 : a === 0 || a === b ? b : this.inverse(a, b) ? 1 : this.node(OR, a, b); }
  xor(a, b) {
    if (a > b) [a, b] = [b, a]; if (a === 0) return b; if (a === 1) return this.not(b); if (a === b) return 0; if (this.inverse(a, b)) return 1;
    let inv = false; if (this.op[a] === NOT) { a = this.a[a]; inv = !inv; } if (this.op[b] === NOT) { b = this.a[b]; inv = !inv; } if (a > b) [a, b] = [b, a];
    const r = this.node(XOR, a, b); return inv ? this.not(r) : r;
  }
  mux(s, a, b) {    // s ? a : b
    if (s < 2) return s ? a : b; if (a === b) return a;
    if (this.op[s] === NOT) { s = this.a[s]; [a, b] = [b, a]; }
    if (a < 2) return a ? this.or(s, b) : this.and(this.not(s), b);
    if (b < 2) return b ? this.or(this.not(s), a) : this.and(s, a);
    if (a === s) return this.or(s, b); if (b === s) return this.and(s, a);
    if (this.inverse(a, b)) return this.xor(s, b);
    return this.node(MUX, s, a, b);
  }
}

const known = (a, n = a.v.length) => { for (let i = 0; i < n; i++) if (a.v[i] > 1 || a.x[i] !== 0) return false; return true; };
export const toBig = v => { let r = 0n; for (let i = v.length - 1; i >= 0; i--) r = r << 1n | BigInt(v[i]); return r; };
export const isConst = a => a.v.every(n => n < 2) && a.x.every(n => n < 2);
export const isKnown = a => known(a);

/** Verilog operators over bit vectors {v, x}, least significant bit first, with IEEE 1364 four-state rules. */
export class Words {
  constructor(g, four) { this.g = g; this.four = four; this.lost = false; }    // lost: 2-state read 0 somewhere that 4-state might read x or z
  zeros(w) { return { v: new Array(w).fill(0), x: new Array(w).fill(0) }; }
  unknown(w) { const f = this.four ? 1 : 0; this.lost = true; return { v: new Array(w).fill(f), x: new Array(w).fill(f) }; }
  floating(w) { this.lost = true; return { v: new Array(w).fill(0), x: new Array(w).fill(this.four ? 1 : 0) }; }
  number(v, w) { const r = this.zeros(w); let n = BigInt.asUintN(w, BigInt(v)); for (let i = 0; n && i < w; i++, n >>= 1n) r.v[i] = Number(n & 1n); return r; }
  literal(v, x, w) { const r = this.number(v, w); if (x) { this.lost = true; r.x = this.number(x, w).v; if (!this.four) for (let i = 0; i < w; i++) if (r.x[i]) { r.v[i] = 0; r.x[i] = 0; } } return r; }
  signed(a, s) { let n = toBig(a.v); return s && a.v.at(-1) ? n - (1n << BigInt(a.v.length)) : n; }
  extend(a, w, signed) {
    const n = a.v.length; if (n === w) return a; if (n > w) return { v: a.v.slice(0, w), x: a.x.slice(0, w) };
    const v = a.v.slice(), x = a.x.slice(), fv = signed ? a.v[n - 1] : 0, fx = signed ? a.x[n - 1] : 0; for (let i = n; i < w; i++) { v.push(fv); x.push(fx); } return { v, x };
  }
  any(ns) { let r = 0; for (const n of ns) { r = this.g.or(r, n); if (r === 1) break; } return r; }
  tree(ns, f, unit) { let q = ns.slice(); if (!q.length) return unit; while (q.length > 1) { const r = []; for (let i = 0; i < q.length; i += 2) r.push(i + 1 < q.length ? f(q[i], q[i + 1]) : q[i]); q = r; } return q[0]; }
  anyX(a) { return this.tree(a.x.filter(n => n !== 0), (p, q) => this.g.or(p, q), 0); }
  /** (true, false) nodes for the truth of a vector: neither holds when it is unknown. */
  truth(a) {
    const g = this.g, or = (p, q) => g.or(p, q), t = this.tree(a.v.map((v, i) => a.x[i] === 0 ? v : g.and(v, g.not(a.x[i]))), or, 0);
    return { t, f: a.x.every(x => x === 0) ? g.not(t) : g.not(this.tree(a.v.map((v, i) => g.or(v, a.x[i])), or, 0)) };
  }
  bool(t, f) { const g = this.g; return f === g.not(t) ? { v: [t], x: [0] } : { v: [g.not(f)], x: [g.and(g.not(t), g.not(f))] }; }
  poison(a, bad) { if (bad === 0) return a; this.lost = true; if (!this.four) return { v: a.v.map(v => this.g.and(v, this.g.not(bad))), x: a.x }; return { v: a.v.map(v => this.g.or(v, bad)), x: a.x.map(x => this.g.or(x, bad)) }; }
  zip(a, b, f) { const v = [], x = []; for (let i = 0; i < a.v.length; i++) { const r = f(a.v[i], a.x[i], b.v[i], b.x[i]); v.push(r[0]); x.push(r[1]); } return { v, x }; }
  not(a) { const g = this.g; return { v: a.v.map((v, i) => g.or(g.not(v), a.x[i])), x: a.x.slice() }; }
  and(a, b) { const g = this.g; return this.zip(a, b, (av, ax, bv, bx) => { if (ax === 0 && bx === 0) return [g.and(av, bv), 0]; const may = g.and(g.or(av, ax), g.or(bv, bx)), one = g.and(g.and(av, g.not(ax)), g.and(bv, g.not(bx))); return [may, g.and(may, g.not(one))]; }); }
  or(a, b) { const g = this.g; return this.zip(a, b, (av, ax, bv, bx) => { if (ax === 0 && bx === 0) return [g.or(av, bv), 0]; const may = g.or(g.or(av, ax), g.or(bv, bx)), one = g.or(g.and(av, g.not(ax)), g.and(bv, g.not(bx))); return [may, g.and(may, g.not(one))]; }); }
  xor(a, b) { const g = this.g; return this.zip(a, b, (av, ax, bv, bx) => { const x = g.or(ax, bx); return [g.or(g.xor(av, bv), x), x]; }); }
  fold(a, f) { let q = a.v.map((v, i) => ({ v: [v], x: [a.x[i]] })); while (q.length > 1) { const r = []; for (let i = 0; i < q.length; i += 2) r.push(i + 1 < q.length ? f(q[i], q[i + 1]) : q[i]); q = r; } const g = this.g, r = q[0]; return { v: [g.or(r.v[0], r.x[0])], x: r.x }; }
  sum(a, b, carry) { const g = this.g, r = []; for (let i = 0; i < a.length; i++) { const p = g.xor(a[i], b[i]); r.push(g.xor(p, carry)); carry = g.mux(p, carry, a[i]); } return { r, carry }; }
  bad(a, b) { return this.g.or(this.anyX(a), this.anyX(b)); }
  arith(v, bad) { return this.poison({ v, x: new Array(v.length).fill(0) }, bad); }
  add(a, b) { const w = a.v.length; if (known(a) && known(b)) return this.number(toBig(a.v) + toBig(b.v), w); return this.arith(this.sum(a.v, b.v, 0).r, this.bad(a, b)); }
  sub(a, b) { const w = a.v.length; if (known(a) && known(b)) return this.number(toBig(a.v) - toBig(b.v), w); return this.arith(this.sum(a.v, b.v.map(n => this.g.not(n)), 1).r, this.bad(a, b)); }
  neg(a) { return this.sub(this.zeros(a.v.length), a); }
  /** Rows of partial products, summed as a carry-save tree. A repeated top bit is a sign extension, so its row is subtracted once. */
  mul(a, b) {
    const g = this.g, w = a.v.length; if (known(a) && known(b)) return this.number(toBig(a.v) * toBig(b.v), w);
    const span = v => { let n = v.length; while (n > 1 && v[n - 1] === v[n - 2]) n--; return n; }, isC = v => v.every(n => n < 2);
    let p = a.v, q = b.v; if (isC(p) || (!isC(q) && span(p) < span(q))) [p, q] = [q, p];
    const rows = []; let plus = 0n; const shl = i => new Array(i).fill(0).concat(p.slice(0, w - i)), minus = (r, i, s) => { rows.push(r.map((n, j) => j < i ? 0 : g.and(s, g.not(n)))); if (s !== 1) { rows.push(new Array(w).fill(0).map((_, j) => j === i ? s : 0)); } else plus += 1n << BigInt(i); };
    if (isC(q)) { let n = toBig(q); if (q[w - 1]) n -= 1n << BigInt(w); for (let i = 0; n && i < w; i++, n >>= 1n) if (n & 1n) { if ((n & 3n) === 3n) { minus(shl(i), i, 1); n += 1n; } else { rows.push(shl(i)); n -= 1n; } } }
    else { const n = span(q); for (let i = 0; i < n; i++) if (q[i]) { if (i === n - 1 && n < w) minus(shl(i), i, q[i]); else rows.push(shl(i).map(v => g.and(v, q[i]))); } }
    if (plus) rows.push(this.number(plus, w).v);
    while (rows.length > 2) { const next = []; while (rows.length > 2) { const [x, y, z] = rows.splice(0, 3), s = [], c = [0]; for (let i = 0; i < w; i++) { const t = g.xor(x[i], y[i]); s.push(g.xor(t, z[i])); c.push(g.mux(t, z[i], x[i])); } next.push(s, c.slice(0, w)); } rows.push(...next); }
    return this.arith(rows.length === 2 ? this.sum(rows[0], rows[1], 0).r : rows[0] || new Array(w).fill(0), this.bad(a, b));
  }
  divmod(a, b, signed, rem) {
    const g = this.g, w = a.v.length;
    if (known(a) && known(b)) { const y = this.signed(b, signed), x = this.signed(a, signed); return y === 0n ? this.unknown(w) : this.number(rem ? x % y : x / y, w); }
    const flip = (v, s) => this.sum(v.map(n => g.xor(n, s)), new Array(w).fill(0), s).r, sa = signed ? a.v[w - 1] : 0, sb = signed ? b.v[w - 1] : 0, x = signed ? flip(a.v, sa) : a.v, y = (signed ? flip(b.v, sb) : b.v).concat(0);
    let r = new Array(w + 1).fill(0); const q = new Array(w).fill(0), ny = y.map(n => g.not(n));
    for (let i = w - 1; i >= 0; i--) { r = [x[i], ...r.slice(0, w)]; const d = this.sum(r, ny, 1); q[i] = d.carry; r = r.map((n, j) => g.mux(d.carry, d.r[j], n)); }
    const out = rem ? flip(r.slice(0, w), sa) : flip(q, g.xor(sa, sb)), zero = g.not(this.tree(b.v, (m, n) => g.or(m, n), 0));
    return this.arith(out, g.or(this.bad(a, b), zero));
  }
  /** a < b */
  less(a, b, signed) {
    const g = this.g, w = a.v.length; if (known(a) && known(b)) return this.number(this.signed(a, signed) < this.signed(b, signed) ? 1 : 0, 1);
    const p = a.v.slice(), q = b.v.slice(); if (signed) [p[w - 1], q[w - 1]] = [q[w - 1], p[w - 1]];
    return this.arith([g.not(this.sum(p, q.map(n => g.not(n)), 1).carry)], this.bad(a, b));
  }
  equal(a, b) {
    const g = this.g, or = (p, q) => g.or(p, q); let differs = [], unknown = [];
    for (let i = 0; i < a.v.length; i++) { const u = g.or(a.x[i], b.x[i]); unknown.push(u); differs.push(g.and(g.not(u), g.xor(a.v[i], b.v[i]))); }
    const d = this.tree(differs, or, 0), u = this.tree(unknown, or, 0); return this.bool(g.and(g.not(d), g.not(u)), d);
  }
  /** Node that is 1 where the two agree exactly, x and z included. care[i] masks bits out. */
  same(a, b, skip) { const g = this.g, d = []; for (let i = 0; i < a.v.length; i++) { let n = g.or(g.xor(a.v[i], b.v[i]), g.xor(a.x[i], b.x[i])); if (skip) n = g.and(n, g.not(skip[i])); d.push(n); } return g.not(this.tree(d, (p, q) => g.or(p, q), 0)); }
  shift(a, n, left, signed) {
    const g = this.g, w = a.v.length, bad = this.anyX(n); let { v, x } = a; const fv = !left && signed ? v[w - 1] : 0, fx = !left && signed ? x[w - 1] : 0, high = [];
    for (let k = 0; k < n.v.length; k++) {
      const s = n.v[k], d = k < 31 ? 2 ** k : Infinity; if (s === 0) continue; if (d >= w) { high.push(s); continue; }
      const move = (p, f) => p.map((q, i) => { const j = left ? i - d : i + d; return g.mux(s, j < 0 || j >= w ? f : p[j], q); }); v = move(v, fv); x = move(x, fx);
    }
    const h = this.tree(high, (p, q) => g.or(p, q), 0); return this.poison({ v: v.map(n => g.mux(h, fv, n)), x: x.map(n => g.mux(h, fx, n)) }, bad);
  }
  choose(c, a, b) {
    const g = this.g, { t, f } = this.truth(c); if (t === 1) return a; if (f === 1) return b; const u = g.and(g.not(t), g.not(f));
    return this.zip(a, b, (av, ax, bv, bx) => { let v = g.mux(t, av, bv), x = g.mux(t, ax, bx); if (u !== 0) { const same = g.and(g.not(g.xor(av, bv)), g.not(g.xor(ax, bx))), k = g.and(u, g.not(same)); v = g.or(v, k); x = g.or(x, k); } return [v, x]; });
  }
  /** leaves[index], as a balanced tree of muxes on the index bits. */
  select(bits, leaves) { let q = leaves; for (const s of bits) { const r = []; for (let i = 0; i < q.length; i += 2) r.push(this.g.mux(s, q[i + 1], q[i])); q = r; } return q[0]; }
}
