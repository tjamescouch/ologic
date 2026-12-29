// The built-in designs and how each one is best looked at. Their inputs are described by // @stim comments in the source.
export const PRESETS = [
  { id: 'ising', name: 'Ising annealer 6×6', file: 'ising.v', mode: 'ensemble', states: 2, lanes: 4096, cycles: 120, curve: 'at_ground', pins: ['clk', 'rst', 'level', 'phase', 's', 'satisfied', 'at_ground', 'assert_bound'] },
  { id: 'alu32', name: 'RISC ALU 32-bit', file: 'alu.v', mode: 'ensemble', states: 2, lanes: 65536, cycles: 64, curve: 'zero' },
  { id: 'alu8', name: 'RISC ALU 8-bit', file: 'alu.v', edit: s => s.replace('parameter W = 32', 'parameter W = 8'), mode: 'fault', states: 2, lanes: 1024, cycles: 64, curve: 'zero' },
  { id: 'mac', name: 'Wallace-tree MAC', file: 'wallace_mac.v', mode: 'single', states: 4, lanes: 4096, cycles: 64, curve: 'acc', pins: ['clk', 'rst', 'valid', 'clear', 'a', 'b', 'v', 'product', 'want2', 'acc', 'acc_valid', 'assert_product'] },
  { id: 'uart', name: 'UART loopback', file: 'uart.v', mode: 'single', states: 4, lanes: 1024, cycles: 400, curve: 'busy', pins: ['clk', 'rst', 'start', 'tx_data', 'serial', 'busy', 'tx.left', 'rx.state', 'rx_data', 'rx_valid', 'framing_error', 'assert_echo'] },
  { id: 'fifo', name: 'Synchronous FIFO', file: 'fifo.v', mode: 'ensemble', states: 2, lanes: 65536, cycles: 128, curve: 'count' },
  { id: 'lfsr', name: 'LFSR/CRC self test', file: 'lfsr_crc.v', mode: 'fault', states: 2, lanes: 32, cycles: 72, curve: 'fail', pins: ['clk', 'rst', 'lfsr', 'y', 'n', 'signature', 'done', 'fail'] },
  { id: 'bus', name: 'Tri-state bus', file: 'tristate_bus.v', mode: 'single', states: 4, lanes: 1024, cycles: 48, curve: 'contention' },
];
export async function presetSource(p) { const r = await fetch(new URL(`presets/${p.file}`, import.meta.url)); if (!r.ok) throw new Error(`the preset ${p.file} did not load (${r.status})`); const s = await r.text(); return p.edit ? p.edit(s) : s; }
