# Reference

## What ologic simulates

Synthesizable Verilog-2005 with one clock. Each cycle runs in this order: the inputs change, the logic settles, every signal is sampled, the rising-edge registers update, the logic settles again, and the falling-edge registers update. The value shown for cycle `t` is the one sampled just before the rising edge. In a VCD file, cycle `t` starts at `t` × 10 ns.

- **2-state** has only 0 and 1, and registers without an initial value start at 0. Where Verilog would give `x` or `z` (reading outside a vector, dividing by 0, a bus nobody drives), 2-state has no right answer, so check such a design in 4-state. 2-state also warns about registers, latches and memories that have no initial value and for which it finds no reset. One line names those that are `x` for good in 4-state, such as `q <= q ^ a`. Another names those that are `x` until something writes them, such as a memory or a register with an enable. A register counts as reset when one 1-bit input, or a register with an initial value, sets it to a constant, and one that loads a known value at every clock edge is not named. Other resets are not recognised, such as one that passes through a register with no initial value, needs two inputs at once, or loads an input. Those registers are named too, since they also start at `x`. The variable of a `for` loop is named only if something outside the loop reads it. With about 250,000 bits of state this check can take several seconds, so the command line prints these warnings after the results.
- **4-state** follows Icarus Verilog 13.0, including `x` from unset registers, `z` on undriven nets and contention.

These are refused, with the line number: a second clock, a clock made by logic or by a register, `#` delays (a delay inside a nonblocking assignment is ignored with a warning), incomplete sensitivity lists, an asynchronous reset to a value that is not constant, `=` and `<=` mixed on one variable, `specify`, user-defined primitives, `defparam`, `real` and `$readmemh`. An `` `include `` needs its file: the command line looks next to the design, and on the page you open it with the design or after it. An error inside an included file names the file and gives the line of the `` `include ``. A combinational loop is refused with a `CombinationalLoopError` that lists the signals in it.

Functions and tasks are static unless they say `automatic`. A static local keeps its value from one call to the next, and from one cycle to the next when a clocked block calls it. `--param NAME=VALUE` and the JavaScript `params` option take a full integer, not only 32 bits.

### Where it can differ from Icarus

- An expression with an unsized number is worked out at the width it is assigned to when that is narrower. Only `x` bits can differ.
- An index wider than 32 bits is used whole, so it reads `x` past the end of the vector. Icarus uses its low 32 bits.
- `always @*` in Icarus waits for an event. ologic models the usual cases. It can differ for latches whose enable comes through a wire or from a register with an asynchronous reset, and for blocks that read their own variable before writing it, since the order of those events is Icarus's own. ologic warns about each of these and names the line.

## Stimulus

Comments in the source say what drives each input. Without one, an input whose name looks like a reset is held active for 2 cycles and every other input is random.

```verilog
// @clock clk
// @stim start pulse 1
// @stim mode  list 0 1 2'bzz
```

| Kind | What the input gets |
| --- | --- |
| `random [every K]` | new random bits every cycle, or every K cycles |
| `rare N` | each bit is 1 about once in 2^N cycles |
| `seed` | random bits that differ by lane and never change |
| `lane [shift]` | the lane number, shifted right |
| `const V` | one value |
| `pulse N`, `pulse_n N` | active for N cycles, then inactive; `pulse_n` is active low |
| `count [every K]` | a counter |
| `list V…`, `loop V…` | the values in turn, then the last one held, or from the start again |
| `data` | words the caller supplies, from JavaScript only |

Random bits are a hash of the seed, lane, cycle and bit, so any lane can be replayed alone and gives the same bits on any backend.

## Assertions and faults

A 1-bit signal named `assert_…` fails in a lane when it is 0. A wider one is not checked, and a warning says so. In 4-state, one that is `x` or `z` is reported apart as unknown, with its lanes and first cycle. It has neither passed nor failed. Before reset most registers are `x`, so start the expression with `rst ||` to leave reset out.

`ologic run` exits with 2 when an assertion fails, and with 3 when none fails but one is unknown.

A fault campaign holds one signal bit at 0 or 1 in each lane, with the same stimulus in every lane. Each 32-bit word holds 31 faults and one fault-free lane to compare with. A fault is detected when a top-level output differs from the fault-free lane and both values are known. Every bit of every signal gets both faults, memories and integers included and clocks left out. One run holds up to 63,488 faults, and a design with more takes several runs. From JavaScript, `runFaults(sim, batch, cycles)` does all of them.

Fault coverage, divergence and ensemble statistics watch every top-level output.

## The page

- Click a signal in the tree to pin it. Arrow keys walk the tree.
- Click the waveform to place cursor A, and Shift-click for cursor B. Arrow keys move a focused cursor.
- An edit keeps pins, zoom and cursors. If the edit is refused, the last good waveform stays, dimmed.
- **Open file** takes a VCD waveform, or a design together with the files it includes. You can also drop them on the page.
- **Share** puts the design, its included files and the settings in the address, after `#`, so they are not sent to a server.
- The selected lane is replayed on the CPU first, so its waveform appears at once. When the GPU driver takes longer than a quarter of a second to build the shader, small runs also show the CPU's result until WebGPU is ready. The badge at the bottom says which backend you are looking at.

## JavaScript

```js
import { compileVerilogToNetlist, compileSimulator, emitWGSLSimulator, runParallelSimulation } from './viewer/sim.mjs';

const netlist = compileVerilogToNetlist(source, 'top', { states: 2 });
const { code, manifest } = emitWGSLSimulator(netlist, { states: 2 });
const sim = compileSimulator(netlist, { states: 2 });
const run = await runParallelSimulation(sim, { lanes: 65536, seed: 1 }, 100);
run.text('count', 5, 20);        // signal, lane, cycle
```

`runParallelSimulation` uses WebGPU and falls back to the CPU; `run.backend` says which it used and `run.fallback` why. `backend: 'cpu'` or `'webgpu'` in the second argument forces one. Traces are kept for the lanes in `traceGroup` and `traceGroups`, in groups of 32.

`viewer/vcd.mjs` has `writeVcd` and `readVcd`, and `words`, which splits memories into signals named `m[0]`, `m[1]` and so on. The page and `--vcd` both export memories that way.

GEPS counts one gate in one lane for one cycle as one evaluation.
