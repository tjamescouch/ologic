// Runs a compiled design: WebGPU when there is a device, otherwise the same words from generated JavaScript.
import { compileVerilogToNetlist } from './netlist.mjs';
import { plan, wgslOf, jsOf, GROUPS, LANES } from './emit.mjs';
export { compileVerilogToNetlist, GROUPS, LANES };
export { VerilogSyntaxError, UnsupportedConstructError, CombinationalLoopError } from './netlist.mjs';

/** WGSL source and the layout of its buffers. options: states (2 or 4), faults, watch, keep, stimulus. */
export function emitWGSLSimulator(netlist, options = {}) {
  const program = netlist.program(options), k = plan(program, options), code = wgslOf(program, k);
  return { code, program, plan: k, manifest: { top: program.top, states: program.four ? 4 : 2, lanesPerWord: 32, workgroupSize: 64, stateWords: program.states.length, stateNames: program.states.map(s => s.name), probes: k.probes.length, signals: k.signals, watch: k.watch, statistics: k.stats.length, channels: k.channels.map(c => ({ name: c.name, kind: c.kind, line: c.line })), sites: program.sites, inputs: program.inputs.map(({ signal, ...i }) => i), stimulus: program.plan.described, inputBits: program.plan.bits.length, gates: program.gates, depth: program.depth, bindings: ['uniform', 'state', 'trace', 'stats', 'flags', 'stim', 'masks'] } };
}
/** A design ready to run on either backend. The JavaScript is generated on first use. */
export function compileSimulator(netlist, options = {}) {
  const sim = emitWGSLSimulator(netlist, options); let js = null, run = null;
  return { ...sim, netlist, options, get js() { return js ??= jsOf(sim.program, sim.plan); }, get cpu() { return run ??= new Function(this.js)(); }, pipelines: new WeakMap() };
}

/** Stuck-at faults in lane order: site s stuck at v is fault 2 s + v. Lane 0 of every word stays fault-free, so a word carries 31. */
export const faultOfLane = lane => (lane & 31 ? (lane >> 5) * 31 + (lane & 31) - 1 : -1), laneOfFault = f => Math.floor(f / 31) * 32 + f % 31 + 1;
function faultMasks(sites, base, count, list) {
  const m = new Uint32Array(Math.max(1, sites * 2 * count));
  for (let i = 0; i < count; i++) wordFaults(sites, base + i, list, (id, bit) => { m[id * count + i] |= bit; }); return m;
}
function wordFaults(sites, group, list, set) { for (let b = 1; b < 32; b++) { const f = group * 31 + b - 1, id = list ? list[f] : f; if (id !== undefined && id < sites * 2) set(id, 1 << b); } }

