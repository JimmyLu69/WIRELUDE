import { useEffect, useState } from 'react'
import { instrumentSchema, type InstrumentBank } from './voices-regions.ts'
import { inspectBank, installBank, exportBank } from './voices-bank-files.ts'
import { catalog, isolated, type SetId } from './isolated.ts'
import { listSamples } from './samples.ts'
import { renderPlayer } from './players.ts'
import { makeLane, type Lane } from './production.ts'
import { word as w } from './StudioTools.tsx'
import { download } from './util.ts'
const categories = [
  'dizi',
  'erhu',
  'guqin',
  'pipa',
  'guzheng',
  'guitar',
  'electricBass',
  'strings',
  'winds',
  'piano',
] as const
type Entry = { id: string; source: (typeof categories)[number]; credit: string; bank: InstrumentBank }
const storage = 'wirelude.privateInstruments.1'
function readBanks(): Entry[] {
  try {
    const stored = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return stored.filter(
      (x: Entry) =>
        x &&
        typeof x.id === 'string' &&
        typeof x.credit === 'string' &&
        categories.includes(x.source) &&
        instrumentSchema.safeParse(x.bank).success,
    )
  } catch {
    return []
  }
}
export function PrivatePacks({
  lane,
  change,
  listen,
  run,
}: {
  lane: Lane
  change: (p: Partial<Lane>) => void
  listen: (b: AudioBuffer) => void
  run: (fn: () => Promise<void>) => void
}) {
  const [items, show] = useState(readBanks),
    [tag, credit] = useState(''),
    [source, choose] = useState<Entry['source']>(categories.find((x) => x === lane.source) ?? 'dizi')
  const [available, samples] = useState(new Set<string>())
  const [opened, toggle] = useState(false)
  useEffect(() => {
    let current = true
    if (opened && items.length)
      void listSamples().then((rows) => {
        if (current) samples(new Set(rows.map((x) => x.id)))
      })
    return () => {
      current = false
    }
  }, [opened, items])
  function save(next: Entry[]) {
    localStorage.setItem(storage, JSON.stringify(next))
    show(next)
  }
  function add(bank: InstrumentBank) {
    save([...readBanks(), { id: crypto.randomUUID(), credit: tag.trim(), source, bank }])
    credit('')
  }
  return (
    <details
      className="wl-private"
      onToggle={(e) => {
        toggle(e.currentTarget.open)
        if (e.currentTarget.open) show(readBanks())
      }}
    >
      <summary>
        {w('My recordings', '我的实录音色')} · {items.length}
      </summary>
      <p>
        {w(
          'Import your own WAV notes, SFZ or a SoundFont. Use Dizi_D5_v1_rr1.wav for layers, Guitar_E4_from62.wav for a transition. Files stay in this browser.',
          '导入自己的 WAV 单音、SFZ 或 SoundFont。力度轮替可命名为 Dizi_D5_v1_rr1.wav，过渡音可命名为 Guitar_E4_from62.wav。文件保存在此浏览器。',
        )}
      </p>
      <div className="wl-row">
        {(Object.keys(catalog) as SetId[]).map((id, i) => {
          const k = id === 'flutter' ? 'dizi' : id,
            row = catalog[id]
          const credit = row.credit + ' · ' + row.license + ' · ' + row.url
          return (
            <button
              key={id}
              title={credit}
              onClick={() =>
                run(async () => {
                  const cached = readBanks().find(
                    (x) =>
                      x.credit === credit &&
                      x.bank.name === id + ' · ' + row.license &&
                      x.bank.zones.every((z) => available.has(z.sample)),
                  )
                  const bank = cached?.bank ?? (await isolated(id))
                  if (!cached) save([...readBanks(), { id: crypto.randomUUID(), credit, source: k, bank }])
                  change({ source: k, bank, pack: undefined, releaseSample: undefined })
                })
              }
            >
              {w(
                ['Guqin', 'Pipa', 'Dizi', 'Flutter tongue', 'Guzheng'][i],
                ['古琴', '琵琶', '笛子', '笛子花舌', '古筝'][i],
              )}{' '}
              · {row.zones.length}
            </button>
          )
        })}
      </div>
      <div className="wl-row">
        <select
          aria-label={w('Instrument', '乐器')}
          value={source}
          onChange={(e) => choose(e.target.value as Entry['source'])}
        >
          {categories.map((k, i) => (
            <option key={k} value={k}>
              {w(
                [
                  'Dizi',
                  'Erhu',
                  'Guqin',
                  'Pipa',
                  'Guzheng',
                  'Guitar',
                  'Electric bass',
                  'Strings',
                  'Winds',
                  'Piano',
                ][i],
                ['笛子', '二胡', '古琴', '琵琶', '古筝', '吉他', '电贝斯', '弦乐', '管乐', '钢琴'][i],
              )}
            </option>
          ))}
        </select>
        <input
          maxLength={160}
          value={tag}
          onChange={(e) => credit(e.target.value)}
          placeholder={w('Source and license', '来源和许可')}
        />
        <label className="wl-file">
          {w('Import', '导入')}
          <input
            type="file"
            hidden
            multiple
            accept=".wav,.sfz,.zip,.sf2"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (files.length)
                run(async () => {
                  const kit = await inspectBank(files)
                  add(await installBank(await kit.load(0)))
                })
            }}
          />
        </label>
        {lane.bank && (
          <button onClick={() => run(async () => add(lane.bank!))}>
            {w('Save', '保存')} · {lane.bank.name}
          </button>
        )}
      </div>
      {items.map((row) => {
        const bank = row.bank
        const roots = bank.zones.filter((z) => !z.off && !z.legato)
        const missing = [...new Set(bank.zones.map((z) => z.sample).filter((id) => !available.has(id)))]
        const params = { source: row.source, bank, pack: undefined, releaseSample: undefined }
        return (
          <div key={row.id} className="wl-reading">
            <b>
              {row.source} · {bank.name}
            </b>
            <small>
              {row.credit || w('License unspecified', '未标明许可')} ·{' '}
              {new Set(roots.map((z) => z.root)).size} {w('Recorded roots', '采样根音')} ·{' '}
              {bank.zones.filter((z) => z.legato).length} {w('Legato', '连奏')}
            </small>
            {missing.length > 0 && (
              <small>
                {w('Missing samples', '缺失采样')} · {missing.length} ·{' '}
                {missing
                  .slice(0, 8)
                  .map((id) => id.slice(0, 8))
                  .join(' / ')}
              </small>
            )}
            <div className="wl-row">
              <button
                disabled={!!missing.length || !roots.length}
                onClick={() =>
                  run(async () =>
                    listen(
                      await renderPlayer(
                        { ...makeLane(row.source), ...params },
                        [
                          {
                            pitch: roots[Math.floor(roots.length / 2)].root,
                            velocity: 0.68,
                            step: 0,
                            length: 6,
                          },
                        ],
                        0.125,
                        96000,
                        48000,
                      ),
                    ),
                  )
                }
              >
                {w('Preview', '试听')}
              </button>
              <button
                disabled={!!missing.length}
                onClick={() =>
                  change({ ...params, from: lane.from ?? (row.source === 'electricBass' ? 'bass' : 'lead') })
                }
              >
                {w('Use recording', '使用实录')}
              </button>
              <button
                disabled={!!missing.length}
                onClick={() => run(async () => download(await exportBank(bank), row.source + '-SFZ.zip'))}
              >
                {'SFZ · ZIP'}
              </button>
              <button onClick={() => run(async () => save(readBanks().filter((item) => item.id !== row.id)))}>
                {w('Remove from shelf', '从列表移除')}
              </button>
            </div>
          </div>
        )
      })}
    </details>
  )
}
