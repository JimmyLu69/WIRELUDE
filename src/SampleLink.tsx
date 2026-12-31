import { referenceProposal } from './reference-review.ts'
import { checkRepair, directMusic } from './ear.ts'
import { useEffect, useRef, useState } from 'react'
import type { Session } from './types.ts'
import { request, msg } from './util.ts'
import { word as w } from './StudioTools.tsx'
import { mixLab, diagnoseProject, labReport } from './mix-lab.ts'
import { musicReview } from './music-critic.ts'
import { renderCheck } from './mix-feedback.ts'
export function SampleLink({ s, visible }: { s: Session; visible: boolean }) {
  const [enabled, set] = useState(false)
  const [state, status] = useState('')
  const current = useRef(s)
  current.current = s
  useEffect(() => {
    if (!enabled) return
    const link = new EventSource('/api/analysis-link')
    const ready = () => status(w('Connected', '已连接'))
    link.onopen = ready
    link.onerror = () => {
      link.close()
      set(false)
      status(w('Disconnected', '已断开'))
    }
    link.onmessage = async (e) => {
      const task = JSON.parse(e.data),
        snapshot = current.current
      const id = task.id,
        options = task.options
      status(w('Analyzing', '分析中'))
      try {
        if (snapshot.revision !== task.revision) throw Error('Stale revision')
        const p = task.preview ? snapshot.draft!.project : snapshot.project
        // Only statistics and edit proposals cross the bridge. Never serialize PCM.
        const result =
          task.mode === 'music'
            ? options.referenceStyle
              ? await referenceProposal(p, options.referenceStyle, options.variation, options.passes)
              : options.director
                ? await directMusic(p, options.director, options.shape)
                : options.feedbackLoop
                  ? await checkRepair(p)
                  : await musicReview(p, {
                      ...options,
                      compareWith: task.compare ? snapshot.draft?.project : undefined,
                    })
            : task.mode === 'diagnose'
              ? await diagnoseProject(p, options.profile)
              : task.mode === 'mix'
                ? labReport(await mixLab(p, options))
                : await renderCheck(p, {
                    ...options,
                    exportPair: false,
                    compareWith: task.compare ? snapshot.draft?.project : undefined,
                  })
        if (link.readyState === EventSource.OPEN) await request('measurement', { id, result })
      } catch (error) {
        await request('measurement', { id, error: msg(error) }).catch(() => {})
      } finally {
        ready()
      }
    }
    return () => link.close()
  }, [enabled])
  return visible || enabled ? (
    <label className="wl-row">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(e) => {
          set(e.target.checked)
          status('')
        }}
      />
      {w(
        'Allow local MCP sample analysis while this workspace is open',
        '允许 MCP 在本工作区打开期间分析私人采样，仅返回统计和编辑建议',
      )}{' '}
      <small>{state}</small>
    </label>
  ) : null
}
