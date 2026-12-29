# verilog-frontend-and-netlist

synthesizable IEEE 1364-2005 Verilog parser, multi-file include resolver, hierarchy flattener, and topological gate-and-word DAG levelizer for branch-free GPGPU execution.

## state

- parsed design: module ports, parameter bindings, wire and `reg` bit-widths (signed and unsigned vectors), continuous `assign` expressions, combinational `always @(*)` blocks, clocked `always @(posedge clk)` / `negedge` state elements with optional asynchronous resets, and unpacked register-expanded memory arrays [partial: each design is driven by a single synchronous clock domain; secondary clocks are refused by name]
- levelized netlist: combinational nodes partitioned by topological depth (`level 0 .. L-1`) so every node within a depth level evaluates independently in parallel, paired with a next-state register transition vector

## capabilities

- parse synthesizable Verilog-2005 modules (including multi-file `` `include `` headers, multi-module instantiations, `generate` blocks, functions, bitwise/arithmetic/shift/ternary operators, concatenations, part-selects, and `case`/`if-else` trees) directly in the browser and Node CLI with zero backend compiler
- ingest `sel2rtl`-emitted Verilog modules and lookup-table `.vh` includes (including the `6x6` checkerboard Ising spin-glass annealer, fixed-point filters, and MPC/QP datapaths) unmodified across both the CLI and the browser page
- detect combinational feedback loops at compile time and refuse them with a named loop diagnostic listing the exact signal cycle
- pack multi-bit buses and bit-sliced primitives into Structure-of-Arrays (`SoA`) 32-bit word layouts aligned for coalesced WebGPU storage-buffer reads
- partition multiple asynchronous or rationally related clock domains and lower synchronous `DP16KD` block-RAM arrays directly to indexed GPU word storage without unrolling memory words into combinational multiplexer trees [not-implemented: multi-clock domain and synchronous DP16KD block-RAM array lowering in bit-parallel WGSL]

## interfaces

exposes:
- Verilog-to-levelized-netlist compiler accepting primary source, optional companion `` `include `` file map, top-module override, parameter overrides, and `2-state` / `4-state` selection, or throwing a file- and line-numbered diagnostic

## invariants

- topological level assignment guarantees every input of a node at level `k` lies strictly in primary inputs, current-cycle flip-flop outputs, or combinational levels `< k`
- unsupported event-driven or unsynthesizable constructs (such as intra-assignment `#` delays outside clocked NBAs, secondary clocks, or `real` variables) raise a line-numbered refusal naming the file and construct rather than mis-simulating
