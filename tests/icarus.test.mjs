// Bit-for-bit against Icarus Verilog: every signal, every cycle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, icarus, hasIcarus } from './icarus.mjs';
import { LANGUAGE, PRESETS, SEL2RTL } from './designs.mjs';
import { compileVerilogToNetlist, compileSimulator, runOnCpu, faultReport, laneOfFault } from '../viewer/sim.mjs';
import { readVcd, writeVcd, valueAt } from '../viewer/vcd.mjs';

const need = { skip: hasIcarus ? false : 'iverilog is not installed' }, same = (r, some = 1) => { assert.deepEqual(r.differences, []); assert.ok(r.compared >= some, `only ${r.compared} bits were compared`); };
test('CI has the oracle', () => assert.ok(hasIcarus || !process.env.CI, 'iverilog is missing, so nothing would be compared'));
test('the suite holds at least 25 designs', () => assert.ok(LANGUAGE.length + PRESETS.length + SEL2RTL.length >= 25));
for (const d of [...LANGUAGE, ...PRESETS, ...SEL2RTL]) for (const states of d.states || [2, 4]) test(`${d.name}, ${states}-state`, need, t => {
  const r = compare(d.source, { ...d, states }); same(r, 100); if (d.expect) assert.ok(d.expect(r), 'the design did not finish its work'); if (r.missing) t.diagnostic(`${r.missing} nets are not in Icarus's dump`);
});

// Icarus runs its events one by one, and IEEE 1364 leaves their order open. Every design that can differ for that reason says so.
test('a block whose result hangs on the order of events is warned about', need, () => {
  const T = 'always @* if (e) q = a;', sub = 'module sub(input [7:0] a, input e, output reg [7:0] q); always @* if (e) q = a; endmodule\n', go = (body, pre = '') => [2, 4].map(states => { const r = compare(`${pre}module t(input clk, input rst, input [7:0] a, input [2:0] s, output [7:0] z);\n// @stim rst random every 3\nreg [7:0] q; initial q = 3;${pre ? '' : ' assign z = q;'}\n${body}\nendmodule`, { states, lanes: [0, 5, 37], cycles: 80 }); return { differs: r.differences.length > 0, warned: r.net.warnings.filter(w => /may differ from Icarus/.test(w.message)) }; });
  for (const [body, pre] of [['wire e = ~rst; ' + T], ['wire e = s[0] & s[1]; ' + T], ['wire f = s[0] ^ s[1]; wire e = f & s[2]; ' + T], ['reg e; always @(posedge clk or posedge rst) if (rst) e <= 0; else e <= s[0]; ' + T], ['wire e = s[0] & s[1]; always @(e or a) if (e) q = a;'], ['sub u(a, s[0] & s[1], z);', sub]])
    for (const r of go(body, pre)) { assert.ok(r.differs, `${body} no longer differs`); assert.deepEqual(r.warned.map(w => w.line), [pre ? 1 : 4], body); }
  for (const body of ['always @* q = q ^ a;', 'always @* if (s[0]) q = q + a;']) { const r = go(body); assert.ok(r.some(q => q.differs), body); for (const q of r) assert.match(q.warned[0].message, /reads q before writing it/); }
  for (const [body, pre] of [['always @* if (s[0] & ~s[1]) q = a;'], ['wire e = rst; ' + T], ['wire [2:0] w; assign w = s; wire e = w[1]; ' + T], ['reg e; always @(posedge clk) e <= s[0]; ' + T], ["wire [7:0] d = a + 8'd1; always @* if (s[0]) q = d;"], ['always @* begin q = a; q[0] = q[1]; end'], ['sub u(a, s[0], z);', sub], ["always @* q = 8'h5;"], ['localparam K = 3; always @* q = K + 1;'], ['integer i; always @* begin q = 0; for (i = 0; i < 8; i = i + 1) q = q + a[i]; end']])
    for (const r of go(body, pre)) { assert.ok(!r.differs, `${body} differs`); assert.deepEqual(r.warned, [], body); }
});

test('static subroutine locals match Icarus Verilog', need, () => {
  same(compare('module t(input clk, output reg [7:0] y);\n  task bump; output [7:0] o; integer n; begin if (n === 32\'bx) n = 0; n = n + 1; o = n; end endtask\n  initial y = 0;\n  always @(posedge clk) begin bump(y); bump(y); end\nendmodule', { states: 4, lanes: [0], cycles: 6 }), 8);
  same(compare('module t(input clk, input [7:0] a, output reg [7:0] y);\n  function [7:0] bump; input [7:0] a; integer n; begin if (n === 32\'bx) n = 0; n = n + 1; bump = n + a; end endfunction\n  initial y = 0;\n  always @(posedge clk) y <= bump(a);\nendmodule', { states: 4, lanes: [0], cycles: 6, stimulus: { a: 'const 0' } }), 8);
});
test('a single wrong bit is found and named', need, () => {
  const { source } = LANGUAGE.find(d => d.name === 'state machine'), r = compare(source, { states: 4, lanes: [3], cycles: 20, simulate: (sim, batch, cycles) => { const q = runOnCpu(sim, batch, cycles); q.trace[Math.floor(q.trace.length / 2)] ^= 8; return q; } });
  assert.ok(r.differences.length > 0); assert.match(r.differences[0], /^module t, signal \S+, cycle \d+, lane 3: ologic [01xz]+, iverilog [01xz]+$/);
});

