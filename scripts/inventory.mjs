// Extract names and categories only. No engine code or audio assets are distributed.
import { writeFileSync } from 'node:fs'
const version = 'v1.3.0'
const result = {}
for (const file of ['ModuleFactory', 'EffectFactory']) {
  const response = await fetch(
    'https://raw.githubusercontent.com/BespokeSynth/BespokeSynth/' + version + '/Source/' + file + '.cpp',
  )
  if (!response.ok) throw Error(response.statusText)
  const source = await response.text()
  for (const line of source.split('\n')) {
    const m = line.match(/^\s*REGISTER(\w*)\([^,]+,\s*(\w+),\s*kModuleCategory_(\w+)/)
    const e = line.match(/^\s*Register\("([^"]+)"/)
    if (m) (result[m[1] ? m[1] : m[3]] ??= []).push(m[2])
    if (e) (result.Effect ??= []).push(e[1])
  }
}
writeFileSync('docs/inventory.json', JSON.stringify({ version, categories: result }, null, 2) + '\n')
for (const [category, names] of Object.entries(result)) console.log(category, names.length, names.join(' '))
