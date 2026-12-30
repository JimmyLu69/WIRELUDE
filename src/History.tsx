import { useEffect, useMemo, useState } from 'react'
import { partDiff, pickParts, treeRows } from './history-parts.ts'
import { word as w } from './StudioTools.tsx'
import { useProjectValue } from './local-project.ts'
import type { DeskProps } from './Director.tsx'
import { scoreMap } from './score-map.ts'
import { applyEdits, validateProject } from './core.ts'
import type { Version, VersionInfo } from './versions.ts'
import { mergeVersion } from './versions.ts'
import { renderSong } from './song-render.ts'
import type { Project } from './types.ts'
import { download } from './util.ts'
type Memory = { id: string; name: string; note: string; preference?: string; project: Project }
function Compare({ other, p, run, listen, stage }: DeskProps & { other: Project }) {
  const rows = useMemo(() => partDiff(p, other), [p, other])
  const [selection, update] = useState<string[]>([]),
    [group, filter] = useState('')
  const visible = rows.filter((row) => !group || group === row.kind)
  const [offset, page] = useState(0)
  const build = () =>
    pickParts(
      p,
      rows.filter((r) => selection.includes(r.id)),
    )
  return (
    <div className="wl-compare">
      <div className="wl-row">
        <select
          aria-label="Diff category"
          value={group}
          onChange={(e) => {
            filter(e.target.value)
            page(0)
          }}
        >
          <option value="">
            {w('All', '全部')} · {rows.length}
          </option>
          {[...new Set(rows.map((r) => r.kind))].map((k) => (
            <option key={k} value={k}>
              {w(k)} · {rows.filter((r) => r.kind === k).length}
            </option>
          ))}
        </select>
        <button onClick={() => update([...new Set([...selection, ...visible.map((r) => r.id)])])}>
          {w('Select group', '选择本组')}
        </button>
        <button onClick={() => update([])}>{w('Clear', '清除')}</button>
        <button disabled={!offset} onClick={() => page(offset - 32)}>
          ‹
        </button>
        <button disabled={offset + 32 >= visible.length} onClick={() => page(offset + 32)}>
          ›
        </button>
      </div>
      <div className="wl-diffs">
        {visible.slice(offset, offset + 32).map((r) => (
          <label key={r.id}>
            <input
              type="checkbox"
              checked={selection.includes(r.id)}
              onChange={(e) =>
                update(e.target.checked ? [...selection, r.id] : selection.filter((k) => k !== r.id))
              }
            />
            {r.label}
          </label>
        ))}
      </div>
      <div className="wl-row">
        <b>
          {selection.length} / {rows.length}
        </b>
        <button
          disabled={!selection.length}
          onClick={() => run(async () => listen(await renderSong(applyEdits(p, build()))))}
        >
          {w('Listen')}
        </button>
        <button disabled={!selection.length} onClick={() => run(() => stage(build(), 'Selected changes'))}>
          {w('Review selection', '审阅所选更改')}
        </button>
      </div>
    </div>
  )
}
export function HistoryDesk(
  props: DeskProps & {
    list: VersionInfo[]
    get: (id: string) => Promise<Version>
    selected?: Version
    choose: (v: Version) => void
    idea: string
    describe: (v: string) => void
  },
) {
  const { p, run, selected, idea, describe } = props
  const [items, save, dirty] = useProjectValue<Memory[]>(
    p,
    'memory',
    [],
    (v): v is Memory[] =>
      Array.isArray(v) &&
      v.every(
        (x) =>
          x &&
          typeof x.id === 'string' &&
          typeof x.name === 'string' &&
          typeof x.note === 'string' &&
          x.project,
      ),
  )
  const [name, label] = useState(''),
    [note, write] = useState(''),
    [focus, view] = useState<Memory>()
  const [conflict, show] = useState<string[]>([])
  useEffect(() => {
    let open = true
    show([])
    if (selected?.parent)
      void props
        .get(selected.parent)
        .then((parent) => {
          if (open) show(mergeVersion(parent.project, selected.project, p).conflicts)
        })
        .catch(() => {
          if (open) show([w('Missing parent', '上级版本不可用')])
        })
    return () => {
      open = false
    }
  }, [selected, p])
  function remember() {
    const source = selected?.project ?? p
    const m = scoreMap(source)
    const sound = [
      ...(source.production?.master ?? []),
      ...(source.production?.timeline?.lanes.flatMap((l) => l.chain) ?? []),
    ]
      .filter((f) => !f.bypass)
      .map((f) => f.kind + ' ' + Math.round(f.amount * 100) + '%')
    const details = [
      note,
      m.inferredKey?.name,
      source.bpm + ' BPM',
      source.tracks.map((t) => t.name + ' ' + t.wave).join(' / '),
      m.sections
        .slice(0, 8)
        .map((s) => s.chord?.name)
        .join(' '),
      source.production?.timeline?.lanes.map((l) => l.pack ?? l.source).join(' / '),
      sound.join(', '),
    ]
      .filter(Boolean)
      .join(' · ')
    save([
      ...items,
      {
        id: crypto.randomUUID(),
        name: name.trim() || source.name,
        note: details,
        preference: note.trim(),
        project: structuredClone(source),
      },
    ])
    label('')
    write('')
  }
  return (
    <>
      <details className="wl-duet wl-deck">
        <summary>
          {w('Project memory', '项目记忆')} · {items.length}
        </summary>
        <p>
          {w(
            'Save a theme, sound and mix locally. Add preferences or rejected ideas. Only selected changes are recalled.',
            '在本机保存主题、音色和混音。可注明偏好和不希望出现的改动，按需取回。',
          )}
        </p>
        <div className="wl-row">
          <input
            placeholder={w('Character or theme', '角色或主题')}
            aria-label="Theme"
            value={name}
            maxLength={80}
            onChange={(e) => label(e.target.value)}
          />
          <input
            placeholder={w('Preferences and exclusions', '喜好与不采用的改动')}
            aria-label="Preference"
            value={note}
            maxLength={250}
            onChange={(e) => write(e.target.value)}
          />
          <button onClick={remember}>
            {w('Remember', '记住')} · {selected?.label ?? p.name}
          </button>
        </div>
        {dirty && <small role="alert">{w('Storage full', '本地存储已满')}</small>}
        {items.map((item) => (
          <div className="wl-row" key={item.id}>
            <button
              onClick={() => run(async () => view({ ...item, project: validateProject(item.project) }))}
            >
              {item.name}
            </button>
            <small>{item.note}</small>
            <button
              onClick={() => {
                write((item.preference ?? '').slice(0, 250))
                label(item.name)
              }}
            >
              {w('Copy', '复制')}
            </button>
            <button
              disabled={!item.preference}
              onClick={() => describe([idea, item.preference].filter(Boolean).join(', ').slice(0, 400))}
            >
              {w('Use preference', '应用偏好')}
            </button>
            <button
              onClick={() => {
                save(items.filter((x) => x.id !== item.id))
                view(undefined)
              }}
            >
              {w('Remove', '移除')}
            </button>
          </div>
        ))}
        {items.length > 0 && (
          <button
            onClick={() =>
              download(new Blob([JSON.stringify(items)], { type: 'application/json' }), 'Project-memory.json')
            }
          >
            JSON ↓
          </button>
        )}
        {focus && <Compare key={focus.id} {...props} other={focus.project} />}
      </details>
      {props.list.length > 0 && (
        <details className="wl-duet wl-deck">
          <summary>
            {w('Branch tree', '分支树')} · {w('Selective merge', '选择性合并')}
          </summary>
          <div className="wl-tree">
            {treeRows(props.list).map(({ v, depth }) => (
              <button
                className={v.id === selected?.id ? 'selected' : ''}
                key={v.id}
                style={{ marginInlineStart: Math.min(7, depth) * 15 }}
                onClick={() =>
                  run(async () => {
                    const child = await props.get(v.id)
                    props.choose(child)
                  })
                }
              >
                {depth ? '└ ' : ''}
                {v.label} · {v.author}
              </button>
            ))}
          </div>
          {conflict.length > 0 && (
            <small>
              {w('Conflicts', '冲突')} · {conflict.join(', ')} ·{' '}
              {w('Checked rows replace current values', '勾选条目会替换当前值')}
            </small>
          )}
          {selected && <Compare {...props} key={selected.id} other={selected.project} />}
        </details>
      )}
    </>
  )
}
