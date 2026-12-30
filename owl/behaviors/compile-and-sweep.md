# compile-and-sweep

how Verilog opened or edited in the browser becomes waveforms, ensemble statistics or fault coverage across thousands of lanes.

## flow

1. the user picks a preset, edits the source, opens a shared `#rtl=` address, or drops a design with its include files into [logic-waveform-workbench](../components/logic-waveform-workbench.md).
2. off the page's thread, [verilog-frontend-and-netlist](../components/verilog-frontend-and-netlist.md) compiles the design to a levelized netlist, or refuses it.
3. [wgsl-bitparallel-engine](../components/wgsl-bitparallel-engine.md) replays the selected lane on the CPU, and its waveform appears.
4. the engine builds the WebGPU shader and runs every lane for the chosen cycles.
5. the page shows the statistics, assertions or fault coverage, and `GEPS`, and stays usable throughout; a newer edit replaces the run in progress.

## failure modes

- syntax error, unsupported construct, missing include or combinational loop: the banner names the line, and the include file or the signals on the loop; the last valid run stays on screen.
- WebGPU missing, lost, or in disagreement with the CPU: the run repeats on the CPU, and the badge says `CPU 32-BIT SWAR FALLBACK`.
- run too large for the GPU's buffers: the banner names the buffer and suggests fewer cycles or lanes.
