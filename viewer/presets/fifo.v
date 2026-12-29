// Synchronous FIFO with first-word fall-through. The writer sends 0, 1, 2, ... and the reader expects the same.
module fifo #(parameter W = 8, A = 3) (
  input  wire         clk, rst, push, pop,
  input  wire [W-1:0] din,
  output wire [W-1:0] dout,
  output wire         full, empty,
  output reg  [A:0]   count
);
  reg [W-1:0] mem [0:(1<<A)-1];
  reg [A-1:0] wp, rp;
  wire        put = push && !full, get = pop && !empty;
  assign full = count == 1 << A, empty = count == 0, dout = mem[rp];
  always @(posedge clk) begin
    if (put) mem[wp] <= din;
    if (rst) begin wp <= 0; rp <= 0; count <= 0; end
    else begin
      if (put) wp <= wp + 1;
      if (get) rp <= rp + 1;
      count <= count + put - get;
    end
  end
endmodule

module fifo_check (
  input  wire       clk, rst, push, pop,
  output wire [7:0] dout,
  output wire       full, empty,
  output wire [3:0] count,
  output wire       assert_order, assert_count
);
  // @clock clk
  // @stim push random
  // @stim pop random
  reg [7:0] next_in, next_out;
  fifo #(.W(8), .A(3)) dut (.clk(clk), .rst(rst), .push(push), .pop(pop), .din(next_in),
                            .dout(dout), .full(full), .empty(empty), .count(count));
  always @(posedge clk)
    if (rst) begin next_in <= 0; next_out <= 0; end
    else begin
      if (push && !full)  next_in  <= next_in + 1;
      if (pop && !empty)  next_out <= next_out + 1;
    end
  assign assert_order = rst || empty || dout == next_out;
  assign assert_count = rst || count == next_in - next_out;
endmodule
