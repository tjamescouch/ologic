# logic-waveform-workbench

zero-backend monochrome browser logic analyzer, RTL and WGSL inspector, multi-lane waveform phosphor scope, and `.vcd` workbench [deprecated: standalone waveform UI scheduled to merge into owaveform's unified hardware workbench once WebGPU sweep & fault lanes are integrated there].

## state

- active workspace: Verilog-2005 RTL source editor and companion include files, generated WGSL kernel inspector tab, selected benchmark preset, active simulation mode (`Single Trace`, `65,536-Lane Stimulus/Seed Ensemble`, or `Stuck-At Fault Coverage`), and compute backend indicator (`WebGPU` vs `CPU`)
- waveform and ensemble viewport: zoomable and pannable canvas logic analyzer rendering multi-bit hex buses, single-bit `0/1/X/Z` transitions, dual delta-time measurement cursors, and overlaid ensemble density or fault-divergence heatbands across GPU lanes
- built-in presets: RISC ALU, pipelined Wallace-tree MAC, UART TX/RX loopback, synchronous FIFO, tri-state bus, `sel2rtl` `6x6` checkerboard Ising spin-glass annealer (`4,096` parallel thermal seeds cooling simultaneously on WebGPU), and self-checking LFSR/CRC stuck-at fault benchmark

## capabilities

- open or drag-and-drop multi-file Verilog designs together with their `` `include `` companion headers, encode included files into shareable `#rtl=` URL fragments, and recompile edits to WGSL text in `< 50 ms` warm while preserving pinned signals, zoom window, and measurement cursors [partial: Verilog-to-WGSL lowering completes in under `50 ms` warm (`~80 ms` cold), whereas WebGPU driver pipeline compilation ranges from `10 ms` to `10 s` on presets and over a minute near `36,000` gates; small runs display CPU results immediately while the GPU pipeline compiles]
- inspect both individual lane waveforms (`#0 .. #65535` or any clicked fault row) and aggregate ensemble statistics (ground-state convergence across `4,096` parallel spin-annealer runs or stuck-at fault detection percentage)
- import external `.vcd` files for viewing and export simulated lane traces as IEEE 1364 `.vcd` files verified against `owaveform` and Icarus Verilog
- expose semantic ARIA attributes across modules, signals, cursors, and fault rows (`[data-module]`, `[data-signal]`, `[data-cursor]`, `[data-fault]`)

## interfaces

exposes:
- static zero-backend browser workbench at `viewer/index.html` [deprecated: standalone waveform UI scheduled to merge into owaveform's unified hardware workbench once WebGPU sweep & fault lanes are integrated there]

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) and [wgsl-bitparallel-engine](wgsl-bitparallel-engine.md)

## invariants

- loads and simulates immediately from static files with zero backend server, zero bundler dependencies, and zero console errors
- syntax errors or unsupported constructs in a newly opened or edited design surface file- and line-numbered diagnostics while keeping the last valid simulation run and its signal names intact on screen
