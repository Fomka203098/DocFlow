const { app, dialog } = require('electron')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
fs.mkdirSync('work', { recursive: true })
const temp = fs.mkdtempSync(path.resolve('work/ui-'))
app.setPath('userData', temp)
app.setPath('documents', temp)
dialog.showErrorBox = (title, error) => {
  console.error(title, error)
  app.exit(1)
}
const { Providers } = require('../src/providers.cjs')
Providers.prototype.unlock = async function () {
  this.models.openai = ['fixture']
  this.keys.set('openai', 'fixture')
}
Providers.prototype.refresh = async () => {}
const { Codex } = require('../src/codex.cjs')
Codex.prototype.account = async () => ({ loggedIn: true, models: [] })
let input, photo
Codex.prototype.run = async function (options) {
  photo = options.images[0]
  assert(fs.existsSync(photo))
  assert.match(options.titleInstruction, /chat_title/)
  return '<chat_title>Разбор фотографии</chat_title>\nok'
}
global.fetch = async (url, params) => {
  input = JSON.parse(params.body).messages.at(-1).content
  return new Response(
    'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}
require('../src/main.cjs')
setTimeout(() => app.exit(2), 15000)
app.on('browser-window-created', (_, win) => {
  win.webContents.once('did-finish-load', async () => {
    const js = (code) => win.webContents.executeJavaScript(code)
    try {
      await js(`(async()=>{
 while(!state) await new Promise(r=>setTimeout(r,20))
 const paste=()=>{
 const data=new DataTransfer()
 data.items.add(new File([Uint8Array.from(atob('${fs.readFileSync('src/icon.png', 'base64')}'),x=>x.charCodeAt(0))],'photo.png',{type:'image/png'}))
 promptBox.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true}))
 }
 paste()
 if($('#send').disabled || !$('#attachments img'))throw Error('paste')
 $('#attachments button').click()
 if(!$('#send').disabled)throw Error('remove')
 paste()
 await act('send')
 for(let i=0;i<100 && chat().title!=='Разбор фотографии';i++) await new Promise(r=>setTimeout(r,20))
 if(chat().title!=='Разбор фотографии') throw Error('automatic title')
 promptBox.value='Переименуй чат в «Снимки»'
 await act('send')
 await sync()
 if(chat().title!=='Снимки') throw Error('explicit title')
 await select(null)
 paste()
 const data=new DataTransfer()
 data.items.add(new File(['sample'],'file.txt'))
 promptBox.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true}))
 await call('model',{id:await ensureChat(),route:'openai:fixture'})
 await sync()
 await act('send')
 })()`)
      assert(photo)
      assert(!fs.existsSync(photo))
      assert.equal(
        input[1].image_url.url,
        'data:image/png;base64,' + fs.readFileSync('src/icon.png', 'base64')
      )
      assert.match(input[2].text, /sample/)
      await js(
        `(async()=>{while(!document.querySelector('.msg.assistant')) await new Promise(r=>setTimeout(r,20))})()`
      )
      console.log('Attachment UI passed')
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  })
})
