const test = require('node:test')
const assert = require('node:assert/strict')
const { Library } = require('../src/library.cjs')
const { Providers } = require('../src/providers.cjs')
const { GitHub } = require('../src/github.cjs')

function storage(secure = true) {
  return {
    isAsyncEncryptionAvailable: async () => secure,
    getSelectedStorageBackend: () => (secure ? 'test' : 'basic_text'),
    encryptStringAsync: async (s) => Buffer.from(s.split('').reverse().join('')),
    decryptStringAsync: async (b) => ({ result: b.toString().split('').reverse().join('') }),
  }
}

test('GitHub connects with a personal token, stores it encrypted and never exposes it', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const token = 'ghp_' + 'a'.repeat(36)
  const requests = []
  global.fetch = async (url, params) => {
    requests.push({ url, params })
    assert.equal(params.headers.Authorization, 'Bearer ' + token)
    assert.equal(params.redirect, 'error')
    assert.match(params.headers['User-Agent'], /^Harness\//)
    return Response.json(
      { login: 'octocat', name: 'Octo Cat', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
      { headers: { 'X-OAuth-Scopes': 'repo, read:user' } }
    )
  }
  const lib = new Library(':memory:')
  const gh = new GitHub(lib, storage())
  await gh.unlock()
  await assert.rejects(gh.connect('too-short'), /Проверьте токен/)
  assert.equal(requests.length, 0)
  const info = await gh.connect('  ' + token + '  ')
  assert.equal(info.connected, true)
  assert.equal(info.login, 'octocat')
  assert.equal(info.name, 'Octo Cat')
  assert.deepEqual(info.scopes, ['repo', 'read:user'])
  assert.equal(JSON.stringify(info).includes(token), false)
  const saved = lib.all('SELECT * FROM secrets')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].value.toString().includes(token), false)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://api.github.com/user')

  const reopened = new GitHub(lib, storage())
  await reopened.unlock()
  assert.equal(reopened.info().connected, true)
  await reopened.refresh()
  assert.equal(reopened.info().login, 'octocat')
  assert.equal(requests.length, 2)

  const disconnected = await reopened.disconnect()
  assert.equal(disconnected.connected, false)
  assert.equal(disconnected.login, '')
  assert.equal(lib.all('SELECT * FROM secrets').length, 0)
})

test('GitHub rejects bad tokens and keeps an in-memory connection when secure storage is unavailable', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const token = 'github_pat_' + 'b'.repeat(60)
  global.fetch = async (_url, params) =>
    params.headers.Authorization === 'Bearer ' + token
      ? Response.json({ login: 'dev' }, { headers: { 'X-OAuth-Scopes': '' } })
      : Response.json({ message: 'Bad credentials' }, { status: 401 })
  const lib = new Library(':memory:')
  const gh = new GitHub(lib, storage(false))
  await gh.unlock()
  assert.equal(gh.info().secure, false)
  await assert.rejects(gh.connect('ghp_' + 'z'.repeat(36)), /отклонил токен/)
  assert.equal(lib.all('SELECT * FROM secrets').length, 0)
  const info = await gh.connect(token)
  assert.equal(info.connected, true)
  assert.equal(info.login, 'dev')
  assert.equal(info.secure, false)
  assert.equal(lib.all('SELECT * FROM secrets').length, 0)
  assert.equal(JSON.stringify(gh.info()).includes(token), false)
})

test('provider unlock ignores the GitHub secret and GitHub refresh survives network errors', async (t) => {
  const original = global.fetch
  t.after(() => {
    global.fetch = original
  })
  const token = 'ghp_' + 'c'.repeat(36)
  global.fetch = async () => Response.json({ login: 'octocat' }, { headers: { 'X-OAuth-Scopes': 'repo' } })
  const lib = new Library(':memory:')
  const gh = new GitHub(lib, storage())
  await gh.unlock()
  await gh.connect(token)
  const providers = new Providers(lib, storage())
  await providers.unlock()
  assert.deepEqual(providers.info().connected, [])
  assert.equal(providers.keys.has('github'), false)

  global.fetch = async () => {
    throw Error('offline')
  }
  const refreshed = await gh.refresh()
  assert.equal(refreshed.connected, true)
  assert.match(refreshed.warning, /Нет ответа от GitHub/)
  assert.equal(JSON.stringify(refreshed).includes(token), false)
})
