import assert from 'node:assert/strict'
import test from 'node:test'
import { compileFormula, formulaError } from '../src/formula.ts'
import { makeNode, patchSchema } from '../src/patch.ts'

test('formulas have normal precedence, right associative powers, unary signs and fixed arity', () => {
  assert.deepEqual(compileFormula('-2^3**2 + 1e-2*x', false), [2, 3, 2, '^', '^', 'neg', 0.01, 'x', '*', '+'])
  assert.deepEqual(compileFormula('mix(sin(τ*t),a×x^(−2),.25)', false), [
    2 * Math.PI,
    't',
    '*',
    'sin',
    'a',
    'x',
    2,
    'neg',
    '^',
    '*',
    0.25,
    'mix',
  ])
  assert.deepEqual(compileFormula('clamp(x1+y2,-1,1)', true), ['x1', 'y2', '+', 1, 'neg', 1, 'clamp'])
  assert.throws(() => compileFormula('x1+y2', false))
})
test('invalid names, statements, property access and unbounded syntax are rejected', () => {
  for (const text of [
    '',
    'x x',
    'x;2',
    'x[0]',
    'sin.call(x)',
    'window',
    'constructor(x)',
    'process.exit()',
    'sqrt(1,2)',
    'clamp(x,0)',
    'a=2',
    '1e999',
    'x +',
    'x//2',
    'x'.repeat(257),
    '('.repeat(26) + 'x' + ')'.repeat(26),
    '1+'.repeat(49) + '1',
  ]) {
    assert.throws(() => compileFormula(text, true), text)
  }
})
test('legacy curves keep their numeric IDs and new formula patches validate before rendering', () => {
  for (const [kind, param, index] of [
    ['waveShaper', 'shape', 5],
    ['expression', 'fn', 7],
  ] as const) {
    const n = makeNode(kind, 'test', 0, 0, { [param]: index })
    const valid = () => patchSchema.safeParse({ nodes: [n], cables: [] }).success
    assert.equal(valid(), true)
    n.text = 'sin(tau*t)*a + b*x + c*d*e'
    assert.equal(valid(), true)
    n.text = 'unknown(x)'
    assert.match(formulaError(n)!, /character/)
    assert.equal(valid(), false)
    n.params[param] = index - 1
    for (const k of ['a', 'b', 'c', 'd', 'e']) delete n.params[k]
    assert.equal(valid(), true)
    assert.equal(formulaError(n), undefined)
  }
})
