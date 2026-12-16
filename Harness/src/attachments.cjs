const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { isUtf8 } = require('node:buffer')
function prepare(route, files = []) {
  if (!Array.isArray(files) || files.length > 10) throw Error('Максимум 10 файлов.')
  const items = []
  let size = 0
  const disk = /^(codex|opencode):/.test(route)
  for (const { name, type, bytes } of files) {
    if (
      typeof name !== 'string' ||
      !(bytes instanceof Uint8Array) ||
      (size += bytes.length) > 20 * 1024 * 1024
    )
      throw Error('Некорректное вложение или превышен лимит 20 МБ.')
    const safe =
      path
        .basename(name)
        .replace(/[\x00-\x1f]/g, '_')
        .slice(-72) || 'file'
    const image = /^image\/(png|jpeg|webp|gif)$/.test(type)
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
    if (disk) items.push({ name: safe, image, data })
    else if (image)
      items.push({
        name: safe,
        part: {
          type: 'image_url',
          image_url: { url: 'data:' + type + ';base64,' + data.toString('base64') },
        },
      })
    else if (data.length <= 100000 && !data.includes(0) && isUtf8(data))
      items.push({ name: safe, part: { type: 'text', text: 'Файл ' + safe + '\n' + data.toString() } })
    else
      throw Error(
        'Для этого API доступны PNG, JPEG, WebP, GIF и текст UTF-8 до 100 КБ. Для других файлов выберите ChatGPT или OpenCode Desktop.'
      )
  }
  return items
}
async function withFiles(items, run) {
  if (!items[0]?.data) return run()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-'))
  try {
    items.forEach((f, i) => {
      f.path = path.join(dir, i + '-' + f.name)
      fs.writeFileSync(f.path, f.data, { mode: 0o600 })
    })
    return await run()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
module.exports = { prepare, withFiles }
