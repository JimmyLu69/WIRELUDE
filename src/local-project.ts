import { useState, useEffect } from 'react'
import type { Project } from './types.ts'
// The portable format has no persistent UUID. Include the project name, session and source identities.
export function projectKey(p: Project) {
  return [
    location.pathname,
    p.name,
    ...p.tracks.map((t) => t.id),
    p.production?.timeline?.lanes[0]?.id ?? 'pattern',
  ]
    .map(encodeURIComponent)
    .join('/')
}
export function useProjectValue<T>(
  project: Project,
  name: string,
  initial: T,
  check?: (item: unknown) => item is T,
) {
  const key = 'wirelude.local.26/' + projectKey(project) + '/' + name
  const [value, save] = useState<T>(() => {
    try {
      const entry = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (entry != null && (check ? check(entry) : typeof entry === typeof initial)) return entry
    } catch {}
    return initial
  })
  const [failed, fail] = useState(false)
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
      fail(false)
    } catch {
      fail(true)
    }
  }, [key, value])
  return [value, save, failed] as const
}
