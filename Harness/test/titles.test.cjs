const test = require('node:test')
const assert = require('node:assert/strict')
const { Library } = require('../src/library.cjs')
const { titlePlan, titleStream, finishTitle } = require('../src/titles.cjs')
test('Title metadata is hidden across stream boundaries and only applied to the intended chat', () => {
  const db = new Library(':memory:'),
    id = db.createChat(null),
    other = db.createChat(null)
  const plan = titlePlan(db, id, 'Настрой проект')
  db.append(id, 'user', 'Настрой проект')
  const result = '<chat_title>Настройка проекта</chat_title>\nГотово'
  let text = ''
  const emit = titleStream((e) => (text += e.text))
  for (const c of result) emit({ type: 'content_delta', text: c })
  assert.equal(text, 'Готово')
  assert.equal(finishTitle(db, id, db.chat(id).title, result, plan).answer, text)
  assert.equal(db.chat(id).title, 'Настройка проекта')
  assert.equal(db.chat(other).title, 'Новый чат')
  assert.equal(titlePlan(db, id, 'Спасибо'), null)
  assert.equal(titlePlan(db, id, 'Переименуй чат в «Тест»').exact, 'Тест')
})
test('Concurrent manual rename wins and invalid metadata cannot overwrite it', () => {
  const db = new Library(':memory:'),
    id = db.createChat(null, 'Моё')
  assert.equal(titlePlan(db, id, 'Начало'), null)
  const plan = titlePlan(db, id, 'Придумай название для чата')
  assert.ok(plan)
  db.run('UPDATE chats SET title=? WHERE id=?', 'Ручное', id)
  finishTitle(db, id, 'Моё', '<chat_title>Авто</chat_title>\nОтвет', plan)
  finishTitle(db, id, 'Ручное', '<chat_title> </chat_title>\nОтвет', plan)
  assert.equal(db.chat(id).title, 'Ручное')
})
