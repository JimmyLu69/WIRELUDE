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

export const languages = {
  en: 'English',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  pt: 'Português',
  nl: 'Nederlands',
  pl: 'Polski',
  ar: 'العربية',
  he: 'עברית',
  id: 'Bahasa Indonesia',
  yue: '粵語',
  vi: 'Tiếng Việt',
  bn: 'বাংলা',
  th: 'ไทย',
  hi: 'हिन्दी',
} as const
export type Language = keyof typeof languages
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
const codes = Object.keys(languages) as Language[]
const key = 'wirelude.language'
const valid = (code: string): code is Language => Object.hasOwn(languages, code)
export function detectLanguage(tags: readonly string[]): Language {
  for (const tag of tags) {
    const parts = tag.toLowerCase().split(/[-_]/)
    const code = parts[0]
    if (code === 'zh') {
      if (parts.includes('yue')) return 'yue'
      if (parts.includes('hans')) return 'zh-Hans'
      return parts.some((part) => ['tw', 'hk', 'mo', 'hant'].includes(part)) ? 'zh-Hant' : 'zh-Hans'
    }
    if (code === 'iw') return 'he'
    if (code === 'in') return 'id'
    if (valid(code)) return code
  }
  return 'en'
}

const messages = new Map<string, string>()
let current: Language = 'en'
export const getLanguage = () => current
export function setLanguage(code: Language, persist = true) {
  if (!valid(code)) return
  current = code
  messages.clear()
  if (code !== 'en') {
    const column = codes.indexOf(code)
    for (const row of studio) {
      messages.set(row[0], row[column])
      messages.set(row[0].toLowerCase(), row[column])
    }
    en.forEach((row, i) => {
      const words = core[code][i].split('|')
      row.split('|').forEach((phrase, j) => messages.set(phrase.toLowerCase(), words[j]))
    })
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = code
    document.documentElement.dir = code === 'ar' || code === 'he' ? 'rtl' : 'ltr'
    if (persist)
      try {
        localStorage.setItem(key, code)
      } catch {
        /* A private file:// tab can block storage. */
      }
  }
}
if (typeof document !== 'undefined') {
  let preferred = ''
  try {
    preferred = localStorage.getItem(key) ?? ''
  } catch {
    /* Use the browser preference. */
  }
  setLanguage(
    valid(preferred) ? preferred : detectLanguage(navigator.languages ?? [navigator.language]),
    false,
  )
}

/** Pass only presentation strings. Source IDs, project names and command payloads stay unchanged. */
export function translate(text: string): string {
  if (current === 'en' || !text) return text
  const key = text.trim()
  const result = messages.get(key) ?? messages.get(key.toLowerCase())
  return result ? text.replace(key, () => result) : text
}

export function trackTitle(track: { name: string; id: string }) {
  return track.name.toLowerCase() === track.id ? translate(track.name) : track.name
}

// A module called Add performs arithmetic. The Add button inserts a new node.
export function moduleTitle(name: string) {
  if (current === 'en') return name
  if (name === 'Add') return translate('Signal sum')
  if (name === 'Beats') return translate('Beat mixer')
  return translate(name)
}
