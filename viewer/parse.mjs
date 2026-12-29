// Verilog-2005 source text to a syntax tree: preprocessor, lexer, recursive-descent parser.
// Everything outside the synthesizable subset is refused here or in elaborate.mjs, with its line and its name.

export class VerilogSyntaxError extends Error {
  constructor(message, line, construct) { super(line ? `line ${line}: ${message}` : message); this.name = 'VerilogSyntaxError'; this.line = line || 0; this.construct = construct || ''; this.detail = message; }
}
export class UnsupportedConstructError extends VerilogSyntaxError {
  constructor(construct, line, why) { super(`${construct} is not supported${why ? `: ${why}` : ''}`, line, construct); this.name = 'UnsupportedConstructError'; }
}
export class CombinationalLoopError extends Error {
  constructor(cycle, line) { super(`combinational loop: ${[...cycle, cycle[0]].join(' -> ')}`); this.name = 'CombinationalLoopError'; this.cycle = cycle; this.line = line || 0; this.detail = this.message; }
}

const KEYWORDS = new Set(`always and assign automatic begin buf bufif0 bufif1 case casex casez cell cmos config deassign default defparam design disable edge else end endcase endconfig endfunction endgenerate endmodule endprimitive endspecify endtable endtask event for force forever fork function generate genvar highz0 highz1 if ifnone incdir include initial inout input instance integer join large liblist library localparam macromodule medium module nand negedge nmos nor noshowcancelled not notif0 notif1 or output parameter pmos posedge primitive pull0 pull1 pulldown pullup pulsestyle_onevent pulsestyle_ondetect rcmos real realtime reg release repeat rnmos rpmos rtran rtranif0 rtranif1 scalared showcancelled signed small specify specparam strong0 strong1 supply0 supply1 table task time tran tranif0 tranif1 tri tri0 tri1 triand trior trireg unsigned use vectored wait wand weak0 weak1 while wire wor xnor xor`.split(' '));
const SPACE = /[ \t\r\f]+/y, IDENT = /[A-Za-z_][A-Za-z0-9_$]*/y, ESCAPED = /\\(\S+)/y, SYSTEM = /\$[A-Za-z_][A-Za-z0-9_$]*/y, STRING = /"((?:[^"\\\n]|\\.)*)"/y;
const REAL = /\d[\d_]*(?:\.\d[\d_]*(?:[eE][+-]?\d+)?|[eE][+-]?\d+)/y, BASED = /(\d[\d_]*)?[ \t]*'([sS]?)([bodhBODH])[ \t]*([0-9a-fA-FxXzZ?_]+)/y, DECIMAL = /\d[\d_]*/y;
const OPERATOR = /<<<|>>>|===|!==|\*\*|<<|>>|<=|>=|==|!=|&&|\|\||~&|~\||~\^|\^~|\+:|-:|\(\*(?!\s*\))|\*\)|[-+*\/%&|^~!<>=?:;,.()[\]{}@#]/y;
const IGNORED = new Set(['timescale', 'default_nettype', 'resetall', 'celldefine', 'endcelldefine', 'nounconnected_drive', 'unconnected_drive', 'line', 'pragma', 'begin_keywords', 'end_keywords']);

const BITS = { b: 1n, o: 3n, h: 4n };
function based(width, signed, base, digits, line) {
  digits = digits.replace(/_/g, '').toLowerCase(); base = base.toLowerCase();
  let v = 0n, x = 0n, top = '0';
  if (base === 'd') {
    if (/^[xz?]$/.test(digits)) { top = digits; v = digits === 'x' ? 1n : 0n; x = 1n; } else if (/^\d+$/.test(digits)) v = BigInt(digits); else throw new VerilogSyntaxError(`bad decimal literal 'd${digits}`, line);
  } else {
    const n = BITS[base], ones = (1n << n) - 1n; top = digits[0];
    for (const c of digits) {
      v <<= n; x <<= n;
      if (c === 'x') { v |= ones; x |= ones; } else if (c === 'z' || c === '?') x |= ones;
      else { const d = parseInt(c, 16); if (BigInt(d) > ones) throw new VerilogSyntaxError(`digit ${c} is out of range for base '${base}`, line); v |= BigInt(d); }
    }
  }
  const w = width ? Number(width.replace(/_/g, '')) : Math.max(32, base === 'd' ? v.toString(2).length : digits.length * Number(BITS[base]));
  if (!w) throw new VerilogSyntaxError('a literal cannot be zero bits wide', line);
  const have = base === 'd' ? 1n : BigInt(digits.length) * BITS[base], all = (1n << BigInt(w)) - 1n;
  if (/[xz?]/.test(top) && BigInt(w) > have) { const fill = all ^ ((1n << have) - 1n); x |= fill; if (top === 'x') v |= fill; }
  return { k: 'num', w, sized: !!width, signed: !!signed, v: v & all, x: x & all, line };
}

/** The key in files that `include "name" means: the name as written, or else the file without its folder. null when absent. */
export const included = (files, name) => [name, name.split(/[\\/]/).at(-1)].find(n => Object.hasOwn(files, n)) ?? null;
/** Every name a source includes. */
export const includes = source => [...source.matchAll(/^[ \t]*`include[ \t]+"([^"\n]+)"/gm)].map(m => m[1]);
/** Tokens of one source file. `files` answers `include; `notes` receives the // @directive comments. */
export function lex(source, { files = {}, defines = {}, notes = [], warnings = [] } = {}) {
  const out = [], macros = new Map(Object.entries(defines).map(([k, v]) => [k, { args: null, body: String(v) }])), conds = [];
  const live = () => conds.every(c => c.on);
  const scan = (s, fixedLine, depth) => {
    let i = 0, line = fixedLine || 1;
    if (depth > 60) throw new VerilogSyntaxError('macros or includes nest too deeply', line);
    const at = re => { re.lastIndex = i; return re.exec(s); }, fail = m => { throw new VerilogSyntaxError(m, line); };
    const newline = () => { if (!fixedLine) line++; };
    const word = () => { let m = at(SPACE); if (m) i += m[0].length; m = at(IDENT); if (!m) fail('expected a name after the directive'); i += m[0].length; return m[0]; };
    const rest = () => { let t = ''; for (; i < s.length && s[i] !== '\n'; i++) { if (s[i] === '\\' && /^\r?\n/.test(s.slice(i + 1, i + 3))) { i = s.indexOf('\n', i); newline(); t += '\n'; } else if (s.startsWith('//', i)) { i = s.indexOf('\n', i); if (i < 0) i = s.length; break; } else t += s[i]; } return t.trim(); };
    const push = (t, v) => { if (live()) out.push({ t, v, line }); };
    while (i < s.length) {
      const c = s[i]; let m;
      if (c === '\n') { newline(); i++; continue; }
      if ((m = at(SPACE))) { i += m[0].length; continue; }
      if (c === '/' && s[i + 1] === '/') { let e = s.indexOf('\n', i); if (e < 0) e = s.length; const n = /^\/\/\s*@(\w+)\b\s*(.*)$/.exec(s.slice(i, e).trim()); if (n && live()) notes.push({ kind: n[1], text: n[2].trim(), line }); i = e; continue; }
      if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); if (e < 0) fail('this /* comment never ends'); for (let j = i; j < e; j++) if (s[j] === '\n') newline(); i = e + 2; continue; }
      if (c === '`') {
        i++; const name = word();
        if (name === 'ifdef' || name === 'ifndef') { const d = macros.has(word()), on = name === 'ifdef' ? d : !d; conds.push({ on, taken: on, line }); continue; }
        if (name === 'elsif') { const d = macros.has(word()), q = conds.at(-1); if (!q) fail('`elsif without `ifdef'); q.on = !q.taken && d; q.taken ||= d; continue; }
        if (name === 'else') { const q = conds.at(-1); if (!q) fail('`else without `ifdef'); q.on = !q.taken; q.taken = true; continue; }
        if (name === 'endif') { if (!conds.pop()) fail('`endif without `ifdef'); continue; }
        if (name === 'define') {
          const n = word(); let args = null;
          if (s[i] === '(') { const e = s.indexOf(')', i); if (e < 0) fail('bad macro arguments'); args = s.slice(i + 1, e).split(',').map(a => a.trim()); i = e + 1; }
          const body = rest(); if (live()) macros.set(n, { args, body }); continue;
        }
        if (name === 'undef') { const n = word(); if (live()) macros.delete(n); continue; }
        if (IGNORED.has(name)) { const t = rest(); if (name === 'default_nettype' && live()) out.push({ t: 'nettype', v: t.split(/\s/)[0], line }); continue; }
        if (!live()) continue;
        if (name === 'include') {
          const m2 = /^\s*"([^"]+)"/.exec(s.slice(i, i + 300)); if (!m2) fail('`include needs a quoted file name');
          i += m2[0].length; const f = included(files, m2[1]); if (f === null) fail(`the included file "${m2[1]}" is missing; open it too, with the design or after it`);
          try { scan(files[f], line, depth + 1); } catch (e) { if (e.line && !e.within) { e.within = f; e.message = e.message.replace(/^(line \d+: )?/, `$&in ${f}: `); } throw e; } continue;
        }
        const mac = macros.get(name); if (!mac) fail(`the macro \`${name} is not defined`);
        let body = mac.body;
        if (mac.args) {
          while (/\s/.test(s[i] || '')) { if (s[i] === '\n') newline(); i++; } if (s[i] !== '(') fail(`the macro \`${name} needs arguments`);
          const given = ['']; let d = 0;
          for (i++; ; i++) { const ch = s[i]; if (ch === undefined) fail(`the arguments of \`${name} never end`); if (ch === '\n') newline(); if (!d && ch === ')') break; if (!d && ch === ',') { given.push(''); continue; } if ('([{'.includes(ch)) d++; if (')]}'.includes(ch)) d--; given[given.length - 1] += ch; }
          i++; if (given.length !== mac.args.length) fail(`\`${name} takes ${mac.args.length} arguments, not ${given.length}`);
          const map = new Map(mac.args.map((a, j) => [a, given[j].trim()])); body = body.replace(/[A-Za-z_][A-Za-z0-9_$]*/g, w => map.has(w) ? map.get(w) : w);
        }
        scan(body, line, depth + 1); continue;
      }
      if ((m = at(BASED))) { i += m[0].length; if (live()) out.push({ t: 'num', v: based(m[1], m[2], m[3], m[4], line), line }); continue; }
      if ((m = at(REAL))) { if (live()) throw new UnsupportedConstructError(`the real number ${m[0]}`, line); i += m[0].length; continue; }
      if ((m = at(DECIMAL))) { i += m[0].length; const v = BigInt(m[0].replace(/_/g, '')); push('num', { k: 'num', w: Math.max(32, v.toString(2).length + 1), sized: false, signed: true, v, x: 0n, line }); continue; }
      if ((m = at(IDENT))) { i += m[0].length; push(KEYWORDS.has(m[0]) ? m[0] : 'id', m[0]); continue; }
      if ((m = at(ESCAPED))) { i += m[0].length; push('id', m[1]); continue; }
      if ((m = at(SYSTEM))) { i += m[0].length; push('sys', m[0]); continue; }
      if ((m = at(STRING))) { i += m[0].length; push('str', m[1]); continue; }
      if (c === "'" && live()) throw new UnsupportedConstructError("the SystemVerilog literal or cast '", line);
      if ((m = at(OPERATOR))) { i += m[0].length; push(m[0], m[0]); continue; }
      if (live()) fail(`unexpected character ${JSON.stringify(c)}`); i++;
    }
    return line;
  };
  const last = scan(source.replace(/\r\n/g, '\n'), 0, 0);
  if (conds.length) throw new VerilogSyntaxError('this `ifdef has no `endif', conds.at(-1).line);
  out.push({ t: 'eof', v: 'the end of the file', line: last });
  return out;
}

