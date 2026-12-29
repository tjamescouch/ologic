# compile-and-sweep

how a user opens or edits Verilog RTL in the browser, lowers it to a topologically levelized WebGPU WGSL compute kernel, and sweeps thousands of parallel digital executions in real time.

## flow

1. user selects a hardware preset (such as the `sel2rtl` checkerboard Ising spin-glass annealer or LFSR/CRC fault sweep), opens `#rtl=`, or drops Verilog-2005 RTL and companion `` `include `` files into [logic-waveform-workbench](../components/logic-waveform-workbench.md).
2. inside a dedicated Web Worker, [verilog-frontend-and-netlist](../components/verilog-frontend-and-netlist.md) resolves includes, elaborates parameters and `generate` blocks, flattens module hierarchy, checks for combinational loops, and topologically levelizes the combinational DAG.
3. [wgsl-bitparallel-engine](../components/wgsl-bitparallel-engine.md) emits a branch-free WGSL compute shader packing `32` simulation lanes per `u32` word (`2-state` or `4-state`), builds the WebGPU compute pipeline (showing an immediate CPU result on small runs when shader compilation is slow), and dispatches up to `65,536` parallel stimulus, PRNG-seed, or stuck-at-fault lanes across `T` clock cycles.
4. probed signal word planes stream back from GPU storage buffers into the worker, which unpacks selected lane traces and computes ensemble assertion or stuck-at fault coverage summaries.
5. [logic-waveform-workbench](../components/logic-waveform-workbench.md) renders `60 FPS` logic-analyzer traces, ensemble divergence heatbands, and gate-evaluations-per-second (`GEPS`) telemetry without blocking UI interaction.

## failure modes

- combinational feedback loop, missing include, or syntax error: compiler surfaces the offending file, line number, or signal loop cycle in the diagnostic banner while preserving the previous valid simulation and signal list on screen.
- WebGPU unavailable: engine falls back automatically to the bit-identical `Uint32Array` `32`-lane-per-word CPU worker runner and displays `CPU` backend attribution.
