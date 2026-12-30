// The oracle: the same design and the same stimulus through Icarus Verilog, read back from its VCD and compared bit for bit.
// The clock starts at x, so its first edge is a rising one: from 0, Icarus would run every negedge block at time zero.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileVerilogToNetlist, compileSimulator, runOnCpu } from '../viewer/sim.mjs';
import { inputWord } from '../viewer/stimulus.mjs';
import { readVcd, valueAt } from '../viewer/vcd.mjs';

export const hasIcarus = spawnSync('iverilog', ['-V']).status === 0;
const vname = s => (/^[A-Za-z_]\w*$/.test(s) ? s : `\\${s} `);

/** One input's bits, most significant first, as the plan gives them to a lane. */
export function stimulusText(sim, inp, lane, t, seed, data, groups) {
  let s = ''; const p = sim.program.plan; for (let i = inp.w - 1; i >= 0; i--) { const b = p.bits[inp.offset + i], one = plane => (plane && !b.x ? 0 : inputWord(b, plane, { seed, g: lane >> 5, t, table: p.table, data, groups, count: p.bits.length }) >>> (lane & 31) & 1); s += '01zx'[one(0) | one(1) << 1]; } return s;
}

/** Runs source through Icarus for the given lanes; returns lanes[k](path, t). `clear` starts every register at 0, as 2-state mode does. */
export function icarus(source, sim, { lanes = [0], cycles, seed = 1, data = null, groups = 1, clear = false, files = {}, params = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'ologic-')), m = sim.program, inputs = m.inputs, top = m.top;
  try {
    for (const [n, s] of Object.entries(files)) writeFileSync(join(dir, n), s); writeFileSync(join(dir, 'dut.v'), source);
    const width = inputs.reduce((n, i) => n + i.w, 0), tb = ['`timescale 1ns/1ns', 'module ologic_tb;', '  reg clk; integer t;'];
    lanes.forEach((lane, k) => {
      const rows = []; for (let t = 0; t < cycles; t++) rows.push(inputs.filter(i => !i.clock).map(i => stimulusText(sim, i, lane, t, seed, data, groups)).join('') || '0'); writeFileSync(join(dir, `stim${k}.txt`), rows.join('\n') + '\n');
      const w = Math.max(1, inputs.filter(i => !i.clock).reduce((n, i) => n + i.w, 0)); tb.push(`  reg [${w - 1}:0] m${k} [0:${cycles - 1}]; reg [${w - 1}:0] v${k};`); let at = w; const conns = [];
      for (const i of inputs) { if (i.clock) { conns.push(`.${vname(i.name)}(clk)`); continue; } at -= i.w; if (i.inout) { tb.push(`  wire [${i.w - 1}:0] io${k}_${i.offset} = v${k}[${at + i.w - 1}:${at}];`); conns.push(`.${vname(i.name)}(io${k}_${i.offset})`); } else conns.push(`.${vname(i.name)}(v${k}[${at + i.w - 1}:${at}])`); }
      tb.push(`  ${top} ${Object.keys(params).length ? `#(${Object.entries(params).map(([n, v]) => `.${n}(${v})`).join(', ')}) ` : ''}d${k}(${conns.join(', ')});`);
    });
    tb.push('  initial begin', `    $dumpfile("out.vcd");`); lanes.forEach((_, k) => { tb.push(`    $readmemb("stim${k}.txt", m${k}); $dumpvars(0, d${k});`); for (const s of m.signals) if (s.dims.length) for (let i = 0; i < s.v.length / s.w; i++) tb.push(`    $dumpvars(0, d${k}.${wordPath(s, i)});`); });
    if (clear) {    // no x to start from: every register and input goes through its complement first, so that every always @* block runs
      const set = f => { for (const [k] of lanes.entries()) { for (const s of m.signals) if (s.signal.reg) for (let i = 0; i < s.v.length / s.w; i++) { let v = ''; for (let j = s.w - 1; j >= 0; j--) v += (m.initial.get(s.signal.base + i * s.w + j)?.[0] ?? 0) ^ f; tb.push(`    d${k}.${s.dims.length ? wordPath(s, i) : pathOf(s.path)} = ${s.w}'b${v};`); } tb.push(`    v${k} = ${f ? '~' : ''}m${k}[0];`); } }; tb.push('    #1;'); set(1); tb.push('    #1;'); set(0);
    }
    tb.push(`    for (t = 0; t < ${cycles}; t = t + 1) begin`, `      ${lanes.map((_, k) => `v${k} = m${k}[t];`).join(' ')}`, `      #(t * 10 + 5 - $time) clk = 1; #3 clk = 0; #2;`, '    end', '    $finish;', '  end', 'endmodule', ''); writeFileSync(join(dir, 'tb.v'), tb.join('\n'));
    try { execFileSync('iverilog', ['-g2005', '-o', 'sim', '-s', 'ologic_tb', 'tb.v', 'dut.v'], { cwd: dir, stdio: 'pipe' }); } catch (e) { const err = new Error(`iverilog refuses it: ${e.stderr}`); err.icarus = true; throw err; }
    execFileSync('vvp', ['sim'], { cwd: dir, stdio: 'pipe', timeout: 120000 }); const vcd = readVcd(readFileSync(join(dir, 'out.vcd'), 'utf8')), by = new Map(vcd.signals.map(s => [s.path, s]));
    return lanes.map((_, k) => ({ get: (path, t) => { const s = by.get(`ologic_tb.d${k}.${path}`); return s ? valueAt(s, t * 10 + 4) : null; }, has: path => by.has(`ologic_tb.d${k}.${path}`), signal: path => by.get(`ologic_tb.d${k}.${path}`), paths: vcd.signals.map(s => s.path).filter(p => p.startsWith(`ologic_tb.d${k}.`)).map(p => p.slice(`ologic_tb.d${k}.`.length)) }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const pathOf = p => p.split('.').map(q => { const m = /^(.*?)((?:\[-?\d+\])?)$/.exec(q); return vname(m[1]) + m[2]; }).join('.');
function wordPath(s, i) { const idx = []; let n = i; for (let j = s.dims.length - 1; j >= 0; j--) { idx.unshift(n % s.dims[j].n + s.dims[j].lo); n = Math.floor(n / s.dims[j].n); } return pathOf(s.path) + idx.map(q => `[${q}]`).join(''); }

/** Compares every signal of every lane at every cycle. Returns { compared, differences: [text] }. */
export function compare(source, { states = 4, lanes = [0], cycles = 24, seed = 1, stimulus, files, params, simulate, limit = 5, top, skip = () => false } = {}) {
  const net = compileVerilogToNetlist(source, top, { states, stimulus, files, params }), sim = compileSimulator(net, { states, stimulus }), last = Math.max(...lanes), run = (simulate || runOnCpu)(sim, { lanes: last + 1, seed, traceGroups: (last >> 5) + 1 }, cycles), oracle = icarus(source, sim, { lanes, cycles, seed, files, params, clear: states === 2 });
  const differences = []; let compared = 0, missing = 0;
  lanes.forEach((lane, k) => {
    for (const s of run.signals) {
      if (skip(s)) continue;
      const words = s.v.length / s.w; for (let w = 0; w < words; w++) {
        const path = s.dims.length ? wordPath(s, w).replace(/[\\ ]/g, '') : s.path; if (!oracle[k].has(path)) { missing++; continue; }
        for (let t = 0; t < cycles; t++) { const mine = run.text(s, lane, t).slice(s.v.length - (w + 1) * s.w, s.v.length - w * s.w), theirs = oracle[k].get(path, t); compared += s.w; if (mine !== theirs && !(s.clock && !t)) { if (differences.length < limit) differences.push(`module ${net.top}, signal ${path}, cycle ${t}, lane ${lane}: ologic ${mine}, iverilog ${theirs}`); } }
      }
    }
  });
  return { compared, differences, missing, net, sim, run };
}
