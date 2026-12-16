const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { zipSync, strToU8 } = require('fflate')
const { Library } = require('../src/library.cjs')
const { Providers } = require('../src/providers.cjs')

function textStream(text) {
  return new Response(
    'data: ' +
      JSON.stringify({
        choices: [{ delta: { content: text }, finish_reason: 'stop' }],
      }) +
      '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}

test('project search excludes current, private and unrelated conversations', () => {
  const db = new Library(':memory:')
  const project = db.createProject('План', '/tmp')
  const ids = [project, project, null, db.createProject('Иное', '/tmp'), project].map((p) => db.createChat(p))
  for (const [i, id] of ids.entries()) db.append(id, 'user', 'Проект ' + i)
  db.run('UPDATE chats SET memory=0 WHERE id=?', ids[4])
  assert.deepEqual(
    db.search(ids[0], 'проект').map((x) => x.excerpt),
    ['Проект 1']
  )
  assert.deepEqual(db.search(ids[4], 'проект'), [])
  assert.deepEqual(db.search(ids[2], 'проект'), [])
  assert.equal(db.context(ids[1])[0].content, 'Проект 1')
})
test('ChatGPT JSON and ZIP import only the active branch and skip duplicates', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-import-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const library = new Library(path.join(dir, 'library.db'))
  const node = (parent, role, text) => ({ parent, message: { author: { role }, content: { parts: [text] } } })
  const data = JSON.stringify([
    {
      id: 'first',
      title: 'Пример',
      mapping: {
        a: node(null, 'system', 'ignore'),
        b: node('a', 'user', 'запрос'),
        c: node('b', 'assistant', 'старый'),
        d: node('b', 'assistant', 'новый'),
      },
      current_node: 'd',
    },
  ])
  const file = path.join(dir, 'conversations.json')
  fs.writeFileSync(
    file,
    zipSync({ 'export/conversations-000.json': strToU8(data), 'other.txt': strToU8('ignored') })
  )
  const result = library.import(file, null)
  assert.equal(result.count, 1)
  assert.deepEqual(
    library.messages(result.first).map((m) => m.text),
    ['запрос', 'новый']
  )
  fs.writeFileSync(file, data)
  assert.equal(library.import(file, null).count, 0)
  library.db.close()
  const reopened = new Library(path.join(dir, 'library.db'))
  assert.equal(reopened.messages(result.first).length, 2)
  reopened.db.close()
})
test('validated key stays in process memory if secure storage unavailable', async (t) => {
  const lib = new Library(':memory:')
  const api = new Providers(lib, { isEncryptionAvailable: () => false })
  const key = 'fixture-key-0000000'
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const requests = []
  global.fetch = async (url, params) => {
    requests.push(url)
    assert.equal(params.headers.Authorization, 'Bearer ' + key)
    assert.equal(params.redirect, 'error')
    return url.endsWith('/chat/completions')
      ? textStream('ok')
      : Response.json({ data: [{ id: 'foo/bar:free' }] })
  }
  await api.change('openrouter', key)
  assert.equal(await api.answer('openrouter:foo/bar:free', [{ role: 'user', content: 'Тест' }]), 'ok')
  assert.deepEqual(
    requests.map((url) => new URL(url).pathname),
    ['/api/v1/key', '/api/v1/models', '/api/v1/chat/completions']
  )
  assert.equal(lib.all('SELECT * FROM secrets').length, 0)
  assert.equal(JSON.stringify(api.info()).includes(key), false)
  await api.change('openrouter', null)
  assert.throws(() => api.resolve('openrouter:foo/bar:free'))
  await assert.rejects(api.change('other', key))
})
test('key replacement must validate before saving and never returns plaintext', async (t) => {
  const lib = new Library(':memory:')
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async (s) => Buffer.from(s.split('').reverse().join('')),
    decryptStringAsync: async (b) => ({ result: b.toString().split('').reverse().join('') }),
  }
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const key = 'fixture-openai-0000'
  global.fetch = async (_url, params) =>
    params.headers.Authorization === 'Bearer ' + key
      ? Response.json({ data: [{ id: 'gpt-test' }, { id: 'gpt-image-1' }] })
      : new Response(null, { status: 401 })
  const api = new Providers(lib, storage)
  await api.unlock()
  await api.change('openai', key)
  await assert.rejects(api.change('openai', 'invalid-key-00000'))
  const api2 = new Providers(lib, storage)
  await api2.unlock()
  assert.equal(api2.keys.get('openai'), key)
  assert.deepEqual(api.info().models.openai, ['gpt-test'])
  assert.equal(JSON.stringify(api.info()).includes(key), false)
  await api2.change('openai', null)
  assert.equal(lib.all('SELECT * FROM secrets').length, 0)
})

