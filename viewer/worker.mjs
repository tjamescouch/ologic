// Compiles and simulates off the page's thread. One job goes: compile, replay the chosen lane on the CPU so there is a
// waveform at once, then run everything on the chosen backend. A newer job makes an older one stop at its next step.
import { compileVerilogToNetlist, compileSimulator, runOnCpu, runOnGpu, pipelineFor, gpuDevice, describe, runFaults } from './sim.mjs';

let latest = 0, held = null;    // the last good design: { key, sim }
const cached = new Map(), post = (id, type, m = {}, move = []) => self.postMessage({ id, type, ...m }, move);

function compile(m) {
  const key = JSON.stringify([m.source, m.files, m.states, m.mode === 'fault']); if (cached.has(key)) return { ...cached.get(key), ms: 0 };
  const t = performance.now(), net = compileVerilogToNetlist(m.source, undefined, { states: m.states, files: m.files }), faults = m.mode === 'fault', sim = compileSimulator(net, { states: m.states, faults }), ms = performance.now() - t;
  const strip = n => ({ name: n.name, module: n.module, path: n.path, kind: n.kind, line: n.line, children: n.children.map(strip) }), made = { key, sim, ms, tree: strip(net.tree[0] || net.tree), net };
  cached.set(key, made); if (cached.size > 6) cached.delete(cached.keys().next().value); return { ...made };
}
const plain = r => ({ u: r.u, buffers: { trace: r.trace, stats: r.stats, flags: r.flags }, cycles: r.cycles, backend: r.backend, ms: r.telemetry.ms, faults: r.faults });
const send = (id, type, r, more = {}) => { const q = plain(r); post(id, type, { run: q, ...more }, [q.buffers.trace.buffer, q.buffers.stats.buffer, q.buffers.flags.buffer]); };

/** The lane's word of 32 lanes alone, which needs no other lane. */
function replay(sim, m) {
  const group = m.lane >> 5; return runOnCpu(sim, { lanes: m.mode === 'fault' ? undefined : Math.max(m.lanes, (group + 1) * 32), seed: m.seed, onlyGroup: group }, m.cycles);
}

async function job(m) {
  latest = m.id; const stop = () => latest !== m.id; let c;
  try { c = compile(m); } catch (e) { post(m.id, 'refused', { error: { name: e.name, message: e.message, line: e.line || 0 } }); return; }
  const { sim } = c, sites = sim.program.sites.length; held = { sim, m };
  if (m.mode === 'fault') { if (!sites) { post(m.id, 'refused', { error: { name: 'Error', message: 'this design has no gate to place a fault on', line: 0 } }); return; } m.lane = Math.min(m.lane, Math.ceil(sites * 2 / 31) * 32 - 1); } else m.lane = Math.min(m.lane, m.mode === 'single' ? 65535 : m.lanes - 1);
  post(m.id, 'compiled', { meta: describe(sim), top: sim.program.top, wgsl: sim.code, ms: c.ms, tree: c.tree, warnings: c.net.quickWarnings, stimulus: sim.program.plan.described, depth: sim.program.depth, stateWords: sim.program.states.length, sites, lane: m.lane });
  let quick; try { quick = replay(sim, m); } catch (e) { post(m.id, 'refused', { error: { name: e.name, message: e.message, line: 0 } }); return; }
  const mine = quick.trace.slice(); send(m.id, 'trace', quick, { lane: m.lane });
  await new Promise(r => setTimeout(r)); if (stop()) return; if (c.net.warnings.length !== c.net.quickWarnings.length) post(m.id, 'warned', { warnings: c.net.warnings });    // the slower ones, once there is a waveform to look at
  const batch = { lanes: m.lanes, seed: m.seed, traceGroup: m.lane >> 5 }; if (m.mode === 'single') Object.assign(batch, { lanes: Math.max(32, ((m.lane >> 5) + 1) * 32), onlyGroup: m.lane >> 5 }); if (m.mode === 'fault') delete batch.lanes;
  let device = null, note = '', run, pipelineMs = 0, fault = null;
  const whole = async (runner, where) => {
    if (m.mode !== 'fault') return runner(sim, batch, m.cycles);
    const r = await runFaults(sim, batch, m.cycles, runner, async (i, n) => { if (n > 1) { post(m.id, 'stage', { text: `running on ${where}, part ${i + 1} of ${n}` }); await new Promise(q => setTimeout(q)); } return !stop(); }); fault = r?.report ?? null; return r?.run;
  };
  if (m.backend !== 'cpu') {
    device = await gpuDevice(); if (stop()) return;
    if (!device) note = 'WebGPU is not available'; else try {
      const big = sim.program.gates > 8000 ? '; a design this large can take from ten seconds to minutes, and Backend: CPU skips it' : ''; post(m.id, 'stage', { text: `building the GPU pipeline${big}` }); const t = performance.now(), ready = pipelineFor(sim, device), slow = await Promise.race([ready.then(() => false), new Promise(r => setTimeout(r, 250, true))]); if (stop()) return;
      // A driver can take seconds over a large shader the first time. If the CPU needs under a second or so, its result stands in.
      if (slow && m.mode !== 'single' && sim.program.gates * (m.mode === 'fault' ? sites * 2 : m.lanes) * m.cycles < 2e10) { const both = m.mode === 'fault' ? await runFaults(sim, batch, m.cycles) : null, early = both?.run ?? runOnCpu(sim, batch, m.cycles); send(m.id, 'done', early, { lane: m.lane, early: true, big, note: '', pipelineMs: 0, adapter: '', fault: both?.report ?? null }); }
      await ready; if (stop()) return; pipelineMs = performance.now() - t;
      post(m.id, 'stage', { text: 'running on WebGPU' }); run = await whole((...a) => runOnGpu(...a, device), 'WebGPU'); if (stop()) return;
      if (run.trace.length !== mine.length || run.trace.some((w, i) => w !== mine[i])) throw new Error('the GPU and the CPU disagree on this lane');
    } catch (e) { if (stop()) return; if (e instanceof RangeError) { post(m.id, 'refused', { error: { name: e.name, message: e.message, line: 0 } }); return; } run = null; note = e.message; }
  }
  if (!run) { post(m.id, 'stage', { text: 'running on the CPU' }); await new Promise(r => setTimeout(r)); if (stop()) return; try { run = await whole(runOnCpu, 'the CPU'); if (stop()) return; } catch (e) { post(m.id, 'refused', { error: { name: e.name, message: e.message, line: 0 } }); return; } }
  send(m.id, 'done', run, { lane: m.lane, note, pipelineMs, adapter: device?.adapterInfoText || '', fault });
}

self.onmessage = ({ data: m }) => {
  if (m.type === 'lane') { if (!held || held.m.id !== m.id) return; held.m.lane = m.lane; send(m.id, 'trace', replay(held.sim, held.m), { lane: m.lane }); return; }
  job(m).catch(e => post(m.id, 'refused', { error: { name: e.name, message: e.message, line: 0 } }));
};
