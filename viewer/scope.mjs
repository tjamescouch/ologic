// The logic analyzer: draws rows of value changes on a canvas. It knows nothing of simulation; a source gives, per row,
// { times, values } with values as bit strings, so a simulated lane and an imported VCD look the same.
const INK = '#f4f4f5', DIM = '#77777d', GRID = '#19191b', FONT = '11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';

export function format(bits, radix) {
  if (bits.length === 1 || radix === 'bin') return bits; const known = /^[01]+$/.test(bits);
  if (radix === 'hex' || !known) { let s = ''; for (let i = bits.length; i > 0; i -= 4) { const n = bits.slice(Math.max(0, i - 4), i); s = (/^[01]+$/.test(n) ? parseInt(n, 2).toString(16) : /^x+$/.test(n) ? 'x' : /^z+$/.test(n) ? 'z' : 'X') + s; } return s; }
  const v = BigInt(`0b${bits}`); return String(radix === 'signed' ? BigInt.asIntN(bits.length, v) : v);
}
const seek = (times, t) => { let a = 0, b = times.length; while (a < b) { const m = a + b >> 1; if (times[m] <= t) a = m + 1; else b = m; } return a - 1; };
export const valueOf = (c, t) => { const i = seek(c.times, t); return i < 0 ? null : c.values[i]; };

/** Sets a canvas to its CSS size in device pixels and returns a context in CSS pixels. */
export function fit(canvas) {
  const r = canvas.getBoundingClientRect(), d = Math.min(3, globalThis.devicePixelRatio || 1), w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d)); if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); return { g, w: r.width, h: r.height };
}
const steps = [1, 2, 5]; export const tick = (span, room) => { let k = 1; for (;;) { for (const s of steps) if (s * k * room / span >= 62) return s * k; k *= 10; } };

export function ruler(g, view, w, h, x) {
  const n = tick(view.t1 - view.t0, w); g.font = FONT; g.textBaseline = 'middle'; g.textAlign = 'left';
  for (let t = Math.ceil(view.t0 / n) * n; t <= view.t1; t += n) { const p = Math.round(x(t)) + .5; g.strokeStyle = GRID; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, h); g.stroke(); if (Object.values(view.cursors).some(c => c !== null && x(c) > p - 8 && x(c) < p + 8 + String(t).length * 7)) continue; g.fillStyle = '#8e8e95'; g.fillText(String(t), p + 4, 10); }
}
export function cursors(g, view, h, x, w) { for (const [k, t] of Object.entries(view.cursors)) { if (t === null) continue; const p = Math.round(x(t)) + .5; if (p < 0 || p > w) continue; g.strokeStyle = k === 'A' ? '#fff' : '#b4b4bb'; g.setLineDash(k === 'A' ? [] : [4, 3]); g.beginPath(); g.moveTo(p, 0); g.lineTo(p, h); g.stroke(); g.setLineDash([]); g.fillStyle = k === 'A' ? '#fff' : '#b4b4bb'; const q = Math.max(6, Math.min(w - 6, p)); g.fillRect(q - 6, 0, 12, 13); g.fillStyle = '#000'; g.textAlign = 'center'; g.font = FONT; g.textBaseline = 'middle'; g.fillText(k, q, 7); } }

