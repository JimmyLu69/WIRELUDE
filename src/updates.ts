export const releaseAPI = 'https://api.github.com/repos/JimmyLu69/WIRELUDE/releases/latest'
export const releases = 'https://github.com/JimmyLu69/WIRELUDE/releases'
export const stable = (v: unknown): v is string =>
  typeof v === 'string' && /^(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})\.(?:0|[1-9]\d{0,6})$/.test(v)
export function newer(a: string, b: string) {
  if (!stable(a) || !stable(b)) return false
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}
export function releaseVersion(info: { tag_name?: unknown; draft?: unknown; prerelease?: unknown }) {
  const tag = info?.tag_name
  if (
    typeof tag !== 'string' ||
    tag[0] !== 'v' ||
    !stable(tag.slice(1)) ||
    info.draft !== false ||
    info.prerelease !== false
  )
    throw Error('Invalid stable release')
  return tag.slice(1)
}
export type UpdateInfo = { version: string; installed?: string; build?: string }
