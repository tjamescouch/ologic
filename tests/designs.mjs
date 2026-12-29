// The designs held against Icarus Verilog: small ones that each exercise a part of the language, the page's presets, and
// sel2rtl's output as it was written.
import { readFileSync, readdirSync } from 'node:fs';
import { ROOT } from './chrome.mjs';
const read = p => readFileSync(`${ROOT}/${p}`, 'utf8'), D = (name, source, more = {}) => ({ name, source, cycles: 40, lanes: [0, 5, 37], ...more });

// states: [4] marks designs that make x or z, by dividing by 0 or reading outside a vector for example; 2-state has no value for it.
export const LANGUAGE = [
  D('signed arithmetic', `module t(input clk, input signed [7:0] a, input signed [5:0] b, input [7:0] c, output signed [15:0] p, output signed [8:0] s, output lt, output ult, output signed [7:0] sh, output [15:0] mix);
  assign p = a * b, s = a + b, lt = a < b, ult = a < c, sh = a >>> 2, mix = a * c + b; endmodule`),
  D('divide and power', `module t(input clk, input [7:0] a, input [3:0] b, input signed [6:0] c, output [7:0] q, r, output signed [6:0] sq, sr, output [11:0] pw); assign q = a / b, r = a % b, sq = c / $signed(b), sr = c % 7'sd5, pw = b ** 3; endmodule`, { states: [4] }),
  D('selects and concatenation', `module t(input clk, input [31:0] a, input [4:0] i, input [2:4] m, output [7:0] up, down, output bit1, output [15:0] cat, output reg [31:0] w); assign up = a[i +: 8], down = a[i -: 8], bit1 = a[i], cat = {{4{m[2]}}, m, a[7:4], {2{m[3:4]}}, 1'b1};
  always @* begin w = a; w[i] = ~a[0]; w[15 -: 4] = m; end endmodule`, { states: [4] }),
  D('unknown bits', `module t(input clk, input [3:0] a, b, input s, output [3:0] m, n, output eq, ceq, output r1, r2, output reg [1:0] f, output [4:0] sum);
  // @stim a loop 4'b01xz 4'b1010 4'bzzzz 4'bx000 4'b0110
  // @stim b loop 4'b0011 4'bxx01 4'b1010
  // @stim s loop 1'bx 1 0 1'bz
  assign m = s ? a : b, n = a & b | ~a, eq = a == b, ceq = a === b, r1 = &a, r2 = |b, sum = a + b; always @* if (a[0]) f = 1; else f = 2; endmodule`, { states: [4] }),
  D('case kinds', `module t(input clk, input [3:0] a, input [1:0] s, output reg [3:0] y, z, w); always @* begin case (s) 0: y = a; 1, 2: y = ~a; default: y = 0; endcase
  casez (a) 4'b1???: z = 8; 4'b01??: z = 4; 4'b001?: z = 2; default: z = {3'b0, a[0]}; endcase casex (a) 4'b1xx0: w = 1; 4'bx11x: w = 2; default: w = 3; endcase end endmodule`),
  D('loops, functions and tasks', `module t(input clk, input [15:0] a, output reg [4:0] ones, output [15:0] rev, output reg [7:0] hi, lo); integer i; always @* begin ones = 0; for (i = 0; i < 16; i = i + 1) ones = ones + a[i]; end
  function [15:0] flip(input [15:0] v); integer k; for (k = 0; k < 16; k = k + 1) flip[k] = v[15 - k]; endfunction assign rev = flip(a);
  task split(input [15:0] v, output [7:0] p, q); begin p = v[15:8]; q = v[7:0]; end endtask always @* split(a + 16'd3, hi, lo); endmodule`, { skip: s => ['i', 'k'].includes(s.name) }),
  D('generate', `module cell1 #(parameter K = 0)(input a, b, output y); generate if (K == 0) assign y = a & b; else if (K == 1) assign y = a | b; else assign y = a ^ b; endgenerate endmodule
  module t(input clk, input [8:0] a, b, output [8:0] y); genvar g; generate for (g = 0; g < 9; g = g + 1) begin : c cell1 #(.K(g % 3)) u(a[g], b[g], y[g]); end endgenerate endmodule`),
  D('gates and instance arrays', `module inv(input a, output y); not (y, a); endmodule
  module t(input clk, input [3:0] a, b, input e, output [3:0] y, n, output x, output tri1out); inv u[3:0](.a(a), .y(n)); and g0(y[0], a[0], b[0]); nor g1(y[1], a[1], b[1], e); xnor g2(y[2], a[2], b[2]); buf g3(y[3], a[3]); xor (x, a[0], a[1], a[2], a[3]); bufif1 (tri1out, a[0], 1'b1); endmodule`),
  D('memory', `module t(input clk, input we, input [2:0] wa, ra, input [7:0] d, output reg [7:0] q, output [7:0] now); reg [7:0] m [0:7]; integer i; initial for (i = 0; i < 8; i = i + 1) m[i] = i * 3; assign now = m[ra]; always @(posedge clk) begin if (we) m[wa] <= d; q <= m[ra]; end endmodule`),
  D('state machine', `module t(input clk, rst, go, stop, output reg [1:0] st, output busy); localparam I = 0, R = 1, W = 2; reg [1:0] nx; reg [3:0] n; always @* begin nx = st; case (st) I: if (go) nx = R; R: if (stop) nx = W; W: if (n == 5) nx = I; default: nx = I; endcase end
  always @(posedge clk) if (rst) begin st <= I; n <= 0; end else begin st <= nx; n <= st == W ? n + 1 : 0; end assign busy = st != I; endmodule`),
  D('asynchronous reset', `module t(input clk, rst_n, input [3:0] d, output reg [3:0] q, output reg [7:0] c); always @(posedge clk or negedge rst_n) if (!rst_n) q <= 4'h9; else q <= q + d; always @(posedge clk or negedge rst_n) if (~rst_n) c <= 0; else if (d[0]) c <= c + 1; endmodule`),
  D('both clock edges', `module t(input clk, input [3:0] d, output reg [3:0] p, n, both); always @(posedge clk) p <= d; always @(negedge clk) n <= p; always @(posedge clk) both <= n ^ p; endmodule`),
  D('blocking and nonblocking', `module t(input clk, input [3:0] d, output reg [3:0] a, b, c, s); reg [3:0] v; always @(posedge clk) begin v = d + 1; v = v ^ a; a <= b; b <= c; c <= v; end always @(posedge clk) begin s <= 1; if (d[1]) s <= d; end endmodule`),
  D('latch', `module t(input clk, input en, input [3:0] d, output reg [3:0] q); always @* if (en) q = d; endmodule`, { states: [4] }),
  D('tri-state', `module t(input clk, input [1:0] e, input [3:0] a, b, output [3:0] y, inout [3:0] io); assign y = e[0] ? a : 4'bz, y = e[1] ? b : 4'bz; assign io = e == 3 ? a : 4'bz; endmodule`, { states: [4] }),
  D('macros', "`define W 6\n`define MAX(a, b) ((a) > (b) ? (a) : (b))\n`ifdef NOPE\nmodule wrong; endmodule\n`else\nmodule t(input clk, input [`W-1:0] a, b, output [`W-1:0] y); assign y = `MAX(a, b); endmodule\n`endif\n"),
  D('hierarchical reads', `module sub(input clk, input d, output reg q); reg [3:0] h; always @(posedge clk) begin h <= {h[2:0], d}; q <= ^h; end endmodule module t(input clk, input d, output q, output [3:0] peek); sub u(clk, d, q); assign peek = u.h; endmodule`),
];
export const PRESETS = readdirSync(`${ROOT}/viewer/presets`).filter(f => f.endsWith('.v')).map(f => D(f, read(`viewer/presets/${f}`), { cycles: f === 'uart.v' ? 400 : 100, lanes: [0, 37], states: f === 'tristate_bus.v' ? [4] : [2, 4] }));
const counts = '1 '.repeat(12);
export const SEL2RTL = readdirSync(`${ROOT}/examples/sel2rtl`).filter(f => f.endsWith('.v')).map(f => D(f, read(`examples/sel2rtl/${f}`), f === 'annealer.v'
  // The 16x16 annealer as published, at N = 6 with the tables its gen.py writes. Its row index runs past the grid, which reads x: only 4-state can match.
  ? { cycles: 220, lanes: [0, 9], states: [4], params: { N: 6 }, files: { 'tables.vh': read('examples/sel2rtl/tables.vh') }, stimulus: { jload: `list 0 0 0 ${counts}0`, start: `list ${'0 '.repeat(16)}1 0`, runs: 'const 1', sweeps: 'const 1' }, expect: r => r.run.text('done', 0, 219) === '1' }
  : { cycles: 24, lanes: [0, 7, 33] }));
