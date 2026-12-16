const { app, dialog } = require('electron')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
fs.mkdirSync('work', { recursive: true })
fs.mkdirSync('outputs', { recursive: true })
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
const runs = []
Codex.prototype.run = async function (options) {
  const result = Promise.withResolvers()
  const record = {
    options,
    input: options.messages.at(-1)?.content || '',
    steers: [],
    finish: (text) => result.resolve(text),
    fail: (message) => result.reject(Error(message)),
  }
  runs.push(record)
  options.notify({ type: 'step_start', step: 1 })
  options.notify({ type: 'reasoning_delta', text: 'Думаю' })
  options.onSteer(async (note, files) => {
    record.files = files
    record.steers.push(note)
  })
  options.signal.addEventListener(
    'abort',
    () => result.reject(options.signal.reason || Error('Остановлено.')),
    { once: true }
  )
  return result.promise
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
require('../src/main.cjs')
setTimeout(() => {
  console.error('timeout')
  app.exit(2)
}, 30000)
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
    const until = async (fn, timeout = 7000) => {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (fn()) return
        await sleep(20)
      }
      throw Error('wait failed: ' + fn)
    }
    const prompt = (text) =>
      js('promptBox.value=' + JSON.stringify(text) + ";promptBox.dispatchEvent(new Event('input'))")
    const send = async (text, enter = false) => {
      if (text != null) await prompt(text)
      if (enter) await js("promptBox.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))")
      else await js("document.querySelector('#send').click()")
      await sleep(40)
    }
    const userTexts = () => js("[...document.querySelectorAll('.msg.user')].map(e=>e.textContent)")
    try {
      await wait('!!state && state.account.loggedIn')
      await send('Первая')
      await until(() => runs.length === 1)
      await send('Вторая', true)
      await send('Третья')
      await until(() => runs[0].steers.length === 2)
      await wait("document.querySelectorAll('.msg.user').length===3")
      assert.deepEqual(await userTexts(), ['Первая', 'Вторая', 'Третья'])
      assert.match(runs[0].steers[0], /Вторая/)
      assert.match(runs[0].steers[1], /Третья/)
      assert.equal(await js("document.querySelector('#queue')"), null)
      await js(
        "(()=>{const data=new DataTransfer();data.items.add(new File(['sample'],'sample.txt',{type:'text/plain'}));promptBox.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true}))})()"
      )
      await wait('!!document.querySelector("#attachments button")')
      await send('Файл')
      await until(() => runs[0].steers.length === 3)
      const file = runs[0].files[0].path
      assert.equal(fs.readFileSync(file, 'utf8'), 'sample')
      assert.equal(runs.length, 1)
      await send(null)
      await wait('!state.running.length')
      assert.equal(runs[0].options.signal.aborted, true)
      await until(() => !fs.existsSync(file))
      assert.equal(runs.length, 1)
      console.log('Live input UI passed')
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  })
})
