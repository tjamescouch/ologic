// A second opinion from owaveform's own 4-state kernel, for a machine that has a built checkout of it:
//   OLOGIC_OWAVEFORM=../owaveform node --conditions=owaveform-dist --test tests/owaveform.test.mjs
// owaveform's change lists fold z into x, so the two compare as equal here; the Icarus tests tell them apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stimulusText } from './icarus.mjs';
import { LANGUAGE, PRESETS, SEL2RTL } from './designs.mjs';
import { compileVerilogToNetlist, compileSimulator, runOnCpu } from '../viewer/sim.mjs';
import { writeVcd } from '../viewer/vcd.mjs';

// tristate_bus asks whether its bus is z; owaveform holds z and x as one value, so its answer is also yes for x. Icarus agrees with ologic.
const FOLDED = ['contention', 'floating'];
const home = process.env.OLOGIC_OWAVEFORM, load = p => import(pathToFileURL(resolve(home, `packages/${p}/dist/index.js`)));
const { parse } = home ? await load('grammar') : {}, { elaborate, simulate } = home ? await load('kernel') : {}, { parseVcd } = home ? await load('vcd') : {};
/** An owaveform change list read at time t, most significant bit first. */
function at(list, t, w) { let e = [0, 0, 2 ** 32 - 1, null, null]; for (const c of list) { if (c[0] > t) break; e = c; } const v = BigInt(e[3] ?? e[1] >>> 0), x = BigInt(e[4] ?? (e[2] ?? 0) >>> 0); let s = ''; for (let i = BigInt(w) - 1n; i >= 0n; i--) s += x >> i & 1n ? 'x' : v >> i & 1n; return s; }

for (const d of [...LANGUAGE, ...PRESETS, ...SEL2RTL]) if (!d.files) test(`${d.name} against owaveform`, { skip: home ? false : 'OLOGIC_OWAVEFORM does not name a checkout' }, t => {
  const sim = compileSimulator(compileVerilogToNetlist(d.source, undefined, { states: 4 }), { states: 4 }), cycles = Math.min(d.cycles, 60), lane = d.lanes[1], run = runOnCpu(sim, { lanes: lane + 1, seed: 1, traceGroup: lane >> 5 }, cycles), inputs = sim.program.inputs, tb = ['module ologic_tb; reg clk;'], conns = [];
  for (const i of inputs) if (i.clock) conns.push(`.${i.name}(clk)`); else { tb.push(`reg [${i.w - 1}:0] v_${i.name}; wire [${i.w - 1}:0] w_${i.name} = v_${i.name};`); conns.push(`.${i.name}(w_${i.name})`); }
  tb.push(`${sim.program.top} d(${conns.join(', ')});`, 'initial begin'); for (let c = 0; c < cycles; c++) tb.push(inputs.filter(i => !i.clock).map(i => `v_${i.name} = ${i.w}'b${stimulusText(sim, i, lane, c, 1)};`).join(' '), '#5 clk = 1; #3 clk = 0; #2;'); tb.push('$finish; end endmodule');
  let o; try { o = simulate(elaborate(parse(`${d.source}\n${tb.join('\n')}`), 'ologic_tb'), { maxTime: 1e6 }); } catch (e) { t.skip(`owaveform refuses it: ${e.message.slice(0, 140)}`); return; }
  let bits = 0; const wrong = []; for (const s of run.signals) { const list = o.changes.get(`d.${s.path}`); if (!list || s.dims.length || s.clock || FOLDED.includes(s.path)) continue; for (let c = 0; c < cycles; c++) { const mine = run.text(s, lane, c).replace(/z/g, 'x'), theirs = at(list, c * 10 + 4, s.w); bits += s.w; if (mine !== theirs && wrong.length < 3) wrong.push(`${s.path}, cycle ${c}: ologic ${mine}, owaveform ${theirs}`); } }
  assert.deepEqual(wrong, []); assert.ok(bits > 100, 'nothing was compared'); t.diagnostic(`${bits} bits`);
});
test('owaveform reads the VCD files ologic writes', { skip: home ? false : 'OLOGIC_OWAVEFORM does not name a checkout' }, () => {
  for (const d of PRESETS) { const sim = compileSimulator(compileVerilogToNetlist(d.source, undefined, { states: 4 }), { states: 4 }), r = runOnCpu(sim, { lanes: 32, seed: 2 }, 30), doc = parseVcd(writeVcd({ top: 'top', signals: r.signals, cycles: 30, text: (s, t) => r.text(s, 9, t) })); assert.deepEqual(doc.warnings, []); for (const s of r.signals) if (!s.clock && !s.dims.length) { const list = doc.changes.get(`top.${s.path}`); assert.ok(list, s.path); for (let t = 0; t < 30; t++) assert.equal(at(list, t * 10 + 1, s.v.length), r.text(s, 9, t).replace(/z/g, 'x'), s.path); } }
});
