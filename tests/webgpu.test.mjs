// WebGPU against the CPU in a headless Chrome. OLOGIC_SOFTWARE_GPU=1 uses a WebGPU that runs on the processor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, chromePath, software } from './chrome.mjs';
import { design } from './fuzz.mjs';
import { LANGUAGE, PRESETS, SEL2RTL } from './designs.mjs';

const need = { skip: chromePath ? false : 'Chrome is not installed' };
test('WebGPU and the CPU give the same words', need, async t => {
  const jobs = [...LANGUAGE.map((d, i) => ({ ...d, states: d.states?.[0] ?? (i % 2 ? 2 : 4), batch: { lanes: 2080, seed: i, traceGroups: 65 }, cycles: 20, faults: i % 4 === 1 })), ...Array.from({ length: software ? 8 : 40 }, (_, i) => ({ name: `random ${i}`, source: design(i, { unknown: i % 2 === 0 }), states: i % 2 ? 2 : 4, batch: { lanes: i % 3 ? 96 : 2080, seed: i, traceGroups: 3 }, cycles: 12, faults: i % 5 === 4 }))];
  const big = software ? ['fifo.v', 'lfsr_crc.v'] : ['fifo.v', 'lfsr_crc.v', 'alu.v', 'ising.v', 'wallace_mac.v', 'fir8.v', 'boxqp4.v']; for (const d of [...PRESETS, ...SEL2RTL]) if (big.includes(d.name)) jobs.push({ ...d, states: 2, batch: { lanes: software ? 4096 : 65536, seed: 3 }, cycles: 64, faults: d.name === 'lfsr_crc.v' });
  const out = await run('gpu.html', jobs, { timeout: 280000 }); if (!out.adapter) { assert.ok(!process.env.OLOGIC_NEED_GPU, `no WebGPU adapter: ${JSON.stringify(out)}`); t.skip('this Chrome offers no WebGPU adapter'); return; }
  let words = 0; for (const [name, r] of Object.entries(out.results)) { assert.equal(r.error, undefined, `${name}: ${r.error}`); assert.equal(r.different, 0, `${name}: ${r.first}`); words += r.words; if (big.includes(name)) t.diagnostic(`${name}: ${r.gates} gates, WebGPU ${r.gpuGeps.toFixed(0)} GEPS, CPU ${r.cpuGeps.toFixed(0)}, pipeline ${r.compileMs.toFixed(0)} ms`); } assert.equal(Object.keys(out.results).length, jobs.length); assert.ok(words > 100000); t.diagnostic(`${jobs.length} designs, ${words} words on ${out.adapter}`);
});
