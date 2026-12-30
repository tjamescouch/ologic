# ologic

Verilog simulator in the browser that runs one design in up to `65,536` lanes at once on WebGPU, each lane with its own stimulus, random seed or stuck-at fault, and that is converging into `owaveform` as its bit-parallel engine.

## components

- [verilog-frontend-and-netlist](components/verilog-frontend-and-netlist.md) - the Verilog-2005 subset accepted, what is refused by name, and the levelized netlist
- [wgsl-bitparallel-engine](components/wgsl-bitparallel-engine.md) - `2-state` and `4-state` simulation, lanes, stimulus, faults and assertions, on WebGPU or the CPU
- [logic-waveform-workbench](components/logic-waveform-workbench.md) - the page: editor, waveforms, ensemble and fault views, `.vcd` files [deprecated: standalone waveform UI scheduled to merge into owaveform's unified hardware workbench once WebGPU sweep & fault lanes are integrated there]

## behaviors

- [compile-and-sweep](behaviors/compile-and-sweep.md) - from Verilog in the browser to waveforms and sweep results
- [differential-verification](behaviors/differential-verification.md) - how results are held to Icarus Verilog, `owaveform` and the other backend

## constraints

see [constraints.md](constraints.md)
