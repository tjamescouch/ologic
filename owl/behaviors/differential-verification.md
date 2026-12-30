# differential-verification

how the simulator is held, bit for bit, to Icarus Verilog 13.0, to `owaveform`, and to itself on another backend.

## flow

1. the engine and language suites check levels, combinational loop refusal, multi-file includes, signed and unsigned arithmetic, part-selects, `x` and `z`, `generate`, fault campaigns, the CLI, a `.vcd` file read back as written, and WGSL emission under `50 ms` once warm for every preset [partial: CI allows `200 ms`].
2. Icarus Verilog runs the same design with the same stimulus, and every bit of every traced signal is compared at every cycle, just before the rising edge, on both backends [partial: the CPU backend is compared; WebGPU is held to it by step 5]:
   - `40` designs in both `2-state` and `4-state`: `17` that each exercise a part of the language, the `7` preset files and `16` from `sel2rtl`, in `2` or `3` lanes for `24` to `400` cycles [partial: the `7` designs that make `x` or `z` are compared in `4-state` only]
   - `600` random modules on every run, `400` in `4-state` and `200` in `2-state`, in lanes `0` and `33` for `16` cycles
3. in `2-state`, registers without an initial value start at `0` in both simulators.
4. at least `14` stuck-at faults are compared with the same faults built into the circuit and run in Icarus Verilog: the same outputs and the same cycle of detection.
5. WebGPU is compared with the CPU, word for word, on every design and random module of step 2 in headless Chrome [partial: `27` of them in CI, `64` on a machine with a GPU].
6. every lane from `0` to `65,535` gives the same bits alone, beside other lanes, and beside neighbors with different stimulus or faults [partial: the suite compares lanes up to `2,079`].
7. the page is driven in headless Chrome with and without WebGPU: no console errors, presets, edits, refusals, include files, sweeps, faults, ARIA attributes, shared addresses and a `.vcd` export read back.
8. `owaveform`'s own kernel simulates the same designs, compared with `z` read as `x`, and its reader opens the exported `.vcd` files [partial: not run in CI, and `owaveform` refuses some of the designs].

a missing Icarus Verilog or WebGPU adapter fails the CI run.

## failure modes

- one differing bit fails the run, naming the module, signal, cycle, lane and both values.
- these match Icarus Verilog in both modes [not-implemented: `0` and `1` bits can differ]:
  - a latch whose enable comes through a wire, or from a register with an asynchronous reset
  - an `always @*` block that reads its own variable before writing it
  - an `always @*` block that reads nothing, which never runs in Icarus Verilog [partial: matches in `4-state`; in `2-state` ologic runs it]
- until those cases match, a design with one gets a warning that names the line and says results may differ from Icarus Verilog [not-implemented: a latch or a block that reads itself is warned about only as keeping its old value, and a block that reads nothing only as never running in Verilog]
- an index wider than `32` bits reads the same bit as Icarus Verilog, which uses its low `32` bits [not-implemented: ologic uses every bit, so it reads `x` in `4-state` and `0` in `2-state`]
