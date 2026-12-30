import type { Note } from './types.ts'
type Test = (n: Note, i: number) => number
// Scalar math only. The parser cannot resolve JavaScript objects or call user functions.
const unary: Record<string, (x: number) => number> = {
  abs: Math.abs,
  asinh: Math.asinh,
  acosh: Math.acosh,
  atanh: Math.atanh,
  sign: Math.sign,
  sinc: (x) => (x === 0 ? 1 : Math.sin(x) / x),
  sec: (x) => 1 / Math.cos(x),
  csc: (x) => 1 / Math.sin(x),
  cot: (x) => 1 / Math.tan(x),
  rad2deg: (x) => (x * 180) / Math.PI,
  deg2rad: (x) => (x * Math.PI) / 180,
  deg2grad: (x) => (x * 10) / 9,
  grad2deg: (x) => (x * 9) / 10,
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
  root: (x, y) => (x < 0 && y % 2 !== 0 ? -Math.pow(-x, 1 / y) : Math.pow(x, 1 / y)),
  roundn: (x, n) => (Math.sign(x) * Math.round(Math.abs(x) * 10 ** Math.trunc(n))) / 10 ** Math.trunc(n),
  equal: (x, y) => +(Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y))),
  not_equal: (x, y) => +(Math.abs(x - y) > 1e-6 * Math.max(1, Math.abs(x), Math.abs(y))),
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
export const ruleLimit = 1024
// Compile once per output. Local scalars belong to the current note only.
// Loops share a fuel counter, including nested branches. No generated JS.
export function noteRule(source: string, raw = false) {
  if (source.length > ruleLimit) throw Error('Use at most ' + ruleLimit + ' characters per output.')
  const tokens =
    source
      .toLowerCase()
      .replace(/\band\b/g, '&')
      .replace(/\bor\b/g, '|')
      .match(/(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z][a-z0-9_]*|&&|\|\||==|!=|<>|<=|>=|[:+*/%^-]=|\S/g) ?? []
  if (tokens.length > 384) throw Error('Rule is too long.')
  let cursor = 0,
    depth = 0,
    budget = 0
  const vars: Record<string, Test> = {
    pi: () => Math.PI,
    e: () => Math.E,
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
  const locals = new Map<string, number>()
  const slots: number[] = []
  const next = () => tokens[cursor]
  const accept = (op: string) => next() === op && !!++cursor
  function expect(op: string) {
    if (!accept(op)) throw Error('Expected “' + op + '” at token ' + (cursor + 1) + '.')
  }
  function assignment(): Test {
    const declare = accept('var')
    const name = next(),
      op = tokens[cursor + 1]
    if (!declare && ![':=', '+=', '-=', '*=', '/=', '%=', '^='].includes(op)) return expression(0)
    if (
      !/^[a-z][a-z0-9_]*$/.test(name ?? '') ||
      Object.hasOwn(vars, name) ||
      ['if', 'for', 'repeat', 'until', 'else', 'while', 'not', 'var'].includes(name)
    )
      throw Error('Assign only to local variables.')
    if (declare && (locals.has(name) || op !== ':=')) throw Error('Declare a fresh name with var and :=.')
    const index = declare ? slots.length : locals.get(name)
    if (index === undefined) throw Error('Declare ' + name + ' before assigning it.')
    cursor += 2
    const rhs = expression(0)
    if (declare) {
      locals.set(name, index)
      slots.push(0)
    }
    return (n, i) => {
      const value = rhs(n, i)
      return (slots[index] = op === ':=' ? value : combine(op[0], slots[index], value))
    }
  }
  function program(block = false): Test {
    if (block) expect('{')
    const names = new Set(locals.keys())
    const statements: Test[] = []
    while (cursor < tokens.length && next() !== '}') {
      const control = ['for', 'while', 'repeat'].includes(next())
      const statement = control ? loop() : assignment()
      statements.push(statement)
      if (
        next() === ';' &&
        statements.length === 1 &&
        !locals.size &&
        !control &&
        tokens[cursor - 1] !== '}' &&
        cursor + 1 < tokens.length
      )
        throw Error('Start a sequence with a variable or a control statement.')
      if (!accept(';') && tokens[cursor - 1] !== '}') break
    }
    if (block) expect('}')
    if (!statements.length) throw Error('Expected an expression.')
    for (const key of locals.keys()) if (!names.has(key)) locals.delete(key)
    if (statements.length === 1) return statements[0]
    return (n, i) => {
      let result = 0
      for (const s of statements) {
        result = s(n, i)
        if (!Number.isFinite(result)) return NaN
      }
      return result
    }
  }
  function loop(): Test {
    const kind = tokens[cursor++]
    const names = new Set(locals.keys())
    let init: Test | undefined, advance: Test | undefined, body: Test, condition: Test
    if (kind === 'repeat') {
      body = program(true)
      expect('until')
      condition = expression(0)
    } else {
      expect('(')
      if (kind === 'for') {
        init = assignment()
        expect(';')
      }
      condition = expression(0)
      if (kind === 'for') {
        expect(';')
        advance = assignment()
      }
      expect(')')
      body = program(true)
    }
    for (const key of locals.keys()) if (!names.has(key)) locals.delete(key)
    return (n, i) => {
      if (init && !Number.isFinite(init(n, i))) return NaN
      let result = 0
      while (--budget >= 0) {
        if (kind !== 'repeat') {
          const check = condition(n, i)
          if (!Number.isFinite(check)) return NaN
          if (!check) return result
        }
        result = body(n, i)
        if (!Number.isFinite(result) || (advance && !Number.isFinite(advance(n, i)))) return NaN
        if (kind === 'repeat') {
          const done = condition(n, i)
          if (!Number.isFinite(done)) return NaN
          if (done) return result
        }
      }
      return NaN
    }
  }
  function expression(min: number): Test {
    if (++depth > 48) throw Error('Expression nesting is too deep.')
    const t = tokens[cursor++]
    let left: Test
    if (t === '(' || t === '[') {
      left = expression(0)
      expect(t === '(' ? ')' : ']')
    } else if (t === '-' || t === '+' || t === '!' || t === 'not') {
      const arg = expression(6)
      left = (n, i) => {
        const value = arg(n, i)
        return !Number.isFinite(value) ? NaN : t === '-' ? -value : t === '+' ? value : +!value
      }
    } else if (/^[a-z]/.test(t) && !locals.has(t) && !Object.hasOwn(vars, t) && accept('(')) {
      const args = [expression(0)]
      while (accept(',')) args.push(expression(0))
      expect(')')
      if (t === 'if' && args.length === 1 && next() === '{') {
        args.push(program(true), accept('else') ? program(true) : () => 0)
      }
      left = call(t, args)
    } else if (Object.hasOwn(vars, t)) left = vars[t]
    else if (locals.has(t)) {
      const index = locals.get(t)!
      left = () => slots[index]
    } else if (Number.isFinite(Number(t)) && t.length <= 48) left = () => Number(t)
    else throw Error('Expected a number or variable at token ' + cursor + '.')
    while (true) {
      const implicit =
        next() === '(' || (/^[a-z]/.test(next()) && (locals.has(next()) || Object.hasOwn(vars, next())))
      const op = implicit ? '*' : next()
      if (!Object.hasOwn(levels, op) || levels[op] < min) break
      if (!implicit) cursor++
      const a = left,
        b = expression(levels[op] + (op === '^' ? 0 : 1))
      left = (n, i) => {
        const x = a(n, i)
        if ((op === '&' || op === '&&') && x === 0) return 0
        if ((op === '|' || op === '||') && Number.isFinite(x) && x !== 0) return 1
        return combine(op, x, b(n, i))
      }
    }
    if (min === 0 && accept('?')) {
      const yes = expression(0)
      expect(':')
      left = call('if', [left, yes, expression(0)])
    }
    --depth
    return left
  }
  const run = program()
  if (cursor !== tokens.length) throw Error('Unexpected operator at token ' + (cursor + 1) + '.')
  return (n: Note, i: number) => {
    slots.fill(0)
    budget = 256
    const result = run(n, i)
    return budget >= 0 && Number.isFinite(result) && result !== 0
  }
}
