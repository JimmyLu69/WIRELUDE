import type { Action, Session } from '../src/types.ts'
import { baseURL } from './port.ts'

export async function request<T>(path: string, input?: unknown): Promise<T> {
  const response = await fetch(baseURL + '/api/' + path, {
    method: input ? 'POST' : 'GET',
    headers: input ? { 'Content-Type': 'application/json' } : undefined,
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(path === 'measure' || path === 'score-report' ? 300_000 : 8_000),
    redirect: 'error',
  }).catch(() => {
    throw new Error(`Cannot connect to WIRELUDE at ${baseURL}. Run npm run dev in the project first.`)
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`)
  return result
}

export const readSession = () => request<Session>('session')

export async function writeSession(action: Action) {
  const { revision, draft, activity, canUndo, canRedo } = await request<Session>('action', action)
  return { revision, draft: draft?.label ?? null, lastAction: activity[0], canUndo, canRedo }
}

export async function playback(command: string, step?: number) {
  const { listeners } = await request<{ listeners: number }>('playback', { command, step })
  return {
    command,
    listeners,
    message: listeners
      ? 'Sent. Sound requires a browser tab with audio unlocked.'
      : `No studio connected. Open ${baseURL} and press Play.`,
  }
}