test('OpenCode Console validates credentials and keeps Go routing separate from paid models', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const lib = new Library(':memory:')
  const p = new Providers(lib, {})
  const urls = []
  const key = 'oc_sk_fixture_for_tests'
  const chat = { type: 'chat', modalities: { output: ['text'] } }
  global.fetch = async (url, options) => {
    urls.push(url)
    assert.equal(options.redirect, 'error')
    assert.match(options.headers['User-Agent'], /^Harness\//)
    if (options.headers.Authorization !== 'Bearer ' + key) return Response.json({}, { status: 401 })
    if (url.endsWith('/models'))
      return Response.json({
        'opencode-go': {
          models: {
            a: { ...chat, id: 'glm-test' },
            b: { ...chat, id: 'demo-free' },
            e: { ...chat, id: 'embed', type: 'embedding' },
          },
        },
        opencode: {
          models: {
            a: { ...chat, id: 'glm-test' },
            b: { ...chat, id: 'ignored', modalities: { output: ['image'] } },
          },
        },
      })
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'glm-test')
    assert.equal(options.headers['x-opencode-session'], url.includes('/go/') ? 'chat-id' : 'chat-id-helper')
    assert.equal(body.stream, true)
    return textStream('ok')
  }
  await assert.rejects(p.change('openrouter', key), /OpenCode/)
  assert.equal(urls.length, 0)
  await p.change('ocapi', key)
  assert.deepEqual(p.info().models.ocapi, ['go/glm-test', 'console/glm-test'])
  await assert.rejects(p.change('ocapi', 'oc_sk_invalid_fixture'), /отклонил/)
  assert.equal(JSON.stringify(p.info()).includes(key), false)
  const messages = [{ role: 'user', content: 'Test' }]
  for (const [route, brief] of [
    ['ocapi:go/glm-test', false],
    ['ocapi:go/glm-test', false],
    ['ocapi:console/glm-test', true],
  ]) {
    assert.equal(await p.answer(route, messages, undefined, brief, 'chat-id'), 'ok')
  }
  assert.deepEqual(urls, [
    'https://opencode.ai/console/api/v1/models',
    'https://opencode.ai/console/api/v1/models',
    'https://opencode.ai/inference/go/openai/v1/chat/completions',
    'https://opencode.ai/inference/go/openai/v1/chat/completions',
    'https://opencode.ai/inference/openai/v1/chat/completions',
  ])
  await p.change('ocapi', null)
  assert.throws(() => p.resolve('ocapi:go/glm-test'))
})

test('settings persist the last selected model and new chats accept a saved route', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-'))
  const file = path.join(dir, 'library.sqlite')
  let db = new Library(file)
  t.after(() => {
    db.db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(db.setting('lastModel'), undefined)
  db.setSetting('lastModel', 'openai:gpt-test')
  assert.equal(db.setting('lastModel'), 'openai:gpt-test')
  const defaultChat = db.createChat(null)
  assert.equal(db.chat(defaultChat).route, 'codex:')
  const savedChat = db.createChat(null, undefined, undefined, undefined, 'openai:gpt-test')
  assert.equal(db.chat(savedChat).route, 'openai:gpt-test')
  db.db.close()
  db = new Library(file)
  assert.equal(db.setting('lastModel'), 'openai:gpt-test')
  db.setSetting('lastModel', null)
  assert.equal(db.setting('lastModel'), undefined)
})

test('library adds created timestamps to existing databases', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-'))
  const file = path.join(dir, 'library.sqlite')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { DatabaseSync } = require('node:sqlite')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE projects(id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL);
    CREATE TABLE chats(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL, updated INTEGER, route TEXT DEFAULT 'codex:', helper TEXT DEFAULT '',
      memory INTEGER DEFAULT 1, source TEXT UNIQUE);
    CREATE TABLE messages(id INTEGER PRIMARY KEY, chat TEXT REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT, text TEXT, model TEXT);
    INSERT INTO chats(id,title,updated) VALUES('old','Старый чат',12345);
    INSERT INTO messages(chat,role,text,model) VALUES('old','user','Привет','');
  `)
  old.close()
  const library = new Library(file)
  t.after(() => library.db.close())
  assert.equal(library.chat('old').created, 12345)
  const rows = library.messages('old')
  assert.equal(rows[0].id, 1)
  assert.equal(rows[0].created, 12345)
})

test('chat access survives messages and reopen, resets on model or project change', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-'))
  const file = path.join(dir, 'library.sqlite')
  let db = new Library(file)
  t.after(() => {
    db.db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const id = db.createChat(null)
  db.access(id, 'full')
  db.append(id, 'user', 'One')
  db.append(id, 'assistant', 'Two')
  db.db.close()
  db = new Library(file)
  assert.equal(db.access(id), 'full')
  assert.equal(db.access(db.createChat(null)), undefined)
  db.run("UPDATE chats SET route='opencode:fixture' WHERE id=?", id)
  assert.equal(db.access(id), undefined)
  db.access(id, 'reader')
  db.run('UPDATE chats SET project=? WHERE id=?', db.createProject('Another', dir), id)
  assert.equal(db.access(id), undefined)
})