test('stuck-at faults behave as the same faults built into the circuit', need, () => {
  // Every named net passes through (raw & ~C) | S, so Icarus gets a fault by parameter and ologic by mask.
  const nets = ['p', 'q', 'sum0', 'sum1', 'co', 'st0', 'st1', 'out'], raw = { p: 'a ^ b', q: 'a & b', sum0: 'p ^ st0', sum1: 'q ^ st1 ^ (p & st0)', co: 'q | (p & st0)', st0: 'r0', st1: 'r1', out: 'st1 ^ co' };
  const source = `module t #(parameter [7:0] S = 0, C = 0)(input clk, rst, a, b, output out, output [1:0] st); reg r0, r1; ${nets.filter(n => n !== 'out').map(n => `wire ${n};`).join(' ')} ${nets.map((n, i) => `assign ${n} = ((${raw[n]}) & ~C[${i}]) | S[${i}];`).join(' ')} assign st = {st1, st0}; always @(posedge clk) if (rst) begin r0 <= 0; r1 <= 0; end else begin r0 <= sum0; r1 <= sum1; end endmodule`;
  const cycles = 24, sim = compileSimulator(compileVerilogToNetlist(source, 't', { states: 4 }), { states: 4, faults: true }), run = runOnCpu(sim, { seed: 5, traceGroups: 9 }, cycles), rows = faultReport(sim, run).rows, plain = compileSimulator(compileVerilogToNetlist(source, 't', { states: 4 }), { states: 4 }), look = params => icarus(source, plain, { lanes: [0], cycles, seed: 5, params })[0], good = look({}); let checked = 0;
  for (const [i, n] of nets.entries()) for (const v of [0, 1]) {
    const row = rows.find(r => r.name === n && r.stuck === v); if (!row) continue; const bad = look({ S: v ? 1 << i : 0, C: v ? 0 : 1 << i }); let hit = null; assert.equal(row.lane, laneOfFault(row.fault));
    for (let t = 0; t < cycles; t++) { for (const s of ['out', 'st']) { const x = bad.get(s, t), g = good.get(s, t); assert.equal(run.text(s, row.lane, t), x, `${n}/${v}, ${s}, cycle ${t}`); if (hit === null && [...x].some((c, j) => /[01]/.test(c) && /[01]/.test(g[j]) && c !== g[j])) hit = t; } }
    assert.equal(row.status === 'detected' ? row.cycle : null, hit, `${n} stuck at ${v}`); checked++;
  }
  assert.ok(checked >= 14, `only ${checked} faults had a site`);
});

// The file a person exports against the file Icarus writes for the same lane: the same variables with the same ranges, and the same bits at every cycle.
test("an exported .vcd holds what Icarus Verilog's own .vcd holds", need, () => {
  const odd = { name: 'odd ranges', source: 'module sub(input clk, input [0:6] a, output reg [9:3] \\b+c );\n always @(posedge clk) \\b+c <= a;\nendmodule\nmodule t(input clk, input [0:6] a, input en, output [9:3] y, output tri [3:0] bus);\n wire [-1:-4] low = a[1:4]; sub u(.clk(clk), .a(a), .\\b+c (y)); assign bus = en ? low : 4\'bz;\nendmodule' }, T = 40;
  for (const d of [odd, ...PRESETS.filter(p => ['fifo.v', 'tristate_bus.v', 'uart.v', 'alu.v'].includes(p.name))]) for (const lane of [0, 31, 37]) {
    const net = compileVerilogToNetlist(d.source, undefined, { states: 4 }), s = compileSimulator(net, { states: 4 }), run = runOnCpu(s, { lanes: 64, seed: 6, traceGroup: lane >> 5 }, T), shown = run.signals.filter(q => !q.dims.length), text = writeVcd({ top: net.top, signals: shown, cycles: T, text: (q, t) => run.text(q, lane, t) }), ours = readVcd(text), [theirs] = icarus(d.source, s, { lanes: [lane], cycles: T, seed: 6 }); let bits = 0;
    assert.match(text, /\$timescale 1ns \$end/); const names = new Map(ours.signals.map(q => [q.path.slice(net.top.length + 1), q])); assert.equal(names.size, shown.length); for (const p of theirs.paths) if (theirs.signal(p).kind !== 'parameter' && !run.signals.some(q => q.dims.length && p.startsWith(q.path))) assert.ok(names.has(p), `${d.name}: ${p} is not exported`);
    for (const [p, q] of names) {
      const o = theirs.signal(p); if (!o) continue; assert.deepEqual([q.w, q.scalar, q.scalar ? 0 : q.msb, q.scalar ? 0 : q.lsb], [o.w, o.scalar, o.scalar ? 0 : o.msb, o.scalar ? 0 : o.lsb], `${d.name}: ${p}`); if (shown.find(r => r.path === p).clock) { for (let t = 1; t < T; t++) assert.equal(`${valueAt(q, t * 10)}${valueAt(q, t * 10 + 5)}`, '10'); continue; }
      for (let t = 0; t < T; t++) { assert.equal(valueAt(q, t * 10), theirs.get(p, t), `${d.name}: ${p}, cycle ${t}`); bits += q.w; }
    } assert.ok(bits > 500, d.name);
  }
});
