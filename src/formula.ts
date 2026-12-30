import type { ParamSpec, PatchNode } from './patchTypes.ts'

export const formulaKeys = ['a', 'b', 'c', 'd', 'e'] as const
export const formulaParams: Record<string, ParamSpec> = Object.fromEntries(
  formulaKeys.map((key) => [
    key,
    { label: 'Formula ' + key, min: -8, max: 8, initial: key === 'a' ? 1 : 0, step: 0.01 },
  ]),
)
export const formulaDefault = (kind: string) => (kind === 'waveShaper' ? 'tanh(a*x)' : 'sin(pi*x*a)')
export function formulaSelected(node: PatchNode) {
  return node.kind === 'waveShaper'
    ? node.params.shape === 5
    : node.kind === 'expression' && node.params.fn === 7
}

const unary = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sinh',
  'cosh',
  'tanh',
  'abs',
  'sqrt',
  'cbrt',
  'exp',
  'log',
  'log2',
  'log10',
  'floor',
  'ceil',
  'trunc',
  'round',
  'sign',
  'fract',
])
const binary = new Set(['min', 'max', 'pow', 'atan2', 'mod', 'step'])
const ternary = new Set(['clamp', 'mix'])
const variables = ['x', 't', ...formulaKeys, 'x1', 'x2', 'y1', 'y2']
const precedence = new Map<string, number>([
  ['+', 1],
  ['-', 1],
  ['*', 2],
  ['/', 2],
  ['%', 2],
  ['^', 4],
  ['**', 4],
] as const)
export type FormulaToken = number | string

// Parse a small, bounded grammar directly to a stack program. Only literals,
// variable reads and the operator/function names above can reach the processor.
export function compileFormula(text: string, audio: boolean): FormulaToken[] {
  if (text.length > 256) throw Error('Use at most 256 characters.')
  text = text.replaceAll('−', '-').replaceAll('×', '*').replaceAll('÷', '/')
  const lexer = /\s+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[a-z][a-z0-9]*|π|τ|\*\*|[()+\-*/^%,]/iy
  let index = 0,
    token = '',
    pos = 0
  const out: FormulaToken[] = []
  function fail(reason: string): never {
    throw Error(reason + ' at character ' + (pos + 1) + '.')
  }
  function advance() {
    do {
      pos = index
      if (index >= text.length) {
        token = ''
        return
      }
      lexer.lastIndex = index
      const match = lexer.exec(text)
      if (!match) fail('Unexpected character')
      index = lexer.lastIndex
      token = match[0].toLowerCase()
    } while (!token.trim())
  }
  function take(expected: string) {
    if (token !== expected) fail('Expected ' + expected)
    advance()
  }
  function put(value: FormulaToken) {
    if (out.length >= 96) fail('Use a shorter formula')
    out.push(value)
  }
  function expression(min: number, depth: number) {
    if (depth > 24) fail('Too many nested operations')
    const name = token
    if (name === '+' || name === '-') {
      advance()
      expression(3, depth + 1)
      if (name === '-') put('neg')
    } else if (name === '(') {
      advance()
      expression(1, depth + 1)
      take(')')
    } else if (/^[0-9.]/.test(name)) {
      const num = Number(name)
      if (!Number.isFinite(num)) fail('Invalid number')
      put(num)
      advance()
    } else if (name === 'pi' || name === 'π' || name === 'tau' || name === 'τ') {
      put(name === 'pi' || name === 'π' ? Math.PI : Math.PI * 2)
      advance()
    } else if (variables.includes(name) && (audio || name.length === 1)) {
      put(name)
      advance()
    } else {
      const argc = unary.has(name) ? 1 : binary.has(name) ? 2 : ternary.has(name) ? 3 : 0
      if (!argc) fail(name ? 'Unknown name or operator' : 'Expected a number or variable')
      advance()
      take('(')
      for (let i = 0; i < argc; i++) {
        if (i) take(',')
        expression(1, depth + 1)
      }
      take(')')
      put(name)
    }
    while (token) {
      const op = token
      const rank = precedence.get(op) ?? 0
      if (rank < min) break
      advance()
      expression(rank === 4 ? rank : rank + 1, depth + 1)
      put(op === '**' ? '^' : op)
    }
  }
  advance()
  expression(1, 0)
  if (token) fail('Unexpected token')
  return out
}

export function formulaError(node: PatchNode): string | undefined {
  if (!formulaSelected(node)) return
  try {
    compileFormula(node.text ?? formulaDefault(node.kind), node.kind === 'waveShaper')
  } catch (e) {
    return (e as Error).message
  }
}
