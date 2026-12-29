# Examples

`sel2rtl/` holds Verilog written by [sel2rtl](https://github.com/tjamescouch/sel2rtl), copied without edits and used by the tests. sel2rtl is by the same author and is MIT licensed.

- `annealer.v` is sel2rtl's 16×16 spin-glass annealer, `spin-annealer/rtl/annealer.v`. Its header says who wrote it. It needs `tables.vh`, which here was made for a 6×6 grid by that project's own generator, so run it with `N=6`:

  ```bash
  node src/ologic.mjs run examples/sel2rtl/annealer.v --param N=6 --cycles 220
  ```

- The other files come from sel2rtl's `out/` folder: filters (`fir8`, `fir8_p`, `ewma`, `lms4_p`), controllers and solvers (`pendulum_ctrl`, `mpc_loop4`, `boxqp4`, `ss2`, `dcflow5`, `dispatch14`), and arithmetic (`ratio`, `root`, `kelly`, `pll_loop`, `every_sin`).

The designs in the page's menu are in [`viewer/presets/`](../viewer/presets), because GitHub Pages publishes only `viewer/`.
