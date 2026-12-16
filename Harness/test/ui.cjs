const { app, dialog, shell } = require('electron')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
fs.mkdirSync('work', { recursive: true })
fs.mkdirSync('outputs', { recursive: true })
const temp = fs.mkdtempSync(path.resolve('work/ui-'))
app.setPath('userData', temp)
app.setPath('documents', temp)
dialog.showErrorBox = (title, error) => {
  console.error(error)
  app.exit(1)
}
dialog.showMessageBox = async (_win, options) => ({
  response:
    options.message.startsWith('Разрешить чтение проекта') ||
    options.message.startsWith('Полный доступ для') ||
    options.message.startsWith('Отправить вопрос и ответ на проверку в ChatGPT')
      ? 1
      : 0,
})
let exportTarget
dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportTarget })
const openedLinks = []
shell.openExternal = async (url) => openedLinks.push(url)
let stopReachedProvider = false,
  streamReply,
  finishReply
global.fetch = async (url, params) => {
  if (url === 'https://opencode.ai/console/api/v1/models')
    return Response.json({
      'opencode-go': {
        models: Object.fromEntries(
          ['fixture', 'deepseek-test'].map((id) => [
            id,
            { id, type: 'chat', modalities: { output: ['text'] } },
          ])
        ),
      },
    })
  if (url === 'https://api.openai.com/v1/models') return Response.json({ data: [{ id: 'gpt-fixture' }] })
  if (url === 'https://api.openai.com/v1/chat/completions') {
    const input = JSON.parse(params.body).messages.at(-1).content
    const encoder = new TextEncoder()
    const frame = (delta, finish_reason) =>
      encoder.encode(
        'data: ' +
          JSON.stringify({
            choices: [{ delta, finish_reason }],
          }) +
          '\n\n'
      )
    let timer
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(frame({ reasoning_content: 'Мысль для проверки' }))
          if (input === 'Привет' || input === 'Основная задача') {
            streamReply = () =>
              controller.enqueue(
                frame({
                  content:
                    '**Проверка** прошла успешно. [Настройки GitHub](https://github.com/settings/personal-access-tokens) [Открыть файл](file:///tmp/test)',
                })
              )
            finishReply = () => {
              controller.enqueue(frame({}, 'stop'))
              controller.enqueue(
                encoder.encode('data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":12}}\n\n')
              )
              controller.close()
            }
          } else if (input.includes('Подсказка 1') && input.includes('Подсказка 2')) {
            streamReply = () => controller.enqueue(frame({ content: 'Ответ: ' + input }))
            finishReply = () => {
              controller.enqueue(frame({}, 'stop'))
              controller.close()
            }
          } else {
            controller.enqueue(frame({ content: 'Частичный текст' }))
            if (input === 'Ошибка') {
              timer = setTimeout(() => {
                controller.enqueue(encoder.encode('data: {"error":{"message":"fixture"}}\n\n'))
                controller.close()
              }, 300)
            }
          }
          params.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              if (input === 'Стоп') stopReachedProvider = true
              try {
                controller.error(params.signal.reason)
              } catch {}
            },
            { once: true }
          )
        },
        cancel() {
          clearTimeout(timer)
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } }
    )
  }
  throw Error('Unexpected request')
}
const { Codex } = require('../src/codex.cjs')
let activeReply,
  codexCalls = 0
