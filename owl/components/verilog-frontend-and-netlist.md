# verilog-frontend-and-netlist

compiles synthesizable IEEE 1364-2005 Verilog and its include files into one flattened, levelized gate graph, or refuses it by name and line.

## state

- parsed design: modules, ports, parameters, signed and unsigned vectors, nets, `reg` variables and memories
- levelized netlist: gates grouped by depth, so that the gates of one level depend only on lower levels, and the next value of every register

## capabilities

- accept, in the browser and in the Node CLI:
  - structure: module hierarchy, parameters, instance arrays, `generate` `for`, `if` and `case`, functions, tasks, hierarchical reads, gate primitives, and `` `include ``, `` `define `` and `` `ifdef ``
  - logic: every Verilog-2005 operator on signed and unsigned vectors, part-selects, concatenation, `case`, `casez`, `casex`, loops that unroll at compile time, and `**` with a constant exponent or base 2
  - storage: `always @(posedge)` and `@(negedge)` registers, asynchronous resets to a constant, latches, memories, `initial` values, tri-state and multiply driven nets
- compile `sel2rtl`'s Verilog and its lookup-table includes unmodified
- refuse, naming the construct:
  - clocks: a second clock, and a clock made by logic or by a register
  - timing: `#` delays, except inside a nonblocking assignment to a register, where the delay is ignored with a warning; event controls inside a procedure; `specify`; `wait`; `fork`; `forever`
  - processes: an incomplete sensitivity list, an asynchronous reset to a value that is not constant, `=` and `<=` mixed on one variable, and a loop whose end depends on a signal
  - types and primitives: `real`, `time`, `event`, `trireg`, user-defined primitives, transistor switches, drive strengths, `defparam`, `force` and `disable`
  - system calls: `$readmemh`, `$readmemb`, `$random` and `$time`; `$display` and its kind are ignored with a warning
- refuse a combinational loop, listing the signals on it in order; a ripple through the bits of one vector is not a loop
- hold up to 262,144 signal bits in a design [partial: one 131,072-bit shift register overflows the compiler's stack and is refused with no line or name; 120,000 bits compile]
- show every signal of a design in traces and in the oracle comparison [partial: a memory over 4,096 bits is simulated but left out, without a warning]
- simulate several asynchronous or rationally related clock domains, and the crossings between them, in one design [not-implemented: every register runs from one clock]
- simulate synchronous dual-port `DP16KD` block RAM as indexed memory in the GPU, not as registers behind multiplexers [not-implemented: every memory bit is a register]

## interfaces

exposes:
- a compiler that takes Verilog source, include files, a top module, parameter values and `2-state` or `4-state`, and returns a levelized netlist with its warnings [partial: the CLI accepts `--states 3` and runs it as 2-state]

## invariants

- every input of a gate at level `k` is a primary input, a register's current value, or a gate below level `k`
- every refusal names its line; an error inside an include file names the file and the line of its `` `include ``
- a construct outside the accepted subset is refused, never simulated wrongly [partial: the event-order cases in [differential-verification](../behaviors/differential-verification.md) compile and can differ from Icarus Verilog]
