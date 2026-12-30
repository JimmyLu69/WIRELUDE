import assert from 'node:assert/strict'
import test from 'node:test'
import { noteRule } from '../src/noteRules.ts'
import { makeNode, noteStream, patchSchema } from '../src/patch.ts'
import { demoProject } from '../src/demo.ts'

const note = (pitch: number, velocity = 0.8, step = 0) => ({ pitch, velocity, step, length: 1 })
const match = (source: string) => noteRule(source)(note(60), 2)

test('range and clamp use low, value, high and include both endpoints', () => {
  const inside = noteRule('INRANGE(48,p,72) and clamp(60, p, 65) >= 60')
  assert.deepEqual(
    [47, 48, 60, 72, 73].map((p) => inside(note(p), 0)),
    [false, true, true, true, false],
  )
  assert.ok(match('clamp(64,p,72) = 64 && clamp(0,p,12) = 12'))
  assert.ok(match('min(72,p,84) = max(36,48,p) and avg(p,72,48) = 60'))
  assert.ok(match('sum(1,2,i)=5 & mul(i,3,4)=24'))
  assert.ok(noteRule('inrange(96,v,127)', true)(note(60), 0))
  assert.ok(!match('inrange(96,v,127)'))
})

test('bounded math includes powers, nested calls, lazy branches and logical operators', () => {
  assert.ok(match('abs(sin(pi / 2) - 1) < 1e-6 & sqrt((p-48)^2) = 12'))
  assert.ok(match('-2^2 = -4 and 2^3^2=512 and 2^-2=.25'))
  assert.ok(match('log2(8)=3 and mod(5,2)=1 and sgn(-p)=-1'))
  assert.ok(match('if(p = 60, if(vel >= 90, true, false), sqrt(-1))'))
  assert.ok(match('if(false,1/0,not(v < .3))'))
  assert.ok(match('(p = 60) xor (v < .4)'))
  assert.ok(!match('xor(p, 1)'))
  assert.ok(match('p <> 0 && (false nand true) && (true xnor true)'))
  assert.ok(match('1 || (1 / 0)'))
})

test('malformed, unbounded and non-finite rules cannot activate a route', () => {
  for (const s of [
    'constructor(1)',
    'globalThis.process.exit()',
    'p.constructor',
    'min()',
    'if(1,1)',
    'abs(2,3)',
    'clamp(0,1,)',
    'min(1,2',
    '1;2',
    'v:=0',
    'while(1)',
    '1'.repeat(257),
    '!'.repeat(96) + '1',
  ])
    assert.throws(() => noteRule(s), s)
  for (const s of ['1/0', 'not(sqrt(-1))', 'max(2,1/0)', 'if(log(-1),1,1)', '10^500 > 1'])
    assert.equal(match(s), false, s)
})

test('all five named taps route original notes, with an independent reject tap', () => {
  const keys = {
    ...makeNode('liveKeys', 'keys', 0, 0),
    pattern: [note(48, 0.8), note(60, 0.2, 2), note(72, 0.9, 4)],
  }
  const router = {
    ...makeNode('noteExpression', 'filter', 0, 0),
    text: [
      'inrange(48,p,60)',
      'if(v>.5,p>=60,0)',
      'abs(p-60)=12',
      'min(p,60)=max(60,p)',
      '(p>=60) xor (vel>90)',
    ].join('\n'),
  }
  const names = ['A', 'B', 'C', 'D', 'E', 'Match', 'Reject']
  const sinks = names.map((tap) => makeNode('oscillator', 'out' + tap, 0, 0))
  const patch = patchSchema.parse({
    nodes: [keys, router, ...sinks],
    cables: [
      { from: 'keys', to: 'filter', port: 'events' },
      ...names.map((tap) => ({ from: 'filter', tap, to: 'out' + tap, port: 'events' })),
    ],
  })
  const streams = noteStream({ ...demoProject(), patch })
  assert.deepEqual(
    sinks.map((s) => streams.get(s.id)?.map((n) => n.pitch) ?? []),
    [[48, 60], [72], [48, 72], [60], [48, 60], [48, 60], [72]],
  )
  assert.equal(streams.get('outB')?.[0].velocity, 0.9)
})
test('local variables, bounded statements and math per note use independent storage', () => {
  const r = noteRule('var x:=p; while(x>=12){x-=12;};x=0')
  assert.deepEqual(
    [60, 61, 72, 0, 125].map((v) => r(note(v), 0)),
    [true, false, true, true, false],
  )
  assert.ok(match('var total:=0; for(var k:=0;k<5;k+=1){total+=k;}; total=10'))
  assert.ok(match('var x:=0; repeat {x+=1;} until(x=4);x=4'))
  assert.ok(match('var x:=1; if(p=60){x*=3;}else{x:=0;}; x=3'))
  assert.ok(match('p>24 ? equal(2p,120) : 1/0'))
  assert.ok(match('roundn(1.234,2)=1.23 and sinc(0)=1 and root(-8,3)=-2 and rad2deg(pi)=180'))
  assert.equal(match('var x:=1;while(x>0){x+=1;};x'), false)
  assert.equal(match('var x:=1;while(x){while(x){x:=1;}};x'), false)
  for (const s of ['p:=1', 'var p:=1;p', 'var k:=0;k.__proto__', 'var k:=p;while(k>2){var z:=1;k-=1;};z'])
    assert.throws(() => noteRule(s))
})
test('control flow routes five separate streams without mutating the input or note expression', () => {
  const input = {
    ...makeNode('liveKeys', 'in', 0, 0),
    pattern: [
      { ...note(60, 1), pressure: 0.9 },
      { ...note(62, 0.5, 3), pressure: 0.1 },
    ],
  }
  const router = makeNode('noteExpression', 'rules', 0, 0, { raw: 1 })
  router.text = [
    'var x:=p;while(x>=12){x-=12;};x=0',
    'var k:=0;for(var j:=0;j<2;j+=1){k+=p;};k=124',
    'v>100',
    'if(a>.5){1}else{0}',
    'v<80?1:0',
  ].join('\n')
  const out = [...'ABCDE'].map((key) => makeNode('oscillator', 'to' + key, 0, 0))
  const patch = patchSchema.parse({
    nodes: [input, router, ...out],
    cables: [
      { from: 'in', to: 'rules', port: 'events' },
      ...out.map((n, i) => ({ from: 'rules', tap: 'ABCDE'[i], to: n.id, port: 'events' })),
    ],
  })
  const streams = noteStream({ ...demoProject(), patch })
  assert.deepEqual(
    out.map((n) => streams.get(n.id)?.map((v) => v.pitch)),
    [[60], [62], [60], [60], [62]],
  )
  assert.equal(streams.get('toD')![0].pressure, 0.9)
})
