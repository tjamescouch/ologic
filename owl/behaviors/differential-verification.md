# differential-verification

how the simulator is held, bit for bit, to Icarus Verilog 13.0, to `owaveform`, and to itself on another backend.

## flow

1. Icarus Verilog runs the same design with the same stimulus, and every bit of every traced signal is compared at every cycle, just before the rising edge:
   - `40` designs: `17` that each exercise a part of the language, the `7` preset files and `16` from `sel2rtl`, in `2` or `3` lanes for `24` to `400` cycles
   - `600` random modules on every run, `400` in `4-state` and `200` in `2-state`, in lanes `0` and `33` for `16` cycles
2. `2-state` is compared with registers that start at `0` in both simulators. the `7` designs that make `x` or `z` are compared in `4-state` only.
3. at least `14` stuck-at faults are compared with the same faults built into the circuit and run in Icarus Verilog: the same outputs and the same cycle of detection.
4. WebGPU is compared with the CPU, word for word, on at least `27` designs in headless Chrome.
5. lanes are compared with the same lanes run alone, and beside neighbors given different stimulus.
6. the page is driven in headless Chrome with and without WebGPU: presets, edits, refusals, include files, sweeps, faults, shared addresses and a `.vcd` export read back.
7. where a checkout of `owaveform` is present, its own kernel simulates the designs it accepts, compared with `z` read as `x`, and its reader opens the exported `.vcd` files.

steps 1 to 6 run in CI, where a missing Icarus Verilog or WebGPU adapter fails the run.

## failure modes

- one differing bit fails the run, naming the module, signal, cycle, lane and both values.
- a latch whose enable comes through a wire, or an `always @*` block that reads its own variable before writing it, matches Icarus Verilog in both modes [not-implemented: `0` and `1` bits can differ, because Icarus Verilog's result depends on the order of its events]
- until those cases match, a design with one gets a warning that names the line and says results may differ from Icarus Verilog [not-implemented: the warning says only that the variable keeps its old value]
- an index wider than `32` bits: Icarus Verilog uses its low `32` bits; ologic uses all of them, so a read past the vector is `x`.
