# differential-verification

every verilog operator, 4-state transition, sequential register update, and parallel wgsl lane is verified bit-exact against icarus verilog (`iverilog`) and cpu reference execution in CI.

## flow

1. unit tests verify topological DAG levelization, combinational loop refusal, signed/unsigned arithmetic, part-selects, `4-state` `X/Z` propagation, and `generate` elaboration across a suite of >= 25 combinational, sequential, FSM, memory, and `sel2rtl`-generated Verilog designs.
2. differential oracle tests simulate every benchmark design and seeded stimulus deck in both `ologic` (WGSL / JS `u32` bit-parallel engine) and Icarus Verilog (`iverilog` + `vvp` `.vcd` dump), asserting **100% bit-for-bit equality on every probed wire and register at every clock cycle**.
3. multi-lane invariance tests assert that lane `k` (`0 <= k < 65536`) packed inside `u32` bit-offset `k % 32` produces the exact same bit trace regardless of what stimulus or fault masks run concurrently in neighboring bit-lanes.
4. headless browser tests boot `viewer/index.html`, verify `0` console/page errors, switch presets, run a parallel sweep and fault-coverage pass, inspect `[data-signal]` ARIA attributes, and verify round-trip `.vcd` export.

## failure modes

- **single-bit oracle divergence**: CI fails immediately and prints the offending module, signal name, clock cycle, lane index, `ologic` bit value, and `iverilog` reference bit value.
