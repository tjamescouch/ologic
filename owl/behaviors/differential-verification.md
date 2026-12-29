# differential-verification

continuous oracle verification holding every Verilog operator, 4-state transition, sequential register update, and parallel WGSL bit-lane bit-exact against Icarus Verilog (`iverilog`), `owaveform`, and CPU reference execution.

## flow

1. unit suites verify topological DAG levelization, combinational loop refusal, multi-file `` `include `` resolution, signed and unsigned arithmetic, part-selects, `4-state` `X/Z` propagation, `generate` elaboration, `< 50 ms` warm WGSL emission across presets, and VCD round-tripping across combinational, sequential, FSM, memory, tri-state, and `17` `sel2rtl`-emitted designs.
2. differential fuzz and corpus suites simulate randomized multi-seed designs, built-in presets, and `sel2rtl` designs across both [wgsl-bitparallel-engine](../components/wgsl-bitparallel-engine.md) (`2-state` and `4-state`) and Icarus Verilog (`iverilog` + `vvp`), asserting `0` bit mismatches on every probed wire and register at every clock cycle, with secondary 4-state cross-checks against `owaveform`.
3. multi-lane isolation checks assert that lane `k` (`0 <= k < 65536`) packed at `u32` bit offset `k % 32` produces an identical bit trace regardless of concurrent stimulus vectors or stuck-at fault masks in neighboring bit-lanes.
4. headless Chrome WebGPU and UI suites boot `viewer/index.html`, verify zero console errors, test WebGPU-vs-CPU bit parity, switch presets, open multi-file designs with includes, run parallel ensemble and stuck-at fault sweeps, inspect ARIA signal attributes, and verify `.vcd` export and re-import.

## failure modes

- single-bit oracle divergence: test suite fails immediately reporting the module, signal path, clock cycle, lane index, simulated bit value, and `iverilog` reference bit value.
