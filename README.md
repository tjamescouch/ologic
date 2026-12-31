# ologic

[![Waveforms of an Ising annealer simulated across 4,096 lanes, with the share of lanes that reached the ground state](viewer/hero.png)](https://tjamescouch.github.io/ologic/)

**[Open it in your browser](https://tjamescouch.github.io/ologic/)**

Zero-backend GPGPU Verilog & gate-level digital logic simulator and phosphor waveform analyzer in the browser — compiling synthesizable RTL and `sel2rtl` designs into levelized bit-parallel WebGPU WGSL compute kernels across up to 65,536 simultaneous stimulus/fault lanes.

## Run it

You need Node 22 or later and nothing else; there is nothing to install or build.

```bash
node src/ologic.mjs serve
```

Then open http://127.0.0.1:8080. Pick a design from the menu or type your own. The page uses WebGPU where the browser has it and the CPU where it does not, and the badge at the bottom says which.

The command line runs the same engine on the CPU:

```bash
node src/ologic.mjs run viewer/presets/fifo.v --lanes 1024 --vcd fifo.vcd
```

```bash
node src/ologic.mjs faults viewer/presets/lfsr_crc.v --states 2 --cycles 72
```

[docs/REFERENCE.md](docs/REFERENCE.md) covers the supported Verilog, stimulus comments, assertions, faults and the JavaScript interface.

## What was checked

The tests need Icarus Verilog 13.0 and Chrome:

```bash
node --test tests/*.test.mjs
```

| Check | Result |
| --- | --- |
| 40 designs against Icarus Verilog, every signal at every cycle: 17 small ones, 7 presets and 16 from sel2rtl | no differences |
| 4,800 random modules against Icarus Verilog (the suite runs 600) | no differences |
| WebGPU against the CPU, 64 designs on an Apple GPU and 27 on Chrome's software adapter | no differences |
| 14 or more stuck-at faults against the same faults built into the circuit and run in Icarus | same values, same detection cycle |
| Designs that owaveform's simulator accepts | no differences, treating `z` as `x` |
| The page, driven in Chrome with and without WebGPU | every check passes, no console errors |

Designs that produce `x` or `z` are compared in 4-state only, because 2-state has no value for them. The owaveform comparison needs a checkout of it, so CI does not run it; [the test](tests/owaveform.test.mjs) says how.

Speed on an Apple GPU, with 65,536 lanes for 64 cycles. GEPS is billions of gate evaluations a second, counting each lane:

| Design | Gates | WebGPU | CPU, one thread | Shader build |
| --- | --- | --- | --- | --- |
| 32-bit ALU | 1,225 | 1,253 GEPS | 30 GEPS | 0.5 s |
| 8-tap filter (`fir8`) | 1,770 | 1,217 GEPS | 88 GEPS | 0.03 s |
| Wallace-tree MAC | 854 | 874 GEPS | 45 GEPS | 0.5 s |
| Ising annealer | 12,263 | 479 GEPS | 46 GEPS | 9.4 s |

These are single runs. The operating system caches built shaders, so a build time can be much shorter the second time.

## Known limits

- One clock for each design. Other constructs that are refused are listed in the reference; each refusal names its line.
- The GPU driver builds large shaders slowly the first time: about 14 seconds for 12,000 gates, and one to two minutes for sel2rtl's 16×16 annealer (36,000 gates) in 2-state, longer in 4-state. The page shows the CPU's result meanwhile when the run is small enough, and choosing the CPU backend skips the wait.
- `always @*` blocks that depend on the order of events can differ from Icarus in a few cases, listed in the reference.
- VCD files were not opened in GTKWave.

## Further reading

[The stackification of silicon](docs/STACKIFICATION.md): a name for chips growing upwards, and what it means for this simulator.

## Specification (`owl/`)

This repository is specified first in [OWL](https://github.com/tjamescouch/owl). A `[partial: …]` note there marks what falls short:

- [`owl/product.md`](owl/product.md) — system overview
- [`owl/components/verilog-frontend-and-netlist.md`](owl/components/verilog-frontend-and-netlist.md) — IEEE 1364-2005 synthesizable Verilog parser, combinational DAG levelizer, and synchronous register partitioner
- [`owl/components/wgsl-bitparallel-engine.md`](owl/components/wgsl-bitparallel-engine.md) — WebGPU WGSL `u32` bit-plane (`2-state` high-throughput & `4-state` `0/1/X/Z` dual-plane) SIMD/GPGPU simulation engine across 65,536 stimulus, seed, or stuck-at fault lanes
- [`owl/components/logic-waveform-workbench.md`](owl/components/logic-waveform-workbench.md) — zero-backend browser RTL editor, multi-lane phosphor logic-analyzer oscilloscope, fault/coverage heatmap, `.vcd` import/export, and ARIA signal tree
- [`owl/behaviors/compile-and-sweep.md`](owl/behaviors/compile-and-sweep.md) — editing RTL, compiling levelized WGSL compute shaders in-browser, and sweeping thousands of test vectors in real time
- [`owl/behaviors/differential-verification.md`](owl/behaviors/differential-verification.md) — bit-exact cycle-by-cycle parity against Icarus Verilog (`iverilog`) and `owaveform`
- [`owl/constraints.md`](owl/constraints.md) — zero-backend static Pages stack, GPGPU data-parallel layout, and bit-exact determinism rules

## License

[MIT](LICENSE).
