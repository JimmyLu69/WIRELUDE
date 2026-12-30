import type { Note } from './types.ts'
type Test = (n: Note, i: number) => number
const levels: Record<string, number> = {
  '|': 1,
  '||': 1,
  '&': 2,
  '&&': 2,
  '=': 3,
  '==': 3,
  '!=': 3,
  '>': 3,
  '<': 3,
  '>=': 3,
  '<=': 3,
  '+': 4,
  '-': 4,
  '*': 5,
  '/': 5,
  '%': 5,
}
function combine(op: string, x: number, y: number) {
  switch (op) {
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
      return +(x !== y)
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
      .match(/\d*\.\d+|\d+|[a-z]+|&&|\|\||==|!=|<=|>=|\S/g) ?? []
  if (tokens.length > 96) throw Error('Rule is too long.')
  let cursor = 0
  const vars: Record<string, Test> = {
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
    } else if (t === '-' || t === '!') {
      const arg = expression(6)
      left = (n, i) => (t === '-' ? -arg(n, i) : +!arg(n, i))
    } else if (Object.hasOwn(vars, t)) left = vars[t]
    else if (Number.isFinite(Number(t))) left = () => Number(t)
    else throw Error('Expected a number or a note variable.')
    while (levels[tokens[cursor]] >= min) {
      const op = tokens[cursor++],
        a = left,
        b = expression(levels[op] + 1)
      left = (n, i) => combine(op, a(n, i), b(n, i))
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
