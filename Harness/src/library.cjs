const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { unzipSync, strFromU8 } = require('fflate')

function readExport(file) {
  const max = 180 * 1024 * 1024
  if (fs.statSync(file).size > max * 3) throw Error('Выберите файл conversations.json из архива.')
  const raw = fs.readFileSync(file)
  let files = [raw]
  if (raw[0] === 80 && raw[1] === 75) {
    let size = 0
    files = Object.values(
      unzipSync(raw, {
        filter: (entry) => {
          if (!/(^|\/)conversations(?:-\d+)?\.json$/i.test(entry.name)) return false
          size += entry.originalSize
          if (size > max) throw Error('Импортируйте файлы conversations по одному.')
          return true
        },
      })
    )
  }
  if (!files.length) throw Error('В архиве нет conversations.json.')
  return files.flatMap((bytes) => {
    if (bytes.length > max) throw Error('Файл истории слишком большой.')
    const list = JSON.parse(strFromU8(bytes))
    if (!Array.isArray(list)) throw Error('Нужен экспорт чатов ChatGPT.')
    return list
  })
}

function activeBranch(chat) {
  const nodes = chat.mapping || {}
  let id = chat.current_node || Object.keys(nodes).at(-1)
  const result = [],
    seen = new Set()
  while (id && !seen.has(id) && Object.hasOwn(nodes, id)) {
    seen.add(id)
    const { message, parent } = nodes[id]
    id = parent
    const role = message?.author?.role
    if (!['user', 'assistant'].includes(role) || message.metadata?.is_visually_hidden_from_conversation)
      continue
    const parts = message.content?.parts
    const text =
      Array.isArray(parts) &&
      parts
        .filter((x) => typeof x === 'string')
        .join('\n')
        .trim()
    if (text) result.push({ role, text })
  }
  return result.reverse()
}

