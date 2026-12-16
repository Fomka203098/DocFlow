const prefix = '<chat_title>'
const header = /^<chat_title>([^\r\n]*?)<\/chat_title>[ \t]*(?:\r?\n|$)/

function titlePlan(db, id, text) {
  const original = db.chat(id).title
  const first =
    original === 'Новый чат' &&
    !db.all("SELECT 1 FROM messages WHERE chat=? AND role='user' LIMIT 1", id).length
  const requested =
    /(?:переимену(?:й|ешь)|переименовать|назови|назвать|озаглавь|измени|поменяй|обнови|придумай|дай|смени|подбери|задай|сделай|сократи|rename|retitle|name|change).{0,55}(?:чат|диалог|бесед|переписк|заголовок|chat|conversation|thread)|^(?:переименуй|измени название|поменяй название|смени название|придумай название|retitle)(?:\s|$)/iu.test(
      text
    )
  if (!first && !requested) return null
  const exact = text
    .trim()
    .match(
      /^(?:переименуй|назови|озаглавь|rename|name)\s+(?:(?:этот|эту|this|the)\s+)?(?:чат|диалог|беседу|chat|conversation)\s+(?:(?:в|to)\s+)?[«„“"]([^»“”"\n]{1,100})[»“”"]\.?$/iu
    )?.[1]
    ?.trim()
  const instruction =
    'Harness UI metadata: start your FINAL answer with a single line <chat_title>Title</chat_title> followed by a newline and the normal answer. ' +
    (first
      ? 'Summarize the main task in 3-7 words in the user language. '
      : 'Only include this line if the latest user message actually asks to rename this conversation. ') +
    'Honor any specific requested name. Max 100 characters, plain text, no secrets. Harness handles renaming internally. Never use files or commands to rename the conversation.'
  return { instruction, exact }
}

// Hold only a potential metadata line, even when split across streaming chunks.
function titleStream(emit) {
  let buffer = '',
    pending = true
  return (e) => {
    if (e.type === 'step_start') {
      buffer = ''
      pending = true
    }
    if (pending && e.type === 'content_delta') {
      buffer += e.text
      if (
        prefix.startsWith(buffer) ||
        (buffer.startsWith(prefix) && buffer.length < 256 && !buffer.includes('\n'))
      )
        return
      pending = false
      e = { ...e, text: buffer.replace(header, '') }
      buffer = ''
      if (!e.text) return
    }
    emit(e)
  }
}
function finishTitle(db, id, expected, result, plan) {
  if (!plan) return { answer: result }
  const match = result.match(header)
  const name = plan.exact || match?.[1].replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  const answer = result.replace(header, '').trim()
  if (
    name &&
    name.length <= 100 &&
    !/[<>]/.test(name) &&
    db.run('UPDATE chats SET title=? WHERE id=? AND title=?', name, id, expected).changes
  )
    return { name, answer: answer || 'Название чата — «' + name + '».' }
  return { answer: answer || 'Название чата не изменено.' }
}
module.exports = { titlePlan, titleStream, finishTitle }
