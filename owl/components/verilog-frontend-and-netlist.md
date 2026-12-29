# verilog-frontend-and-netlist

parses synthesizable IEEE 1364-2005 Verilog into a flattened, topologically levelized synchronous gate-and-word DAG ready for branch-free GPGPU execution.

## state

- parsed design: module ports, parameter bindings, wire and `reg` bit-widths (signed and unsigned vectors), continuous `assign` expressions, combinational `always @(*)` blocks, clocked `always @(posedge clk)` / `negedge` state elements, and synchronous memory arrays [not-implemented: greenfield spec]
- levelized netlist: combinational nodes partitioned by topological depth (`level 0 .. L-1`) so every node within a depth level evaluates independently in parallel, plus a clean next-state register vector $s_{t+1} = F(s_t, x_t)$ [not-implemented: greenfield spec]

## capabilities

- parse synthesizable Verilog-2005 modules (including multi-module instantiations, `generate` blocks, bitwise/arithmetic/shift/ternary operators, concatenations, part-selects, and `case`/`if-else` trees) directly in the browser with zero backend compiler [not-implemented: greenfield spec]
- ingest `sel2rtl`-emitted Verilog (such as the checkerboard Ising spin-glass annealer, fixed-point filters, and pipelined datapaths) unmodified [not-implemented: greenfield spec]
- detect combinational feedback loops at compile time and refuse them with a named `CombinationalLoopError` listing the exact signal cycle [not-implemented: greenfield spec]
- pack multi-bit buses and bit-sliced primitives into Structure-of-Arrays (`SoA`) 32-bit word layouts aligned for coalesced WebGPU storage-buffer reads [not-implemented: greenfield spec]

## interfaces

exposes:
- `compileVerilogToNetlist(source, topModule)` - parses, elaborates, flattens, and topologically levelizes Verilog source or throws a line-numbered `VerilogSyntaxError` / `CombinationalLoopError` [not-implemented: greenfield spec]

## invariants

- topological level assignment guarantees every input of a node at level $k$ lies strictly in primary inputs, current-cycle flip-flop outputs, or combinational levels $< k$
- unsupported event-driven unsynthesizable constructs (such as arbitrary `#delay` race schedules outside testbench stimulus headers) raise an explicit diagnostic naming the line and construct rather than silently mis-simulating
