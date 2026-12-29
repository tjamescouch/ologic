# ologic

browser-native gpgpu verilog logic simulator, bit-parallel stimulus and fault-sweep engine, and phosphor waveform analyzer that compiles levelized digital netlists directly into webgpu wgsl compute kernels.

## components

- [verilog-frontend-and-netlist](components/verilog-frontend-and-netlist.md) - synthesizable verilog-2005 parser, hierarchy flattener, topological combinational dag levelizer, and flip-flop state partitioner
- [wgsl-bitparallel-engine](components/wgsl-bitparallel-engine.md) - webgpu wgsl bit-parallel 2-state and 4-state (`0/1/X/Z`) cycle-accurate gpgpu simulator across 65,536 parallel stimulus or fault lanes, with cpu typed-array fallback
- [logic-waveform-workbench](components/logic-waveform-workbench.md) - zero-backend browser rtl editor, multi-lane phosphor waveform scope, stuck-at fault coverage matrix, `.vcd` codec, and aria signal inspector

## behaviors

- [compile-and-sweep](behaviors/compile-and-sweep.md) - lowering verilog rtl in the browser into a levelized wgsl compute shader, dispatching thousands of parallel vector lanes on webgpu, and probing live waveforms
- [differential-verification](behaviors/differential-verification.md) - holding every signal bit at every clock edge against icarus verilog (`iverilog`) and `owaveform` across combinational, sequential, and `sel2rtl` designs

## constraints

see [constraints.md](constraints.md)
