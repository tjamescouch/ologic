# wgsl-bitparallel-engine

lowers levelized synchronous netlists into zero-branching WebGPU WGSL compute shaders that advance up to 65,536 independent stimulus, Monte-Carlo seed, or stuck-at fault simulations in parallel.

## state

- gpu storage buffers: Structure-of-Arrays (`SoA`) state buffers `[numSignals][numWordGroups]` where each `u32` bit-packs `32` independent simulation lanes (`2048` workgroups x `32` bit-lanes = `65,536` concurrent circuits per dispatch), plus trace ring buffers capturing probed signals across `T` clock cycles [not-implemented: greenfield spec]
- value encoding modes:
  - `2-state` (`0/1` single `u32` plane): maximum-throughput bit-parallel boolean/word evaluation (`32` independent simulations per single WGSL `u32` bitwise instruction!) [not-implemented: greenfield spec]
  - `4-state` (`0/1/X/Z` dual `(val_u32, xz_u32)` planes): IEEE-faithful reset propagation, uninitialized register `X`-tracking, and tri-state bus contention detection [not-implemented: greenfield spec]
- fault & sweep descriptors: per-lane primary-input stimulus streams, PRNG seeds (for stochastic hardware like `sel2rtl` Ising annealers), or single stuck-at-`0` / stuck-at-`1` fault masks [not-implemented: greenfield spec]

## capabilities

- emit clean, specialized WebGPU WGSL compute kernels per compiled netlist so combinational levels unroll into straight-line register/buffer SSA arithmetic with zero interpreter switch-dispatch overhead inside the GPU loop [not-implemented: greenfield spec]
- execute multi-cycle batches inside a single WebGPU command submission (`N` clock ticks per dispatch) to amortize browser-to-GPU dispatch latency and achieve multi-billion gate-evaluations per second [not-implemented: greenfield spec]
- sweep 1,024–65,536 parallel stimulus vectors, parameter/seed ensembles (e.g., 4,096 parallel hardware spin-glass annealer cooling trajectories!), or exhaustive single-stuck-at fault campaigns in milliseconds [not-implemented: greenfield spec]
- provide a bit-identical JavaScript `Uint32Array` Web Worker fallback when `navigator.gpu` is unavailable in headless or legacy browsers [not-implemented: greenfield spec]

## interfaces

exposes:
- `emitWGSLSimulator(netlist, options)` - generates standalone WGSL compute shader source and buffer layout manifest [not-implemented: greenfield spec]
- `runParallelSimulation(compiledSim, stimulusBatch, numCycles)` - executes on WebGPU (default) or CPU Worker fallback and returns per-lane waveform traces, assertion pass/fail masks, and throughput telemetry (`GEPS` — gate evaluations per second) [not-implemented: greenfield spec]

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) for levelized synchronous netlists

## invariants

- WebGPU WGSL output and CPU `Uint32Array` fallback output match bit-for-bit (`0` bit discrepancies) across every lane, signal, and clock cycle in both `2-state` and `4-state` modes
- compute backend defaults to `WebGPU` whenever `navigator.gpu` is available, with a live Settings override to force `CPU` for transparent speedup benchmarking
