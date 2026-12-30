// 6x6 checkerboard Ising spin glass annealer, one replica per lane.
// Adapted from sel2rtl's spin-annealer (rtl/annealer.v, origin: written by Claude Opus 5.6, 2026-12-28; MIT). The heat-bath
// update, the shared generators and the temperature table are the same; here each lane loads its own seed and the
// couplings are constants, so that thousands of replicas of one problem cool side by side.
module ising #(
  parameter N = 6,
  parameter [N*N-1:0] JR = 36'h05425b7b2, JD = 36'h0fbb3e84e,    // 1 = the bond to the right, or below, wants opposite spins
  parameter GROUND = 62                                       // most bonds any state satisfies, of 2*N*N = 72
) (
  input  wire           clk, rst,
  input  wire [31:0]    seed,
  output reg  [N*N-1:0] s,
  output wire [6:0]     satisfied,
  output wire           at_ground, assert_bound
);
  // @clock clk
  // @stim rst pulse 1
  // @stim seed seed
  localparam M = N*N, LEVELS = 48;
  reg         phase, started;
  reg  [5:0]  level;
  reg  [15:0] q2, q4;              // chance of going against a field of 2 and of 4, out of 65536
  wire [M-1:0] nxt, ini, okr, okd;

  function [31:0] q_table(input [5:0] l);
    case (l)
      6'd0: q_table = {16'd26300, 16'd20318};  6'd1: q_table = {16'd23461, 16'd15543};
      6'd2: q_table = {16'd20766, 16'd11603};  6'd3: q_table = {16'd18246, 16'd8492};
      6'd4: q_table = {16'd15923, 16'd6120};  6'd5: q_table = {16'd13809, 16'd4360};
      6'd6: q_table = {16'd11909, 16'd3080};  6'd7: q_table = {16'd10219, 16'd2163};
      6'd8: q_table = {16'd8729, 16'd1512};  6'd9: q_table = {16'd7427, 16'd1053};
      6'd10: q_table = {16'd6298, 16'd733};  6'd11: q_table = {16'd5325, 16'd509};
      6'd12: q_table = {16'd4491, 16'd353};  6'd13: q_table = {16'd3779, 16'd245};
      6'd14: q_table = {16'd3175, 16'd169};  6'd15: q_table = {16'd2662, 16'd117};
      6'd16: q_table = {16'd2230, 16'd81};  6'd17: q_table = {16'd1866, 16'd56};
      6'd18: q_table = {16'd1559, 16'd39};  6'd19: q_table = {16'd1302, 16'd27};
      6'd20: q_table = {16'd1087, 16'd19};  6'd21: q_table = {16'd907, 16'd13};
      6'd22: q_table = {16'd756, 16'd9};  6'd23: q_table = {16'd630, 16'd6};
      6'd24: q_table = {16'd525, 16'd4};  6'd25: q_table = {16'd437, 16'd3};
      6'd26: q_table = {16'd364, 16'd2};  6'd27: q_table = {16'd303, 16'd1};
      6'd28: q_table = {16'd252, 16'd1};  6'd29: q_table = {16'd210, 16'd1};
      6'd30: q_table = {16'd175, 16'd0};  6'd31: q_table = {16'd146, 16'd0};
      6'd32: q_table = {16'd121, 16'd0};  6'd33: q_table = {16'd101, 16'd0};
      6'd34: q_table = {16'd84, 16'd0};  6'd35: q_table = {16'd70, 16'd0};
      6'd36: q_table = {16'd58, 16'd0};  6'd37: q_table = {16'd48, 16'd0};
      6'd38: q_table = {16'd40, 16'd0};  6'd39: q_table = {16'd33, 16'd0};
      6'd40: q_table = {16'd28, 16'd0};  6'd41: q_table = {16'd23, 16'd0};
      6'd42: q_table = {16'd19, 16'd0};  6'd43: q_table = {16'd16, 16'd0};
      6'd44: q_table = {16'd13, 16'd0};  6'd45: q_table = {16'd11, 16'd0};
      6'd46: q_table = {16'd9, 16'd0};  6'd47: q_table = {16'd8, 16'd0};
      default: q_table = 32'd0;
    endcase
  endfunction

  genvar i;
  generate for (i = 0; i < M; i = i + 1) begin : site
    localparam r = i / N, q = i % N;
    localparam R = r*N + (q+1)%N, L = r*N + (q+N-1)%N;
    localparam D = ((r+1)%N)*N + q, U = ((r+N-1)%N)*N + q;
    // votes for "up" from the four neighbours
    wire a = s[R]^JR[i], b = s[L]^JR[L], c = s[D]^JD[i], d = s[U]^JD[U];
    wire [2:0] v = {2'b0,a} + {2'b0,b} + {2'b0,c} + {2'b0,d};
    assign okr[i] = ~(s[i]^a);
    assign okd[i] = ~(s[i]^c);
    if ((r + q) % 2 == 0) begin : own           // one generator and one comparator per pair of sites
      reg  [31:0] x;
      wire [31:0] x1 = x ^ (x << 13), x2 = x1 ^ (x1 >> 17), x3 = x2 ^ (x2 << 5);
      wire [31:0] load = (seed ^ (i * 32'h9e3779b1)) * 32'h85ebca6b;
      always @(posedge clk) if (rst) x <= load | 1; else x <= x3;
      wire [2:0]  w   = phase ? site[R].v : v;
      wire [15:0] thr = (w == 3'd2) ? 16'h8000 : (w[0] ? q2 : q4);
      wire        up  = (w >= 3'd2) ^ (x[31:16] < thr);
      assign ini[i] = x[31];
      assign ini[R] = x[30];
      assign nxt[i] = phase ? s[i] : up;
      assign nxt[R] = phase ? up : s[R];
    end
  end endgenerate

  always @(posedge clk)
    if (rst) begin s <= 0; phase <= 0; started <= 0; level <= 0; q2 <= 0; q4 <= 0; end
    else if (!started) begin s <= ini; started <= 1; {q2, q4} <= q_table(6'd0); end
    else begin                                   // one sweep, two clocks, at each temperature
      s <= nxt; phase <= ~phase;
      if (phase && level != LEVELS) begin level <= level + 1; {q2, q4} <= q_table(level + 6'd1); end
    end

  integer k;
  reg [6:0] total;
  always @* begin
    total = 0;
    for (k = 0; k < M; k = k + 1) total = total + okr[k] + okd[k];
  end
  assign satisfied = total, at_ground = started && total == GROUND, assert_bound = rst || total <= GROUND;
endmodule
