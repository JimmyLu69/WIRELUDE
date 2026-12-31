import { useEffect, useMemo, useState } from 'react'
import { theme, variation, taste, storeTaste, characterKey, type Character } from './taste.ts'
import { levels } from './deck.ts'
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
  const [profile, setProfile] = useState(taste)
  const [themes, rememberThemes] = useState<Character[]>(() => {
    try {
      const a = JSON.parse(localStorage.getItem(characterKey) ?? '[]')
      return Array.isArray(a) ? a : []
    } catch {
      return []
    }
  })
  const [author, filterAuthor] = useState('')
  const [base, parentProject] = useState<Project>()
  const [resolutions, resolve] = useState<Record<string, 'local' | 'remote'>>({})
  const [compareId, pickA] = useState('')
  const [comparison, ab] = useState<AudioBuffer[]>()
  async function audition(index: number) {
    if (!selected) return
    let buffers = comparison
    if (!buffers) {
      const a = compareId ? (await props.get(compareId)).project : p
      buffers = [await renderSong(a), await renderSong(selected.project)]
      const gains = levels(buffers)
      buffers.forEach((b, i) => {
        for (let c = 0; c < 2; c++) {
          const d = b.getChannelData(c)
          for (let j = 0; j < d.length; j++) d[j] *= gains[i]
        }
      })
      ab(buffers)
    }
    props.listen(buffers[index])
  }
  const [conflict, show] = useState<string[]>([])
  useEffect(() => {
    let open = true
    show([])
    resolve({})
    parentProject(undefined)
    ab(undefined)
    if (selected?.parent)
      void props
        .get(selected.parent)
        .then((parent) => {
          if (open) {
            parentProject(parent.project)
            show(mergeVersion(parent.project, selected.project, p).conflicts)
          }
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
        <div className="wl-row">
          <label>
            <input
              type="checkbox"
              checked={profile.enabled}
              onChange={(e) =>
                run(async () => {
                  const next = { enabled: e.target.checked, votes: {} }
                  storeTaste(next)
                  setProfile(next)
                })
              }
            />
            {w('Learn choices on this device', '在本机学习选择')}
          </label>
          {profile.enabled && (
            <>
              <small>
                {Object.entries(taste().votes)
                  .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
                  .slice(0, 10)
                  .map(([k, v]) => k + ' ' + (v > 0 ? '+' : '') + v)
                  .join(' / ')}
              </small>
              <button
                onClick={() =>
                  run(async () => {
                    const next = { enabled: true, votes: {} }
                    storeTaste(next)
                    setProfile(next)
                  })
                }
              >
                {w('Reset', '重置')}
              </button>
            </>
          )}
          <button
            onClick={() =>
              run(async () => {
                const next = [
                  theme(selected?.project ?? p, name.trim() || selected?.label || p.name),
                  ...themes,
                ].slice(0, 24)
                localStorage.setItem(characterKey, JSON.stringify(next))
                rememberThemes(next)
              })
            }
          >
            ＋ {w('Shared themes', '跨项目主题')}
          </button>
        </div>
        {themes.map((t, i) => (
          <div className="wl-row" key={i}>
            <b>{t.name}</b>
            {([0, 1, 2] as const).map((j) => (
              <button
                key={j}
                onClick={() => run(() => props.stage(variation(p, t, j), t.name + ' · ' + (j + 1)))}
              >
                {w(['Calm', 'Lyrical', 'Battle'][j], ['安静', '抒情', '战斗'][j])}
              </button>
            ))}
            <button
              onClick={() =>
                run(async () => {
                  const next = themes.filter((_, k) => k !== i)
                  localStorage.setItem(characterKey, JSON.stringify(next))
                  rememberThemes(next)
                })
              }
            >
              ×
            </button>
          </div>
        ))}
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
          <div className="wl-row">
            <select aria-label="Agent" value={author} onChange={(e) => filterAuthor(e.target.value)}>
              <option value="">{w('All', '全部')}</option>
              {[...new Set(props.list.map((v) => v.author))].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            {selected && (
              <>
                <select
                  aria-label="A"
                  value={compareId}
                  onChange={(e) => {
                    pickA(e.target.value)
                    ab(undefined)
                  }}
                >
                  <option value="">{p.name}</option>
                  {props.list.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <button onClick={() => run(() => audition(0))}>A · LUFS</button>
                <button onClick={() => run(() => audition(1))}>B · {selected.label}</button>
              </>
            )}
          </div>
          <div className="wl-tree">
            {treeRows(props.list)
              .filter(({ v }) => !author || v.author === author)
              .map(({ v, depth }) => (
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
          {selected && base && conflict.length > 0 && (
            <div className="wl-diffs">
              {conflict.map((id, i) => (
                <div key={i} className="wl-row">
                  <small>
                    {id.replace(
                      /^[^:]+/,
                      (v) => p.production?.timeline?.lanes.find((l) => l.id === v)?.name ?? v,
                    )}
                  </small>
                  {(['local', 'remote'] as const).map((k) => (
                    <button
                      className={resolutions[id] === k ? 'selected' : ''}
                      key={k}
                      onClick={() => resolve({ ...resolutions, [id]: k })}
                    >
                      {k === 'local' ? p.name : selected.label}
                    </button>
                  ))}
                </div>
              ))}
              <button
                disabled={conflict.some((id) => !resolutions[id])}
                onClick={() =>
                  run(async () => {
                    const r = mergeVersion(base, selected.project, p, resolutions)
                    if (r.conflicts.length) throw Error(r.conflicts.join(' · '))
                    if (!r.edits.length) throw Error(w('No changes', '没有更改'))
                    await props.stage(r.edits, 'Merge · ' + selected.label.slice(0, 60))
                  })
                }
              >
                {w('Review', '审阅')}
              </button>
            </div>
          )}
          {selected && <Compare {...props} key={selected.id} other={selected.project} />}
        </details>
      )}
    </>
  )
}
