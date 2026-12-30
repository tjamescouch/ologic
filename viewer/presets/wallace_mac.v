// Pipelined 8x8 multiply-accumulate. Eight partial products pass through a Wallace tree of 3:2 compressors.
module csa #(parameter W = 16) (
  input  wire [W-1:0] a, b, c,
  output wire [W-1:0] s, k
);
  assign s = a ^ b ^ c;
  assign k = ((a & b) | (a & c) | (b & c)) << 1;
endmodule

module wallace_mac (
  input  wire        clk, rst,
  input  wire        valid, clear,
  input  wire [7:0]  a, b,
  output reg  [23:0] acc,
  output reg         acc_valid,
  output wire        assert_product
);
  // @clock clk
  // @stim clear rare 5
  genvar i;
  wire [15:0] pp [0:7];
  generate for (i = 0; i < 8; i = i + 1) begin : partial
    assign pp[i] = b[i] ? {8'd0, a} << i : 16'd0;
  end endgenerate

  // 8 rows -> 6 -> 4, then a register, then 4 -> 3 -> 2, then a register.
  wire [15:0] s0, k0, s1, k1, s2, k2, s3, k3, s4, k4, s5, k5;
  csa u0 (.a(pp[0]), .b(pp[1]), .c(pp[2]), .s(s0), .k(k0));
  csa u1 (.a(pp[3]), .b(pp[4]), .c(pp[5]), .s(s1), .k(k1));
  csa u2 (.a(s0),    .b(k0),    .c(s1),    .s(s2), .k(k2));
  csa u3 (.a(k1),    .b(pp[6]), .c(pp[7]), .s(s3), .k(k3));

  reg [15:0] r0, r1, r2, r3, sum, carry, product;
  csa u4 (.a(r0), .b(r1), .c(r2), .s(s4), .k(k4));
  csa u5 (.a(s4), .b(k4), .c(r3), .s(s5), .k(k5));

  reg [2:0]  v, c;              // valid and clear, moving with their product
  reg [15:0] want0, want1, want2;
  always @(posedge clk) begin
    {r0, r1, r2, r3} <= {s2, k2, s3, k3};
    {sum, carry}     <= {s5, k5};
    product          <= sum + carry;
    want0 <= a * b; want1 <= want0; want2 <= want1;
    if (rst) begin
      v <= 0; c <= 0; acc <= 0; acc_valid <= 0;
    end else begin
      v <= {v[1:0], valid}; c <= {c[1:0], clear};
      acc_valid <= v[2];
      if (c[2])      acc <= v[2] ? product : 24'd0;
      else if (v[2]) acc <= acc + product;
    end
  end
  assign assert_product = rst || !v[2] || product == want2;
endmodule
