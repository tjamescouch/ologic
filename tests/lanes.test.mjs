// Every lane from 0 to 65,535 against the same lane in other company: its word alone, other neighbours, other faults beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileVerilogToNetlist, compileSimulator, runOnCpu, faultReport } from '../viewer/sim.mjs';
import { ROOT } from './chrome.mjs';
import { design } from './fuzz.mjs';

const LANES = 65536, GROUPS = LANES / 32, sim = (source, states, o = {}) => compileSimulator(compileVerilogToNetlist(source, undefined, { states }), { states, ...o });

test('all 65,536 lanes give the same bits in a full run and with their word alone', () => {
  for (const [seed, states] of [[3, 2], [4, 4]]) {
    const s = sim(design(seed, { unknown: states === 4 }), states), T = 4, all = runOnCpu(s, { lanes: LANES, seed, traceGroups: GROUPS }, T), probes = all.trace.length / T / GROUPS; let differ = 0, words = 0;
    for (let g = 0; g < GROUPS; g++) { const alone = runOnCpu(s, { lanes: LANES, seed, onlyGroup: g }, T).trace; assert.equal(alone.length, T * probes); for (let i = 0; i < alone.length; i++) { words++; if (alone[i] !== all.trace[i * GROUPS + g]) differ++; } }
    assert.equal(differ, 0); assert.ok(words >= GROUPS * T); { const kinds = new Set(all.trace).size; assert.ok(kinds > 500, `the lanes should not all be alike: ${kinds} different words`); }
  }
});

test('all 65,536 lanes keep their bits when every neighbour gets other stimulus', () => {
  const s = sim('module t(input clk, input [7:0] a, output reg [7:0] y, output [7:0] z);\n// @stim a data\ninitial y = 0; assign z = y / (a | 8\'d1); always @(posedge clk) y <= y * 8\'d5 + a; endmodule', 2), bits = s.program.plan.bits.length, T = 5, size = T * 2 * bits * GROUPS, hash = (i, k) => { let x = Math.imul(i + 1, 0x9e3779b1) ^ k; x = Math.imul(x ^ x >>> 15, 0x85ebca6b); return x ^ x >>> 13; };
  const base = Uint32Array.from({ length: size }, (_, i) => hash(i, 1)), run = data => runOnCpu(s, { lanes: LANES, data, traceGroups: GROUPS }, T).trace, want = run(base); let differ = 0, others = 0;
  for (let k = 0; k < 32; k++) { const got = run(base.map((w, i) => (w & 1 << k) | (hash(i, 77 + k) & ~(1 << k)))); for (let i = 0; i < got.length; i++) { const d = got[i] ^ want[i]; if (d & 1 << k) differ++; if (d & ~(1 << k)) others++; } }
  assert.equal(differ, 0); assert.ok(others > want.length, 'the neighbours should have changed');
});

test('a fault gives the same verdict in any lane and beside any other faults', () => {
  const s = sim(readFileSync(`${ROOT}/viewer/presets/alu.v`, 'utf8'), 4, { faults: true }), n = s.program.sites.length * 2, SPAN = GROUPS * 31, T = 12, of = list => faultReport(s, runOnCpu(s, { seed: 4, faults: list }, T), list).rows, want = new Map(of(Array.from({ length: n }, (_, i) => i)).map(r => [r.fault, `${r.status} ${r.cycle}`]));
  assert.ok(new Set(want.values()).size > 5); const list = Array.from({ length: SPAN }, (_, i) => (i * 7919 + (i / n | 0)) % n), rows = of(list); assert.equal(rows.length, SPAN); assert.equal(rows.at(-1).lane, LANES - 1); let wrong = 0; for (const r of rows) if (want.get(r.fault) !== `${r.status} ${r.cycle}`) wrong++; assert.equal(wrong, 0);
});