/** Word groups of faults one run holds: at most GROUPS, and fewer when the masks of a design with many signals would not fit. */
const passGroups = sites => Math.max(1, Math.min(GROUPS, Math.floor(2 ** 27 / (sites * 2))));
function configure(sim, batch, cycles) {
  const { program: p, plan: k } = sim, faults = p.sites.length ? (batch.faults?.length ?? p.sites.length * 2) : 0, asked = faults ? Math.ceil(faults / 31) * 32 : batch.lanes ?? 32, begin = faults ? batch.firstGroup ?? 0 : 0;
  if (!(cycles >= 1 && Number.isInteger(cycles))) throw new RangeError('the number of cycles must be a positive whole number'); if (!(asked >= 1 && (faults || asked <= LANES) && Number.isInteger(asked))) throw new RangeError(`lanes must be a whole number from 1 to ${LANES}`);
  const only = batch.onlyGroup ?? -1, groups = Math.min(GROUPS, Math.ceil(asked / 32)), count = only >= 0 ? 1 : faults ? Math.min(batch.groupsPerRun ?? GROUPS, passGroups(p.sites.length), Math.ceil(asked / 32) - begin) : groups, base = only >= 0 ? only : begin, tracebase = batch.traceGroup ?? base, tracecount = batch.trace === false ? 0 : Math.min(batch.traceGroups ?? 1, base + count - tracebase), table = p.plan.table, data = batch.data || null;
  if (p.plan.usesData) { const need = cycles * 2 * p.plan.bits.length * groups; if (!data || data.length < need) throw new RangeError(`this stimulus needs ${need} data words [cycle][value, unknown][input bit][word group]`); }
  const stim = new Uint32Array(Math.max(1, table.length + (data?.length || 0))); stim.set(table); if (data) stim.set(data, table.length);
  const u = { count, base, groups, lanes: asked, seed: (batch.seed ?? 1) >>> 0, t0: 0, cycles, lane: batch.lane ?? 0, tracebase, tracecount, data: table.length };
  const size = { state: p.states.length * count, trace: cycles * k.probes.length * tracecount, stats: cycles * k.stats.length * 2, flags: k.flagWords * count };
  for (const [n, w] of Object.entries(size)) if (w > 2 ** 28) throw new RangeError(`the ${n} buffer needs ${Math.round(w / 262144)} MB, more than the 1024 MB a run may use; use fewer cycles or lanes`);
  return { u, size, stim, maskWords: Math.max(1, faults ? p.sites.length * 2 * count : 0), get masks() { return faultMasks(p.sites.length, base, p.sites.length ? count : 0, batch.faults); }, wordFaults: (group, set) => wordFaults(p.sites.length, group, batch.faults, set), faults };    // the CPU sets a word's 31 faults as it comes to it
}

export function runOnCpu(sim, batch, cycles) {
  const c = configure(sim, batch, cycles), b = { state: new Int32Array(batch.saveState === false ? 0 : c.size.state), trace: new Uint32Array(c.size.trace), stats: new Uint32Array(c.size.stats), flags: new Uint32Array(c.size.flags), stim: c.stim, faults: c.wordFaults, save: batch.saveState !== false }, f = sim.cpu, t = performance.now();
  f(c.u, b); return result(sim, c, b, cycles, 'CPU', performance.now() - t);
}

