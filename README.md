# ologic

Zero-backend GPGPU Verilog & gate-level digital logic simulator and phosphor waveform analyzer in the browser — compiling synthesizable RTL and `sel2rtl` designs into levelized bit-parallel WebGPU WGSL compute kernels across up to 65,536 simultaneous stimulus/fault lanes.

## Specification (`owl/`)

This repository is specified first in [OWL](https://github.com/tjamescouch/owl):

- [`owl/product.md`](owl/product.md) — system overview
- [`owl/components/verilog-frontend-and-netlist.md`](owl/components/verilog-frontend-and-netlist.md) — IEEE 1364-2005 synthesizable Verilog parser, combinational DAG levelizer, and synchronous register partitioner
- [`owl/components/wgsl-bitparallel-engine.md`](owl/components/wgsl-bitparallel-engine.md) — WebGPU WGSL `u32` bit-plane (`2-state` high-throughput & `4-state` `0/1/X/Z` dual-plane) SIMD/GPGPU simulation engine across 65,536 stimulus, seed, or stuck-at fault lanes
- [`owl/components/logic-waveform-workbench.md`](owl/components/logic-waveform-workbench.md) — zero-backend browser RTL editor, multi-lane phosphor logic-analyzer oscilloscope, fault/coverage heatmap, `.vcd` import/export, and ARIA signal tree
- [`owl/behaviors/compile-and-sweep.md`](owl/behaviors/compile-and-sweep.md) — editing RTL, compiling levelized WGSL compute shaders in-browser, and sweeping thousands of test vectors in real time
- [`owl/behaviors/differential-verification.md`](owl/behaviors/differential-verification.md) — bit-exact cycle-by-cycle parity against Icarus Verilog (`iverilog`) and `owaveform`
- [`owl/constraints.md`](owl/constraints.md) — zero-backend static Pages stack, GPGPU data-parallel layout, and bit-exact determinism rules

## License

[MIT](LICENSE).
