# compile-and-sweep

how a user edits verilog rtl in the browser, compiles it to a levelized webgpu wgsl compute kernel, and sweeps thousands of parallel digital executions in real time.

## flow

1. the user selects a built-in hardware preset (such as the `sel2rtl` checkerboard Ising spin-glass annealer or 32-bit ALU) or pastes Verilog-2005 RTL into [logic-waveform-workbench](../components/logic-waveform-workbench.md).
2. inside a dedicated Web Worker, [verilog-frontend-and-netlist](../components/verilog-frontend-and-netlist.md) parses, elaborates, flattens, and topologically levelizes the design, checking for combinational loops.
3. [wgsl-bitparallel-engine](../components/wgsl-bitparallel-engine.md) emits a custom levelized WGSL compute shader packing `32` simulation lanes per `u32` word (`2-state` or `4-state`), compiles the `GPUComputePipeline`, and dispatches up to `65,536` parallel stimulus, PRNG-seed, or stuck-at-fault lanes for `T` clock cycles.
4. probed signal words stream back from GPU storage buffers into the Worker, which unpacks the selected lane waveforms and computes ensemble assertion/fault-coverage summaries.
5. [logic-waveform-workbench](../components/logic-waveform-workbench.md) renders the 60 FPS logic-analyzer traces, ensemble divergence heatbands, and gate-evaluations-per-second (`GEPS`) telemetry without blocking UI interaction.

## failure modes

- **combinational feedback loop or syntax error**: compiler reports the exact line number or loop cycle in the diagnostic bar and retains the previous working GPU pipeline and waveform display.
- **webgpu unavailable**: engine switches seamlessly to the bit-identical `Uint32Array` Web Worker SIMD-in-register (`32` lanes per `uint32`) CPU runner and badges the footer `CPU 32-BIT SWAR FALLBACK`.
