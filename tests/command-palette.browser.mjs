// Isolated browser page. A synthetic command catalogue exercises the palette without touching projects.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const testApp = `
  import {createRoot} from 'react-dom/client'
  import {useEffect,useState,StrictMode} from 'react'
  import {CommandPalette} from './src/CommandPalette.tsx'
  import {Download,Music2,Undo2,Play,Plus} from 'lucide-react'
  const seen=window.seen=[]
  const catalog=[
    ['play','Play','Transport','播放 开始','Space',Play],
    ['undo','Undo','Edit',['撤销','后退'],'⌘ Z',Undo2,true],
    ['rename','Rename project','Project',['重命名','项目'],'',Music2],
    ['export','Export audio','Project',['导出','音频','render','WAV'],'⌘ E',Download],
    ['exportTracks','Export audio tracks','Project',['stems','分轨'],'',Download],
    ['fmSynth','FM Synth','Insert module',['调频','合成器','synthesizer'],'',Plus],
    ['freeze','Fréquency shifter','Insert module',['移频'],'',Plus],
    ['focus','Focus editor','Edit'],
    ['long','Show options for a very long command name in the modular synthesizer','Advanced settings and keyboard shortcuts',undefined,'⌘ ⇧ X'],
    ...Array.from({length:240},(_,i)=>['fx'+i,'Filter '+i,'Insert module','滤波器'])
  ]
  function App(){
    const [open,setOpen]=useState(false)
    const [dynamic,disable]=useState(false)
    const [start,init]=useState('')
    window.disable=disable
    window.init=init
    useEffect(()=>{
      function key(e){
        if((e.ctrlKey||e.metaKey)&&e.key==='k'){
          e.preventDefault()
          setOpen(true)
          return
        }
        if(open)seen.push('leaked:'+e.key)
      }
      window.addEventListener('keydown',key)
      return ()=>window.removeEventListener('keydown',key)
    },[open])
    const commands=catalog.map(([id,label,group,keywords,shortcut,icon,disabled])=>({
      id,label,group,keywords,shortcut,icon,disabled:disabled||id==='play'&&dynamic,
      run:()=>{seen.push(id);if(id==='focus')document.querySelector('#editor').focus()}
    }))
    return <>
      <button id="launch" onClick={()=>setOpen(true)}>Find command</button>
      <input id="editor" aria-label="Editor"/>
      {open&&<CommandPalette commands={commands} onClose={()=>setOpen(false)} initialQuery={start}/>}
    </>
  }
  createRoot(document.getElementById('app')).render(<StrictMode><App/></StrictMode>)
