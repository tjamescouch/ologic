// Built-in self test: an LFSR drives a small multiplier-adder, a CRC-16 folds every result into one signature,
// and the signature is compared with the known good one. Stuck-at faults that change it are caught.
module mac4 (input wire [3:0] a, b, c, output wire [7:0] y);
  assign y = a * b + c;
endmodule

module lfsr_crc (
  input  wire        clk, rst,
  output wire [15:0] signature,
  output wire        done, fail
);
  // @clock clk
  // @stim rst pulse 1
  localparam CYCLES = 64, GOOD = 16'h2f13;
  reg  [15:0] lfsr, crc;
  reg  [6:0]  n;
  wire [7:0]  y;
  mac4 dut (.a(lfsr[3:0]), .b(lfsr[7:4]), .c(lfsr[11:8]), .y(y));

  function [15:0] crc16(input [15:0] state, input [7:0] data);    // CRC-16/CCITT, one byte per call
    integer i;
    begin
      crc16 = state ^ {data, 8'd0};
      for (i = 0; i < 8; i = i + 1) crc16 = crc16[15] ? (crc16 << 1) ^ 16'h1021 : crc16 << 1;
    end
  endfunction

  assign done = n == CYCLES, fail = done && crc != GOOD, signature = crc;
  always @(posedge clk)
    if (rst) begin lfsr <= 16'hACE1; crc <= 16'hFFFF; n <= 0; end
    else if (!done) begin
      lfsr <= {lfsr[14:0], lfsr[15] ^ lfsr[13] ^ lfsr[12] ^ lfsr[10]};
      crc <= crc16(crc, y);
      n <= n + 1;
    end
endmodule
