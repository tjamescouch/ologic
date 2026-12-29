// Three drivers on one bus. Nobody driving leaves z; two drivers that disagree make x. Best seen in 4-state mode.
module tristate_bus (
  input  wire       clk, rst,
  input  wire [2:0] enable,
  input  wire [3:0] d0, d1, d2,
  output wire [3:0] bus,
  output wire       contention, floating,
  output reg  [3:0] seen
);
  // @clock clk
  // @stim enable loop 1 2 4 0 3 5 every 2
  assign bus = enable[0] ? d0 : 4'bzzzz;
  assign bus = enable[1] ? d1 : 4'bzzzz;
  assign bus = enable[2] ? d2 : 4'bzzzz;
  assign floating   = bus === 4'bzzzz;
  assign contention = (^bus) === 1'bx && !floating;
  always @(posedge clk) if (rst) seen <= 0; else if (enable != 0) seen <= bus;
endmodule
