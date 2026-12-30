// UART transmitter and receiver, joined by a loopback wire. 8 data bits, no parity, one stop bit.
module uart_tx #(parameter DIV = 8) (
  input  wire       clk, rst, start,
  input  wire [7:0] data,
  output reg        tx,
  output wire       busy
);
  reg [7:0] baud;
  reg [3:0] left;
  reg [8:0] shift;
  assign busy = left != 0;
  always @(posedge clk)
    if (rst) begin tx <= 1; baud <= 0; left <= 0; shift <= 0; end
    else if (!busy) begin
      if (start) begin tx <= 0; shift <= {1'b1, data}; left <= 4'd10; baud <= DIV - 1; end
    end else if (baud != 0) baud <= baud - 1;
    else begin
      baud <= DIV - 1; left <= left - 1;
      if (left != 1) {shift, tx} <= {1'b1, shift};
    end
endmodule

module uart_rx #(parameter DIV = 8) (
  input  wire       clk, rst, rx,
  output reg  [7:0] data,
  output reg        valid, framing_error
);
  localparam IDLE = 2'd0, START = 2'd1, BITS = 2'd2, STOP = 2'd3;
  reg [1:0] state, sync;
  reg [7:0] baud;
  reg [2:0] n;
  wire      line = sync[1];
  always @(posedge clk)
    if (rst) begin state <= IDLE; sync <= 2'b11; baud <= 0; n <= 0; data <= 0; valid <= 0; framing_error <= 0; end
    else begin
      sync <= {sync[0], rx}; valid <= 0;
      if (baud != 0) baud <= baud - 1;
      else case (state)
        IDLE:  if (!line) begin state <= START; baud <= DIV / 2 - 1; end
        START: if (line) state <= IDLE; else begin state <= BITS; n <= 0; baud <= DIV - 1; end
        BITS:  begin data <= {line, data[7:1]}; n <= n + 1; baud <= DIV - 1; if (n == 7) state <= STOP; end
        STOP:  begin state <= IDLE; valid <= line; framing_error <= !line; end
      endcase
    end
endmodule

module uart_loopback (
  input  wire       clk, rst, start,
  input  wire [7:0] tx_data,
  output wire       serial, busy, rx_valid, framing_error,
  output wire [7:0] rx_data,
  output wire       assert_echo
);
  // @clock clk
  // @stim start rare 2
  uart_tx tx (.clk(clk), .rst(rst), .start(start), .data(tx_data), .tx(serial), .busy(busy));
  uart_rx rx (.clk(clk), .rst(rst), .rx(serial), .data(rx_data), .valid(rx_valid), .framing_error(framing_error));

  reg [7:0] sent;
  always @(posedge clk) if (rst) sent <= 0; else if (start && !busy) sent <= tx_data;
  assign assert_echo = rst || !rx_valid || rx_data == sent;
endmodule
