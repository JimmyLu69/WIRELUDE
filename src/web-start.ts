import WorkerForReference from './reference-worker.ts?worker'
import { intake } from './reference-early.ts'
import { translate, languageReady } from './i18n.ts'
import type { Result } from './reference-cache.ts'
import './web-start.css'

// Keep the drop target active during the editor download. Files selected
// here enter the same analysis worker and the same session as later imports.
const root = document.getElementById('root')!
const card = root.querySelector<HTMLElement>('.wl-intake')!
const localize = () =>
  card
    .querySelectorAll<HTMLElement>('[data-word]')
    .forEach((el) => (el.textContent = translate(el.dataset.word!)))
localize()
void languageReady?.then(localize)
const svg = card.querySelector('svg')!
for (let i = 0; i < 30; i++) {
  const bar = document.createElementNS(svg.namespaceURI, 'rect')
  const height = 5 + 32 * Math.abs(Math.sin(i * 0.75) * Math.sin(i * 0.108))
  for (const [k, v] of Object.entries({ x: 4 * i, y: 23 - height / 2, height, width: 2.6, rx: 1.3 }))
    bar.setAttribute(k, String(v))
  svg.append(bar)
}
const input = card.querySelector('input')!
const error = card.querySelector<HTMLElement>('[role=alert]')!
const queue = card.querySelector<HTMLElement>('.wl-queue')!
const previews = new Set<HTMLAudioElement>()
const stop = (el: HTMLAudioElement) => {
  el.pause()
  if (el.src) URL.revokeObjectURL(el.src)
  previews.delete(el)
}
function measure(file: File, row: HTMLElement) {
  if (file.name.toLowerCase().endsWith('.json') || intake.files.length > 3 || file.size > 16 * 1024 * 1024)
    return
  const worker = new WorkerForReference()
  const id = crypto.randomUUID()
  const work = new Promise<Result>((resolve) => {
    worker.onerror = (e) => {
      e.preventDefault()
      resolve(null)
    }
    worker.onmessage = (e) => resolve(e.data)
    void file
      .arrayBuffer()
      .then((bytes) => new OfflineAudioContext(2, 1, 24000).decodeAudioData(bytes))
      .then((b) => {
        if (!intake.pending.has(file)) {
          resolve(null)
          return
        }
        const channels = Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i).slice())
        worker.postMessage(
          { id, region: 'whole', channels, sampleRate: b.sampleRate },
          channels.map((c) => c.buffer),
        )
      })
      .catch(() => resolve(null))
  })
  intake.pending.set(file, { work, worker, id })
  void work.then((result) => {
    if (result && 'measurement' in result) {
      const s = result.measurement.profile
      row.textContent = [
        s.bpm ? s.bpm + ' BPM' : '',
        s.rhythm && s.rhythm.certainty > 0.24 ? s.rhythm.meter : '',
      ]
        .filter(Boolean)
        .join(' · ')
    } else row.textContent = file.name.toLowerCase().endsWith('.json') ? '' : '—'
  })
}
function accept(list: FileList | File[] | null) {
  if (!list?.length) return
  error.textContent = ''
  for (const f of list) {
    if (intake.files.length >= 6) {
      error.textContent = translate('Use up to six tracks at once.')
      break
    }
    if (f.size > 100 * 1024 * 1024) {
      error.textContent = translate('Choose a file up to 100 MiB.')
      continue
    }
    intake.files.push(f)
    const row = document.createElement('article'),
      name = document.createElement('strong'),
      info = document.createElement('small')
    const remove = document.createElement('button'),
      weight = document.createElement('input')
    name.textContent = f.name
    weight.type = 'range'
    weight.step = '5'
    weight.value = '50'
    weight.setAttribute('aria-label', translate('Weight') + ' ' + f.name)
    weight.oninput = () => intake.weights.set(f, Number(weight.value))
    remove.type = 'button'
    remove.textContent = '×'
    remove.setAttribute('aria-label', translate('Remove') + ' ' + f.name)
    row.append(name, info, weight, remove)
    const audio = new Audio()
    if (!f.name.toLowerCase().endsWith('.json')) {
      audio.controls = true
      audio.preload = 'metadata'
      audio.src = URL.createObjectURL(f)
      previews.add(audio)
      row.append(audio)
      audio.onplay = () => {
        for (const a of previews) if (a !== audio) a.pause()
      }
    }
    remove.onclick = () => {
      stop(audio)
      row.remove()
      intake.pending.get(f)?.worker.terminate()
      intake.pending.delete(f)
      intake.files = intake.files.filter((x) => x !== f)
    }
    queue.append(row)
    try {
      measure(f, info)
    } catch {
      /* The editor handles unsupported workers. */
    }
  }
  if (intake.files.length && location.hash !== '#reference') location.hash = 'reference'
}
const early = (window as Window & { wlEarly?: { picker: boolean; files: File[][]; release: () => void } })
  .wlEarly
early?.release()
input.onchange = () => {
  accept(input.files)
  input.value = ''
}
card.ondragover = (e) => {
  e.preventDefault()
}
card.ondrop = (e) => {
  e.preventDefault()
  accept(e.dataTransfer?.files ?? null)
}
// Keep an open native file chooser alive until the browser has delivered its change event.
let chosen: Promise<void> | undefined
function awaitPicker() {
  chosen = new Promise((resolve) => {
    const onFocus = () => setTimeout(finish, 600)
    const finish = () => {
      window.removeEventListener('focus', onFocus)
      input.removeEventListener('change', finish)
      input.removeEventListener('cancel', finish)
      resolve()
    }
    window.addEventListener('focus', onFocus, { once: true })
    input.addEventListener('change', finish)
    input.addEventListener('cancel', finish)
  })
}
// Adopt selections made while the module was still in transit.
for (const files of early?.files ?? []) accept(files)
if (input.files?.length) {
  accept(input.files)
  input.value = ''
}
if (early?.picker) awaitPicker()
input.onclick = awaitPicker
performance.mark('wirelude-intake-ready')
function failed() {
  card.querySelector('progress')?.remove()
  const retry = document.createElement('button')
  retry.textContent = translate('Retry')
  retry.onclick = () => location.reload()
  error.replaceChildren(retry)
}
void import('./main.tsx').catch(failed)
intake.ready = async () => {
  if (chosen) await chosen
  performance.mark('wirelude-editor-ready')
  for (const p of previews) stop(p)
  intake.ready = undefined
}
