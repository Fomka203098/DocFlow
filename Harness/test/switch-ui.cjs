const { app, dialog } = require('electron')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const temp = fs.mkdtempSync(path.resolve('work/ui-'))
app.setPath('userData', temp)
app.setPath('documents', temp)
dialog.showErrorBox = (title, error) => {
  console.error(title, error)
  app.exit(1)
}
const { Library } = require('../src/library.cjs')
const library = new Library(path.join(temp, 'library.sqlite'))
const light = library.createChat(null, 'Лёгкий чат', Date.now() - 1000)
library.append(light, 'user', 'Первый вопрос')
library.append(light, 'assistant', 'Ответ первого чата', 'Test')
const heavy = library.createChat(null, 'Тяжёлый чат', Date.now())
const heavyMessage = library.append(heavy, 'user', 'Тяжёлый вопрос')
const events = []
let seq = 0
const base = Date.now()
events.push({ seq: ++seq, type: 'started', at: base })
for (let i = 0; i < 140; i++) {
  events.push({ seq: ++seq, type: 'step_start', step: i + 1, at: base + seq })
  events.push({ seq: ++seq, type: 'reasoning_delta', text: 'думаю над задачей ', at: base + seq })
  events.push({ seq: ++seq, type: 'content_delta', text: 'текст ответа ', at: base + seq })
  events.push({ seq: ++seq, type: 'tool_call_start', index: i, name: 'read', at: base + seq })
  events.push({ seq: ++seq, type: 'tool_call_delta', index: i, name: 'read', received: 10, at: base + seq })
  events.push({
    seq: ++seq,
    type: 'tool_running',
    index: i,
    at: base + seq,
    activity: { label: 'Чтение', target: 'file' + i, detail: 'detail ' + i },
  })
  events.push({ seq: ++seq, type: 'tool_result', index: i, at: base + seq, duration: 20, text: 'ok' })
  events.push({ seq: ++seq, type: 'token_usage', input: 100, output: 10, total: 110, duration: 100 })
  events.push({ seq: ++seq, type: 'step_end' })
}
events.push({ seq: ++seq, type: 'done', at: base + seq })
library.saveEvents(heavyMessage, events)
library.append(heavy, 'assistant', 'Финальный ответ тяжёлого чата', 'Test')
library.db.close()

const { Providers } = require('../src/providers.cjs')
Providers.prototype.unlock = async function () {}
Providers.prototype.refresh = async function () {}
const { Codex } = require('../src/codex.cjs')
Codex.prototype.account = async () => ({ loggedIn: true, models: [] })
require('../src/main.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
app.on('browser-window-created', (_, win) => {
  win.webContents.on('console-message', (e) => {
    const level = e.level ?? e.params?.level
    if (level === 'error' || level === 'warning') console.error(e.message)
  })
  win.webContents.once('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code)
    const wait = async (code) => {
      for (let i = 0; i < 200; i++) {
        if (await js(code)) return
        await sleep(50)
      }
      throw Error('wait failed: ' + code)
    }
    try {
      await wait('!!state && state.chats.length === 2')
      await js('select(' + JSON.stringify(light) + ')')
      await wait("currentStats?.messages === 2 && document.querySelectorAll('.msg').length === 2")
      const result = await js(`(async()=>{
        let iconCalls = 0
        const originalCreateIcons = lucide.createIcons
        lucide.createIcons = (...args) => { iconCalls++; return originalCreateIcons(...args) }
        const started = performance.now()
        const pending = select(${JSON.stringify(heavy)})
        const immediate = {
          current,
          messages: document.querySelectorAll('#messages .msg').length,
          active: document.querySelector('.navrow.active > button')?.dataset.id,
          stats: currentStats,
          speed: document.querySelector('#speed').textContent,
        }
        await pending
        const elapsed = performance.now() - started
        lucide.createIcons = originalCreateIcons
        return {
          immediate,
          elapsed,
          iconCalls,
          messages: document.querySelectorAll('#messages .msg').length,
          cards: document.querySelectorAll('.tool-card').length,
          placeholders: document.querySelectorAll('i[data-lucide]').length,
          icons: document.querySelectorAll('svg.lucide').length,
          text: document.querySelector('#messages').innerText,
        }
      })()`)
      assert.equal(result.immediate.current, heavy)
      assert.equal(result.immediate.messages, 0, 'старый чат должен скрываться сразу')
      assert.equal(result.immediate.active, heavy, 'активный пункт меню должен меняться сразу')
      assert.equal(result.immediate.stats, null, 'статистика прошлого чата не должна висеть')
      assert.equal(result.immediate.speed, 'Скорость: —')
      assert.equal(result.iconCalls, 0, 'иконки не должны пересоздаваться при переходе')
      assert.equal(result.messages, 2)
      assert.equal(result.cards, 140)
      assert.equal(result.placeholders, 0)
      assert.ok(result.icons > 0)
      assert.ok(result.text.includes('Финальный ответ тяжёлого чата'))
      assert.ok(result.elapsed < 1500, 'переход занял ' + result.elapsed.toFixed(0) + ' мс')
      await js('select(' + JSON.stringify(light) + ')')
      await wait(
        "currentStats?.messages === 2 && document.querySelectorAll('.msg').length === 2 && document.querySelector('#messages').innerText.includes('Ответ первого чата')"
      )
      console.log('Switch UI passed · heavy chat ' + result.elapsed.toFixed(0) + ' ms')
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  })
})
setTimeout(() => {
  console.error('timeout')
  app.exit(2)
}, 30000)
