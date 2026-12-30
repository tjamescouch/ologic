// Opens a page of tests/ in a headless Chrome and returns what it posts back.
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.css': 'text/css', '.json': 'application/json', '.v': 'text/plain', '.vh': 'text/plain' };
export const chromePath = process.env.CHROME || ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].find(n => spawnSync(n, ['--version']).status === 0) || (existsSync(MAC) ? MAC : null);

// Without a GPU, as in CI, a Vulkan that runs on the processor does the work: Chrome's own, or Mesa's. Which flags
// reach it depends on the version, so run() keeps the first set whose adapter survives the work.
const SOFTWARE = [
  ['--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface'],
  ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  ['--enable-features=Vulkan', '--use-angle=vulkan', '--disable-vulkan-surface', '--ignore-gpu-blocklist'],
];
export const software = !!process.env.OLOGIC_SOFTWARE_GPU;

/** Serves a folder on a free local port. extra(req, res) may answer first. */
export function serve(folder = ROOT, extra = () => false) {
  const server = createServer(async (req, res) => {
    if (await extra(req, res)) return; const path = normalize(join(folder, decodeURIComponent(new URL(req.url, 'http://x').pathname))); const file = path.startsWith(normalize(folder)) && existsSync(path) ? statSync(path).isDirectory() ? join(path, 'index.html') : path : null;
    if (!file || !existsSync(file)) { res.writeHead(404).end(); return; } res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ server, port: server.address().port })));
}

const WATCH = `window.problems = []; addEventListener('error', e => problems.push(e.message || 'did not load: ' + (e.target.src || e.target.href)), true); addEventListener('unhandledrejection', e => problems.push('rejected: ' + e.reason)); for (const k of ['error', 'warn']) { const f = console[k]; console[k] = (...a) => { problems.push(k + ': ' + a.join(' ')); f.apply(console, a); }; }`;
const UNSAFE = ['--enable-unsafe-webgpu'], NONE = ['--disable-gpu', '--disable-features=WebGPU', '--disable-blink-features=WebGPU'];
let found = null;
export async function run(page, jobs, { timeout = 240000, gpu = true } = {}) {
  if (!software) return once(page, jobs, timeout, gpu ? UNSAFE : NONE); let out;
  if (!gpu) return once(page, jobs, timeout, ['--no-sandbox', ...NONE]);
  if (!found) for (const flags of SOFTWARE) {    // a small job first: some adapters are offered and then crash or never answer
    const probe = [{ name: 'probe', source: 'module t(input clk, input a, output reg q); always @(posedge clk) q <= a ^ q; endmodule', states: 4, batch: { lanes: 64 }, cycles: 4 }];
    try { out = await once('gpu.html', probe, 25000, ['--no-sandbox', ...UNSAFE, ...flags]); } catch (e) { out = { adapter: null, why: e.message }; } if (process.env.OLOGIC_VERBOSE) console.log(flags.join(' '), JSON.stringify(out)); if (out.adapter && out.results.probe.different === 0) { found = flags; break; }
  }
  if (!found) return out; return once(page, jobs, timeout, ['--no-sandbox', ...UNSAFE, ...found]);
}

async function once(page, jobs, timeout, extra) {
  let answer; const done = new Promise(ok => { answer = ok; });
  const { server, port } = await serve(ROOT, (req, res) => {
    if (req.url === '/jobs') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(jobs)); return true; }
    if (req.url.startsWith('/viewer/?')) { res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(ROOT, 'viewer/index.html'), 'utf8').replace('<html lang="en">', `$&<script>${WATCH}</script>`)); return true; }    // the page, with its errors collected
    if (req.method === 'POST') { let s = ''; req.on('data', d => { s += d; }); req.on('end', () => { res.writeHead(204).end(); answer(JSON.parse(s)); }); return true; } return false;
  });
  const home = mkdtempSync(join(tmpdir(), 'ologic-chrome-')), child = spawn(chromePath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-background-timer-throttling', '--window-size=1440,900', ...extra, `--user-data-dir=${home}`, `http://127.0.0.1:${port}/tests/${page}`], { stdio: 'ignore' }), gone = new Promise(ok => child.once('exit', ok)); let timer;
  try { const out = await Promise.race([done, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`Chrome did not answer in ${timeout / 1000} s`)), timeout); })]); if (out.error) throw new Error(out.error); return out; }
  finally { clearTimeout(timer); child.kill(); await Promise.race([gone, new Promise(ok => setTimeout(ok, 5000))]); server.closeAllConnections(); server.close(); try { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Chrome may still be writing its profile */ } }
}
