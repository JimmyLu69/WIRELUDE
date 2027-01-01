import { prepareLanguage, fillCatalog } from './catalog.ts'
export { prepareLanguage }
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
    fillCatalog(code, column, messages)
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
export let languageReady: Promise<void> | undefined
if (typeof document !== 'undefined') {
  let preferred = ''
  try {
    preferred = localStorage.getItem(key) ?? ''
  } catch {
    /* Use the browser preference. */
  }
  const code = valid(preferred) ? preferred : detectLanguage(navigator.languages ?? [navigator.language])
  const preparing = prepareLanguage(code)
  if (preparing) languageReady = preparing.then((ok) => setLanguage(ok ? code : 'en', false))
  else setLanguage(code, false)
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
