const API = 'https://api.github.com'
const SECRET_ID = 'github'
const TOKEN = /^[A-Za-z0-9_-]{20,255}$/

function headers(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Harness/' + require('../package.json').version,
  }
}

async function profile(token) {
  let response
  try {
    response = await fetch(API + '/user', {
      headers: headers(token),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
  } catch {
    throw Error('Нет ответа от GitHub. Проверьте соединение.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw Error(
      {
        401: 'GitHub отклонил токен. Проверьте срок действия и права.',
        403: 'GitHub запретил доступ. Проверьте права токена или лимит запросов.',
        429: 'Достигнут лимит запросов GitHub. Повторите позже.',
      }[response.status] || 'GitHub отклонил запрос (' + response.status + ').'
    )
  }
  let user
  try {
    user = await response.json()
  } catch {
    throw Error('GitHub вернул некорректный ответ.')
  }
  if (!user || typeof user.login !== 'string' || !user.login) throw Error('GitHub не вернул данные аккаунта.')
  const scopes = (response.headers.get('x-oauth-scopes') || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter(Boolean)
  return {
    login: user.login,
    name: typeof user.name === 'string' ? user.name : '',
    scopes,
  }
}

class GitHub {
  constructor(library, storage) {
    this.library = library
    this.storage = storage
    this.secure = false
    this.token = null
    this.account = null
    this.warning = ''
  }
  async unlock() {
    const available = this.storage.isAsyncEncryptionAvailable
      ? await this.storage.isAsyncEncryptionAvailable().catch(() => false)
      : false
    this.secure = !!available && this.storage.getSelectedStorageBackend?.() !== 'basic_text'
    const row = this.library.all('SELECT value FROM secrets WHERE id=?', SECRET_ID)[0]
    if (!row) return
    try {
      if (!this.secure) throw Error()
      this.token = (await this.storage.decryptStringAsync(Buffer.from(row.value))).result
    } catch {
      this.warning = 'Не удалось открыть токен GitHub.'
    }
  }
  info() {
    return {
      connected: !!this.token,
      login: this.account?.login || '',
      name: this.account?.name || '',
      scopes: this.account?.scopes || [],
      secure: this.secure,
      warning: this.warning,
    }
  }
  async refresh() {
    if (!this.token) return this.info()
    try {
      this.account = await profile(this.token)
      this.warning = ''
    } catch (e) {
      // Keep the connection so a temporary network error does not erase the token.
      this.warning = e.message
    }
    return this.info()
  }
  async connect(raw) {
    const token = typeof raw === 'string' ? raw.trim() : ''
    if (!TOKEN.test(token)) throw Error('Проверьте токен GitHub.')
    const account = await profile(token)
    if (this.secure)
      this.library.run(
        'INSERT OR REPLACE INTO secrets VALUES(?,?)',
        SECRET_ID,
        await this.storage.encryptStringAsync(token)
      )
    else this.library.run('DELETE FROM secrets WHERE id=?', SECRET_ID)
    this.token = token
    this.account = account
    this.warning = ''
    return this.info()
  }
  async disconnect() {
    this.library.run('DELETE FROM secrets WHERE id=?', SECRET_ID)
    this.token = null
    this.account = null
    this.warning = ''
    return this.info()
  }
}

module.exports = { GitHub, SECRET_ID }
