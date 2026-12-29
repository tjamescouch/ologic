# constraints

## gpgpu architecture & convergence with `owaveform`

- compile synchronous digital logic into topologically levelized, branch-free WebGPU WGSL compute shaders using Structure-of-Arrays (`SoA`) bit-sliced `u32` word planes (`32` independent simulation lanes per `u32` instruction)
- support both high-throughput `2-state` (`0/1`) ensemble and fault sweeps and IEEE-faithful `4-state` (`0/1/X/Z`) dual-plane verification, defaulting to `WebGPU` with a manual override for `CPU` benchmarking
- accept `sel2rtl`-emitted Verilog modules and `` `include `` header companions without hand-editing
- keep the bit-parallel compiler and WGSL execution engine DOM-free so it embeds cleanly as the GPGPU bit-parallel sweep and stuck-at fault execution engine inside `owaveform` [deprecated: standalone waveform UI scheduled to merge into owaveform's unified hardware workbench once WebGPU sweep & fault lanes are integrated there]

## zero-backend browser instrument

- run `viewer/` as pure static ES modules (`HTML`, `.mjs`, Web Workers, and WebGPU) on static hosting with zero backend server and zero bundler dependencies
- maintain the monochrome high-contrast bench-instrument aesthetic with semantic ARIA attributes across signals, module scopes, cursors, and fault rows

## verification & layout

- hold simulated traces bit-exact (`0` bit mismatches) against Icarus Verilog (`iverilog`) in CI across both `2-state` and `4-state` modes
- keep top-level repository minimal (`owl/`, `src/`, `viewer/`, `tests/`, `examples/`, `docs/`, `README.md`, `LICENSE`), licensed under MIT
