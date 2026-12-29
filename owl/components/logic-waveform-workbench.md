# logic-waveform-workbench

zero-backend monochrome browser logic analyzer, RTL & WGSL inspector, multi-lane waveform phosphor scope, and `.vcd` workbench matching the `o`-series instrument aesthetic.

## state

- active workspace: Verilog-2005 RTL source editor, generated WGSL kernel inspector tab, selected benchmark preset, active simulation mode (`Single Trace`, `65,536-Lane Stimulus/Seed Ensemble`, or `Stuck-At Fault Coverage`), and compute backend badge (`WebGPU` vs `CPU`) [not-implemented: greenfield spec]
- waveform & ensemble viewport: zoomable/pannable 60 FPS canvas logic analyzer rendering multi-bit hex buses, single-bit `0/1/X/Z` transitions, dual delta-time measurement cursors (`Δt` cycles), plus overlaid ensemble density / fault-divergence heatbands across thousands of GPU lanes [not-implemented: greenfield spec]
- built-in presets: 8-bit/32-bit RISC ALU, pipelined Wallace-tree MAC, UART TX/RX loopback, synchronous FIFO, `sel2rtl` 6x6 checkerboard Ising spin-glass annealer (`4,096` parallel thermal seeds cooling simultaneously on WebGPU!), and self-checking LFSR/CRC fault-sweep benchmark [not-implemented: greenfield spec]

## capabilities

- edit Verilog live and recompile to WebGPU WGSL in `< 50 ms`, preserving pinned signals, zoom window, and measurement cursors across edits [not-implemented: greenfield spec]
- inspect both individual lane waveforms (clicking any lane `#0 .. #65535` or any failing assertion/fault row) and aggregate ensemble statistics (e.g., live ground-state convergence curve across 4,096 parallel hardware spin-annealer runs, or stuck-at fault detection coverage `%`) [not-implemented: greenfield spec]
- import external `.vcd` files for viewing and export simulated traces as standard IEEE `.vcd` files compatible with `owaveform` and `GTKWave` [not-implemented: greenfield spec]
- expose an accessible ARIA signal hierarchy (`[data-module]`, `[data-signal]`, `[data-cursor]`, `[data-fault]`) and shareable `#rtl=` URL hash state [not-implemented: greenfield spec]

## interfaces

exposes:
- `viewer/index.html` - zero-backend static ES-module workbench deployable directly on GitHub Pages [not-implemented: greenfield spec]

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) and [wgsl-bitparallel-engine](wgsl-bitparallel-engine.md)

## invariants

- loads and simulates immediately on static `https://` GitHub Pages with zero backend server, zero bundler lock-in, and zero console errors
- syntax errors in the RTL editor surface inline in a non-blocking diagnostic banner while keeping the last valid compiled waveform and WGSL pipeline active on screen
