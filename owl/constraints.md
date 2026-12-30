# constraints

## engine

- compile to WebGPU WGSL compute shaders whose combinational logic is levelized, branch-free and bit-sliced, `32` lanes to a `u32`, in Structure-of-Arrays buffers laid out so that neighboring lane words are read together.
- run many cycles in one GPU submission, and split a run only when it passes `4 × 10^9` gate evaluations of `32` lanes each, so that the driver does not stop it.
- default to WebGPU, with the CPU as a manual choice for comparison.
- keep the compiler and the engine free of the DOM, so that they embed in `owaveform` as its sweep and fault engine.

## page

- serve `viewer/` as static ES modules and Web Workers from any static host: no server, bundler or runtime dependency.
- keep the monochrome, high-contrast look of a bench instrument.

## verification

- hold every simulated bit to Icarus Verilog in CI, in both `2-state` and `4-state`, with no mismatch, as [differential-verification](behaviors/differential-verification.md) says.

## repository

- keep the top level to `owl/`, `src/`, `viewer/`, `tests/`, `examples/`, `docs/`, `README.md` and `LICENSE`.
- license under MIT.