Codex.prototype.run = async function (options) {
  if (!options.review) {
    codexCalls++
    assert.equal(options.full, true)
    if (codexCalls === 2) return 'Доступ сохранён'
    assert.equal(options.messages.at(-1).content, 'Задание')
    activeReply = Promise.withResolvers()
    options.onSteer(async (note) => {
      assert.match(note, /исходную задачу/)
      assert.match(note, /Совет/)
      assert.equal(options.signal.aborted, false)
      activeReply.resolve('Совет учтён')
    })
    return activeReply.promise
  }
  assert.equal(options.review, true)
  assert.equal(options.full, false)
  assert.equal(options.messages.length, 1)
  assert.match(options.messages[0].content, /Привет/)
  assert.match(options.messages[0].content, /Проверка/)
  return 'Результат проверки агента'
}
require('../src/main.cjs')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
app.on('browser-window-created', (_, win) => {
  win.webContents.on('console-message', (d) => {
    if (d.level === 'error' || d.level === 'warning') console.error(d.message)
  })
  win.webContents.once('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code)
    const wait = async (code) => {
      for (let i = 0; i < 200; i++) {
        if (await js(code)) return
        await sleep(100)
      }
      throw Error(code)
    }
    const until = async (fn) => {
      for (let i = 0; i < 200; i++) {
        if (fn()) return
        await sleep(50)
      }
      throw Error('node wait failed: ' + fn)
    }
    const click = async (q) => {
      await wait('!!document.querySelector(' + JSON.stringify(q) + ')')
      await js('document.querySelector(' + JSON.stringify(q) + ').click()')
      await sleep(120)
    }
    async function shot(name) {
      await sleep(250)
      fs.writeFileSync('outputs/' + name + '.png', (await win.webContents.capturePage()).toPNG())
    }
    try {
      await wait('state?.account.loggedIn && state.providers.models.opencode.length>0')
      await shot('Harness')
      await click('[data-act=project]')
      await js('document.querySelector("#name").value="Разработка приложения"')
      await click('[data-act=create]')
      await wait('!!project')
      await click('#rights')
      await click('[data-act=full]')
      await wait('state.full.includes(current)')
      await click('#helper')
      await wait('!!document.querySelector("[data-act=setHelper][data-id^=opencode]")')
      await click('[data-act=setHelper][data-id^=opencode]')
      await wait('!!chat().helper')
      await click('#memory')
      await click('[data-act=isolate]')
      await wait('!chat().memory')
      await click('[data-act=newHere]')
      await wait('!current')
      await click('#model')
      await shot('Models')
      await click('[data-act=setModel][data-id^=opencode]')
      await wait('!isLocal()')
      await click('#rights')
      await click('[data-act=reader]')
      await wait('state.readers.includes(current)')
      await wait('!document.querySelector("#rights").hidden && !document.querySelector("#helper").hidden')
      await click('#helper')
      await click('[data-act=setHelper][data-id="codex:"]')
      await wait("chat().helper==='codex:'")
      await click('#helper')
      await click('[data-act=setHelper][data-id=""]')
      await wait('!chat().helper')
      assert.equal(await js('state.full.includes(current)'), false)
      await click('#account')
      await shot('Connections')
      await click('[data-act=ocModels]')
      await wait('!!document.querySelector(\'[data-act=setModel][data-id^="opencode:opencode-go/"]\')')
      await click('dialog [data-act=settings]')
      await js('document.querySelector("#ocapi").value="oc_sk_fixture_for_tests"')
      await click('[data-act=key][data-id=ocapi]')
      await wait("state.providers.connected.includes('ocapi')")
      await click('[data-act=apiModels]')
      await click('[data-id="ocapi:go/deepseek-test"]')
      await wait("!document.querySelector('#rights').hidden && !isLocal()")
      await click('#rights')
      await click('[data-act=full]')
      await wait('state.full.includes(current)')
      await click('#model')
      await click('[data-id="ocapi:go/fixture"]')
      await wait('!state.full.includes(current)')
      await wait("chat().route==='ocapi:go/fixture'")
      await click('#account')
      await js('document.querySelector("#openai").value="test-fixture-123456789"')
      await click('[data-act=key][data-id=openai]')
      await wait("state.providers.connected.includes('openai')")
      await click('dialog [data-act=close]')
      await click('#model')
      await click('[data-id="openai:gpt-fixture"]')
      await wait("chat().route==='openai:gpt-fixture'")
      await click('#helper')
      await click('[data-act=setHelper][data-id="codex:"]')
      await wait("chat().helper==='codex:'")
      await js(
        "document.querySelector('#prompt').value='Привет';document.querySelector('#prompt').dispatchEvent(new Event('input'))"
      )
      await click('#send')
      await wait(
        "state.running.includes(current) && document.querySelector('.reasoning pre')?.textContent==='Мысль для проверки'"
      )
      streamReply()
      await wait(
        "state.running.includes(current) && document.querySelector('.stream-text')?.textContent.includes('Проверка')"
      )
      finishReply()
      await wait("document.querySelector('.msg.assistant strong')?.textContent==='Проверка'")
      await click('.msg.assistant a[href]')
      assert.deepEqual(openedLinks, ['https://github.com/settings/personal-access-tokens'])
      assert.equal(await js("document.querySelectorAll('.msg.assistant a[href]').length"), 1)
      await assert.rejects(js("harness.call('openWebLink', {url:'file:///tmp/test'})"), /HTTP и HTTPS/)
      assert.equal(openedLinks.length, 1)
      await wait("document.querySelector('#messages').innerText.includes('Результат проверки агента')")
      await click('#helper')
      await click('[data-act=setHelper][data-id=""]')
      await wait('!chat().helper')
      const promptInput = (text) =>
        js(
          "document.querySelector('#prompt').value=" +
            JSON.stringify(text) +
            ";document.querySelector('#prompt').dispatchEvent(new Event('input'))"
        )
      await js(
        'window.sawHeartbeat=false;window.harness.watch(e=>{if(e.heartbeat) window.sawHeartbeat=true})'
      )
      await promptInput('Стоп')
      await click('#send')
      await wait(
        "state.running.includes(current) && [...document.querySelectorAll('.stream-text')].some(e => e.textContent==='Частичный текст')"
      )
      await wait('window.sawHeartbeat')
      await click('#send')
      await wait(
        "!state.running.length && document.querySelector('.msg.error')?.textContent==='Остановлено.'"
      )
      assert.equal(stopReachedProvider, true)
      await promptInput('Ошибка')
      await click('#send')
      await wait(
        "!state.running.length && document.querySelector('.msg.error:last-child')?.textContent.includes('во время генерации')"
      )
      win.webContents.reload()
      await sleep(600)
      await wait("[...document.querySelectorAll('.reasoning pre')].length===3")
      await wait(
        "document.querySelector('.run-usage')?.textContent.endsWith('ток/с') && !document.querySelector('.run-usage').textContent.includes('Вход') && !document.querySelector('.run-usage').textContent.includes('Выход') && !document.querySelector('.run-usage').textContent.includes('≈')"
      )
      await wait(
        "!!document.querySelector('footer #speed') && !document.querySelector('#composer #speed') && document.querySelector('#speed').textContent.includes('ток/с') && !document.querySelector('#speed').textContent.includes('≈') && document.querySelector('#speed').getBoundingClientRect().left > document.querySelector('#location').getBoundingClientRect().left"
      )
      await wait('currentStats?.input===42 && currentStats?.output===12')
      await click('#context')
      await wait("!document.querySelector('#panel').hidden")
      await wait("document.querySelector('#panelBody').innerText.includes('Всего токенов')")
      await wait("document.querySelector('#panelBody').innerText.includes('Исходные сообщения')")
      await wait("!!document.querySelector('#panelBody [data-act=export]')")
      await wait(
        "document.querySelector('#panelBody').innerText.includes('msg_') && !document.querySelector('#panelBody').innerText.includes('undefined')"
      )
      await wait("document.querySelector('#context').textContent.trim().length>0")
      await shot('Context')
      exportTarget = path.join(temp, 'session-export.json')
      await click('#panelBody [data-act=export]')
      await wait(
        "!document.querySelector('#toast').hidden && document.querySelector('#toast').textContent.includes('экспортирована')"
      )
      const exported = JSON.parse(fs.readFileSync(exportTarget, 'utf8'))
      assert.equal(exported.chat.title, 'Привет')
      assert.equal(exported.messages.length, 9)
      assert.ok(exported.messages.some((m) => m.role === 'user' && m.text === 'Привет'))
      await js("document.querySelector('#toast').hidden=true")
      await click('#context')
      await wait("document.querySelector('#panel').hidden")
      await wait(
        "[...document.querySelectorAll('.msg.assistant')].some(e => e.textContent.includes('Частичный текст'))"
      )
      await shot('Reply')
      await js("document.querySelector('.step-label').click()")
      await wait("document.querySelector('.run-step').open")
      const first = await js('current')
      await promptInput('Стоп')
      await click('#send')
      await wait('state.running.length===1')
      await click('[data-act=newHere]')
      await wait('!current')
      await click('#model')
      await click('[data-id="openai:gpt-fixture"]')
      await wait("chat().route==='openai:gpt-fixture'")
      await promptInput('Основная задача')
      await click('#send')
      await wait('state.running.length===2')
      await until(() => typeof streamReply === 'function')
      for (const note of ['Подсказка 1', 'Подсказка 2']) {
        await promptInput(note)
        await click('#send')
      }
      await wait("state.running.length===2 && document.querySelectorAll('.msg.user').length===3")
      assert.equal(await js("document.querySelector('#queue')"), null)
      streamReply()
      finishReply()
      streamReply = finishReply = undefined
      await until(() => typeof streamReply === 'function')
      streamReply()
      finishReply()
      await wait(
        "state.running.length===1 && [...document.querySelectorAll('.msg.assistant')].some(e=>e.textContent.includes('Подсказка 2'))"
      )
      assert.deepEqual(await js("[...document.querySelectorAll('.msg.user')].map(e=>e.textContent)"), [
        'Основная задача',
        'Подсказка 1',
        'Подсказка 2',
      ])
      assert.equal(await js("document.querySelectorAll('.msg.error').length"), 0)
      await js('select(' + JSON.stringify(first) + ')')
      await wait('state.running.includes(current)')
      await click('#model')
      await click('[data-id="codex:"]')
      await wait('isLocal() && state.running.includes(current)')
      await click('#send')
      await wait('!state.running.length')
      await click('#rights')
      await click('[data-act=full]')
      await wait('state.full.includes(current)')
      await promptInput('Задание')
      await click('#send')
      await wait(
        "state.running.includes(current) && document.querySelector('#prompt').placeholder.includes('Уточните')"
      )
      await promptInput('Совет')
      await js(
        "document.querySelector('#prompt').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter', bubbles:true}))"
      )
      await wait(
        "!state.running.length && document.querySelector('#messages').innerText.includes('Совет учтён')"
      )
      assert.equal(
        await js("[...document.querySelectorAll('.msg.user')].some(e=>e.textContent==='Совет')"),
        true
      )
      assert.equal(await js("document.querySelectorAll('.queue-row').length"), 0)
      assert.equal(codexCalls, 1)
      await promptInput('Следующее задание')
      await click('#send')
      await wait(
        "!state.running.length && document.querySelector('#messages').innerText.includes('Доступ сохранён')"
      )
      assert.equal(codexCalls, 2)
      await click('[data-act=toggle]')
      await click('[data-act=toggle]')
      await wait('!!current')
      await shot('Project')
      console.log('OK · ChatGPT, OpenCode, projects, chat permissions, memory and model selection')
      win.close()
    } catch (e) {
      console.error(e)
      console.error(
        await js(
          "JSON.stringify({current,running:state?.running,session:sessionStorage.getItem('harness.chat'), currentStats, speed:document.querySelector('#speed')?.innerText, text:document.querySelector('#messages')?.innerText})"
        )
      )
      await shot('Failure')
      app.exit(1)
    }
  })
})
