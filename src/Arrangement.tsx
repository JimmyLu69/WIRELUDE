import { trackTitle } from './i18n'
import { memo, type CSSProperties } from 'react'
import {
  Cable,
  Drum,
  Guitar,
  Piano,
  Waves,
  Lock,
  LockOpen,
  Layers,
  X,
  Undo2,
  Redo2,
  Pencil,
} from 'lucide-react'
import type { Project, Track, TrackId, Edit, TrackPatch } from './types.ts'
import { clamp, colors, steps, db } from './util.ts'
import { Slider } from './Controls.tsx'
export const instruments = { drums: Drum, bass: Guitar, lead: Piano, pad: Waves }
export type Patch = (id: TrackId, values: TrackPatch, commit?: boolean) => void
import { BarRuler } from './BarRuler.tsx'
const ClipArt = memo(function ClipArt({ track }: { track: Track }) {
  const lowest = Math.min(127, ...track.notes.map((n) => n.pitch))
  const top = Math.max(lowest + 8, ...track.notes.map((n) => n.pitch))
  const drums = track.id === 'drums',
    pad = track.id === 'pad'
  return (
    <>
      {steps(4).map((i) => {
        const events = track.notes.filter((n) => n.step >= i * 32 && n.step < i * 32 + 32)
        return (
          <div key={i} className={'clip' + (!events.length ? ' empty' : '')}>
            <svg viewBox="0 0 320 60" preserveAspectRatio="none" aria-hidden>
              {events.map((n, j) => {
                const py = drums ? [36, 38, 42, 46].indexOf(n.pitch) / 3 : (n.pitch - lowest) / (top - lowest)
                const height = drums ? 6 : pad ? 4.2 : 5.1
                return (
                  <rect
                    key={j}
                    rx={1.7}
                    x={(n.step - i * 32) * 10 + 2}
                    y={50 - py * 45}
                    width={Math.min((i * 32 + 32 - n.step) * 10 - 3, drums ? 6.8 : n.length * 10 - 2.4)}
                    height={height}
                    fill="currentColor"
                    opacity={0.57 + 0.43 * n.velocity}
                  />
                )
              })}
            </svg>
          </div>
        )
      })}
    </>
  )
})
import { word as studioWord } from './StudioTools.tsx'
type ArrProps = {
  timeline: () => void
  reference: () => void
  project: Project
  selected: TrackId
  select: (t: TrackId) => void
  patch: Patch
  apply: (e: Edit) => void
  preview: boolean
  bar: number
  onPosition: (step: number) => void
  onEdit: (t: TrackId, bar: number) => void
  undo: () => void
  redo: () => void
  openPatch: () => void
  region?: [number, number]
  loop: boolean
  setRegion?: (r?: [number, number]) => void
  canUndo: boolean
  canRedo: boolean
}
export function Arrangement({
  timeline,
  reference,
  project,
  selected,
  select,
  patch,
  apply,
  preview,
  bar,
  onPosition,
  onEdit,
  undo,
  redo,
  openPatch,
  loop,
  region,
  setRegion,
  canUndo,
  canRedo,
}: ArrProps) {
  const isolated = project.tracks.some((t) => t.solo)
  return (
    <div className="arrangement">
      <div className="arr-top">
        <div className="lineup">
          <div className="segment view-mode">
            <h2 aria-current="page">
              <Layers size={15} />
              Arrangement
            </h2>
            <button
              className={'pt-enter' + (project.patch ? ' loaded' : '')}
              onClick={openPatch}
              aria-label="Patch"
            >
              <Cable size={14} />
              Patch{project.patch && <small> · {project.patch.nodes.length}</small>}
            </button>
          </div>
          {project.production?.timeline ? (
            <button className="clear-range wl-song-link" onClick={timeline}>
              {studioWord('Timeline', '时间线')} · {project.production.timeline.bars}{' '}
              {studioWord('bars', '小节')} ↗
            </button>
          ) : (
            <button className="clear-range wl-song-link" onClick={reference}>
              {studioWord('Use references', '参考创作')} ↗
            </button>
          )}
          {region ? (
            <button
              className="clear-range"
              aria-label="Clear loop range"
              title="Clear loop range"
              onClick={() => setRegion?.()}
            >
              {region[0] + 1 === region[1] ? 'Bar ' + region[1] : [region[0] + 1, region[1]].join('–')}{' '}
              <X size={13} />
            </button>
          ) : (
            <span className="tag">8 bars</span>
          )}
        </div>
        <div className="lineup tools">
          <button className="icon" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={undo}>
            <Undo2 />
          </button>
          <button
            className="icon"
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
            disabled={!canRedo}
            onClick={redo}
          >
            <Redo2 />
          </button>
          <i className="divider" />
          <button
            className="edit-notes"
            aria-label="Edit notes"
            title="Edit notes"
            onClick={() => onEdit(selected, bar)}
          >
            <Pencil size={14} />
            <span>Edit notes</span>
          </button>
        </div>
      </div>
      <div className="lanes">
        <div className="timeline">
          <div className="track-hint">
            <span>Tracks</span>
            <span>{project.tracks.length}</span>
          </div>
          <BarRuler {...{ loop, region, setRegion, onPosition }} />
        </div>
        {project.tracks.map((t) => {
          const { id, solo, muted, locked } = t,
            name = trackTitle(t),
            Icon = instruments[id],
            quiet = muted || (isolated && !solo)
          return (
            <div
              key={id}
              className={'lane' + (selected === id ? ' selected' : '') + (quiet ? ' quiet' : '')}
              style={{ '--accent': colors[id] } as CSSProperties}
            >
              <div className="track-meta" onClick={() => select(id)}>
                <button
                  className="track-icon"
                  aria-label={'Select ' + name}
                  title={name}
                  onClick={() => select(id)}
                >
                  <Icon size={19} />
                </button>
                <div className="track-tools">
                  <div className="track-name">
                    <strong title={name}>{name}</strong>
                    <button
                      className={'micro lock' + (locked ? ' on' : '')}
                      disabled={preview}
                      title={locked ? 'Unlock ' + name : 'Lock ' + name}
                      aria-label={(locked ? 'Unlock ' : 'Lock ') + id}
                      onClick={() => apply({ op: 'lock', track: id, locked: !locked })}
                    >
                      {locked ? <Lock /> : <LockOpen />}
                    </button>
                    <button
                      className={'micro mute' + (muted ? ' on' : '')}
                      aria-label={'Mute ' + id}
                      aria-pressed={muted}
                      title="Mute"
                      disabled={preview}
                      onClick={() => patch(id, { muted: !muted })}
                    >
                      M
                    </button>
                    <button
                      className={'micro solo' + (solo ? ' on' : '')}
                      aria-label={'Solo ' + id}
                      aria-pressed={solo}
                      title="Solo"
                      disabled={preview}
                      onClick={() => patch(id, { solo: !solo })}
                    >
                      S
                    </button>
                  </div>
                  <div className="track-vol">
                    <Slider
                      min={0}
                      max={1}
                      label={name + ' volume'}
                      value={t.volume}
                      disabled={locked || preview}
                      color={colors[id]}
                      set={(v, end) => patch(id, { volume: v }, end)}
                    />
                    <span>{db(t.volume)} dB</span>
                  </div>
                </div>
              </div>
              <div
                className="track-clips"
                title={name + ' · click to seek, double-click to edit notes'}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  select(id)
                  onPosition(clamp(Math.floor(((e.clientX - rect.left) / rect.width) * 32) * 4, 0, 124))
                }}
                onDoubleClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  onEdit(id, clamp(Math.floor(((e.clientX - r.left) / r.width) * 8), 0, 7))
                }}
              >
                <ClipArt track={t} />
              </div>
            </div>
          )
        })}
        <div className="play-track">
          <div className="playhead" />
        </div>
      </div>
    </div>
  )
}
