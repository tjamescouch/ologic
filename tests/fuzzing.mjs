// Random modules against Icarus, in four files so that node --test spreads them over the processor. OLOGIC_FUZZ sets how many.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, hasIcarus } from './icarus.mjs';
import { design, skip } from './fuzz.mjs';
const N = Number(process.env.OLOGIC_FUZZ || 400);
export function fuzz(part) {
  for (const states of [4, 2]) test(`random modules, ${states}-state, part ${part + 1} of 4`, { skip: hasIcarus ? false : 'iverilog is not installed' }, t => {
    const from = states === 4 ? 0 : 2000, count = states === 4 ? N : N / 2; let bits = 0, ran = 0;
    for (let s = from + part; s < from + count; s += 4) { let r; try { r = compare(design(s, { unknown: states === 4 }), { states, lanes: [0, 33], cycles: 16, seed: s, skip }); } catch (e) { if (e.icarus) { t.diagnostic(`seed ${s}: ${e.message.slice(0, 120)}`); continue; } throw new Error(`seed ${s}: ${e.message}`); } assert.deepEqual(r.differences, [], `seed ${s}`); bits += r.compared; ran++; }
    assert.ok(ran > count / 4 * .9, 'Icarus refused too many'); t.diagnostic(`${ran} modules, ${bits} bits`);
  });
}