const NAMES = ['count', 'base', 'groups', 'lanes', 'seed', 't0', 'cycles', 'lane', 'tracebase', 'tracecount', 'data'];
/** Rejects when the device dies, so that nothing waits for an answer that will not come. */
const alive = (device, work) => Promise.race([work, device.lost.then(i => { throw new Error(`the GPU device was lost: ${i.message || i.reason}`); })]);
export async function pipelineFor(sim, device) {
  if (!sim.pipelines.has(device)) sim.pipelines.set(device, alive(device, (async () => {
    const t = performance.now(), layout = device.createBindGroupLayout({ entries: ['uniform', 'storage', 'storage', 'storage', 'storage', 'read-only-storage', 'read-only-storage'].map((type, binding) => ({ binding, visibility: 4, buffer: { type } })) });
    device.pushErrorScope('validation'); const module = device.createShaderModule({ code: sim.code }); let pipeline, error;
    try { pipeline = await device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: 'main' } }); } catch (e) { error = e; }
    const scope = await device.popErrorScope(); if (error || scope) { const info = (await module.getCompilationInfo()).messages.find(m => m.type === 'error'); throw new Error(`WGSL: ${info ? `line ${info.lineNum}: ${info.message}` : (error || scope).message}`); }
    return { pipeline, layout, ms: performance.now() - t };
  })()));
  return sim.pipelines.get(device);
}
export async function runOnGpu(sim, batch, cycles, device) {
  const { pipeline, layout, ms: compileMs } = await pipelineFor(sim, device), c = configure(sim, batch, cycles), made = [], t = performance.now();
  const buffer = (words, usage, from) => { const b = device.createBuffer({ size: Math.max(4, words) * 4, usage, mappedAtCreation: !!from }); if (from) { new Uint32Array(b.getMappedRange()).set(from); b.unmap(); } made.push(b); return b; }, S = 0x80, SRC = 4, DST = 8;
  for (const [n, w] of Object.entries({ ...c.size, masks: c.maskWords, stim: c.stim.length })) if (w * 4 > device.limits.maxStorageBufferBindingSize) throw new RangeError(`the ${n} buffer needs ${Math.round(w / 262144)} MB, more than this GPU binds; ${c.faults && ['masks', 'flags', 'state'].includes(n) ? 'use the CPU backend, as its size comes from the design and its faults' : 'use fewer cycles or lanes, or the CPU backend'}`);
  const faultWords = c.masks;
  try {
    // A dispatch that runs too long is killed, so time is cut into steps; state carries over in its buffer.
    const work = sim.program.gates * c.u.count, step = Math.max(1, Math.min(cycles, Math.floor((batch.budget ?? 4e9) / Math.max(1, work)))), steps = Math.ceil(cycles / step), align = Math.max(256, device.limits.minUniformBufferOffsetAlignment), ub = new Uint32Array(steps * align / 4);
    for (let i = 0; i < steps; i++) { const u = { ...c.u, t0: i * step, cycles: Math.min(step, cycles - i * step) }; NAMES.forEach((n, j) => { ub[i * align / 4 + j] = u[n]; }); }
    const uniform = buffer(ub.length, 0x40, ub), out = { trace: buffer(c.size.trace, S | SRC), stats: buffer(c.size.stats, S | SRC), flags: buffer(c.size.flags, S | SRC), state: buffer(c.size.state, S | SRC) }, stim = buffer(c.stim.length, S, c.stim), masks = buffer(faultWords.length, S, faultWords);
    device.pushErrorScope('out-of-memory'); device.pushErrorScope('validation');
    const groupOf = i => device.createBindGroup({ layout, entries: [{ buffer: uniform, offset: i * align, size: 48 }, ...[out.state, out.trace, out.stats, out.flags, stim, masks].map(b => ({ buffer: b }))].map((resource, binding) => ({ binding, resource })) });
    for (let i = 0; i < steps; i++) { const e = device.createCommandEncoder(), q = e.beginComputePass(); q.setPipeline(pipeline); q.setBindGroup(0, groupOf(i)); q.dispatchWorkgroups(Math.ceil(c.u.count / 64)); q.end(); device.queue.submit([e.finish()]); }
    const e = device.createCommandEncoder(), total = Object.values(c.size).reduce((n, w) => n + Math.max(4, w), 0), back = buffer(total, 1 | DST), at = {}; let o = 0;
    for (const n of ['trace', 'stats', 'flags', 'state']) { const w = Math.max(4, c.size[n]); e.copyBufferToBuffer(out[n], 0, back, o * 4, w * 4); at[n] = o; o += w; } device.queue.submit([e.finish()]);
    const error = await alive(device, device.popErrorScope()) || await alive(device, device.popErrorScope()); if (error) throw new Error(`WebGPU: ${error.message}`);
    await alive(device, back.mapAsync(1)); const all = new Uint32Array(back.getMappedRange()), b = {}; for (const n in at) b[n] = all.slice(at[n], at[n] + c.size[n]); back.unmap(); return { ...result(sim, c, b, cycles, 'WebGPU', performance.now() - t), compileMs, dispatches: steps };
  } finally { for (const b of made) b.destroy(); }
}

