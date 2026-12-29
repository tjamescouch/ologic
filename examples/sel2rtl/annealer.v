// Origin: written by Claude Opus 5.6, 2026-12-28. Reference: model.py.
// N x N torus of +/-1 spins with +/-1 couplings. Half the spins (one checkerboard
// colour) take a heat-bath update every clock. No multipliers.
//
// Load 2*N*N coupling bits, N at a time, with jload: jr row 0..N-1, then jd row 0..N-1.
// Pulse start. When done rises, best_sat and best_s hold the best of `runs` anneals.
module annealer #(parameter N = 16) (
  input  wire             clk, rst,
  input  wire             jload,
  input  wire [N-1:0]     jdata,
  input  wire             start,
  input  wire [15:0]      runs, sweeps,        // both at least 1
  output reg              done,
  output reg  [15:0]      best_sat, best_run,
  output reg  [N*N-1:0]   best_s
);
  localparam M = N*N;
  localparam IDLE = 3'd0, INIT = 3'd1, RUN = 3'd2, MEAS = 3'd3, CMP = 3'd4;
  `include "tables.vh"                          // SEEDS, LEVELS, q_table(level) = {q2, q4}

  reg [2:0]     st;
  reg [M-1:0]   s, jr, jd;
  reg           phase;
  reg [7:0]     level;
  reg [15:0]    sweep, run, acc, row;
  reg [15:0]    q2, q4;
  wire [M-1:0]  nxt, ini, okr, okd;
  wire          step = (st == INIT) | (st == RUN);
  wire          last_sweep = sweep == sweeps - 16'd1;
  wire          last_level = level == LEVELS - 1;

  genvar i;
  generate for (i = 0; i < M; i = i + 1) begin : site
    localparam r = i / N, q = i % N;
    localparam R = r*N + (q+1)%N, L = r*N + (q+N-1)%N;
    localparam D = ((r+1)%N)*N + q, U = ((r+N-1)%N)*N + q;
    localparam ODD = (r + q) % 2;
    // votes for "up" from the four neighbours
    wire a = s[R]^jr[i], b = s[L]^jr[L], c = s[D]^jd[i], d = s[U]^jd[U];
    wire [2:0] v = {2'b0,a} + {2'b0,b} + {2'b0,c} + {2'b0,d};
    assign okr[i] = ~(s[i]^a);
    assign okd[i] = ~(s[i]^c);
    if (ODD == 0) begin : own                   // one generator and one comparator per pair
      localparam K = (r*N + q) / 2;
      reg  [31:0] x;
      wire [31:0] x1 = x ^ (x << 13), x2 = x1 ^ (x1 >> 17), x3 = x2 ^ (x2 << 5);
      always @(posedge clk) if (rst) x <= SEEDS[32*K +: 32]; else if (step) x <= x3;
      wire [2:0]  w   = phase ? site[R].v : v;
      wire [15:0] thr = (w == 3'd2) ? 16'h8000 : (w[0] ? q2 : q4);
      wire        up  = (w >= 3'd2) ^ (x[31:16] < thr);
      assign ini[i] = x[31];
      assign ini[R] = x[30];
      assign nxt[i] = phase ? s[i] : up;
      assign nxt[R] = phase ? up : s[R];
    end
  end endgenerate

  integer k;
  reg [15:0] rowsat;
  wire [N-1:0] rr = okr[row*N +: N], rd = okd[row*N +: N];
  always @* begin
    rowsat = 0;
    for (k = 0; k < N; k = k + 1) rowsat = rowsat + rr[k] + rd[k];
  end

  always @(posedge clk) begin
    if (jload) {jd, jr} <= {jdata, jd, jr[M-1:N]};
    if (rst) begin
      st <= IDLE; done <= 0; s <= 0; best_sat <= 0; best_run <= 0; best_s <= 0;
      phase <= 0; level <= 0; sweep <= 0; run <= 0; acc <= 0; row <= 0; q2 <= 0; q4 <= 0;
    end else case (st)
      IDLE: if (start) begin st <= INIT; done <= 0; run <= 0; end
      INIT: begin
        s <= ini; phase <= 0; level <= 0; sweep <= 0; {q2, q4} <= q_table(8'd0); st <= RUN;
      end
      RUN: begin
        s <= nxt; phase <= ~phase;
        if (phase) begin
          sweep <= last_sweep ? 16'd0 : sweep + 16'd1;
          if (last_sweep) begin
            level <= level + 8'd1; {q2, q4} <= q_table(level + 8'd1);
            if (last_level) begin st <= MEAS; row <= 0; acc <= 0; end
          end
        end
      end
      MEAS: begin
        acc <= acc + rowsat; row <= row + 16'd1;
        if (row == N - 1) st <= CMP;
      end
      CMP: begin
        if (run == 0 || acc > best_sat) begin best_sat <= acc; best_s <= s; best_run <= run; end
        run <= run + 16'd1;
        if (run == runs - 16'd1) begin st <= IDLE; done <= 1; end else st <= INIT;
      end
      default: st <= IDLE;
    endcase
  end
endmodule