`
const bundle = await build({
  stdin: { contents: testApp, resolveDir: process.cwd(), loader: 'tsx' },
  write: false,
  outdir: 'virtual',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
})
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chrome', headless: true })
try {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1050, height: 800 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (request) =>
    request.fulfill({ contentType: 'text/html', body: '<main id="app"></main>' }),
  )
  await page.goto('https://wirelude.test/')
  await page.addStyleTag({ path: 'src/styles.css' })
  await page.addStyleTag({ path: 'src/panels.css' })
  await page.addStyleTag({ path: 'src/theme.css' })
  await page.addStyleTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.css')).text })
  await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js')).text })
  const launch = page.getByRole('button', { name: 'Find command' })
  const input = page.getByRole('combobox', { name: 'Search commands' })
  const dialog = page.getByRole('dialog', { name: 'Command palette' })
  const opt = (name) => page.getByRole('option', { name, exact: true })
  const active = () =>
    input.evaluate((el) =>
      document.getElementById(el.getAttribute('aria-activedescendant'))?.getAttribute('aria-label'),
    )
  const focused = () =>
    page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label'))
  const seen = () => page.evaluate(() => window.seen)
  const expectQuery = async (q, expected) => {
    await input.fill(q)
    assert.equal(await active(), expected, q)
  }
  const ensureFits = async () => {
    const { ok, visible } = await dialog.evaluate((d) => {
      const box = d.getBoundingClientRect(),
        list = d.querySelector('[role=listbox]'),
        b = list.getBoundingClientRect()
      const selected = list.querySelector('[aria-selected=true]').getBoundingClientRect()
      return {
        ok:
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight &&
          list.scrollWidth <= list.clientWidth,
        visible: selected.top >= b.top - 1 && selected.bottom <= b.bottom + 1,
      }
    })
    assert.ok(ok && visible)
  }
  await launch.focus()
  await page.keyboard.press('Control+k')
  await input.waitFor()
  assert.equal(await focused(), 'Search commands')
  assert.equal(await active(), 'Play')
  await page.keyboard.press('ArrowDown')
  assert.equal(await active(), 'Rename project')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  assert.equal(await active(), 'Filter 239')
  await ensureFits()
  await page.keyboard.press('ArrowDown')
  assert.equal(await active(), 'Play')
  await page.keyboard.press('PageDown')
  assert.notEqual(await active(), 'Play')
  await ensureFits()
  await page.keyboard.press('Home')
  assert.equal(await active(), 'Play')
  await page.evaluate(() => window.disable(true))
  await page.waitForFunction(
    () => document.querySelector('[aria-selected=true]')?.getAttribute('aria-label') === 'Rename project',
  )
  await page.evaluate(() => window.disable(false))
  await expectQuery('eXpOrT audio', 'Export audio')
  await expectQuery('导出音频', 'Export audio')
  await expectQuery('ＷＡＶ', 'Export audio')
  await expectQuery('播放', 'Play')
  await expectQuery('FM synth', 'FM Synth')
  await expectQuery('调频 合成器', 'FM Synth')
  await expectQuery('synth insert', 'FM Synth')
  await expectQuery('frequency', 'Fréquency shifter')
  await expectQuery('frqsh', 'Fréquency shifter')
  await expectQuery('rp', 'Rename project')
  await expectQuery('撤销', undefined)
  assert.equal(await opt('Undo').getAttribute('aria-disabled'), 'true')
  await opt('Undo').click({ force: true })
  await page.keyboard.press('Enter')
  assert.deepEqual(await seen(), [])
  await expectQuery('没有匹配命令', undefined)
  await page.getByText('No matching commands').waitFor()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Clear search' }).click()
  assert.equal(await focused(), 'Search commands')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await focused(), 'Close command palette')
  await page.keyboard.press('Tab')
  assert.equal(await focused(), 'Search commands')
  await expectQuery('分轨', 'Export audio tracks')
  await input.dispatchEvent('compositionstart')
  await page.keyboard.press('Enter')
  assert.deepEqual(await seen(), [])
  await input.dispatchEvent('compositionend')
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(await seen(), ['exportTracks'])
  assert.equal(await focused(), 'launch')
  await launch.click()
  await input.fill('export')
  await opt('Export audio tracks').hover()
  assert.equal(await active(), 'Export audio tracks')
  await opt('Export audio').click()
  assert.deepEqual(await seen(), ['exportTracks', 'export'])
  await launch.click()
  await page.keyboard.press('Escape')
  assert.equal(await focused(), 'launch')
  await launch.click()
  await page.mouse.click(5, 5)
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await focused(), 'launch')
  await launch.click()
  await page.keyboard.press('Control+k')
  await dialog.waitFor({ state: 'detached' })
  await launch.click()
  await expectQuery('focus', 'Focus editor')
  await page.keyboard.press('Enter')
  assert.equal(await focused(), 'editor')
  await page.evaluate(() => {
    window.init('Insert module')
    document.documentElement.dataset.theme = 'dark'
  })
  await page.setViewportSize({ width: 340, height: 480 })
  await page.keyboard.press('Meta+k')
  await input.waitFor()
  assert.equal(await input.inputValue(), 'Insert module')
  await ensureFits()
  await page.keyboard.press('Control+End')
  await ensureFits()
  await page.setViewportSize({ width: 740, height: 320 })
  await expectQuery('long', 'Show options for a very long command name in the modular synthesizer')
  await ensureFits()
  await page.keyboard.press('Escape')
  assert.equal(await focused(), 'editor')
  assert.deepEqual(await seen(), ['exportTracks', 'export', 'focus'])
  assert.deepEqual(errors, [])
  console.log(
    'Command palette · 249 actions, IME, Chinese and fuzzy aliases, mouse, keyboard, focus restoration, navigation, dynamic availability, small light and dark layouts passed.',
  )
} finally {
  await browser.close()
}
