const { app, dialog } = require('electron')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
fs.mkdirSync('work', { recursive: true })
const temp = fs.mkdtempSync(path.resolve('work/ui-'))
app.setPath('userData', temp)
app.setPath('documents', temp)
dialog.showErrorBox = (title, error) => {
  console.error(title, error)
  app.exit(1)
}
const { Providers } = require('../src/providers.cjs')
Providers.prototype.unlock = async function () {}
Providers.prototype.refresh = async function () {}
const { Codex } = require('../src/codex.cjs')
Codex.prototype.account = async () => ({ loggedIn: true, models: [] })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
Codex.prototype.run = async function (options) {
  const notify = options.notify
  notify({ type: 'step_start', step: 1 })
  notify({ type: 'reasoning_delta', text: 'Думаю' })
  await sleep(450)
  notify({ type: 'tool_call_start', index: 7, name: 'read' })
  notify({
    type: 'tool_running',
    index: 7,
    activity: { label: 'Поиск', target: 'renderRun · src', detail: '/project\nrenderRun src' },
  })
  await sleep(1500)
  notify({
    type: 'tool_result',
    index: 7,
    activity: { label: 'Поиск', target: 'renderRun · src' },
    text: 'Код выхода: 0',
    duration: 1500,
  })
  notify({ type: 'content_delta', text: 'Ответ' })
  await sleep(500)
  return 'Ответ'
}
require('../src/main.cjs')
setTimeout(() => {
  console.error('timeout')
  app.exit(2)
}, 20000)
app.on('browser-window-created', (_, win) => {
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level
    if (level === 'error' || level === 'warning') console.error(e.message)
  })
  win.webContents.once('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code)
    const wait = async (code, timeout = 7000) => {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (await js(code)) return
        await sleep(20)
      }
      throw Error('wait failed: ' + code)
    }
    const shot = async (name) => {
      await sleep(100)
      fs.writeFileSync('work/' + name + '.png', (await win.webContents.capturePage()).toPNG())
    }
    try {
      await wait('!!state && state.account.loggedIn')
      await js(`(()=>{
        promptBox.value='Проверка статуса'
        promptBox.dispatchEvent(new Event('input'))
        document.querySelector('#send').click()
      })()`)
      await wait("state.running.length===1 && !!document.querySelector('.navrow.running')")
      await wait("document.querySelector('.chat-live-text')?.textContent.includes('Думает')")
      assert.equal(
        await js("getComputedStyle(document.querySelector('.run-spinner svg')).animationName.includes('harness-spin')"),
        true
      )
      assert.equal(
        await js("getComputedStyle(document.querySelector('.navrow.running .lucide-loader-circle')).animationIterationCount"),
        'infinite'
      )
      await wait("document.querySelector('.status.working .status-text')?.textContent==='Думает…'")
      assert.equal(
        await js("getComputedStyle(document.querySelector('.status-spinner svg')).animationName.includes('harness-spin')"),
        true
      )
      assert.equal(await js("document.querySelector('#speed').classList.contains('busy')"), true)
      assert.equal(
        await js("getComputedStyle(document.querySelector('#speed svg')).animationName.includes('harness-spin')"),
        true
      )
      const firstClock = await js("document.querySelector('.status-time').textContent")
      assert.match(firstClock, /^\d+:\d\d$/)
      await wait("document.querySelector('.status.working .status-text')?.textContent.includes('Поиск')")
      await wait("document.querySelector('.chat-live-text')?.textContent.includes('Поиск') && document.querySelector('.chat-live-text').textContent.includes('renderRun · src')")
      assert.match(await js("document.querySelector('.status-detail').textContent"), /renderRun · src/)
      assert.match(await js("document.querySelector('.chat-live-time').textContent"), /^\d+:\d\d$/)
      await shot('live-running')
      const toolClock = await js("document.querySelector('.status-time').textContent")
      await sleep(1150)
      const laterClock = await js("document.querySelector('.status-time').textContent")
      assert.notEqual(laterClock, toolClock, 'status clock must tick')
      assert.match(laterClock, /^\d+:\d\d$/)
      await wait("document.querySelector('.status.working .status-text')?.textContent==='Печатает…'")
      await wait("document.querySelector('.chat-live-text')?.textContent.includes('Печатает')")
      await wait('state.running.length===0 && !document.querySelector(".navrow.running")')
      await wait("document.querySelector('.msg.assistant')?.textContent.includes('Ответ')")
      assert.equal(await js("!!document.querySelector('.status-spinner')"), false)
      assert.equal(await js("!!document.querySelector('.chat-live')"), false)
      assert.equal(await js("document.querySelector('#speed').classList.contains('busy')"), false)
      await shot('live-done')
      console.log('Live activity UI passed')
      app.exit(0)
    } catch (e) {
      console.error(e)
      try {
        console.error(
          await js(
            "JSON.stringify({current,running:state?.running,runningSince:state?.runningSince,nav:document.querySelector('nav').innerText,status:document.querySelector('.status')?.innerText,statusHtml:document.querySelector('.status')?.innerHTML,speed:document.querySelector('#speed')?.innerText})"
          )
        )
        await shot('live-failure')
      } catch {}
      app.exit(1)
    }
  })
})
