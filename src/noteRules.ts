import type { Note } from './types.ts'
type Test = (n: Note, i: number) => number
// Fixed numeric vocabulary. No lookups on the note object outside the variable
// table below, and no user-defined calls, assignments, or looping constructs.
const unary: Record<string, (x: number) => number> = {
  abs: Math.abs,
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  floor: Math.floor,
  ceil: Math.ceil,
  round: (x) => Math.sign(x) * Math.round(Math.abs(x)),
  trunc: Math.trunc,
  frac: (x) => x - Math.trunc(x),
  sgn: Math.sign,
  exp: Math.exp,
  expm1: Math.expm1,
  log: Math.log,
  log2: Math.log2,
  log10: Math.log10,
  log1p: Math.log1p,
}
const binary: Record<string, (x: number, y: number) => number> = {
  atan2: Math.atan2,
  hypot: Math.hypot,
  pow: Math.pow,
  mod: (x, y) => x % y,
  logn: (x, y) => Math.log(x) / Math.log(y),
  xor: (x, y) => +(!!x !== !!y),
}
const aggregate: Record<string, (a: number, b: number) => number> = {
  min: Math.min,
  max: Math.max,
  sum: (x, y) => x + y,
  avg: (x, y) => x + y,
  mul: (x, y) => x * y,
}
function call(name: string, args: Test[]): Test {
  const [a, b, c] = args
  if (name === 'if' && args.length === 3)
    return (n, i) => {
      const condition = a(n, i)
      if (!Number.isFinite(condition)) return NaN
      return condition ? b(n, i) : c(n, i)
    }
  if ((name === 'inrange' || name === 'clamp') && args.length === 3)
    return (n, i) => {
      const low = a(n, i),
        x = b(n, i),
        high = c(n, i)
      if (!Number.isFinite(low) || !Number.isFinite(x) || !Number.isFinite(high) || low > high) return NaN
      return name === 'inrange' ? +(low <= x && x <= high) : Math.max(low, Math.min(high, x))
    }
  if (Object.hasOwn(unary, name) && args.length === 1) {
    const f = unary[name]
    return (n, i) => {
      const x = a(n, i)
      return Number.isFinite(x) ? f(x) : NaN
    }
  }
  if (Object.hasOwn(binary, name) && args.length === 2) {
    const f = binary[name]
    return (n, i) => {
      const x = a(n, i),
        y = b(n, i)
      return Number.isFinite(x) && Number.isFinite(y) ? f(x, y) : NaN
    }
  }
  if (Object.hasOwn(aggregate, name) && args.length) {
    const f = aggregate[name]
    return (n, i) => {
      let value = a(n, i)
      for (let j = 1; j < args.length; j++) {
        const next = args[j](n, i)
        if (!Number.isFinite(value) || !Number.isFinite(next)) return NaN
        value = f(value, next)
      }
      return name === 'avg' ? value / args.length : value
    }
  }
  throw Error('Unknown function or invalid argument count.')
}
const levels: Record<string, number> = {
  '|': 1,
  '||': 1,
  xor: 1,
  xnor: 1,
  nor: 1,
  '&': 2,
  '&&': 2,
  nand: 2,
  '=': 3,
  '==': 3,
  '!=': 3,
  '<>': 3,
  '>': 3,
  '<': 3,
  '>=': 3,
  '<=': 3,
  '+': 4,
  '-': 4,
  '*': 5,
  '/': 5,
  '%': 5,
  '^': 6,
}
function combine(op: string, x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return NaN
  switch (op) {
    case '^':
      return x ** y
    case '+':
      return x + y
    case '-':
      return x - y
    case '*':
      return x * y
    case '/':
      return x / y
    case '%':
      return x % y
    case '>':
      return +(x > y)
    case '<':
      return +(x < y)
    case '>=':
      return +(x >= y)
    case '<=':
      return +(x <= y)
    case '!=':
    case '<>':
      return +(x !== y)
    case 'xor':
      return +(!!x !== !!y)
    case 'xnor':
      return +(!!x === !!y)
    case 'nand':
      return +!(x && y)
    case 'nor':
      return +!(x || y)
    case '&':
    case '&&':
      return +(!!x && !!y)
    case '|':
    case '||':
      return +(!!x || !!y)
    default:
      return +(x === y)
  }
}
export function noteRule(source: string, raw = false) {
  if (source.length > 256) throw Error('Use at most 256 characters per output.')
  const tokens =
    source
      .toLowerCase()
      .replace(/\band\b/g, '&')
      .replace(/\bor\b/g, '|')
      .match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z][a-z0-9_]*|&&|\|\||==|!=|<>|<=|>=|\S/g) ?? []
  if (tokens.length > 96) throw Error('Rule is too long.')
  let cursor = 0
  const vars: Record<string, Test> = {
    pi: () => Math.PI,
    true: () => 1,
    false: () => 0,
    p: (n) => n.pitch,
    v: (n) => n.velocity * (raw ? 127 : 1),
    vel: (n) => n.velocity * 127,
    t: (n) => n.step,
    l: (n) => n.length,
    i: (_, i) => i,
    b: (n) => n.bend ?? 0,
    w: (n) => n.wheel ?? 0,
    a: (n) => n.pressure ?? 0,
  }
  function expression(min: number): Test {
    const t = tokens[cursor++]
    let left: Test
    if (t === '(') {
      left = expression(0)
      if (tokens[cursor++] !== ')') throw Error('Missing closing parenthesis.')
    } else if (t === '-' || t === '+' || t === '!' || t === 'not') {
      const arg = expression(6)
      left = (n, i) => {
        const value = arg(n, i)
        if (!Number.isFinite(value)) return NaN
        return t === '-' ? -value : t === '+' ? value : +!value
      }
    } else if (tokens[cursor] === '(' && /^[a-z]/.test(t)) {
      cursor++
      const args = [expression(0)]
      while (tokens[cursor] === ',') {
        cursor++
        args.push(expression(0))
      }
      if (tokens[cursor++] !== ')') throw Error('Missing closing parenthesis.')
      left = call(t, args)
    } else if (Object.hasOwn(vars, t)) left = vars[t]
    else if (Number.isFinite(Number(t))) left = () => Number(t)
    else throw Error('Expected a number or a note variable.')
    while (Object.hasOwn(levels, tokens[cursor]) && levels[tokens[cursor]] >= min) {
      const op = tokens[cursor++],
        a = left,
        b = expression(levels[op] + (op === '^' ? 0 : 1))
      left = (n, i) => {
        const x = a(n, i)
        if ((op === '&' || op === '&&') && x === 0) return 0
        if ((op === '|' || op === '||') && Number.isFinite(x) && x !== 0) return 1
        return combine(op, x, b(n, i))
      }
    }
    return left
  }
  const run = expression(0)
  if (cursor !== tokens.length) throw Error('Unexpected operator.')
  return (n: Note, i: number) => {
    const result = run(n, i)
    return Number.isFinite(result) && result !== 0
  }
}
