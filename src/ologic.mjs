#!/usr/bin/env node
// The simulator without the page: node src/ologic.mjs <command> design.v [options]. It runs on the CPU.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compileVerilogToNetlist, compileSimulator, emitWGSLSimulator, runOnCpu, runFaults, laneOfFault } from '../viewer/sim.mjs';
import { includes } from '../viewer/parse.mjs';
import { writeVcd, words } from '../viewer/vcd.mjs';

const HELP = `ologic run    design.v   simulate; reports assertions, and writes one lane with --vcd out.vcd
ologic wgsl   design.v   print the WebGPU compute shader
ologic faults design.v   stuck-at fault coverage, listing what is not detected
ologic serve             the page on http://127.0.0.1:8080 (--port to change)

  --top NAME    --states 2|4 (4)    --cycles N (64)    --lanes N (32)    --lane N (0)    --seed N (1)
  --set INPUT="random every 4"      stimulus for one input; may be repeated
  --param NAME=VALUE                a parameter of the top module, as a full integer; may be repeated`;
const { values: o, positionals: [command, path] } = parseArgs({ allowPositionals: true, options: { top: { type: 'string' }, states: { type: 'string', default: '4' }, cycles: { type: 'string', default: '64' }, lanes: { type: 'string', default: '32' }, lane: { type: 'string', default: '0' }, seed: { type: 'string', default: '1' }, port: { type: 'string', default: '8080' }, vcd: { type: 'string' }, set: { type: 'string', multiple: true, default: [] }, param: { type: 'string', multiple: true, default: [] }, help: { type: 'boolean', short: 'h' } } });
const die = m => { console.error(m); process.exit(1); }, whole = (k, lo, hi) => { const n = Number(o[k]); if (!Number.isInteger(n) || n < lo || n > hi) die(`--${k} must be a whole number from ${lo} to ${hi}`); return n; }, pairs = list => Object.fromEntries(list.map(s => { const i = s.indexOf('='); if (i < 1) die(`"${s}" is not NAME=VALUE`); return [s.slice(0, i), s.slice(i + 1)]; }));

if (o.help || !command) { console.log(HELP); process.exit(command || o.help ? 0 : 1); }
if (command === 'serve') {
  const root = fileURLToPath(new URL('../viewer/', import.meta.url)), types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.v': 'text/plain; charset=utf-8' };
  createServer((q, r) => { let f; try { f = normalize(join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname))); } catch { r.writeHead(400).end(); return; } if (f.startsWith(root) && existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html'); if (!f.startsWith(root) || !existsSync(f)) { r.writeHead(404).end(); return; } r.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(f)); }).listen(whole('port', 0, 65535), '127.0.0.1', function () { console.log(`http://127.0.0.1:${this.address().port}/`); });
} else {
  if (!['run', 'wgsl', 'faults'].includes(command)) die(HELP); if (!path) die(`which design? ologic ${command} design.v`);
  try {
    const source = readFileSync(path, 'utf8'), folder = dirname(path), files = {}, gather = text => { for (const n of includes(text)) if (!Object.hasOwn(files, n) && existsSync(join(folder, n))) gather(files[n] = readFileSync(join(folder, n), 'utf8')); }; gather(source);
    const states = /^[24]$/.test(o.states) ? Number(o.states) : die('--states must be 2 or 4'), cycles = whole('cycles', 1, 1e6), lanes = whole('lanes', 1, 65536), lane = whole('lane', 0, command === 'faults' ? Infinity : 65535), seed = whole('seed', 0, 4294967295), options = { states, stimulus: pairs(o.set), files, params: pairs(o.param) }, net = compileVerilogToNetlist(source, o.top, options);
    if (command === 'wgsl') process.stdout.write(emitWGSLSimulator(net, options).code);
    else {
      const warn = list => { for (const w of list) console.error(`${path}:${w.line}: ${w.message}`); }, early = net.quickWarnings; warn(early); const faults = command === 'faults', sim = compileSimulator(net, { ...options, faults }), last = laneOfFault(Math.max(1, sim.program.sites.length * 2) - 1); if (faults && lane > last) die(`--lane must be a whole number from 0 to ${last}, the lane of this design's last fault`); const batch = { lanes: Math.max(lanes, lane + 1), seed, traceGroup: lane >> 5, trace: !!o.vcd }, done = faults ? await runFaults(sim, batch, cycles) : null, run = done?.run ?? runOnCpu(sim, batch, cycles), t = run.telemetry;
      console.log(`${net.top}: ${sim.program.gates} gates in ${sim.program.depth} levels; ${run.lanes} lanes x ${cycles} cycles in ${t.ms.toFixed(1)} ms, ${t.geps.toFixed(1)} billion gate evaluations a second`);
      if (faults) { const r = done.report; console.log(`${r.detected} of ${r.total} stuck-at faults detected (${(r.coverage * 100).toFixed(1)}%)${r.runs > 1 ? ` in ${r.runs} runs` : ''}`); for (const q of r.rows) if (q.status !== 'detected') console.log(`  ${q.name} stuck at ${q.stuck}${q.status === 'possible' ? ': only makes an output unknown' : ''}`); }
      else { const some = (l, first) => `${l.length} lane${l.length > 1 ? 's' : ''}, first lane ${l[0]} at cycle ${first.get(l[0])}`; for (const c of run.channels) { const bad = c.lanes(), odd = c.unknown(); if (bad.length) { console.log(`FAIL ${c.name}: ${some(bad, c.first())}`); process.exitCode = 2; } if (odd.length) { console.log(`???? ${c.name}: x or z, so unknown, in ${some(odd, c.firstUnknown())}`); process.exitCode ??= 3; } if (!bad.length && !odd.length) console.log(`ok   ${c.name}`); } }
      if (o.vcd) { writeFileSync(o.vcd, writeVcd({ top: net.top, signals: words(run.signals), cycles, text: (s, k) => run.text(s, lane, k), comment: `${net.top}, lane ${lane}, seed ${seed}, ${states}-state` })); console.log(`wrote ${o.vcd}`); }
      warn(net.warnings.filter(w => !early.includes(w)));    // these can take seconds on a large design, so the results come first
    }
  } catch (e) { die(`${path}${e.line ? `:${e.line}` : ''}: ${e.name}: ${e.message}`); }
}