/** What a reader needs to know about a design, free of the graph, so that a worker can post it. */
export const describe = ({ plan: k, program: p }) => ({ probes: k.probes.length, stats: k.stats.length, signals: k.signals, watch: k.watch, channels: k.channels.map(({ name, kind, line, flag, unknown = -1 }) => ({ name, kind, line, flag, unknown })), flags: k.flags.map(({ kind, first, row }) => ({ kind, first, row })), gates: p.gates, states: p.four ? 4 : 2 });
const result = (sim, c, b, cycles, backend, ms) => readRun(describe(sim), { u: c.u, buffers: b, cycles, backend, ms, faults: c.faults });
/** Gives meaning to a run's buffers. A bit reads 0, 1, or with the unknown plane 2 for z and 3 for x. */
export function readRun(k, { u, buffers: b, cycles, backend, ms, faults }) {
  const P = k.probes, { tracebase, tracecount, count, base } = u, by = new Map(k.signals.map(s => [s.path, s]));
  const word = (probe, group, t) => (probe < 0 ? ~probe : (b.trace[(t * P + (probe >> 1)) * tracecount + group] ^ -(probe & 1)));
  const bitAt = (probe, lane, t) => (probe < 0 ? ~probe : word(probe, (lane >> 5) - tracebase, t) >>> (lane & 31) & 1);
  const signal = q => { const s = typeof q === 'string' ? by.get(q) : q; if (!s) throw new RangeError(`no signal ${q}`); return s; };
  const bits = (q, lane, t) => { const s = signal(q), g = (lane >> 5) - tracebase; if (g < 0 || g >= tracecount) throw new RangeError(`lane ${lane} was not traced`); return s.v.map((v, i) => bitAt(v, lane, t) | bitAt(s.x[i], lane, t) << 1); };
  const lanesOf = n => { const r = []; if (n >= 0) for (let i = 0; i < count; i++) for (let w = b.flags[k.flags[n].row * count + i], j = 0; w; w >>>= 1, j++) if (w & 1) r.push((base + i) * 32 + j); return r; };
  const firstOf = n => new Map(lanesOf(n).map(l => { let t = 0; for (let q = 0; q < 32; q++) t += (b.flags[(k.flags[n].row + 1 + q) * count + (l >> 5) - base] >>> (l & 31) & 1) * 2 ** q; return [l, t]; }));
  const firsts = () => { const m = new Map(); for (const c of k.channels) if (k.flags[c.flag].first) for (const [l, t] of firstOf(c.flag)) m.set(l, Math.min(t, m.get(l) ?? Infinity)); return m; };
  const lanes = count * 32, evals = k.gates * lanes * cycles;
  return {
    backend, u, lanes: Math.min(u.lanes, lanes), cycles, states: k.states, trace: b.trace, stats: b.stats, flags: b.flags, state: b.state, tracedLanes: [tracebase * 32, (tracebase + tracecount) * 32], signals: k.signals, bits,
    text: (q, lane, t) => bits(q, lane, t).map(n => '01zx'[n]).reverse().join(''),
    watch: k.watch, statistic: (path, t) => { const q = k.watch.find(r => r.path === path); if (!q) throw new RangeError(`${path} is not watched`); const ones = [], unknown = []; for (let i = 0; i < q.w; i++) { const j = (t * k.stats + q.offset + i) * 2; ones.push(b.stats[j]); unknown.push(b.stats[j + 1]); } return { ones, unknown }; },
    channels: k.channels.map(q => ({ name: q.name, kind: q.kind, line: q.line,
      /** Lanes it happened in, and the cycle it first happened in by lane. For an assertion that is x or z in lanes where it never fails: unknown() and firstUnknown(). */
      lanes: () => lanesOf(q.flag), first: () => firstOf(q.flag), unknown: () => { const bad = new Set(lanesOf(q.flag)); return lanesOf(q.unknown).filter(l => !bad.has(l)); }, firstUnknown: () => firstOf(q.unknown) })), firstEvents: firsts, faults,
    telemetry: { ms, evaluations: evals, geps: evals / Math.max(ms, 1e-3) / 1e6, gates: k.gates },
  };
}

/** Fault coverage from a fault run: one row per stuck-at fault, detected when an output differs from the fault-free lane. */
export function faultReport(sim, run, list) {
  const sites = sim.program.sites, hard = new Set(run.channels[0].lanes()), soft = new Set(run.channels[1].lanes()), first = run.firstEvents(), rows = [];
  for (let i = run.u.base * 31; i < Math.min(run.faults, (run.u.base + run.u.count) * 31); i++) { const f = list ? list[i] : i, lane = laneOfFault(i), s = sites[f >> 1]; rows.push({ fault: f, lane, site: f >> 1, stuck: f & 1, name: s.name, signal: s.signal, bit: s.bit, status: hard.has(lane) ? 'detected' : soft.has(lane) ? 'possible' : 'undetected', cycle: first.get(lane) ?? null }); }
  const detected = rows.filter(r => r.status === 'detected').length; return { rows, detected, possible: rows.filter(r => r.status === 'possible').length, total: rows.length, coverage: rows.length ? detected / rows.length : 0, omitted: run.faults - rows.length };
}

