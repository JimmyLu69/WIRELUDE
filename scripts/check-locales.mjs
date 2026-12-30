import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { languages } from '../src/i18n.ts'
import { localeKeys } from './locale-keys.mjs'
import { localize } from './localize.mjs'

const codes = Object.keys(languages)
const read = (code) => JSON.parse(readFileSync('src/locales/' + code + '.json', 'utf8'))
const rows = (code) => read(code).map((row) => row.split('|'))
const base = rows('en')
const slots = (s) => s.match(/\{[a-z]+\}/gi)?.sort() ?? []
const check = (text, key, code) => {
  assert.ok(text.trim() && !/[\u0000\uFFFD⁇]/.test(text), code + ' ' + key)
  assert.deepEqual(slots(text), slots(key), code + ' ' + key)
}
for (const code of codes) {
  const phrases = rows(code)
  assert.deepEqual(
    phrases.map((r) => r.length),
    base.map((r) => r.length),
    code,
  )
  phrases.forEach((row, i) => row.forEach((text, j) => check(text, base[i][j], code)))
}
const keys = new Set(base.flat().map((s) => s.toLowerCase()))
assert.equal(keys.size, base.flat().length)
const studio = read('studio')
for (const row of studio) {
  assert.equal(row.length, codes.length, row[0])
  row.forEach((s, i) => check(s, row[0], codes[i]))
  keys.add(row[0].toLowerCase())
}
const missing = localeKeys().filter((k) => !keys.has(k.toLowerCase()))
assert.deepEqual(missing, [], 'Missing studio translations · ' + missing.join(' / '))
const template = `<div className="Play" title="Play" onClick={()=>send('Play')}>
  <input value="Play" placeholder="Play" />
  <option>Play</option><option value="Play">Play</option>
  <kbd>Play</kbd><code>Play</code>{name}
  {active === 'Play' ? 'Pause' : 'Play'}</div>`
const compiled = localize(template)
assert.ok(compiled.includes('className="Play" title={__wl("Play")} onClick={()=>send(\'Play\')}'))
assert.ok(compiled.includes('value="Play" placeholder={__wl("Play")}'))
assert.ok(compiled.includes('<option>Play</option><option value="Play">{__wl("Play")}</option>'))
assert.ok(compiled.includes('<kbd>Play</kbd><code>Play</code>{name}'))
assert.ok(compiled.includes("active === 'Play' ? " + '__wl("Pause") : __wl("Play")'))
console.log(
  codes.length +
    ' languages · ' +
    base.flat().length +
    ' core messages · ' +
    studio.length +
    ' studio strings',
)