const BINARY = [['||'], ['&&'], ['|'], ['^', '^~', '~^'], ['&'], ['==', '!=', '===', '!=='], ['<', '<=', '>', '>='], ['<<', '>>', '<<<', '>>>'], ['+', '-'], ['*', '/', '%'], ['**']];
const LEVEL = new Map(BINARY.flatMap((ops, i) => ops.map(o => [o, i]))), UNARY = new Set(['+', '-', '!', '~', '&', '~&', '|', '~|', '^', '~^', '^~']);
const NETS = new Set(['wire', 'tri', 'wand', 'wor', 'triand', 'trior', 'tri0', 'tri1', 'supply0', 'supply1']), GATES = new Set(['and', 'nand', 'or', 'nor', 'xor', 'xnor', 'buf', 'not', 'bufif0', 'bufif1', 'notif0', 'notif1', 'pullup', 'pulldown']);
const REFUSED = new Map(Object.entries({ specify: 'a specify block', primitive: 'a user-defined primitive', defparam: 'defparam', real: 'real', realtime: 'realtime', time: 'time', event: 'a named event', trireg: 'trireg', fork: 'fork/join', wait: 'wait', forever: 'forever', force: 'force', release: 'release', deassign: 'deassign', disable: 'disable', nmos: 'a transistor switch', pmos: 'a transistor switch', cmos: 'a transistor switch', tran: 'a transistor switch', tranif0: 'a transistor switch', tranif1: 'a transistor switch', rtran: 'a transistor switch', rnmos: 'a transistor switch', rpmos: 'a transistor switch', rcmos: 'a transistor switch', config: 'config' }));

