# constraints

## gpgpu architecture

- compile synchronous digital logic into topologically levelized, branch-minimal **WebGPU WGSL** compute shaders using Structure-of-Arrays (`SoA`) bit-sliced `u32` word planes (`32` independent simulation lanes per `u32` instruction).
- support both high-throughput `2-state` (`0/1`) ensemble/fault sweeps and IEEE-faithful `4-state` (`0/1/X/Z`) dual-plane verification, defaulting to `WebGPU` with a manual Settings override for `CPU` benchmarking.
- accept `sel2rtl`-emitted Verilog modules seamlessly without hand-editing.

## zero-backend browser instrument

- `viewer/` runs as pure static ES modules (`HTML` + `.mjs` + Web Workers + WebGPU) on GitHub Pages with zero backend server and zero heavy framework dependencies.
- adopt the crisp monochrome high-contrast instrument aesthetic of `owaveform`, `ospice`, and `omolecule`, with semantic ARIA attributes (`[data-signal]`, `[data-module]`, `[data-fault]`) across all interactive panels.

## verification & layout

- hold simulated traces bit-exact (`0` bit mismatches) against Icarus Verilog (`iverilog`) in CI.
- keep top-level repository clean (`owl/`, `src/`, `viewer/`, `tests/`, `examples/`, `docs/`, `README.md`, `LICENSE`), 100% MIT licensed.
