import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  detectLanguage,
  getLanguage,
  languages,
  setLanguage,
  trackTitle,
  translate,
  type Language,
} from '../src/i18n.ts'
import { specs } from '../src/patch.ts'
import { demoProject } from '../src/demo.ts'

test('match browser languages, including scripts and regional variants', () => {
  for (const [tag, result] of Object.entries({
    'zh-Hans-HK': 'zh-Hans',
    'zh-CN': 'zh-Hans',
    zh_HK: 'zh-Hant',
    'zh-TW': 'zh-Hant',
    'zh-Hant': 'zh-Hant',
    'yue-Hant-HK': 'yue',
    'zh-yue': 'yue',
    'pt-PT': 'pt',
    'fr-CA': 'fr',
    'bn-BD': 'bn',
    'hi-IN': 'hi',
    'in-ID': 'id',
    'iw-IL': 'he',
    'en-US': 'en',
    unknown: 'en',
  })) {
    assert.equal(detectLanguage([tag]), result)
  }
  assert.equal(detectLanguage(['unknown', 'vi-VN', 'en-US']), 'vi')
  assert.equal(detectLanguage(['constructor', '__proto__']), 'en')
})
test('language changes only presentation, preserving IDs, custom names, whitespace and unknown strings', () => {
  const project = demoProject(),
    before = JSON.stringify([project, specs])
  try {
    for (const code of Object.keys(languages) as Language[]) {
      setLanguage(code, false)
      assert.equal(getLanguage(), code)
      if (code !== 'en') assert.notEqual(translate('Language'), 'Language', code)
      assert.equal(translate('  Play '), '  ' + translate('Play') + ' ')
      assert.equal(translate('fmSynth'), 'fmSynth')
      assert.equal(trackTitle({ id: 'bass', name: 'Play' }), 'Play')
      assert.equal(trackTitle(project.tracks[0]), translate('Drums'))
      assert.equal(translate('Record {label} automation').split('{label}').length, 2)
    }
    assert.equal(JSON.stringify([project, specs]), before)
  } finally {
    setLanguage('en', false)
  }
})
