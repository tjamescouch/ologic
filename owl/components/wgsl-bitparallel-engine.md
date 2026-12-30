# wgsl-bitparallel-engine

runs a levelized netlist in up to `65,536` lanes at once on WebGPU, or on the CPU with the same result; a lane is one independent simulation of the whole design.

## state

- one bit of one signal in `32` lanes is one `u32` word: a value word in `2-state`, and a value word and an unknown word in `4-state`
- per lane: input stimulus, or one stuck-at fault
- per run: traces of the chosen lanes at every cycle, and counts of ones and unknowns over all lanes for every top-level output [partial: outputs past `512` bits in all are left out, without a warning]

## capabilities

- step a cycle in this order: inputs change, logic settles, every signal is sampled, rising-edge registers load, logic settles, falling-edge registers load
- `2-state`: `0` and `1` only; a register without an initial value starts at `0`
- `4-state`: `0`, `1`, `x` and `z` as IEEE 1364 defines them and Icarus Verilog gives them; a register without an initial value starts at `x`, an undriven net is `z`, and drivers that disagree give `x`
- warn, in `2-state`, about each signal that `4-state` would make `x` or `z` [not-implemented: an out-of-range read, a division by zero and an undriven net read `0` with no warning]
- drive each input from its `// @stim` comment; without one, an input named like a reset is active for `2` cycles and every other input is random
- run `1` to `65,536` lanes; any other number is refused
- run as many cycles as the GPU's buffers hold, and refuse more by naming the buffer; the page offers up to `16,384` cycles and the CLI up to `1,000,000`
- sweep inputs, random seeds and faults by lane [partial: a Verilog `parameter` is fixed when the design compiles]
- hold each bit of each named signal at `0` and at `1`: one fault to a lane, the same stimulus in every lane, and one fault-free lane in every `32` [partial: clocks, integers and memories get no faults]
- report a fault as detected when a top-level output differs from the fault-free lane and both values are known, and as possible when it only makes an output unknown
- cover every fault of a design in one campaign [partial: a run holds `63,488` faults; the rest are counted and reported as not simulated]
- fail a lane at the first cycle where a 1-bit signal named `assert_…` is `0`
- report an assertion that is `x` in `4-state` apart, as unknown, with its lane and first cycle: neither a pass nor a failure, and a run with unknowns is never reported as clean [not-implemented: an `x` assertion passes silently]

## interfaces

exposes:
- a WGSL shader and the layout of its buffers for any netlist
- a run on WebGPU by default, or on the CPU by choice or when WebGPU fails, returning traces, assertion results, fault coverage and gate evaluations per second (`GEPS`: one gate, one lane, one cycle)
- the Node CLI `src/ologic.mjs run | wgsl | faults | serve`, which simulates on the CPU and exits with `2` when an assertion fails and `1` when a design is refused

depends on:
- [verilog-frontend-and-netlist](verilog-frontend-and-netlist.md) for the levelized netlist

## invariants

- WebGPU and the CPU produce the same words: traces, statistics, assertion and fault flags, and final registers, in `2-state` and `4-state`
- a lane depends only on the design, the seed, its number and its own stimulus or fault, never on the other lanes or how many run; it can be replayed alone
- the shader's logic between the inputs and the sample has no `if`, `switch`, `for` or `while`
