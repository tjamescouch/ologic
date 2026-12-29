# wgsl-bitparallel-engine

lowers levelized synchronous netlists into branch-free WebGPU WGSL compute shaders that advance up to `65,536` independent stimulus, Monte Carlo seed, or single-stuck-at fault simulations in parallel.

## state

- GPU storage buffers: Structure-of-Arrays (`SoA`) state planes where each `u32` word bit-packs `32` independent simulation lanes (up to `65,536` concurrent circuit instances per dispatch), plus trace ring buffers capturing probed signals across `T` clock cycles
- value encoding modes:
  - `2-state` (`0/1` single `u32` plane): `32` independent boolean/word evaluations per WGSL `u32` bitwise instruction
  - `4-state` (`0/1/X/Z` dual `(val_u32, xz_u32)` planes): IEEE-faithful reset propagation, uninitialized register `X`-tracking, and tri-state bus contention detection
- sweep and fault descriptors: per-lane primary-input stimulus streams, deterministic PRNG seeds for stochastic hardware ensembles, and single stuck-at-`0` / stuck-at-`1` fault injection masks

## capabilities

- emit specialized branch-free WebGPU WGSL compute shaders per compiled netlist so combinational levels unroll into straight-line `u32` bitwise SSA operations with zero interpreter branch or loop dispatch inside the combinational evaluation body
- execute multi-cycle batches inside a single WebGPU command submission to amortize host-to-GPU dispatch overhead
- sweep `1` to `65,536` parallel stimulus vectors, stochastic seed ensembles (such as `4,096` parallel hardware spin-glass annealer cooling trajectories), or exhaustive single-stuck-at fault campaigns [partial: primary inputs, random seeds, and fault masks vary independently per lane, whereas Verilog `parameter` values are fixed at netlist compile time]
- lower synchronous `DP16KD` dual-port block-RAM arrays and multi-clock domain crossings into bit-transposed GPU word-array accesses instead of bit-blasted flip-flop mux trees [not-implemented: multi-clock domain and synchronous DP16KD block-RAM array lowering in bit-parallel WGSL]
- provide a bit-identical JavaScript `Uint32Array` `32`-lane-per-word CPU fallback when WebGPU is unavailable or explicitly disabled

## interfaces

exposes:
- WGSL compute shader emitter returning branch-free shader source and buffer layout manifest
- parallel simulation and stuck-at fault campaign runner executing on WebGPU (default) or CPU fallback and returning per-lane waveform traces, assertion verdicts, fault-detection coverage tables, and gate-evaluations-per-second (`GEPS`) telemetry
- Node CLI (`src/ologic.mjs run | wgsl | faults | serve`)

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) for topologically levelized synchronous netlists

## invariants

- WebGPU WGSL execution and JavaScript `Uint32Array` CPU fallback execution match bit-for-bit (`0` bit discrepancies) across every lane, signal, and clock cycle in both `2-state` and `4-state` modes
- emitted combinational level code contains zero `if`, `switch`, `for`, or `while` control-flow branches
- lane `k` (`0 <= k < 65536`) packed at `u32` bit offset `k % 32` produces the exact same bit trace regardless of concurrent stimulus or fault masks running in neighboring bit-lanes
