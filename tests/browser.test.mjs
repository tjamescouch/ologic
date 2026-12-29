// The page itself in a headless Chrome, with WebGPU and without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, chromePath } from './chrome.mjs';

const need = { skip: chromePath ? false : 'Chrome is not installed' };
for (const gpu of [false, true]) test(`the page works ${gpu ? 'on WebGPU' : 'without WebGPU'}`, need, async t => {
  if (gpu) { const probe = await run('gpu.html', []); if (!probe.adapter) { assert.ok(!process.env.OLOGIC_NEED_GPU, 'no WebGPU adapter'); t.skip('this Chrome offers no WebGPU adapter'); return; } }
  const out = await run('ui.html', { gpu }, { gpu, timeout: 280000 }); for (const [k, v] of Object.entries(out.notes)) t.diagnostic(`${k}: ${v}`); assert.deepEqual(out.checks.filter(c => !c.ok), []); assert.ok(out.checks.length > 25); assert.deepEqual(out.problems, [], 'console errors');
});
