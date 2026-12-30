# logic-waveform-workbench

browser page for editing Verilog, reading its WGSL, and viewing waveforms, ensembles, fault coverage and `.vcd` files [deprecated: standalone waveform UI scheduled to merge into owaveform's unified hardware workbench once WebGPU sweep & fault lanes are integrated there].

## state

- workspace: Verilog source, its include files, the generated WGSL, the preset, the mode (single trace, ensemble, or fault coverage), `2-state` or `4-state`, lanes, cycles, seed and backend
- view: pinned signals, zoom window, two measurement cursors and the selected lane
- presets: 32-bit and 8-bit RISC ALU, pipelined Wallace-tree MAC, UART loopback, synchronous FIFO, tri-state bus, LFSR/CRC self test, and `sel2rtl`'s `6x6` checkerboard Ising annealer in `4,096` lanes

## capabilities

- open or drop a design with its include files, or add the files afterwards
- keep pins, zoom and cursors across an edit
- turn an edit into WGSL in under `50 ms` once warm, and into a running shader without a noticeable wait [partial: every preset meets `50 ms`, but 36,000 gates take up to `310 ms`; the GPU driver builds a shader the first time in about 1 s for each 1,000 gates up to 6,000, then 14 s at 12,000, 38 s at 22,000 and about 2 minutes at 36,000, on an Apple GPU]
- show the CPU's result while a shader builds, when the build passes `250 ms` and the run is under `2 × 10^10` gate evaluations
- zoom and pan the waveform of any lane or fault row: hex, decimal, signed or binary buses and `0/1/x/z` bits, with the cycles between the cursors
- draw ensemble statistics over all lanes, such as the share of annealer lanes that reached the ground state, a band where lanes diverge, and the fault coverage percentage and matrix
- open an IEEE 1364 `.vcd` file, and export a lane as one, with cycle `t` starting at `t × 10 ns`, verified against this page's reader, `owaveform` and Icarus Verilog [not-implemented: no test compares an exported file with Icarus Verilog's own]
- share the design, its include files and its settings in the address after `#`, which is not sent to a server
- expose modules, signals, cursors and faults to assistive technology and scripts as ARIA roles and `[data-module]`, `[data-signal]`, `[data-cursor]` and `[data-fault]`

## interfaces

exposes:
- the static page `viewer/index.html`

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) and [wgsl-bitparallel-engine](wgsl-bitparallel-engine.md)

## invariants

- a preset simulates on load, with no console errors, with and without WebGPU
- waveforms draw at `60` frames a second, each frame in under `16.7 ms` [partial: the test holds the average, not every frame]
- a refused edit or file shows its file and line and leaves the last valid waveforms on screen, dimmed, each under its own signal's name
- the badge names the backend whose result is on screen
- a WebGPU result is shown only when its selected lane equals the CPU's replay of that lane; otherwise the CPU's result is shown with the reason
