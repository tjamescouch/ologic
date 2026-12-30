// RISC integer ALU: the ten RV32I register operations and the branch flags, with registered results.
module alu #(parameter W = 32) (
  input  wire         clk, rst,
  input  wire [W-1:0] a, b,
  input  wire [3:0]   op,
  output reg  [W-1:0] y,
  output reg          zero, negative, carry, overflow,
  output wire         assert_flags
);
  // @clock clk
  // @stim op count
  localparam ADD = 4'd0, SUB = 4'd1, SLL = 4'd2, SLT = 4'd3, SLTU = 4'd4,
             XOR = 4'd5, SRL = 4'd6, SRA = 4'd7, OR  = 4'd8, AND  = 4'd9;
  localparam S = $clog2(W);

  wire         sub = op == SUB || op == SLT || op == SLTU;
  wire [W:0]   sum = {1'b0, a} + {1'b0, sub ? ~b : b} + sub;
  wire         ovf = (a[W-1] ^ b[W-1] ^ !sub) & (a[W-1] ^ sum[W-1]);
  wire [S-1:0] sh  = b[S-1:0];
  reg  [W-1:0] r;

  always @(*) begin
    case (op)
      ADD, SUB: r = sum[W-1:0];
      SLL:      r = a << sh;
      SLT:      r = sum[W-1] ^ ovf;
      SLTU:     r = !sum[W];
      XOR:      r = a ^ b;
      SRL:      r = a >> sh;
      SRA:      r = $signed(a) >>> sh;
      OR:       r = a | b;
      AND:      r = a & b;
      default:  r = 0;
    endcase
  end

  reg [W-1:0] a_q, b_q;
  reg         sub_q;
  always @(posedge clk)
    if (rst) begin
      y <= 0; zero <= 1; negative <= 0; carry <= 0; overflow <= 0; a_q <= 0; b_q <= 0; sub_q <= 0;
    end else begin
      y <= r; zero <= r == 0; negative <= r[W-1]; carry <= sum[W]; overflow <= ovf;
      a_q <= a; b_q <= b; sub_q <= sub;
    end

  // After a subtraction, a < b (signed) exactly when sign and overflow differ.
  wire lt = $signed(a_q) < $signed(b_q);
  wire [W-1:0] diff = a_q - b_q;
  assign assert_flags = rst || !sub_q || (diff[W-1] ^ overflow) == lt;
endmodule