/**
 * A whole fault campaign: { run, report }. A design with more faults than one run holds takes several, and lane numbers go on
 * from one to the next. runner is runOnCpu, or a function with its arguments; step(i, n) is awaited before run i of n and may return false to stop.
 */
export async function runFaults(sim, batch, cycles, runner = runOnCpu, step = () => true) {
  const faults = batch.faults?.length ?? sim.program.sites.length * 2, groups = Math.ceil(faults / 31), size = Math.min(batch.groupsPerRun ?? GROUPS, passGroups(sim.program.sites.length)), n = Math.ceil(groups / size), at = batch.traceGroup ?? 0, rows = []; let kept = null, stats = null, ms = 0;
  for (let i = 0; i < n; i++) {
    if (await step(i, n) === false) return null; const base = i * size, here = at >= base && at < base + size, r = await runner(sim, { ...batch, firstGroup: base, groupsPerRun: size, saveState: false, trace: here && batch.trace !== false }, cycles); for (const q of faultReport(sim, r, batch.faults).rows) rows.push(q);
    ms += r.telemetry.ms; if (stats) r.stats.forEach((w, j) => { stats[j] += w; }); else stats = r.stats; if (here || !kept) kept = r;
  }
  const count = s => rows.filter(r => r.status === s).length, detected = count('detected'), report = { rows, detected, possible: count('possible'), total: rows.length, coverage: rows.length ? detected / rows.length : 0, omitted: 0, runs: n };
  if (n > 1) kept = readRun(describe(sim), { u: { ...kept.u, count: groups, base: 0 }, buffers: { trace: kept.trace, stats, flags: new Uint32Array(0), state: new Uint32Array(0) }, cycles, backend: kept.backend, ms, faults });    // its flags are in the report
  return { run: kept, report };
}

let shared = null;
/** The one GPU device, or null. A lost device is forgotten, so the next call asks again. */
export function gpuDevice() {
  return shared ??= (async () => { try { const a = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' }); if (!a) return null; const L = a.limits, d = await a.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: Math.min(L.maxStorageBufferBindingSize, 2 ** 30), maxBufferSize: Math.min(L.maxBufferSize, 2 ** 30) } }); d.lost.then(() => { shared = null; }); d.adapterInfoText = [a.info?.vendor, a.info?.architecture, a.info?.description].filter(Boolean).join(' '); return d; } catch { return null; } })();
}
/**
 * Runs numCycles clock cycles. stimulusBatch: { lanes, seed, data, faults, lane, traceGroup, traceGroups, onlyGroup, trace,
 * backend: 'auto' | 'webgpu' | 'cpu', device }. 'auto' takes WebGPU when a device exists and falls back to the CPU.
 */
export async function runParallelSimulation(compiledSim, stimulusBatch = {}, numCycles = 64) {
  const want = stimulusBatch.backend || 'auto'; if (want === 'cpu') return runOnCpu(compiledSim, stimulusBatch, numCycles);
  const device = stimulusBatch.device || await gpuDevice(); if (!device) { if (want === 'webgpu') throw new Error('WebGPU is not available here'); return { ...runOnCpu(compiledSim, stimulusBatch, numCycles), fallback: 'no WebGPU device' }; }
  try { return await runOnGpu(compiledSim, stimulusBatch, numCycles, device); } catch (e) { if (want === 'webgpu' || e instanceof RangeError) throw e; return { ...runOnCpu(compiledSim, stimulusBatch, numCycles), fallback: e.message }; }
}
