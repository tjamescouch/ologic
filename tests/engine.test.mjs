// The parts that need no other simulator: refusals, levels, lanes, kernels, VCD files and the command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileVerilogToNetlist, compileSimulator, emitWGSLSimulator, runOnCpu, runOnGpu, runParallelSimulation, runFaults, faultReport, faultOfLane, laneOfFault } from '../viewer/sim.mjs';
import { readVcd, writeVcd, valueAt, words } from '../viewer/vcd.mjs';
import { LEAF } from '../viewer/gates.mjs';
import { PRESETS } from '../viewer/presets.mjs';
import { ROOT } from './chrome.mjs';
import { design } from './fuzz.mjs';

const source = f => readFileSync(`${ROOT}/viewer/presets/${f}`, 'utf8'), sim = (s, states = 2, o = {}) => compileSimulator(compileVerilogToNetlist(s, undefined, { states }), { states, ...o }), refuses = (s, name, line, words) => assert.throws(() => compileVerilogToNetlist(s), e => { assert.equal(e.name, name, e.message); assert.equal(e.line, line, e.message); for (const w of words) assert.ok(e.message.includes(w), `"${e.message}" should mention ${w}`); return true; });

test('combinational loops are refused with their signals', () => {
  refuses('module t(input a, output y);\n wire p, q;\n assign p = q & a;\n assign q = ~p;\n assign y = q;\nendmodule', 'CombinationalLoopError', 2, ['q -> p -> q']);
  assert.doesNotThrow(() => compileVerilogToNetlist('module t(input a, output [2:0] y); wire [2:0] c; assign c[0] = a; assign c[1] = ~c[0]; assign c[2] = c[1] ^ a; assign y = c; endmodule'), 'a ripple through one vector is not a loop');
});
test('static task and function locals keep their value from call to call', () => {
  const task = 'module t(input clk, output reg [7:0] y);\n  task bump; output [7:0] o; integer n; begin if (n === 32\'bx) n = 0; n = n + 1; o = n; end endtask\n  initial y = 0;\n  always @(posedge clk) begin bump(y); bump(y); end\nendmodule';
  const fn = 'module t(input clk, input [7:0] a, output reg [7:0] y);\n  function [7:0] bump; input [7:0] a; integer n; begin if (n === 32\'bx) n = 0; n = n + 1; bump = n + a; end endfunction\n  initial y = 0;\n  always @(posedge clk) y <= bump(a);\nendmodule';
  const auto = 'module t(input clk, input [7:0] a, output reg [7:0] y);\n  function automatic [7:0] bump; input [7:0] a; integer n; begin n = n + 1; bump = n + a; end endfunction\n  initial y = 0;\n  always @(posedge clk) y <= bump(a);\nendmodule';
  const run = (src, stim) => runOnCpu(sim(src, 4, stim), { lanes: 32, seed: 1, traceGroups: 1 }, 5);
  const t = run(task); assert.deepEqual([1, 2, 3, 4].map(k => t.text('y', 0, k)), ['00000010', '00000100', '00000110', '00001000']);
  const f = run(fn, { stimulus: { a: 'const 0' } }); assert.deepEqual([1, 2, 3, 4].map(k => f.text('y', 0, k)), ['00000001', '00000010', '00000011', '00000100']);
  const a = run(auto, { stimulus: { a: 'const 0' } }); assert.equal(a.text('y', 0, 4), 'xxxxxxxx');
});
test('a parameter override keeps every bit of a wide integer', () => {
  const n = compileVerilogToNetlist('module t #(parameter P = 1) (output [63:0] y); assign y = P; endmodule', undefined, { states: 2, params: { P: '4294967297' } });
  const r = runOnCpu(compileSimulator(n, { states: 2 }), { lanes: 32, seed: 1 }, 1); assert.equal(r.text('y', 0, 0), '0000000000000000000000000000000100000000000000000000000000000001');
});
test('mistakes and unsupported constructs name their line', () => {
  refuses('module t(input a, output y);\n assign y = a +;\nendmodule', 'VerilogSyntaxError', 2, [';']); refuses('module t(output y);\n\n assign y = nope;\nendmodule', 'VerilogSyntaxError', 3, ['nope']);
  refuses('module t(input clk, output reg q);\n always @(posedge clk)\n  q = #5 1;\nendmodule', 'UnsupportedConstructError', 3, ['#']); refuses('module t(input clk, input d, output reg q);\n reg c2;\n always @(posedge clk) c2 <= ~c2;\n always @(posedge c2) q <= d;\nendmodule', 'UnsupportedConstructError', 4, ['clock']);
  refuses('module t(input a);\n real r;\nendmodule', 'UnsupportedConstructError', 2, ['real']);
});
test('include files are found, nested, and named in errors', () => {
  const s = 'module t(output [3:0] y);\n`include "inc/a.vh"\n assign y = K;\nendmodule', go = files => compileVerilogToNetlist(s, undefined, { files }); assert.doesNotThrow(() => go({ 'inc/a.vh': 'localparam K = 3;' })); assert.doesNotThrow(() => go({ 'a.vh': '`include "b.vh"', 'b.vh': 'localparam K = 3;' }), 'a picked file has no folder');
  assert.throws(() => go({}), e => e.name === 'VerilogSyntaxError' && e.line === 2 && /inc\/a\.vh/.test(e.message)); assert.throws(() => go({ 'a.vh': '`nope' }), e => e.line === 2 && /in a\.vh: .*nope/.test(e.message)); assert.throws(() => go({ 'a.vh': '`include "a.vh"' }), /nest too deeply/); assert.throws(() => compileVerilogToNetlist('`include "toString"'), /toString/);
});
test('every node lies above everything it reads', () => {
  for (const f of ['alu.v', 'fifo.v', 'wallace_mac.v']) for (const states of [2, 4]) { const n = compileVerilogToNetlist(source(f), undefined, { states }), g = n.graph, at = new Map(); n.levels.forEach((ns, l) => ns.forEach(k => at.set(k, l))); const look = k => { while (k > 1 && !at.has(k) && g.op[k] !== LEAF) k = g.a[k]; return at.has(k) ? at.get(k) : -1; }; let seen = 0; n.levels.forEach((ns, l) => ns.forEach(k => { for (const q of [g.a[k], g.b[k], g.c[k]].slice(0, g.op[k] === 5 ? 3 : 2)) if (q !== undefined && q > 1) { assert.ok(look(q) < l || at.get(q) === undefined && look(q) < l); seen++; } })); assert.ok(seen > 100); assert.equal(n.levels.length, n.depth); }
});
test('a lane gives the same bits whatever its neighbours do', () => {
  for (const seed of [3, 8, 21]) for (const states of [2, 4]) {
    const s = sim(design(seed, { unknown: states === 4 }), states), all = runOnCpu(s, { lanes: 2080, seed, traceGroups: 65 }, 12);
    for (const lane of [0, 31, 32, 1000, 2079]) { const alone = runOnCpu(s, { lanes: 65536, seed, onlyGroup: lane >> 5 }, 12); for (const q of all.signals) for (let t = 0; t < 12; t++) assert.equal(alone.text(q, lane, t), all.text(q, lane, t), `${q.path}, lane ${lane}`); }
  }
  // The same stimulus in one lane, different stimulus in the other 31.
  const s = sim('module t(input clk, input [7:0] a, output reg [7:0] y);\n// @stim a data\ninitial y = 0; always @(posedge clk) y <= y * 8\'d5 + a; endmodule', 2), bits = s.program.plan.bits.length, T = 20, data = fill => Uint32Array.from({ length: T * 2 * bits }, (_, i) => ((fill(i) & ~(1 << 13)) | (Math.imul(i, 0x9E3779B1) & 1 << 13))), a = runOnCpu(s, { lanes: 32, data: data(i => Math.imul(i, 77777)) }, T), b = runOnCpu(s, { lanes: 32, data: data(i => ~Math.imul(i, 1234567)) }, T); let others = 0;
  for (let t = 0; t < T; t++) { assert.equal(a.text('y', 13, t), b.text('y', 13, t)); if (a.text('y', 12, t) !== b.text('y', 12, t)) others++; } assert.ok(others > 5);
});
test('statistics and assertions count what the lanes hold', () => {
  const r = runOnCpu(sim(source('fifo.v')), { lanes: 100, seed: 4, traceGroups: 4 }, 30); for (const t of [0, 9, 29]) { const { ones } = r.statistic('count', t), want = [0, 0, 0, 0]; for (let l = 0; l < 100; l++) r.bits('count', l, t).forEach((b, i) => { want[i] += b; }); assert.deepEqual(ones, want); } for (const c of r.channels) assert.deepEqual(c.lanes(), []);
  const bad = runOnCpu(sim('module t(input clk, input [2:0] a, output assert_small); assign assert_small = a != 7; endmodule'), { lanes: 64, seed: 9, traceGroups: 2 }, 20), first = bad.firstEvents(); for (let l = 0; l < 64; l++) { let when; for (let t = 0; t < 20 && when === undefined; t++) if (bad.text('assert_small', l, t) === '0') when = t; assert.equal(first.get(l), when); assert.equal(bad.channels[0].lanes().includes(l), when !== undefined); }
});
test('an assertion that is x is unknown, neither passed nor failed', () => {
  const src = 'module t(input clk, input [2:0] a, input [1:0] b, output reg assert_a, output assert_b, output assert_c);\n initial assert_a = 1; assign assert_b = a != 7, assert_c = 1;\n always @(posedge clk) assert_a <= a == 6 ? 1\'bx : b != 3 || a > 1;\nendmodule', T = 40, r = runOnCpu(sim(src, 4), { lanes: 96, seed: 2, traceGroups: 3 }, T), [a, b, c] = r.channels; let odd = 0, both = 0;
  for (let l = 0; l < 96; l++) for (const [q, name] of [[a, 'assert_a'], [b, 'assert_b']]) {
    let bad = null, x = null; for (let t = 0; t < T; t++) { const v = r.text(name, l, t); if (v === '0') bad ??= t; else if (v !== '1') x ??= t; }
    assert.equal(q.lanes().includes(l), bad !== null); assert.equal(q.first().get(l) ?? null, bad); assert.equal(q.unknown().includes(l), bad === null && x !== null); assert.equal(q.firstUnknown().get(l) ?? null, x); if (x !== null) odd++; if (x !== null && bad !== null) both++;
  }
  assert.ok(odd > 5 && both > 0 && odd > both); assert.deepEqual([c.lanes(), c.unknown()], [[], []]);
});
test('statistics cover every output, however wide', () => {
  const s = sim('module t(input clk, input [299:0] a, b, input [7:0] c, output [299:0] p, q, output [7:0] r); assign p = a, q = ~b, r = c; endmodule'), run = runOnCpu(s, { lanes: 40, seed: 3, traceGroups: 2 }, 3); assert.deepEqual(run.watch.map(w => w.path), ['p', 'q', 'r']);
  for (const w of run.watch) { const want = new Array(w.w).fill(0); for (let l = 0; l < 40; l++) run.bits(w.path, l, 2).forEach((v, i) => { want[i] += v; }); assert.deepEqual(run.statistic(w.path, 2).ones, want); }
});
test('a run too large to hold is refused with the buffer it needs', () => { const s = sim('module t(input clk, input [7:0] a, output [59999:0] y); assign y = {7500{a}}; endmodule'); assert.throws(() => runOnCpu(s, { lanes: 32, trace: false }, 20000), e => e instanceof RangeError && /stats buffer needs 9155 MB/.test(e.message)); });
test('2-state names each signal that 4-state can make x or z', () => {
  const head = 'module t(input clk, input [3:0] a, b, input [7:0] v, output [3:0] y, output reg [3:0] q);\n', names = body => compileVerilogToNetlist(`${head}${body}\nendmodule`, undefined, { states: 2 }).unknown;
  assert.deepEqual(names(' assign y = v[a[2:0]]; always @(posedge clk) q <= a / (b | 1);'), []); assert.deepEqual(names(' assign y = v[a]; always @(posedge clk) q <= a;'), ['y']); assert.deepEqual(names(' assign y = a; always @(posedge clk) q <= a / b;'), ['q']);
  assert.deepEqual(names(' wire [3:0] n; assign y = a & n; always @(posedge clk) q <= y;'), ['y', 'q', 'n']); assert.deepEqual(names(" assign y = a[0] ? b : 4'bz; always @(posedge clk) q <= a;"), ['y']); assert.deepEqual(names(' assign y = a; assign y = b; always @(posedge clk) q <= a;'), ['y']);
  const w = compileVerilogToNetlist(`${head} assign y = v[a]; always @(posedge clk) q <= a;\nendmodule`, undefined, { states: 2 }).warnings; assert.deepEqual(w.map(q => q.line), [1]); assert.match(w[0].message, /^y can be x or z in 4-state/);
  // Against runs: in 4-state with every register started at 0, whatever becomes x or z was named.
  let seen = 0, named = 0; for (let seed = 0; seed < 60; seed++) {
    const net = compileVerilogToNetlist(design(seed), undefined, { states: 2 }), set = new Set(net.unknown), p = net.program({ states: 4 }); for (const s of p.states) if (!s.given) s.init = 0; const r = runOnCpu(compileSimulator(net, { states: 4 }), { lanes: 64, seed, traceGroups: 2 }, 24); named += set.size;
    for (const s of r.signals) if (!s.clock) { let x = false; for (let l = 0; l < 64 && !x; l += 3) for (let t = 0; t < 24 && !x; t++) x = /[xz]/.test(r.text(s, l, t)); if (x) { seen++; assert.ok(set.has(s.path), `seed ${seed}: ${s.path} is x and was not named`); } }
  } assert.ok(seen > 300 && named < seen * 1.4, `${named} named, ${seen} seen`);
});
test('2-state names a vector whose length is not a power of two, even with no register', () => {
  const at = w => compileVerilogToNetlist(`module t(input [${w - 1}:0] v, input [2:0] a, output y); assign y = v[a]; endmodule`, undefined, { states: 2 }).unknown; assert.deepEqual(at(5), ['y']); assert.deepEqual(at(8), []);
});
test('2-state warns of registers and memories that nothing initialises', () => {
  const net = body => compileVerilogToNetlist(`module t(input clk, rst, en, input [3:0] a, output reg [3:0] q);\n${body}\nendmodule`, undefined, { states: 2 }), said = body => net(body).warnings.filter(w => /no initial value/.test(w.message)).map(w => `${w.line} ${w.message.replace(/ (has|have) no initial value/, '').replace(/ in 4-state.*| and nothing.*known one/g, '')}`), reg = 'always @(posedge clk)';
  for (const b of [`${reg} q <= a;`, `${reg} if (rst) q <= 0; else q <= q + a;`, 'always @(posedge clk or posedge rst) if (rst) q <= 1; else if (en) q <= a;', `initial q = 0; ${reg} q <= q ^ a;`, `reg p = 0; ${reg} begin p <= 1; if (!p) q <= 0; else q <= q + a; end`, `reg [3:0] r, s; ${reg} begin r <= rst ? 0 : r + 1; s <= r; q <= s; end`]) assert.deepEqual(said(b), [], b);
  assert.deepEqual(said(`${reg} q <= q ^ a;`), ['1 q: x for good']); assert.deepEqual(said(`${reg} if (en) q <= a;`), ['1 q and no reset found: x']);
  assert.deepEqual(said(`reg [3:0] m [0:15]; ${reg} begin q <= a; m[a] <= a; end`), ['2 m and no reset found: x']); assert.deepEqual(said(`reg [3:0] m [0:1]; integer i; ${reg} begin q <= a; for (i = 0; i < 2; i = i + 1) if (rst) m[i] <= 0; else if (a == i) m[i] <= a; end`), []);
  for (const b of [`reg rs; ${reg} begin rs <= rst; if (rs) q <= 0; else if (en) q <= q + a; end`, `${reg} if (rst && en) q <= 0; else if (a[0]) q <= q + a;`, `${reg} if (rst) q <= a; else if (en) q <= q + a;`]) assert.deepEqual(said(b), ['1 q and no reset found: x'], b);
  assert.deepEqual(said(`${reg} begin q[0] <= q[0] ^ a[0]; q[3:1] <= en ? a[3:1] : q[3:1]; end`), ['1 q: x for good'], 'a register is named once, by its worst bit');
  assert.deepEqual(said(`reg r; ${reg} begin r <= a[0]; if (r === 1'bx) q <= 0; else q <= q + a; end`), [], 'the first cycle, when r is x, sets q');
  const loop = `integer i; ${reg} if (rst) q <= 0; else if (en) for (i = 0; i < 4; i = i + 1) q[i] <= a[i] ^ q[i];`; assert.deepEqual(said(loop), []); assert.deepEqual(said(`${loop} wire [3:0] last = i;`), ['2 i and no reset found: x']);
  const many = net(`${Array.from({ length: 500 }, (_, i) => `reg z${i}; ${reg} z${i} <= z${i} ^ en;`).join('\n')} ${reg} q <= a;`), w = many.warnings; assert.equal(w.length, 1); assert.match(w[0].message, /^z0, z1, z2, z3 and 496 more have no initial value and nothing ever gives them a known one: x for good/); assert.equal(many.uninitialised.length, 500);
  assert.deepEqual(compileVerilogToNetlist('module t(input clk, a, output reg q); always @(posedge clk) q <= q ^ a; endmodule').warnings, [], '4-state shows the x itself');
  // Against 4-state runs: a register called x for good is x in every lane at every cycle, and one still x at the end is named or reads one that is.
  let good = 0, waits = 0, quiet = 0; for (let seed = 1; seed <= 60; seed++) {
    let h = seed * 7919; const pick = n => { h = Math.imul(h ^ h >>> 13, 0x5bd1e995) + 12345 | 0; return (h >>> 8) % n; }, N = 8, reads = [], text = [];
    for (let i = 0; i < N; i++) { const k = pick(N), v = [`a`, `r${k} + a`, `r${i} ^ r${k}`, `r${k} & a`, `en ? r${k} : r${i}`][pick(5)], form = pick(4); reads.push([...v.matchAll(/r(\d)/g)].map(m => +m[1])); text.push(`  always @(posedge clk) ${form === 0 ? `if (rst) r${i} <= ${pick(16)}; else ` : form === 1 ? 'if (en) ' : ''}r${i} <= ${v};`); if (form === 1) reads[i].push(i); }
    const src = `module t(input clk, rst, en, input [3:0] a, output [3:0] y);\n  // @stim rst pulse 2\n  // @stim en const 0\n  reg [3:0] ${Array.from({ length: N }, (_, i) => `r${i}`).join(', ')};\n${text.join('\n')}\n  assign y = r0;\nendmodule`, two = compileVerilogToNetlist(src, undefined, { states: 2 }), named = new Set(two.uninitialised), four = runOnCpu(sim(src, 4), { lanes: 32, seed }, 40);
    const stuck = new Set(two.program({ states: 4 }) && two.warnings.filter(q => /for good/.test(q.message)).flatMap(q => (/ more have/.test(q.message) ? [] : q.message.split(/ ha(?:s|ve) no/)[0].split(', '))));
    for (let more = true, reach = new Set(named); ; ) { more = false; for (let i = 0; i < N; i++) if (!reach.has(`r${i}`) && reads[i].some(k => reach.has(`r${k}`))) { reach.add(`r${i}`); more = true; } if (more) continue; for (let i = 0; i < N; i++) { const p = `r${i}`, x = t => four.text(p, 5, t).includes('x'); if (stuck.has(p)) { good++; for (let t = 0; t < 40; t++) assert.ok(x(t), `seed ${seed}: ${p} is not x at ${t}\n${src}`); } else if (named.has(p)) waits++; else if (!reach.has(p)) { quiet++; assert.ok(!x(39), `seed ${seed}: ${p} is still x and was not named\n${src}`); } } break; }
  } assert.ok(good > 30 && waits > 30 && quiet > 30, `${good} ${waits} ${quiet}`);
});
test('an assertion that is z is unknown too, and a wide one is named as not checked', () => {
  const src = 'module t(input clk, input a, input [1:0] b, output assert_z, output [1:0] assert_w);\n assign assert_z = a ? 1\'b1 : 1\'bz, assert_w = b;\nendmodule', s = sim(src, 4), r = runOnCpu(s, { lanes: 64, seed: 2, traceGroups: 2 }, 20); assert.equal(r.channels.length, 1); const [z] = r.channels, first = new Map(); for (let l = 0; l < 64; l++) for (let t = 0; t < 20 && !first.has(l); t++) if (r.text('assert_z', l, t) === 'z') first.set(l, t);
  assert.ok(first.size > 32); assert.deepEqual(z.lanes(), []); assert.deepEqual(z.unknown(), [...first.keys()]); assert.deepEqual([...z.firstUnknown()], [...first]);
  for (const states of [2, 4]) { const w = compileVerilogToNetlist(src, undefined, { states }).quickWarnings; assert.deepEqual(w.map(q => q.message), ['assert_w is not checked: an assertion must be 1 bit wide, and this is 2 bits']); assert.equal(w[0].line, 1); }
});
test('a fault campaign whose masks the GPU cannot bind is sent to the CPU', async () => {
  const s = sim('module t(input clk, input a, output y); wire [16999:0] w = {17000{a}}; assign y = ^w; endmodule', 2, { faults: true }), device = { limits: { maxStorageBufferBindingSize: 2 ** 27 }, lost: new Promise(() => {}) }; s.pipelines.set(device, Promise.resolve({}));
  await assert.rejects(runFaults(s, {}, 4, (...a) => runOnGpu(...a, device)), e => e instanceof RangeError && /^the masks buffer needs \d+ MB, more than this GPU binds; use the CPU backend/.test(e.message) && !/fewer/.test(e.message));
});
test('the ground state the annealer looks for is the true one', () => {
  const s = source('ising.v'), J = n => BigInt(`0x${new RegExp(`\\b${n} = 36'h([0-9a-f]+)`).exec(s)[1]}`), jr = J('JR'), jd = J('JD'), N = 6, S = 64, one = (v, i) => Number(v >> BigInt(i) & 1n), row = Array.from({ length: N }, (_, r) => Array.from({ length: S }, (_, p) => { let n = 0; for (let q = 0; q < N; q++) n += 1 ^ (p >> q & 1) ^ (p >> (q + 1) % N & 1) ^ one(jr, r * N + q); return n; })), pop = v => v.toString(2).replace(/0/g, '').length; let M = null;
  for (let r = 0; r < N; r++) { const d = Number(jd >> BigInt(r * N) & 63n), T = row[r].map((n, p) => Array.from({ length: S }, (_, q) => n + N - pop(p ^ q ^ d))); M = M ? M.map(a => T[0].map((_, q) => { let b = 0; for (let k = 0; k < S; k++) b = Math.max(b, a[k] + T[k][q]); return b; })) : T; }
  assert.equal(Math.max(...M.map((a, i) => a[i])), Number(/GROUND = (\d+)/.exec(s)[1])); const r = runOnCpu(sim(s), { lanes: 4096, seed: 1 }, 120), at = t => r.statistic('at_ground', t).ones[0]; assert.equal(at(2), 0); assert.ok(at(119) > 2000 && at(119) > at(60), `${at(119)} of 4096 reached it`); assert.equal(r.channels[0].lanes().length, 0);
});
test('a fault campaign finds all but the fault that hides the verdict', () => {
  const s = sim(source('lfsr_crc.v'), 2, { faults: true }), f = faultReport(s, runOnCpu(s, {}, 72)); assert.deepEqual(f.rows.filter(r => r.status !== 'detected').map(r => `${r.name}/${r.stuck}`), ['fail/0']); assert.equal(f.omitted, 0); for (const l of [1, 31, 33, 65535]) assert.equal(laneOfFault(faultOfLane(l)), l); assert.equal(faultOfLane(64), -1);
});
test('kernels hold no branch in their logic, and layouts match', () => {
  const k = emitWGSLSimulator(compileVerilogToNetlist(source('alu.v')), { states: 4 }), levels = k.code.slice(k.code.indexOf('// level 0'), k.code.indexOf('// sample')); assert.doesNotMatch(levels, /\b(if|switch|for|while)\b/); assert.equal((k.code.match(/\/\/ level \d+/g) || []).length, k.manifest.depth); assert.equal(k.manifest.lanesPerWord, 32); assert.equal(k.manifest.states, 4);
});
// A shared CI runner is several times slower than a desktop, so the figure itself is only held to outside CI.
test('a design near the size limit compiles, and one past it is refused by line', () => {
  const n = 262139, src = `module t(input clk, input d, output q);\nreg [${n}:0] s;\nalways @(posedge clk) s <= {s[${n - 1}:0], d};\nassign q = s[${n}];\nendmodule`, net = compileVerilogToNetlist(src); assert.equal(net.program({ states: 2 }).states.length, n + 1); refuses(src.replace(`[${n}:0]`, `[${n + 1000}:0]`), 'VerilogSyntaxError', 2, ['262144 signal bits']);
});
test('a memory of any size is in the trace', () => {
  const s = sim('module t(input clk, input [9:0] a, input [15:0] d, output [15:0] q); reg [15:0] m[0:1023]; assign q = m[a]; always @(posedge clk) m[a] <= d; endmodule'), T = 60, r = runOnCpu(s, { lanes: 32, seed: 5 }, T), held = new Map(); assert.equal(r.signals.find(q => q.path === 'm').v.length, 16384);
  for (let t = 0; t < T; t++) { const all = r.text('m', 7, t); for (const [k, v] of held) assert.equal(all.slice(16384 - 16 * (k + 1), 16384 - 16 * k), v); held.set(parseInt(r.text('a', 7, t), 2), r.text('d', 7, t)); }
});
test('memories and integers get faults, each the same as in the design written out', () => {
  const head = 'module t(input clk, input [1:0] a, b, input [2:0] d, output reg [2:0] q, output [2:0] c);\n', mem = `${head} reg [2:0] m[0:3]; integer n; assign c = n[2:0]; always @(posedge clk) begin m[a] <= d; q <= m[b]; n <= n + d; end\nendmodule`, regs = `${head} reg [2:0] m0, m1, m2, m3; reg signed [31:0] n; assign c = n[2:0]; always @(posedge clk) begin case (a) 0: m0 <= d; 1: m1 <= d; 2: m2 <= d; 3: m3 <= d; endcase q <= b == 0 ? m0 : b == 1 ? m1 : b == 2 ? m2 : m3; n <= n + d; end\nendmodule`;
  for (const states of [2, 4]) { const of = src => { const s = sim(src, states, { faults: true }); return new Map(faultReport(s, runOnCpu(s, { seed: 3 }, 30)).rows.map(r => [`${r.name}/${r.stuck}`, `${r.status} ${r.cycle}`])); }, A = of(mem), B = of(regs); assert.equal(A.size, B.size); let n = 0; for (const [k, v] of A) { assert.equal(v, B.get(k.replace(/^m\[(\d)\]/, 'm$1')), k); if (/^m\[/.test(k)) n++; } assert.equal(n, 24); assert.ok(A.has('n[31]/1')); }
});
test('a campaign in several runs gives what one run gives', async () => {
  const s = sim(source('alu.v'), 4, { faults: true }), T = 20, batch = { seed: 2, traceGroup: 9 }, one = await runFaults(s, batch, T), many = await runFaults(s, { ...batch, groupsPerRun: 4 }, T); assert.equal(one.report.runs, 1); assert.ok(many.report.runs > 3); assert.deepEqual({ ...many.report, runs: 1 }, one.report); assert.equal(one.report.total, s.program.sites.length * 2);
  assert.deepEqual(many.run.stats, one.run.stats); assert.deepEqual(many.run.trace, one.run.trace); assert.deepEqual([many.run.lanes, many.run.tracedLanes], [one.run.lanes, one.run.tracedLanes]); assert.equal(await runFaults(s, batch, T, runOnCpu, () => false), null);
  // Past the 63,488 faults one run holds, each fault still has a lane of its own that holds the right bit.
  const wide = sim('module t(input clk, input [7:0] d, output [7:0] q); reg [32007:0] s; assign q = s[32007:32000] ^ s[7:0]; always @(posedge clk) s <= {s[31999:0], d}; endmodule', 2, { faults: true }), n = wide.program.sites.length * 2; assert.ok(n > 63488);
  for (const f of [40, 63487, 63488, n - 1]) { const lane = laneOfFault(f), r = runOnCpu(wide, { seed: 2, onlyGroup: lane >> 5 }, 3), row = faultReport(wide, r).rows.find(q => q.fault === f); assert.equal(row.lane, lane); assert.equal(r.text(row.signal, lane, 2).at(-1 - row.bit), String(row.stuck)); }
});
test('a preset recompiles to WGSL in under 50 ms', t => {
  for (const p of PRESETS) { let s = source(p.file); if (p.edit) s = p.edit(s); let best = Infinity; for (let i = 0; i < 6; i++) { const at = performance.now(); emitWGSLSimulator(compileVerilogToNetlist(`${s}\n// ${i}`, undefined, { states: p.states }), { states: p.states, faults: p.mode === 'fault' }); best = Math.min(best, performance.now() - at); } t.diagnostic(`${p.name}: ${best.toFixed(1)} ms`); assert.ok(best < (process.env.CI ? 200 : 50), `${p.name} took ${best.toFixed(1)} ms`); }
});
test('without a GPU a run falls back and says so', async () => { const s = sim(source('fifo.v')), r = await runParallelSimulation(s, { lanes: 64 }, 20); assert.equal(r.backend, 'CPU'); assert.match(r.fallback, /WebGPU/); await assert.rejects(runParallelSimulation(s, { lanes: 64, backend: 'webgpu' }, 20)); await assert.rejects(runParallelSimulation(s, { lanes: 65537 }, 20), RangeError); });
test('a VCD file reads back as it was written', () => {
  const r = runOnCpu(sim(source('tristate_bus.v'), 4), { lanes: 40, seed: 2, traceGroup: 1 }, 30), text = writeVcd({ top: 'tristate_bus', signals: r.signals, cycles: 30, text: (s, t) => r.text(s, 35, t) }), v = readVcd(text); assert.equal(v.signals.length, r.signals.length); for (const s of r.signals) if (!s.clock) { const q = v.signals.find(n => n.path === `tristate_bus.${s.path}`); for (let t = 0; t < 30; t++) assert.equal(valueAt(q, t * 10 + 1), r.text(s, 35, t), s.path); }
  assert.throws(() => readVcd('hello'), /VCD line 1/); assert.throws(() => readVcd('$scope module t $end $var wire 1 ! a $end'), /ends before/);
});
test('the command line', () => {
  const go = (...a) => spawnSync(process.execPath, [`${ROOT}/src/ologic.mjs`, ...a], { encoding: 'utf8' }), f = `${ROOT}/viewer/presets/fifo.v`; assert.match(go('run', f, '--lanes', '64').stdout, /ok {3}assert_order/); assert.match(go('wgsl', f).stdout, /@compute @workgroup_size\(64\)/); const bad = go('run', 'none.v'); assert.equal(bad.status, 1); assert.match(bad.stderr, /none\.v/); for (const n of ['3', '5', '2.5']) { const r = go('run', f, '--states', n); assert.equal(r.status, 1); assert.match(r.stderr, /--states must be 2 or 4/); }
  const dir = mkdtempSync(join(tmpdir(), 'ologic-')), early = join(dir, 'early.v'); writeFileSync(early, readFileSync(`${ROOT}/viewer/presets/uart.v`, 'utf8').replace('assert_echo = rst || ', 'assert_echo = ')); const odd = go('run', early, '--cycles', '9'); rmSync(dir, { recursive: true }); assert.equal(odd.status, 3); assert.match(odd.stdout, /\?{4} assert_echo: x or z, so unknown, in 32 lanes, first lane 0 at cycle 0/); assert.doesNotMatch(odd.stdout, /^ok/m); const a = go('run', `${ROOT}/examples/sel2rtl/annealer.v`, '--param', 'N=6', '--cycles', '10'); assert.equal(a.status, 0, a.stderr);
});
test('the command line writes memories, and any lane of a fault campaign', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ologic-')), f = join(dir, 'm.v'), big = join(dir, 'big.v'), out = join(dir, 'o.vcd'), go = (...a) => spawnSync(process.execPath, [`${ROOT}/src/ologic.mjs`, ...a], { encoding: 'utf8', maxBuffer: 2 ** 26 }); try {
    const src = 'module t(input clk, input [2:0] a, output reg [2:0] q);\n reg [1:0] m [3:7];\n always @(posedge clk) begin q <= a; m[a] <= a; end\nendmodule'; writeFileSync(f, src); assert.equal(go('run', f, '--vcd', out, '--lane', '9').status, 0);
    const v = readVcd(readFileSync(out, 'utf8')), r = runOnCpu(sim(src, 4), { lanes: 32, seed: 1 }, 64); assert.deepEqual(v.signals.map(q => q.path).filter(p => /^t\.m/.test(p)), [3, 4, 5, 6, 7].map(i => `t.m[${i}]`)); for (const w of words(r.signals)) if (!w.clock) { const q = v.signals.find(n => n.path === `t.${w.path}`); for (let t = 0; t < 64; t++) assert.equal(valueAt(q, t * 10), r.text(w, 9, t), w.path); }
    const two = spawnSync('/bin/sh', ['-c', '"$0" "$@" 2>&1', process.execPath, `${ROOT}/src/ologic.mjs`, 'run', f, '--states', '2'], { encoding: 'utf8' }).stdout.trim().split('\n'); assert.match(two[0], /^t: \d+ gates/); assert.match(two.at(-1), /m\.v:2: m has no initial value/);
    const n = sim(src, 4, { faults: true }).program.sites.length * 2, last = laneOfFault(n - 1), over = go('faults', f, '--vcd', out, '--lane', String(last + 1)); assert.equal(over.status, 1); assert.equal(over.stderr.trim().split('\n').at(-1), `--lane must be a whole number from 0 to ${last}, the lane of this design's last fault`); assert.equal(go('faults', f, '--vcd', out, '--lane', String(last)).status, 0);
    assert.match(go('run', f, '--lane', '65536').stderr, /from 0 to 65535/);
    writeFileSync(big, 'module t(input clk, input a, output y); wire [32999:0] w = {33000{a}}; assign y = w[32990]; endmodule'); const lane = laneOfFault(2 * (2 + 32990) + 1), deep = go('faults', big, '--states', '2', '--cycles', '1', '--vcd', out, '--lane', String(lane)); assert.ok(lane > 65535); assert.equal(deep.status, 0, deep.stderr); assert.match(deep.stdout, /in 2 runs/); const w = readVcd(readFileSync(out, 'utf8')), at = p => valueAt(w.signals.find(q => q.path === p), 0); assert.deepEqual([at('t.a'), at('t.y')], ['0', '1'], 'the output is stuck at 1 in that lane');
  } finally { rmSync(dir, { recursive: true }); }
});
