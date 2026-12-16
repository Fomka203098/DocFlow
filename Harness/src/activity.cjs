// Only selected input fields go into the local activity log. Never log entire tool payloads.
function clean(value) {
  if (typeof value !== 'string') return ''
  const s = value
    .trim()
    .replace(/https?:\/\/[^\s'"]+/gi, (url) => url.replace(/\/\/[^/]*@/, '//…@').replace(/[?#].*/, ''))
    .replace(
      /(authorization|bearer|cookie|[\w-]*(?:token|password|secret|api[_-]?key)|--user|-u)\b["']?[:=\s]+.*/gi,
      '$1 …'
    )
    .replace(/\b(?:sk-|ghp_|github_pat_)[\w-]+/g, '…')
  return s.length > 2000 ? s.slice(0, 2000) + '…' : s
}
function activity(name, input, cwd) {
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      return
    }
  }
  const a = input || {}
  const path = clean(a.filePath || a.path || a.file_path)
  const query = clean(a.pattern || a.query)
  const raw = a.command || a.cmd
  const unwrapped =
    typeof raw === 'string' ? raw.replace(/^(?:\S*\/)?(?:ba|z|fi)?sh -l?c (['"])([\s\S]*)\1$/, '$2') : ''
  const command = clean(unwrapped.replace(/(<<[^\n]*?)\n[\s\S]*/, '$1\n…'))
  let label, target, detail
  switch (name) {
    case 'commandExecution':
    case 'bash':
    case 'run_shell':
    case 'shell':
    case 'exec_command':
      if (!command) return
      label = /^(cat|head|tail|less|sed\s+-n)\b/.test(command)
        ? 'Чтение'
        : /^(rg|grep|find|git grep)\b/.test(command)
          ? 'Поиск'
          : /^(ls|tree|pwd)\b/.test(command)
            ? 'Обзор'
            : 'Запуск'
      target = command.split(/\n|<<['"]?/)[0].trim() || command
      detail = [clean(a.description), clean(cwd || a.workdir), command].filter(Boolean).join('\n')
      break
    case 'read':
    case 'read_file':
    case 'view_image':
      label = name === 'view_image' ? 'Просмотр' : 'Чтение'
      target =
        path &&
        path +
          (Number.isInteger(a.offset) ? ' со строки ' + a.offset : '') +
          (Number.isInteger(a.limit) ? ' · до ' + a.limit + ' строк' : '')
      break
    case 'edit':
    case 'write':
    case 'multiedit':
      label = name === 'write' ? 'Запись' : 'Правка'
      target = path
      break
    case 'fileChange':
    case 'apply_patch': {
      label = 'Правка'
      const paths = Array.isArray(a.changes)
        ? a.changes.map((c) => clean(c?.path))
        : [
            ...String(a.patchText || a.patch || '').matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm),
          ].map((m) => clean(m[1]))
      target = paths.filter(Boolean).join(', ').slice(0, 2000)
      break
    }
    case 'glob':
    case 'grep':
    case 'list':
      label = name === 'list' ? 'Обзор' : 'Поиск'
      target = [query, path, clean(a.include)].filter(Boolean).join('  ·  ')
      break
    case 'webSearch':
    case 'websearch':
    case 'webfetch':
      label = name === 'webfetch' ? 'Страница' : 'Веб-поиск'
      target = clean(a.url || a.action?.url) || query
      break
    case 'search_chats':
      return { label: 'Поиск по чатам' }
    default:
      return
  }
  if (target) return { label, target, detail }
}
module.exports = { activity }