/** rows: [{ change, base, clock, band, w }], where base is a reference to differ from and band an image of [cycle] x [bit]. */
export function draw(canvas, { rows, view, top, rowHeight, bandHeight, radix, head }) {
  const { g, w, h } = fit(canvas), x = t => (t - view.t0) / (view.t1 - view.t0) * w; ruler(g, view, w, h, x); g.lineJoin = 'round';
  g.save(); g.beginPath(); g.rect(0, head, w, h - head); g.clip();
  const first = Math.max(0, Math.floor(top / rowHeight)), last = Math.min(rows.length, Math.ceil((top + h) / rowHeight));
  for (let i = first; i < last; i++) {
    const r = rows[i], y = head + i * rowHeight - top, hi = y + 5.5, lo = y + rowHeight - bandHeight - 5.5; if (!r) continue;
    if (bandHeight && r.band) { g.imageSmoothingEnabled = false; const by = y + rowHeight - bandHeight - 1; g.drawImage(r.band, x(0), by, x(r.band.width) - x(0), bandHeight - 1); }
    if (r.clock) clock(g, view, x, w, hi, lo); else if (r.change) { if (r.base) differ(g, r, view, x, w, hi, lo); trace(g, r.change, view, x, w, hi, lo, r.w, radix); }
  }
  g.restore(); cursors(g, view, h, x, w);
}
function glow(g, path) { g.strokeStyle = 'rgba(255,255,255,.13)'; g.lineWidth = 4; g.stroke(path); g.strokeStyle = INK; g.lineWidth = 1.15; g.stroke(path); g.lineWidth = 1; }
function clock(g, view, x, w, hi, lo) {
  const px = w / (view.t1 - view.t0); if (px < 5) { g.fillStyle = '#3a3a3f'; g.fillRect(Math.max(0, x(0)), hi, Math.min(w, x(view.end)) - Math.max(0, x(0)), lo - hi); return; }
  const p = new Path2D(); for (let t = Math.max(0, Math.floor(view.t0)); t < Math.min(view.end, view.t1); t++) { if (t) { p.moveTo(x(t), lo); p.lineTo(x(t), hi); p.lineTo(x(t + .5), hi); p.lineTo(x(t + .5), lo); } else p.moveTo(x(t), lo); p.lineTo(x(t + 1), lo); } glow(g, p);
}
function differ(g, r, view, x, w, hi, lo) {    // shade where this lane is not what the fault-free lane is
  g.fillStyle = 'rgba(255,255,255,.17)'; const at = [...new Set([...r.change.times, ...r.base.times])].sort((a, b) => a - b);
  at.forEach((t, i) => { const e = at[i + 1] ?? view.end; if (e < view.t0 || t > view.t1) return; if (valueOf(r.change, t) !== valueOf(r.base, t)) g.fillRect(x(t), hi - 3, Math.max(1, x(e) - x(t)), lo - hi + 6); });
}
function hatch(g, a, b, hi, lo) { g.save(); g.beginPath(); g.rect(a, hi, b - a, lo - hi); g.clip(); g.strokeStyle = '#a1a1a8'; g.beginPath(); const n = lo - hi; for (let q = Math.floor(a / 6) * 6 - n; q < b; q += 6) { g.moveTo(q, lo); g.lineTo(q + n, hi); } g.stroke(); g.restore(); g.strokeStyle = DIM; g.strokeRect(a, hi, b - a, lo - hi); }
function trace(g, c, view, x, w, hi, lo, bits, radix) {
  const { times, values } = c, mid = (hi + lo) / 2, p = new Path2D(), n = times.length; let i = Math.max(0, seek(times, view.t0)), prev = null, busy = null, texts = [];
  const flush = () => { if (busy) { g.fillStyle = '#c9c9ce'; g.fillRect(busy[0], hi, Math.max(1, busy[1] - busy[0]), lo - hi); busy = null; } };
  for (; i < n; i++) {
    const a = x(times[i]), b = x(i + 1 < n ? times[i + 1] : view.end), v = values[i]; if (a > w) break;
    if (b - a < 2) { if (busy && a - busy[1] < 1.5) busy[1] = b; else { flush(); busy = [a, b]; } prev = null; continue; } flush();
    const l = Math.max(-4, a), r = Math.min(w + 4, b);
    if (bits === 1) {
      const y = v === '1' ? hi : v === '0' ? lo : mid; if (v === 'x') hatch(g, l, r, hi, lo); else if (v === 'z') { g.strokeStyle = '#c4c4ca'; g.setLineDash([5, 3]); g.beginPath(); g.moveTo(l, mid); g.lineTo(r, mid); g.stroke(); g.setLineDash([]); } else { if (prev !== null && prev !== y) { p.moveTo(l, prev); p.lineTo(l, y); } else p.moveTo(l, y); p.lineTo(r, y); } prev = v === 'x' || v === 'z' ? null : y;
    } else if (/^x+$/.test(v)) hatch(g, l, r, hi, lo);
    else if (/^z+$/.test(v)) { g.strokeStyle = '#c4c4ca'; g.setLineDash([5, 3]); g.beginPath(); g.moveTo(l, mid); g.lineTo(r, mid); g.stroke(); g.setLineDash([]); }
    else { if (v.includes('x')) { g.globalAlpha = .35; hatch(g, l, r, hi, lo); g.globalAlpha = 1; } const s = Math.min(3, (b - a) / 2); p.moveTo(a, mid); p.lineTo(a + s, hi); p.lineTo(b - s, hi); p.lineTo(b, mid); p.lineTo(b - s, lo); p.lineTo(a + s, lo); p.closePath(); if (r - l > 14) texts.push([v, l + 6, r - 5]); }
  }
  flush(); glow(g, p); g.font = FONT; g.textBaseline = 'middle'; g.textAlign = 'left'; const char = 6.62;
  for (const [v, a, b] of texts) { let s = format(v, radix); const room = Math.floor((b - Math.max(6, a)) / char); if (room < 1) continue; if (s.length > room) s = room < 3 ? '' : `${s.slice(0, room - 1)}…`; if (!s) continue; const at = Math.max(6, a), sw = s.length * char; if (v.includes('x')) { g.fillStyle = '#0a0a0a'; g.fillRect(at - 2, mid - 6, sw + 4, 12); } g.fillStyle = INK; g.fillText(s, at, mid + .5); }
}

/** A curve of one value per cycle against the same time axis. */
export function curve(canvas, { values, view, max, label }) {
  const { g, w, h } = fit(canvas), x = t => (t - view.t0) / (view.t1 - view.t0) * w, top = 24, bottom = h - 9, y = v => bottom - v / (max || 1) * (bottom - top); ruler(g, view, w, h, x); g.font = FONT;
  for (const f of [0, .5, 1]) { g.strokeStyle = '#242427'; g.beginPath(); g.moveTo(0, y(f * max)); g.lineTo(w, y(f * max)); g.stroke(); g.fillStyle = '#8e8e95'; g.textAlign = 'right'; g.textBaseline = f ? 'top' : 'bottom'; g.fillText(label(f * max), w - 5, y(f * max) + (f ? 2 : -2)); }
  const p = new Path2D(); let on = false; values.forEach((v, t) => { if (v === null) { on = false; return; } if (on) p.lineTo(x(t), y(v)); else p.moveTo(x(t), y(v)); p.lineTo(x(t + 1), y(v)); on = true; }); glow(g, p); cursors(g, view, h, x, w);
}