/** Parses source text into { modules: Map, notes, warnings }. */
export function parse(source, options = {}) {
  const notes = [], warnings = [], T = lex(source, { ...options, notes, warnings }), modules = new Map();
  let p = 0, implicit = true;
  const tok = () => T[p], is = t => T[p].t === t, line = () => T[p].line;
  const fail = (m, l = line()) => { throw new VerilogSyntaxError(m, l); };
  const refuse = (c, l = line(), why) => { throw new UnsupportedConstructError(c, l, why); };
  const take = t => (T[p].t === t ? T[p++] : null);
  const need = (t, where) => take(t) || fail(`expected ${t === 'id' ? 'a name' : `"${t}"`}${where ? ` ${where}` : ''}, found ${T[p].t === 'num' ? 'a number' : `"${T[p].v}"`}`);
  const list = f => { const r = [f()]; while (take(',')) r.push(f()); return r; };
  const attributes = () => { while (take('(*')) { while (!is('*)')) { if (is('eof')) fail('this attribute never ends'); p++; } p++; } };

  // Expressions
  const primary = () => {
    const t = tok();
    if (t.t === 'num') { p++; return t.v; }
    if (t.t === 'str') { p++; let v = 0n; const s = t.v.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(["\\])/g, '$1'); for (const c of s) v = v << 8n | BigInt(c.charCodeAt(0) & 255); return { k: 'num', w: Math.max(8, s.length * 8), sized: true, signed: false, v, x: 0n, line: t.line }; }
    if (t.t === '(') { p++; const e = expr(); if (is(':')) refuse('a min:typ:max expression'); need(')'); return { k: 'paren', a: e, line: t.line }; }
    if (t.t === '{') {
      p++; const first = expr();
      if (take('{')) { const items = list(expr); need('}'); need('}'); return { k: 'rep', n: first, items, line: t.line }; }
      const items = [first]; while (take(',')) items.push(expr()); need('}', 'to close the concatenation'); return { k: 'cat', items, line: t.line };
    }
    if (t.t === 'sys') { p++; let args = []; if (take('(')) { args = list(expr); need(')'); } return { k: 'sys', name: t.v, args, line: t.line }; }
    if (t.t === 'id') { const r = reference(); if (is('(') && r.parts.length === 1 && !r.parts[0].sels.length) { p++; const args = is(')') ? [] : list(expr); need(')'); return { k: 'call', name: r.parts[0].name, args, line: t.line }; } return r; }
    if (t.t === '*)' || t.t === '(*') fail('unexpected attribute');
    return fail(`expected an expression, found "${t.v}"`);
  };
  const reference = () => {
    const l = line(), parts = [];
    do {
      const sels = [], name = need('id').v;
      while (take('[')) { const a = expr(); if (take(':')) sels.push({ t: ':', a, b: expr() }); else if (take('+:')) sels.push({ t: '+:', a, b: expr() }); else if (take('-:')) sels.push({ t: '-:', a, b: expr() }); else sels.push({ t: 'i', a }); need(']', 'to close the select'); }
      parts.push({ name, sels });
    } while (is('.') && T[p + 1].t === 'id' && ++p);
    return { k: 'ref', parts, line: l };
  };
  const unary = () => { const t = tok(); if (UNARY.has(t.t)) { p++; attributes(); return { k: 'un', op: t.t, a: unary(), line: t.line }; } return primary(); };
  const binary = lv => {
    let a = unary();
    for (;;) { const t = tok(), q = LEVEL.get(t.t); if (q === undefined || q < lv) return a; p++; attributes(); a = { k: 'bin', op: t.t, a, b: binary(q + 1), line: t.line }; }
  };
  const expr = () => { const c = binary(0), l = line(); if (!take('?')) return c; attributes(); const a = expr(); need(':', 'in the conditional'); return { k: 'cond', c, a, b: expr(), line: l }; };
  const lvalue = () => { const l = line(); if (take('{')) { const items = list(lvalue); need('}'); return { k: 'cat', items, line: l }; } return reference(); };
  const range = () => { if (!is('[')) return null; p++; const a = expr(); need(':', 'in the range'); const b = expr(); need(']'); return { a, b }; };
  const noDelay = where => { if (is('#')) refuse(`a # delay ${where}`, line(), 'ologic is cycle-based, so time inside a clock period does not exist'); };
  const strength = () => { if (is('(') && /^(supply|strong|pull|weak|highz)[01]$/.test(T[p + 1].t)) refuse('a drive strength'); };

  // Statements
  const block = () => {
    const l = line(); need('begin'); const name = take(':') ? need('id').v : null, decls = [];
    if (name) while (is('reg') || is('integer') || is('parameter') || is('localparam')) declaration(decls, null);
    const body = []; while (!take('end')) { if (is('eof')) fail('this begin has no matching end', l); body.push(statement()); }
    return { k: 'block', name, decls, body, line: l };
  };
  const optional = () => (take(';') ? { k: 'null' } : statement());
  const statement = () => {
    attributes(); const t = tok(), l = t.line;
    if (t.t === 'begin') return block();
    if (take(';')) return { k: 'null' };
    if (take('if')) { need('('); const c = expr(); need(')'); const a = optional(), b = take('else') ? optional() : null; return { k: 'if', c, a, b, line: l }; }
    if (t.t === 'case' || t.t === 'casez' || t.t === 'casex') {
      p++; need('('); const e = expr(); need(')'); const items = [];
      while (!take('endcase')) { if (is('eof')) fail(`this ${t.t} has no endcase`, l); const il = line(); if (take('default')) { take(':'); items.push({ labels: null, body: optional(), line: il }); } else { const labels = list(expr); need(':', 'after the case label'); items.push({ labels, body: optional(), line: il }); } }
      if (items.filter(i => !i.labels).length > 1) fail('this case has two defaults', l);
      return { k: 'case', kind: t.t, e, items, line: l };
    }
    if (take('for')) { need('('); const init = assignment(); need(';'); const c = expr(); need(';'); const step = assignment(); need(')'); return { k: 'for', init, c, step, body: statement(), line: l }; }
    if (take('while')) { need('('); const c = expr(); need(')'); return { k: 'while', c, body: statement(), line: l }; }
    if (take('repeat')) { need('('); const n = expr(); need(')'); return { k: 'repeat', n, body: statement(), line: l }; }
    if (t.t === '#') refuse('a # delay in a procedure', l, 'ologic is cycle-based; describe the stimulus in // @stim lines instead');
    if (t.t === '@') refuse('an event control inside a procedure', l);
    if (t.t === 'assign') refuse('a procedural assign', l);
    if (REFUSED.has(t.t)) refuse(REFUSED.get(t.t), l);
    if (take('sys')) { if (take('(')) { let d = 1; while (d) { if (is('eof')) fail(`${t.v} never ends`, l); if (is('(')) d++; if (is(')')) d--; p++; } } need(';'); return { k: 'systask', name: t.v, line: l }; }
    if (t.t === 'id' && (T[p + 1].t === '(' || T[p + 1].t === ';')) { p++; let args = []; if (take('(')) { args = is(')') ? [] : list(expr); need(')'); } need(';'); return { k: 'task', name: t.v, args, line: l }; }
    if (t.t !== 'id' && t.t !== '{') fail(`expected a statement, found "${t.v}"`);
    const s = assignment(true); need(';'); return s;
  };
  const assignment = any => {
    const l = line(), lhs = lvalue(); let nb = false;
    if (any && take('<=')) nb = true; else if (!take('=')) fail(`expected "=" ${any ? 'or "<=" ' : ''}in the assignment, found "${tok().v}"`);
    if (is('@')) refuse('an event control inside an assignment');
    let delayed = false;
    if (is('#')) { if (!nb) refuse('a # delay in a blocking assignment', l, 'ologic is cycle-based'); p++; if (take('(')) { expr(); need(')'); } else primary(); delayed = true; warnings.push({ line: l, message: 'the # delay in this nonblocking assignment is ignored: a register changes at its clock edge' }); }
    return { k: 'assign', nb, delayed, lhs, rhs: expr(), line: l };
  };

  // Declarations
  const type = () => { const signed = !!take('signed'); return { signed, range: range() }; };
  const params = (out, local) => { const l = line(); let { signed, range: r } = type(), integer = false; if (take('integer')) { signed = true; integer = true; } else if (is('real') || is('realtime') || is('time')) refuse(`a ${tok().v} parameter`); do { const n = need('id').v; need('='); out.push({ k: 'param', name: n, signed, range: r, integer, e: expr(), local, line: l }); } while (is(',') && T[p + 1].t === 'id' && T[p + 2].t === '=' && ++p); };
  const dims = () => { const d = []; while (is('[')) d.push(range()); return d; };
  const declaration = (out, ports) => {
    const l = line(), t = tok().t;
    if (t === 'parameter' || t === 'localparam') { p++; params(out, t === 'localparam'); need(';'); return true; }
    if (t === 'input' || t === 'output' || t === 'inout') {
      p++; let net = NETS.has(tok().t) ? T[p++].t : 'wire', reg = !!take('reg'), signed, r;
      if (take('integer')) { reg = true; signed = true; r = null; out.push(...list(() => ({ k: 'port', dir: t, name: need('id').v, signed, range: null, integer: true, reg, net, line: l }))); need(';'); return true; }
      ({ signed, range: r } = type());
      out.push(...list(() => { const name = need('id').v; return { k: 'port', dir: t, name, signed, range: r, reg, net, init: take('=') ? expr() : null, line: l }; })); need(';'); return true;
    }
    if (t === 'reg' || t === 'integer') {
      p++; const { signed, range: r } = t === 'integer' ? { signed: true, range: null } : type();
      out.push(...list(() => { const name = need('id').v, d = dims(); return { k: 'var', name, signed, range: r, dims: d, integer: t === 'integer', init: take('=') ? expr() : null, line: l }; })); need(';'); return true;
    }
    if (t === 'genvar') { p++; out.push(...list(() => ({ k: 'genvar', name: need('id').v, line: l }))); need(';'); return true; }
    if (NETS.has(t)) {
      p++; strength(); take('vectored'); take('scalared'); const { signed, range: r } = type(); noDelay('on a net');
      out.push(...list(() => { const name = need('id').v, d = dims(); return { k: 'net', net: t, name, signed, range: r, dims: d, init: take('=') ? expr() : null, line: l }; })); need(';'); return true;
    }
    return false;
  };

  // Module items
  const subroutine = out => {
    const l = line(), fn = T[p++].t === 'function', automatic = !!take('automatic'); let signed = false, r = null, integer = false;
    if (fn) { if (take('integer')) { integer = true; signed = true; } else if (is('real') || is('time') || is('realtime')) refuse(`a ${tok().v} function`); else ({ signed, range: r } = type()); }
    const name = need('id').v, decls = [];
    if (take('(')) {
      let dir = 'input', cur = { signed: false, range: null, integer: false };
      if (!is(')')) do { attributes(); if (is('input') || is('output') || is('inout')) { dir = T[p++].t; take('reg'); cur = take('integer') ? { signed: true, range: null, integer: true } : { ...type(), integer: false }; } decls.push({ k: 'port', dir, name: need('id').v, ...cur, reg: true, line: line() }); } while (take(','));
      need(')');
    }
    need(';'); while (declaration(decls, null));
    const body = [], end = fn ? 'endfunction' : 'endtask';
    while (!take(end)) { if (is('eof')) fail(`this ${fn ? 'function' : 'task'} has no ${end}`, l); body.push(statement()); }
    out.push({ k: fn ? 'function' : 'taskdef', name, signed, range: r, integer, decls, body: { k: 'block', name: null, decls: [], body, line: l }, automatic, line: l });
  };
  const connections = () => {
    const c = []; if (is(')')) return c;
    do { attributes(); const l = line(); if (take('.')) { if (is('*')) refuse('the SystemVerilog .* connection'); const name = need('id').v; need('(', `after .${name}`); c.push({ name, e: is(')') ? null : expr(), line: l }); need(')'); } else c.push({ name: null, e: is(',') || is(')') ? null : expr(), line: l }); } while (take(','));
    if (c.some(x => x.name) && c.some(x => !x.name)) fail('ports are connected by name or by order, not both');
    return c;
  };
  const generateBlock = () => { const l = line(); if (take(';')) return { name: null, items: [], line: l }; if (!take('begin')) { const items = []; item(items); return { name: null, items, line: l, bare: true }; } const name = take(':') ? need('id').v : null, items = []; while (!take('end')) { if (is('eof')) fail('this generate begin has no end', l); item(items); } return { name, items, line: l }; };
  const item = out => {
    attributes(); const t = tok(), l = t.line;
    if (take(';')) return;
    if (t.t === 'nettype') { implicit = t.v !== 'none'; p++; return; }
    if (declaration(out, null)) return;
    if (t.t === 'function' || t.t === 'task') return subroutine(out);
    if (take('assign')) { strength(); noDelay('on an assign'); out.push(...list(() => { const al = line(), lhs = lvalue(); need('=', 'in the assign'); return { k: 'cont', lhs, rhs: expr(), line: al }; })); need(';'); return; }
    if (take('initial')) { out.push({ k: 'initial', body: statement(), line: l }); return; }
    if (take('always')) {
      if (is('#')) refuse('always #delay', l, 'ologic makes the clock itself; name it with // @clock');
      if (!take('@')) refuse('an always block without @(...)', l);
      let sens = [];
      if (take('*')) sens = null; else {
        need('('); if (take('*')) sens = null; else if (take('*)')) sens = undefined; else do { const edge = take('posedge') ? 'posedge' : take('negedge') ? 'negedge' : null; sens.push({ edge, e: expr(), line: line() }); } while (take(',') || take('or'));
        if (sens === undefined) sens = null; else need(')');
      }
      out.push({ k: 'always', sens, body: statement(), line: l }); return;
    }
    if (take('generate')) { while (!take('endgenerate')) { if (is('eof')) fail('this generate has no endgenerate', l); item(out); } return; }
    if (take('for')) { need('('); take('genvar'); const v = need('id').v; need('='); const init = expr(); need(';'); const c = expr(); need(';'); const v2 = need('id').v; need('='); const step = expr(); need(')'); if (v2 !== v) fail(`the generate loop steps ${v2}, not ${v}`, l); out.push({ k: 'genfor', v, init, c, step, body: generateBlock(), line: l }); return; }
    if (take('if')) { need('('); const c = expr(); need(')'); const a = generateBlock(), b = take('else') ? generateBlock() : null; out.push({ k: 'genif', c, a, b, line: l }); return; }
    if (take('case')) { need('('); const e = expr(); need(')'); const items = []; while (!take('endcase')) { if (is('eof')) fail('this generate case has no endcase', l); if (take('default')) { take(':'); items.push({ labels: null, body: generateBlock() }); } else { const labels = list(expr); need(':'); items.push({ labels, body: generateBlock() }); } } out.push({ k: 'gencase', e, items, line: l }); return; }
    if (t.t === 'begin') { const b = generateBlock(); out.push({ k: 'genblock', body: b, line: l }); return; }
    if (GATES.has(t.t)) {
      p++; strength(); noDelay('on a gate');
      out.push(...list(() => { const name = take('id')?.v || null, r = range(); need('('); const args = list(expr); need(')'); return { k: 'gate', gate: t.t, name, range: r, args, line: l }; })); need(';'); return;
    }
    if (REFUSED.has(t.t)) refuse(REFUSED.get(t.t), l);
    if (t.t === 'id') {
      p++; let ps = []; if (is('#')) { p++; if (!take('(')) ps = [{ name: null, e: primary(), line: l }]; else { ps = connections(); need(')'); } }
      if (!is('id')) fail(`"${t.v}" is not a statement or a module instance`, l);
      out.push(...list(() => { const name = need('id').v, r = range(); need('(', `after the instance name ${name}`); const conns = connections(); need(')'); return { k: 'inst', module: t.v, params: ps, name, range: r, conns, implicit, line: l }; })); need(';'); return;
    }
    fail(`unexpected "${t.v}" in a module`);
  };
  const module = () => {
    const l = line(); p++; const name = need('id').v, items = [], order = []; let ansi = false;
    if (take('#')) { need('('); if (!is(')')) do { take('parameter'); if (is('localparam')) refuse('a localparam in the port header'); params(items, false); } while (take(',')); need(')'); }
    if (take('(')) {
      let cur = null;
      if (!is(')')) do {
        attributes();
        if (is('input') || is('output') || is('inout')) { ansi = true; const dir = T[p++].t, net = NETS.has(tok().t) ? T[p++].t : 'wire', reg = !!take('reg'), integer = !!take('integer'); cur = { k: 'port', dir, net, reg: reg || integer, integer, ...(integer ? { signed: true, range: null } : type()) }; }
        if (is('.')) refuse('a port expression .name(...)');
        const pl = line(), n = need('id', 'in the port list').v; if (is('[')) refuse('an array port or port expression', pl); order.push(n);
        if (ansi) items.push({ ...cur, name: n, init: take('=') ? expr() : null, line: pl });
      } while (take(','));
      need(')', 'to close the port list');
    }
    need(';', `after the header of module ${name}`);
    const from = implicit; while (!take('endmodule')) { if (is('eof')) fail(`module ${name} has no endmodule`, l); item(items); }
    if (modules.has(name)) fail(`module ${name} is declared twice`, l);
    modules.set(name, { name, order, ansi, items, implicit: from, line: l });
  };
  while (!is('eof')) {
    attributes(); if (is('eof')) break;
    if (is('module') || is('macromodule')) module(); else if (is('nettype')) { implicit = tok().v !== 'none'; p++; } else if (REFUSED.has(tok().t)) refuse(REFUSED.get(tok().t)); else fail(`expected a module, found "${tok().v}"`);
  }
  if (!modules.size) throw new VerilogSyntaxError('there is no module here', 1);
  return { modules, notes, warnings };
}