class Library {
  constructor(file) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, title TEXT NOT NULL, folder TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL, updated INTEGER, route TEXT DEFAULT 'codex:', helper TEXT DEFAULT '',
        memory INTEGER DEFAULT 1, source TEXT UNIQUE, created INTEGER);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, chat TEXT REFERENCES chats(id) ON DELETE CASCADE,
        role TEXT, text TEXT, model TEXT, created INTEGER);
      CREATE INDEX IF NOT EXISTS history ON messages(chat,id);
      CREATE TABLE IF NOT EXISTS run_events(
        message INTEGER REFERENCES messages(id) ON DELETE CASCADE,
        seq INTEGER, event TEXT NOT NULL, PRIMARY KEY(message,seq));
      CREATE TABLE IF NOT EXISTS chat_access(
        chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK(mode IN ('full','reader')));
      CREATE TRIGGER IF NOT EXISTS reset_chat_access AFTER UPDATE OF route,project ON chats
        WHEN OLD.route IS NOT NEW.route OR OLD.project IS NOT NEW.project
        BEGIN DELETE FROM chat_access WHERE chat=NEW.id; END;
      CREATE TABLE IF NOT EXISTS secrets(id TEXT PRIMARY KEY, value BLOB);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
    for (const [table, fallback] of [
      ['chats', 'updated'],
      ['messages', '(SELECT updated FROM chats WHERE chats.id=messages.chat)'],
    ]) {
      if (!this.all(`PRAGMA table_info(${table})`).some((column) => column.name === 'created')) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN created INTEGER`)
        this.db.exec(`UPDATE ${table} SET created=${fallback} WHERE created IS NULL`)
      }
    }
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args)
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args)
  }
  setting(key) {
    return this.all('SELECT value FROM settings WHERE key=?', key)[0]?.value
  }
  setSetting(key, value) {
    if (value == null) this.run('DELETE FROM settings WHERE key=?', key)
    else this.run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', key, String(value))
  }
  access(id, mode) {
    if (mode === null) this.run('DELETE FROM chat_access WHERE chat=?', id)
    else if (mode) this.run('INSERT OR REPLACE INTO chat_access VALUES(?,?)', id, mode)
    return this.all('SELECT mode FROM chat_access WHERE chat=?', id)[0]?.mode
  }
  list() {
    return {
      projects: this.all('SELECT * FROM projects ORDER BY rowid DESC'),
      chats: this.all(
        'SELECT id,title,project,updated,route,helper,memory FROM chats ORDER BY updated DESC,rowid DESC'
      ),
    }
  }
  project(id) {
    return this.all('SELECT * FROM projects WHERE id=?', id)[0]
  }
  createProject(title, folder) {
    const id = randomUUID()
    this.run('INSERT INTO projects VALUES(?,?,?)', id, title, folder)
    return id
  }
  chat(id) {
    const chat = this.all('SELECT * FROM chats WHERE id=?', id)[0]
    if (!chat) throw Error('Чат не найден.')
    return chat
  }
  createChat(project, title = 'Новый чат', updated = Date.now(), source = null, route = 'codex:') {
    const id = randomUUID()
    this.run(
      'INSERT INTO chats(id,project,title,updated,source,created,route) VALUES(?,?,?,?,?,?,?)',
      id,
      project || null,
      title,
      updated,
      source,
      updated,
      route || 'codex:'
    )
    return id
  }
  append(id, role, text, model = '') {
    const now = Date.now()
    const row = this.run(
      'INSERT INTO messages(chat,role,text,model,created) VALUES(?,?,?,?,?)',
      id,
      role,
      text,
      model,
      now
    )
    this.run(
      "UPDATE chats SET updated=?,title=CASE WHEN title='Новый чат' AND ?='user' AND NOT EXISTS (SELECT 1 FROM messages WHERE chat=chats.id AND role='user' AND id < ?) THEN ? ELSE title END WHERE id=?",
      now,
      role,
      row.lastInsertRowid,
      text.replace(/\s+/g, ' ').slice(0, 60),
      id
    )
    return Number(row.lastInsertRowid)
  }
  saveEvents(message, events) {
    const insert = this.db.prepare('INSERT INTO run_events VALUES(?,?,?)')
    this.db.exec('BEGIN')
    try {
      for (const event of events) insert.run(message, event.seq, JSON.stringify(event))
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  messages(id) {
    const runs = new Map()
    for (const row of this.all(
      'SELECT message,event FROM run_events JOIN messages ON messages.id=message WHERE chat=? ORDER BY message,seq',
      id
    )) {
      if (!runs.has(row.message)) runs.set(row.message, [])
      runs.get(row.message).push(JSON.parse(row.event))
    }
    return this.all('SELECT id,role,text,model,created FROM messages WHERE chat=? ORDER BY id', id).map(
      ({ id: message, ...row }) => {
        const events = runs.get(message)
        return events ? { id: message, ...row, run: { message, events } } : { id: message, ...row }
      }
    )
  }
  context(id) {
    const rows = this.all(
      "SELECT role,text FROM messages WHERE chat=? AND role IN ('user','assistant') ORDER BY id DESC LIMIT 20",
      id
    )
    const result = []
    let left = 30000
    for (const { role, text } of rows) {
      if (left <= 0) break
      result.unshift({ role, content: text.slice(0, left) })
      left -= text.length
    }
    return result
  }
  search(id, query) {
    const chat = this.chat(id)
    const words = query
      .toLowerCase()
      .match(/[\p{L}\p{N}]{2,}/gu)
      ?.slice(0, 6)
    if (!words?.length || !chat.memory) return []
    const results = []
    for (const { title, text } of this.db
      .prepare(
        `SELECT c.title,m.text FROM messages m JOIN chats c ON m.chat=c.id
      WHERE c.project IS ? AND c.id<>? AND c.memory=1 AND m.role IN ('user','assistant') ORDER BY m.id DESC`
      )
      .iterate(chat.project, id)) {
      const lower = text.toLowerCase()
      const hits = words.map((w) => lower.indexOf(w)).filter((n) => n >= 0)
      if (!hits.length) continue
      const start = Math.max(0, Math.min(...hits) - 150)
      results.push({ title, excerpt: text.slice(start, start + 580), score: hits.length })
      results.sort((a, b) => b.score - a.score)
      if (results.length > 5) results.pop()
    }
    return results
  }
  import(file, project) {
    const exportChats = readExport(file)
    let count = 0,
      first
    this.db.exec('BEGIN')
    try {
      for (const chat of exportChats) {
        const source = String(chat.id || chat.conversation_id || chat.current_node || '')
        if (!source || this.all('SELECT 1 FROM chats WHERE source=?', source).length) continue
        const rows = activeBranch(chat)
        if (!rows.length) continue
        const id = this.createChat(
          project,
          String(chat.title || 'Из ChatGPT').slice(0, 120),
          Number(chat.update_time) * 1000 || Date.now(),
          source
        )
        first ||= id
        for (const m of rows)
          this.run(
            'INSERT INTO messages(chat,role,text,model,created) VALUES(?,?,?,?,?)',
            id,
            m.role,
            m.text,
            'ChatGPT',
            Number(chat.update_time) * 1000 || Date.now()
          )
        count++
      }
      this.db.exec('COMMIT')
      return { count, first }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
}
module.exports = { Library, activeBranch }
