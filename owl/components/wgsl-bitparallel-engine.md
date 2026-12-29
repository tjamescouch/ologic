# wgsl-bitparallel-engine

lowers levelized synchronous netlists into zero-branching WebGPU WGSL compute shaders that advance up to 65,536 independent stimulus, Monte-Carlo seed, or stuck-at fault simulations in parallel.

## state

- gpu storage buffers: Structure-of-Arrays (`SoA`) state buffers `[numSignals][numWordGroups]` where each `u32` bit-packs `32` independent simulation lanes (`2048` workgroups x `32` bit-lanes = `65,536` concurrent circuits per dispatch), plus trace ring buffers capturing probed signals across `T` clock cycles
- value encoding modes:
  - `2-state` (`0/1` single `u32` plane): maximum-throughput bit-parallel boolean/word evaluation (`32` independent simulations per single WGSL `u32` bitwise instruction!)
  - `4-state` (`0/1/X/Z` dual `(val_u32, xz_u32)` planes): IEEE-faithful reset propagation, uninitialized register `X`-tracking, and tri-state bus contention detection
- fault & sweep descriptors: per-lane primary-input stimulus streams, PRNG seeds (for stochastic hardware like `sel2rtl` Ising annealers), or single stuck-at-`0` / stuck-at-`1` fault masks

## capabilities

- emit clean, specialized WebGPU WGSL compute kernels per compiled netlist so combinational levels unroll into straight-line register/buffer SSA arithmetic with zero interpreter switch-dispatch overhead inside the GPU loop
- execute multi-cycle batches inside a single WebGPU command submission (`N` clock ticks per dispatch) to amortize browser-to-GPU dispatch latency and achieve multi-billion gate-evaluations per second
- sweep 1,024–65,536 parallel stimulus vectors, parameter/seed ensembles (e.g., 4,096 parallel hardware spin-glass annealer cooling trajectories!), or exhaustive single-stuck-at fault campaigns in milliseconds [partial: seeds and inputs vary by lane; a Verilog `parameter` is fixed when the design is compiled]
- provide a bit-identical JavaScript `Uint32Array` Web Worker fallback when `navigator.gpu` is unavailable in headless or legacy browsers

## interfaces

exposes:
- `emitWGSLSimulator(netlist, options)` - generates standalone WGSL compute shader source and buffer layout manifest
- `runParallelSimulation(compiledSim, stimulusBatch, numCycles)` - executes on WebGPU (default) or CPU Worker fallback and returns per-lane waveform traces, assertion pass/fail masks, and throughput telemetry (`GEPS` — gate evaluations per second)

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) for levelized synchronous netlists

## invariants

- WebGPU WGSL output and CPU `Uint32Array` fallback output match bit-for-bit (`0` bit discrepancies) across every lane, signal, and clock cycle in both `2-state` and `4-state` modes
- compute backend defaults to `WebGPU` whenever `navigator.gpu` is available, with a live Settings override to force `CPU` for transparent speedup benchmarking
