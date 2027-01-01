import en from './locales/en.json'
import zhHans from './locales/zh-Hans.json'
import zhHant from './locales/zh-Hant.json'
import ja from './locales/ja.json'
import ko from './locales/ko.json'
import fr from './locales/fr.json'
import de from './locales/de.json'
import es from './locales/es.json'
import pt from './locales/pt.json'
import nl from './locales/nl.json'
import pl from './locales/pl.json'
import ar from './locales/ar.json'
import he from './locales/he.json'
import id from './locales/id.json'
import yue from './locales/yue.json'
import vi from './locales/vi.json'
import bn from './locales/bn.json'
import th from './locales/th.json'
import hi from './locales/hi.json'
import studio from './locales/studio.json'

const core = {
  en: en,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant,
  ja: ja,
  ko: ko,
  fr: fr,
  de: de,
  es: es,
  pt: pt,
  nl: nl,
  pl: pl,
  ar: ar,
  he: he,
  id: id,
  yue: yue,
  vi: vi,
  bn: bn,
  th: th,
  hi: hi,
}
// The desktop and the standalone HTML keep every translation offline.
export function prepareLanguage(_code: string): Promise<boolean> | undefined {
  return undefined
}
export function fillCatalog(code: keyof typeof core, column: number, messages: Map<string, string>) {
  for (const row of studio) {
    messages.set(row[0], row[column])
    messages.set(row[0].toLowerCase(), row[column])
  }
  en.forEach((row, i) => {
    const words = core[code][i].split('|')
    row.split('|').forEach((phrase, j) => messages.set(phrase.toLowerCase(), words[j]))
  })
}
