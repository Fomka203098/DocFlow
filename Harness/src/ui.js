const $ = (q) => document.querySelector(q)
const call = window.harness.call
const dialog = $('dialog'),
  menu = $('#menu'),
  panel = $('#panel'),
  promptBox = $('#prompt')
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
const iconCache = new Map()
const icon = (name) => {
  let svg = iconCache.get(name)
  if (svg) return svg
  const key = String(name)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('')
  const data = lucide.icons?.[key]
  if (!data) {
    console.warn('Неизвестная иконка:', name)
    svg = ''
  } else {
    const node = lucide.createElement(data)
    node.setAttribute('class', 'lucide lucide-' + name)
    svg = node.outerHTML
  }
  iconCache.set(name, svg)
  return svg
}
lucide.createIcons()
const icons = () => {}
const label = (s, h = '') => '<span>' + esc(s) + (h ? '<small>' + esc(h) + '</small>' : '') + '</span>'
const button = (act, i, s, id = '', hint = '') =>
  '<button data-act="' +
  act +
  '" data-id="' +
  esc(id) +
  '">' +
  (i ? icon(i) : '') +
  label(s, hint) +
  '</button>'
const badge = (name) => '<span class="badge">' + esc(name[0]?.toUpperCase() || 'H') + '</span>'
const glyphs = [
  '10001 10001 10001 11111 10001 10001 10001',
  '00000 00000 11111 00001 11111 10001 11111',
  '00000 00000 11111 10001 10000 10000 10000',
  '00000 00000 11111 10001 10001 10001 10001',
  '00000 00000 11111 10001 11111 10000 11111',
  '00000 00000 11111 10000 11111 00001 11111',
]
let pixels = ''
for (const [x, g] of [...glyphs, glyphs[5]].entries())
  g.split(' ').forEach((row, y) =>
    [...row].forEach((p, i) => {
      if (p === '1') pixels += '<rect x="' + (x * 6 + i) + '" y="' + y + '" width="1.02" height="1.02"/>'
    })
  )
$('#mark').innerHTML = '<svg viewBox="0 0 41 7" shape-rendering="crispEdges">' + pixels + '</svg>'
const names = {
  ocapi: 'OpenCode API',
  openai: 'OpenAI API',
  openrouter: 'OpenRouter',
  opencode: 'OpenCode Desktop',
  codex: 'ChatGPT',
}
function providerLabel(provider, model) {
  if (provider === 'ocapi')
    return model.startsWith('go/') ? 'OpenCode Go · API' : 'OpenCode Console · оплата с баланса'
  if (provider === 'opencode' && model.startsWith('opencode-go/')) return 'OpenCode Go · Desktop'
  return names[provider]
}
function displayModel(provider, model) {
  if (provider === 'ocapi' || (provider === 'opencode' && model.startsWith('opencode-go/')))
    return model.slice(model.indexOf('/') + 1)
  return model
}
let sending = false
let state,
  current = null,
  project = null,
  expanded = new Set(),
  drafts = new Map(),
  actionTarget,
  currentRows = [],
  currentStats = null,
  detailsRevision = 0,
  panelOpen = sessionStorage.getItem('harness.panel') === '1',
  timeout
const liveRuns = new Map()
let clockTimer
const numberFormat = new Intl.NumberFormat('ru')
const rateFormat = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 })
const dateFormat = new Intl.DateTimeFormat('ru', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const fmtNumber = (n) => (n == null ? '—' : numberFormat.format(n))
const fmtRate = (n) => (n == null ? '—' : rateFormat.format(n) + ' ток/с')
const fmtDate = (ms) => (ms ? dateFormat.format(ms) : '—')
const fmtDuration = (ms) => {
  if (!ms) return '—'
  if (ms < 1000) return Math.round(ms) + ' мс'
  if (ms < 60000) return rateFormat.format(ms / 1000) + ' с'
  const seconds = Math.round(ms / 1000)
  return Math.floor(seconds / 60) + ' мин ' + (seconds % 60) + ' с'
}
const fmtCompact = (n) => {
  if (n == null) return '0'
  if (n < 1000) return String(n)
  if (n < 1000000) return rateFormat.format(n / 1000) + ' тыс.'
  return rateFormat.format(n / 1000000) + ' млн'
}
function fmtClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
function paintClock(el) {
  el.textContent = fmtClock(Date.now() - Number(el.dataset.since))
}
function syncClocks() {
  const clocks = [...document.querySelectorAll('[data-since]')]
  clocks.forEach(paintClock)
  if (clocks.length && !clockTimer)
    clockTimer = setInterval(() => {
      const currentClocks = [...document.querySelectorAll('[data-since]')]
      if (!currentClocks.length) {
        clearInterval(clockTimer)
        clockTimer = null
        return
      }
      currentClocks.forEach(paintClock)
    }, 1000)
}
function nextRunState(previous, event) {
  const a = event.activity
  const target = a?.target || previous.detail || ''
  switch (event.type) {
    case 'started':
    case 'step_start':
    case 'reasoning_delta':
      return { label: 'Думает…', detail: '' }
    case 'content_delta':
      return { label: 'Печатает…', detail: '' }
    case 'tool_call_start':
      return { label: 'Формирует вызов инструмента…', detail: event.name || '' }
    case 'tool_call_delta':
      return previous.label?.startsWith('Формирует')
        ? previous
        : { label: 'Формирует вызов инструмента…', detail: event.name || previous.detail || '' }
    case 'tool_running':
      return { label: a?.label ? 'Выполняет: ' + a.label : 'Выполняет инструмент…', detail: target }
    case 'tool_result':
      return { label: 'Проверяет результат…', detail: target }
    case 'tool_error':
      return { label: 'Исправляет ошибку…', detail: target }
    case 'approval':
      return { label: 'Ждёт подтверждения…', detail: '' }
    case 'approval_end':
      return { label: 'Продолжает…', detail: '' }
    case 'notice':
      return { label: event.text || previous.label || 'Работает…', detail: '' }
    case 'done':
      return { label: '', detail: '' }
    case 'stopped':
      return { label: 'Остановлено', detail: '' }
    case 'error':
      return { label: 'Ошибка', detail: '' }
  }
  return null
}
function beginLive(id, message, at) {
  let live = liveRuns.get(id)
  if (!live) {
    const started = state?.runningSince?.[id] || at || Date.now()
    live = { message, seq: 0, started, updated: started, label: 'Думает…', detail: '' }
    liveRuns.set(id, live)
  }
  if (message) live.message = message
  return live
}
function syncLive() {
  if (!state) return false
  const running = new Set(state.running || [])
  let changed = false
  for (const id of [...liveRuns.keys()])
    if (!running.has(id)) {
      liveRuns.delete(id)
      changed = true
    }
  for (const id of running) {
    const since = state.runningSince?.[id]
    if (!liveRuns.has(id)) {
      const live = beginLive(id)
      if (since) live.started = since
      changed = true
    } else if (since && liveRuns.get(id).started !== since) {
      liveRuns.get(id).started = since
      changed = true
    }
  }
  return changed
}
function trackLive(id, message, events) {
  const live = beginLive(id, message)
  let changed = false
  for (const event of events || []) {
    if (event.seq != null) {
      if (event.seq <= live.seq) continue
      live.seq = event.seq
    }
    if (event.at) {
      if (!live.started) live.started = event.at
      live.updated = event.at
    }
    const next = nextRunState(live, event)
    if (!next) continue
    if (next.label !== live.label || next.detail !== live.detail) {
      live.label = next.label
      live.detail = next.detail
      changed = true
    }
  }
  return changed
}
function liveSummary(live) {
  return [live?.label || 'Работает…', live?.detail].filter(Boolean).join(' · ')
}
const chat = () => state.chats.find((c) => c.id === current)
const group = () => state.projects.find((p) => p.id === project)
const draftKey = () => current || project || 'home'
const route = () => chat()?.route || state?.lastModel || 'codex:'
const isLocal = () => route().startsWith('codex:')
function modelName(value) {
  const pos = value.indexOf(':'),
    source = value.slice(0, pos),
    name = value.slice(pos + 1)
  if (source === 'codex') return state.account.models.find((m) => m.id === name)?.name || name || 'ChatGPT'
  return providerLabel(source, name) + ' · ' + displayModel(source, name)
}
function paintSpeed() {
  const box = $('#speed')
  if (!box) return
  const active = state?.running?.includes(current)
  const speed = currentStats?.lastSpeed
  const fresh = currentStats?.latestRun?.speed
  let text, symbol = 'gauge'
  if (active && fresh == null) {
    text = 'Генерация…'
    symbol = 'loader-circle'
  } else if (speed != null) text = fmtRate(speed)
  else text = 'Скорость: —'
  box.classList.toggle('busy', active && fresh == null)
  box.innerHTML = icon(symbol) + '<span>' + esc(text) + '</span>'
  box.title =
    'Скорость генерации: ' +
    (speed != null ? fmtRate(speed) : 'нет данных') +
    '. Средняя по чату: ' +
    (currentStats?.averageSpeed != null ? fmtRate(currentStats.averageSpeed) : '—')
  icons()
}
function paintContextButton() {
  const el = $('#context')
  if (!el) return
  const context = currentStats?.context
  const percent = currentStats?.usagePercent
  const shown = percent == null ? 0 : Math.max(0, Math.min(100, percent))
  const circumference = 40.84
  el.innerHTML =
    '<span class="ring"><svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="6.5"></circle><circle class="on" cx="9" cy="9" r="6.5" stroke-dasharray="' +
    ((circumference * shown) / 100).toFixed(1) +
    ' ' +
    circumference +
    '"></circle></svg></span><span class="ctxCount">' +
    esc(fmtCompact(context)) +
    '</span>'
  el.classList.toggle('active', panelOpen)
  el.title =
    context == null
      ? 'Контекст сессии'
      : 'Контекст сессии: ' +
        numberFormat.format(context) +
        ' токенов' +
        (percent != null ? ' · ' + percent + '% лимита' : '')
}
function ctxStat(name, value, hint = '', wide = false) {
  return (
    '<div class="stat' +
    (wide ? ' wide' : '') +
    '"' +
    (hint ? ' title="' + esc(hint) + '"' : '') +
    '><span>' +
    esc(name) +
    '</span><strong>' +
    esc(value) +
    '</strong></div>'
  )
}
function paintPanel() {
  if (!panel || panel.hidden) return
  const c = chat(),
    s = currentStats
  const routeValue = c?.route || 'codex:'
  const pos = routeValue.indexOf(':')
  const source = routeValue.slice(0, pos)
  const modelId = routeValue.slice(pos + 1)
  const provider = providerLabel(source, modelId) || '—'
  const model = displayModel(source, modelId) || 'Codex'
  const grid = s
    ? [
        ctxStat('Сессия', c?.title || 'Новый чат'),
        ctxStat('Сообщения', fmtNumber(s.messages)),
        ctxStat('Провайдер', provider),
        ctxStat('Модель', model),
        ctxStat(
          'Лимит контекста',
          s.limit ? fmtNumber(s.limit) : '—',
          'Известный лимит контекста выбранной модели'
        ),
        ctxStat('Всего токенов', fmtNumber(s.total)),
        ctxStat(
          'Использование',
          s.usagePercent != null ? s.usagePercent + '%' : '—',
          s.context != null ? 'Оценка по последнему шагу: ' + fmtNumber(s.context) + ' токенов' : ''
        ),
        ctxStat('Входные токены', fmtNumber(s.input), 'Включает токены кэша'),
        ctxStat('Выходные токены', fmtNumber(s.output), 'Включает токены рассуждения'),
        ctxStat('Токены рассуждения', fmtNumber(s.reasoning)),
        ctxStat(
          'Токены кеша (чтение/запись)',
          fmtNumber(s.cacheRead) + ' / ' + fmtNumber(s.cacheWrite)
        ),
        ctxStat('Сообщения пользователя', fmtNumber(s.userMessages)),
        ctxStat('Сообщения ассистента', fmtNumber(s.assistantMessages)),
        ctxStat('Сессия создана', fmtDate(s.created || c?.created)),
        ctxStat('Последняя активность', fmtDate(s.updated || c?.updated)),
        ctxStat('Скорость ответа', fmtRate(s.lastSpeed), 'Последний ответ с измеримым временем потока'),
        ctxStat('Средняя скорость', fmtRate(s.averageSpeed), 'Средняя скорость по шагам с измеримым временем'),
        ctxStat('Время генерации', fmtDuration(s.generationMs)),
        ctxStat('Вызовы инструментов', fmtNumber(s.toolCalls)),
        ctxStat('Ошибки', fmtNumber(s.errorMessages)),
        ...(s.folder ? [ctxStat('Папка проекта', s.folder, s.folder, true)] : []),
      ].join('')
    : '<div class="quiet">Загрузка сведений о сессии…</div>'
  const rows = currentRows || []
  const items = rows.length
    ? rows
        .map((m) => {
          const id = 'msg_' + String(m.id).padStart(4, '0')
          return (
            '<details class="ctxMessage"><summary><span class="ctxMsgName"><span class="ctxRole ' +
            esc(m.role) +
            '">' +
            esc(m.role) +
            '</span><span class="ctxSep">•</span><span class="ctxId">' +
            esc(id) +
            '</span></span><time>' +
            esc(fmtDate(m.created)) +
            '</time>' +
            icon('chevrons-up-down') +
            '</summary><pre>' +
            esc(m.text) +
            '</pre></details>'
          )
        })
        .join('')
    : '<div class="quiet">Сообщений пока нет</div>'
  $('#panelBody').innerHTML =
    '<div class="ctxGrid">' +
    grid +
    '</div><div class="ctxMessagesHead"><span>Исходные сообщения</span><button data-act="export" title="Сохранить сессию в JSON">' +
    icon('download') +
    'Экспортировать сессию</button></div><div class="ctxMessages">' +
    items +
    '</div>'
  icons()
}
async function refreshDetails() {
  const revision = ++detailsRevision
  const id = current
  if (!id) {
    currentStats = null
    paintSpeed()
    paintContextButton()
    paintPanel()
    return
  }
  let stats
  try {
    stats = await call('stats', { id })
  } catch (e) {
    console.error('Не удалось получить статистику сессии:', e?.message || e)
    return
  }
  if (revision !== detailsRevision || current !== id) return
  currentStats = stats
  paintSpeed()
  paintContextButton()
  paintPanel()
}
function notice(text) {
  clearTimeout(timeout)
  const el = dialog.open ? $('#notice') : $('#toast')
  el.textContent = text
  el.hidden = false
  timeout = setTimeout(() => {
    el.hidden = true
  }, 5500)
}
function popup(heading, body) {
  $('#heading').textContent = heading
  $('#body').innerHTML = body + '<div class="notice" id="notice" hidden></div>'
  if (!dialog.open) dialog.showModal()
  icons()
  $('#body input:not([type=password])')?.focus()
}
function popover(el, html) {
  const box = el.getBoundingClientRect()
  menu.innerHTML = html
  menu.hidden = false
  icons()
  const x = Math.min(innerWidth - menu.offsetWidth - 12, box.left)
  const y =
    box.bottom + menu.offsetHeight + 12 < innerHeight ? box.bottom + 4 : box.top - menu.offsetHeight - 5
  menu.style.left = Math.max(10, x) + 'px'
  menu.style.top = Math.max(10, y) + 'px'
}
function navrow(act, id, content, active = false, more = '', extra = '') {
  return (
    '<div class="navrow ' +
    (active ? 'active' : '') +
    (extra ? ' ' + extra : '') +
    '"><button data-act="' +
    act +
    '" data-id="' +
    id +
    '">' +
    content +
    '</button>' +
    (more
      ? '<button title="Ещё" class="more" data-act="' +
        more +
        '" data-id="' +
        id +
        '">' +
        icon('ellipsis') +
        '</button>'
      : '') +
    '</div>'
  )
}
function chatRow(c) {
  const running = state.running.includes(c.id)
  if (!running) return navrow('select', c.id, label(c.title), current === c.id, 'chatMenu')
  const live = liveRuns.get(c.id) || beginLive(c.id)
  const summary = liveSummary(live)
  return navrow(
    'select',
    c.id,
    '<span class="run-spinner">' +
      icon('loader-circle') +
      '</span><span class="chat-copy"><span class="chat-title">' +
      esc(c.title) +
      '</span><small class="chat-live" title="' +
      esc(summary) +
      '"><span class="chat-live-text">' +
      esc(summary) +
      '</span><span class="chat-live-time" data-since="' +
      (live.started || Date.now()) +
      '"></span></small></span>',
    current === c.id,
    'chatMenu',
    'running'
  )
}
function renderNav() {
  $('#projects').innerHTML =
    state.projects
      .map((p) => {
        const open = expanded.has(p.id)
        return (
          navrow(
            'toggle',
            p.id,
            icon(open ? 'folder-open' : 'folder-closed') + label(p.title),
            !current && project === p.id,
            'projectMenu'
          ) +
          (open
            ? '<div class="sub">' +
              navrow('newProjectChat', p.id, icon('plus') + 'Новый чат') +
              state.chats
                .filter((c) => c.project === p.id)
                .map(chatRow)
                .join('') +
              '</div>'
            : '')
        )
      })
      .join('') || navrow('project', '', icon('folder-plus') + 'Создать проект')
  $('#recent').innerHTML =
    state.chats
      .filter((c) => !c.project || !expanded.has(c.project))
      .slice(0, 40)
      .map(chatRow)
      .join('') || '<div class="quiet">Здесь появятся ваши чаты</div>'
  $('#account').innerHTML =
    '<div class="avatar">' +
    icon('user-round') +
    '</div>' +
    label(
      'Подключения',
      state.account.loggedIn
        ? 'ChatGPT' + (state.account.plan ? ' · ' + state.account.plan.toUpperCase() : '')
        : 'Войти в ChatGPT'
    ) +
    icon('settings-2')
  icons()
  syncClocks()
}
function renderBar() {
  const p = group(),
    c = chat(),
    local = isLocal(),
    agent = state.providers.agents.includes(route()),
    desktop = agent && route().startsWith('opencode:'),
    reader = desktop && state.readers?.includes(current),
    memory = local || (agent && !desktop),
    full = state.full.includes(current)
  $('#crumb').innerHTML =
    (p ? badge(p.title) + label(p.title) + '<span class="slash">/</span>' : '') +
    '<strong>' +
    esc(c?.title || 'Новый чат') +
    '</strong>'
  $('#model').innerHTML = label(modelName(route())) + icon('chevron-down')
  $('#model').title = modelName(route())
  $('#rights').hidden = !local && !agent
  $('#rights').className = full ? 'full' : ''
  $('#rights').innerHTML =
    icon(full ? 'shield-alert' : 'shield-check') +
    label(
      full ? 'Полный доступ' : reader ? 'Чтение проекта' : desktop ? 'Только текст' : 'С подтверждением'
    ) +
    icon('chevron-down')
  $('#helper').innerHTML = icon('bot') + label(c?.helper ? modelName(c.helper) : 'Агенты')
  $('#helper').title = c?.helper ? modelName(c.helper) : 'Выбрать дополнительного агента'
  $('#location').innerHTML =
    badge(p?.title || 'Fomka Harness') + label(p?.title || 'Без проекта') + icon('chevron-down')
  $('#location').title = p?.folder || state.workspace
  $('#memory').innerHTML = memory
    ? icon('brain') + label(c?.memory === 0 ? 'Память отключена' : p ? 'Память проекта' : 'Память чатов')
    : desktop && (full || reader)
      ? icon('terminal') + 'Агент OpenCode'
      : icon('message-square-text') + 'Только текст'
  $('#memory').disabled = !memory
  paintSend()
  paintSpeed()
  paintContextButton()
  icons()
}

const fileDrafts = new Map()
const filesHere = () => fileDrafts.get(draftKey()) || []
const hasInput = () => promptBox.value.trim() || filesHere().length
const tray = $('#attachments')
function showFiles() {
  for (const img of tray.querySelectorAll('img')) URL.revokeObjectURL(img.src)
  tray.replaceChildren()
  for (const file of filesHere()) {
    const chip = document.createElement('button')
    chip.title = 'Убрать ' + file.name
    if (/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
      const img = document.createElement('img')
      img.src = URL.createObjectURL(file)
      img.alt = ''
      chip.append(img)
    }
    const name = document.createElement('span')
    name.textContent = file.name
    chip.append(name, ' ×')
    chip.onclick = () => {
      fileDrafts.set(
        draftKey(),
        filesHere().filter((f) => f !== file)
      )
      showFiles()
      promptBox.focus()
    }
    tray.append(chip)
  }
  paintSend()
}
function attach(list) {
  const files = [...filesHere(), ...list]
  if (files.length > 10 || files.reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024)
    return notice('Можно добавить до 10 файлов общим размером до 20 МБ.')
  fileDrafts.set(draftKey(), files)
  showFiles()
  promptBox.focus()
}
$('#picker').onchange = (e) => {
  attach(e.target.files)
  e.target.value = ''
}
document.addEventListener('paste', (e) => {
  if (dialog.open || !e.clipboardData?.files.length) return
  e.preventDefault()
  attach(e.clipboardData.files)
})
document.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = dialog.open ? 'none' : 'copy'
  if (!dialog.open) $('#composer').classList.add('dragging')
})
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('#composer').classList.remove('dragging')
})
document.addEventListener('drop', (e) => {
  $('#composer').classList.remove('dragging')
  if (!e.dataTransfer.types.includes('Files')) return
  e.preventDefault()
  if (dialog.open) return
  if ([...e.dataTransfer.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory))
    return notice('Выберите файлы внутри папки.')
  attach(e.dataTransfer.files)
})
function paintSend() {
  const active = state.running.includes(current),
    stop = active && !hasInput()
  promptBox.placeholder = active ? 'Уточните задачу…' : 'Сообщение агенту…'
  const send = $('#send')
  send.disabled = !stop && !hasInput()
  const name = stop ? 'square' : 'arrow-up'
  send.title = stop ? 'Остановить' : 'Отправить'
  if (send.dataset.icon !== name) {
    send.dataset.icon = name
    send.innerHTML = icon(name)
    icons()
  }
}
function adjust() {
  promptBox.style.height = 'auto'
  promptBox.style.height = Math.min(160, promptBox.scrollHeight) + 'px'
  paintSend()
}
function scroll() {
  $('#feed').scrollTop = $('#feed').scrollHeight
}
function markdown(text) {
  return DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
    ALLOWED_TAGS: [
      'p',
      'a',
      'strong',
      'em',
      'blockquote',
      'ul',
      'li',
      'ol',
      'h1',
      'h2',
      'h3',
      'h4',
      'pre',
      'code',
      'del',
      'br',
      'hr',
      'table',
      'thead',
      'tbody',
      'th',
      'td',
      'tr',
    ],
    ALLOWED_ATTR: ['href'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    ALLOW_DATA_ATTR: false,
  })
}
$('#messages').addEventListener('click', (e) => {
  const link = e.target.closest('.msg.assistant a[href]')
  if (!link) return
  e.preventDefault()
  call('openWebLink', { url: link.getAttribute('href') }).catch((error) => notice(error.message))
})
const liveEvents = new Map()
const panels = new Map()
let messagesRevision = 0,
  frame
const atBottom = () => {
  const feed = $('#feed')
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80
}
function element(parent, tag, className = '') {
  const node = document.createElement(tag)
  node.className = className
  parent.append(node)
  return node
}
function renderRun(row, run, running, hasAnswer) {
  const root = element(row, 'section', running ? 'run working' : 'run')
  const status = element(root, 'div', 'status')
  let runStarted = run.events?.find((e) => e.at)?.at || Date.now()
  let liveState = { label: 'Думает…', detail: '' }
  function paintRunStatus(text, detail = '', active = true) {
    if (!active) {
      root.classList.remove('working')
      status.className = 'status'
      delete status.dataset.label
      delete status.dataset.detail
      delete status.dataset.active
      status.title = ''
      status.textContent = text
      return
    }
    const label = text || 'Думает…'
    const extra = detail || ''
    if (
      status.dataset.active === '1' &&
      status.dataset.label === label &&
      status.dataset.detail === extra
    )
      return
    root.classList.add('working')
    status.className = 'status working'
    status.dataset.active = '1'
    status.dataset.label = label
    status.dataset.detail = extra
    status.replaceChildren()
    const spinner = element(status, 'span', 'status-spinner')
    spinner.innerHTML = icon('loader-circle')
    const copy = element(status, 'span', 'status-copy')
    element(copy, 'span', 'status-text').textContent = label
    if (extra) {
      const target = element(copy, 'span', 'status-detail')
      target.textContent = extra
      target.title = extra
    }
    const time = element(status, 'span', 'status-time')
    time.dataset.since = String(runStarted)
    status.title = [label, extra].filter(Boolean).join(' · ')
    icons()
    syncClocks()
  }
  const cards = new Map()
  const tokenRate = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 })
  let stats, measuredTokens = 0, generationMs = 0
  function paintUsage(event) {
    if (event.duration) {
      measuredTokens += event.output ?? 0
      generationMs += event.duration
    }
    if (!stats) {
      stats = element(root, 'div', 'run-usage')
      stats.title = 'Скорость рассчитана по шагам с измеримым временем потока.'
    }
    stats.hidden = !generationMs
    if (generationMs)
      stats.textContent = tokenRate.format((1000 * measuredTokens) / generationMs) + ' ток/с'
  }
  let seq = 0,
    step,
    thought,
    answer,
    terminal
  function finishThought() {
    if (!thought || thought.firstChild.textContent === 'Размышления') return
    thought.open = false
    thought.firstChild.textContent = 'Размышления'
  }
  function paintCard(card) {
    const { summary, activity, state, duration } = card
    const label = activity?.label || card.name
    const target = activity?.target || ''
    summary.dataset.label = label
    summary.dataset.state = state
    summary.replaceChildren()
    element(summary, 'span', 'action-label').textContent = label
    const subject = element(summary, 'code', 'action-target')
    subject.textContent = target.replace(/\s+/g, ' ')
    subject.title = target
    const time = duration >= 1000 ? (duration / 1000).toFixed(1) + ' с' : duration + ' мс'
    const badge = element(summary, 'span', 'action-state')
    badge.textContent = (state === 'успех' ? '✓' : state) + (duration > 0 ? '  ' + time : '')
    badge.title = state
    badge.setAttribute('aria-label', state)
    if (activity) card.args.textContent = activity.detail || target
  }
  function describeStep() {
    if (!step) return
    const names = [...step.querySelectorAll('.tool-card summary')].map((el) => el.dataset.label)
    const label = step.firstChild
    const counts = new Map()
    for (const name of names) counts.set(name, (counts.get(name) || 0) + 1)
    const actions = [...counts].map(([name, n]) => (n > 1 ? name + ' ×' + n : name)).join(', ')
    label.textContent = [label.dataset.title, actions || (thought ? 'Размышления' : answer ? 'Ответ' : '')]
      .filter(Boolean)
      .join(' · ')
  }
  function newStep(number) {
    describeStep()
    finishThought()
    step = element(root, 'details', 'run-step')
    step.open = running
    root.append(status)
    if (stats) root.append(stats)
    const title = element(step, 'summary', 'step-label')
    title.dataset.title = number ? 'Шаг ' + number : 'Ход работы'
    describeStep()
    thought = answer = null
  }
  function apply(events) {
    let pending = null
    const flushText = () => {
      if (!pending) return
      if (pending.kind === 'reasoning') thought?.lastChild?.append(pending.text)
      else answer?.append(pending.text)
      pending = null
    }
    const paintLive = () => {
      if (running && !terminal) paintRunStatus(liveState.label, liveState.detail, true)
    }
    for (const e of events) {
      if (e.seq <= seq) continue
      seq = e.seq
      if (e.at) runStarted = Math.min(runStarted, e.at)
      if (e.type === 'reasoning_delta') {
        if (!step) newStep()
        if (!thought) {
          thought = element(step, 'details', 'reasoning')
          thought.open = running
          element(thought, 'summary').textContent = 'Думает…'
          element(thought, 'pre')
        }
        if (pending?.kind === 'reasoning') pending.text += e.text
        else {
          flushText()
          pending = { kind: 'reasoning', text: e.text }
        }
        liveState = nextRunState(liveState, e)
        paintLive()
        continue
      }
      if (e.type === 'content_delta') {
        if (!step) newStep()
        if (!answer) {
          flushText()
          finishThought()
          answer = element(step, 'div', 'stream-text')
        }
        if (pending?.kind === 'content') pending.text += e.text
        else {
          flushText()
          pending = { kind: 'content', text: e.text }
        }
        liveState = nextRunState(liveState, e)
        paintLive()
        continue
      }
      flushText()
      if (e.type === 'started' || e.type === 'step_start') {
        if (e.type === 'step_start') newStep(e.step)
        liveState = nextRunState(liveState, e)
        paintLive()
      } else if (e.type === 'token_usage') {
        paintUsage(e)
      } else if (e.type === 'tool_call_start') {
        if (!step) newStep()
        finishThought()
        const card = element(step, 'details', 'tool-card')
        const summary = element(card, 'summary')
        const args = element(card, 'pre')
        const result = element(card, 'pre')
        const key = String(e.index)
        cards.set(key, {
          name: e.name || 'Инструмент',
          summary,
          args,
          result,
          started: e.at,
          state: 'формирует вызов',
        })
        paintCard(cards.get(key))
        liveState = nextRunState(liveState, e)
        paintLive()
      } else if (e.type.startsWith('tool_')) {
        const card = cards.get(String(e.index))
        if (!card) continue
        if (e.activity) card.activity = e.activity
        if (e.type === 'tool_call_delta') {
          card.name = e.name || card.name
          card.args.textContent = 'Получено символов аргументов: ' + e.received + ' (значения скрыты)'
        } else if (e.type === 'tool_running') {
          card.started = e.at
          card.state = 'выполняется'
        } else {
          card.state = e.type === 'tool_result' ? 'успех' : 'ошибка'
          card.result.textContent = e.text || ''
          card.duration = e.duration ?? e.at - card.started
        }
        if (e.type !== 'tool_call_delta') {
          liveState = nextRunState(liveState, { ...e, activity: e.activity || card.activity })
          paintLive()
        }
        paintCard(card)
        if (e.type !== 'tool_call_delta') describeStep()
      } else if (e.type === 'approval' || e.type === 'approval_end') {
        liveState = nextRunState(liveState, e)
        paintLive()
      } else if (e.type === 'notice') {
        element(root, 'div', 'run-notice').textContent = e.text
      } else if (['done', 'stopped', 'error'].includes(e.type)) {
        terminal = e.type
        paintRunStatus(
          { done: '', stopped: 'Остановлено', error: 'Ошибка' }[e.type],
          '',
          false
        )
        finishThought()
        for (const card of cards.values()) {
          if (card.duration == null) {
            card.state = 'прервано'
            card.duration = e.at - card.started
            paintCard(card)
          }
        }
        describeStep()
        if (hasAnswer) {
          answer?.remove()
          if (step?.childElementCount === 1) step.remove()
        }
        if (e.type !== 'done' && running && e.text) element(root, 'div', 'run-notice').textContent = e.text
      }
    }
    flushText()
  }
  apply(run.events)
  if (running && !terminal) paintRunStatus(liveState.label, liveState.detail, true)
  if (!running && !terminal) {
    paintRunStatus('Прервано при закрытии приложения', '', false)
    finishThought()
    for (const card of cards.values()) {
      if (card.duration == null) {
        card.state = 'прервано'
        paintCard(card)
      }
    }
  }
  return apply
}
async function renderMessages(resetScroll = false) {
  const revision = ++messagesRevision
  const id = current
  const rows = id ? await call('messages', { id }) : []
  if (current !== id || revision !== messagesRevision) return
  currentRows = rows
  refreshDetails().catch(() => {})
  const follow = resetScroll || atBottom()
  const top = $('#feed').scrollTop
  const list = $('#messages')
  panels.clear()
  list.replaceChildren()
  $('main').classList.toggle('empty', !rows.length)
  const latestRun = rows.findLastIndex((m) => m.run)
  let liveChanged = false
  rows.forEach((m, index) => {
    const row = element(list, 'div', 'msg ' + m.role)
    if (m.role === 'assistant') row.innerHTML = markdown(m.text) + '<small>' + esc(m.model) + '</small>'
    else row.textContent = m.text
    if (m.run) {
      const active = state.running.includes(id) && index === latestRun
      if (active && trackLive(id, m.run.message, m.run.events)) liveChanged = true
      const after = rows.slice(index + 1).find((row) => row.run || row.role !== 'user')
      const hasAnswer = after?.role === 'assistant'
      const apply = renderRun(list, m.run, active, hasAnswer)
      panels.set(m.run.message, apply)
      apply(liveEvents.get(m.run.message) || [])
      liveEvents.delete(m.run.message)
    }
  })
  if (liveChanged && current === id) renderNav()
  if (follow) scroll()
  else $('#feed').scrollTop = top
}
async function sync() {
  state = await call('state')
  if (current && !chat()) current = null
  if (project && !group()) project = null
  renderNav()
  renderBar()
  refreshDetails().catch(() => {})
}
async function select(id, projectId = null) {
  drafts.set(draftKey(), promptBox.value)
  current = id
  project = chat()?.project || projectId
  if (project) expanded.add(project)
  currentStats = null
  currentRows = []
  detailsRevision++
  promptBox.value = drafts.get(draftKey()) || ''
  showFiles()
  renderNav()
  renderBar()
  if (panelOpen) paintPanel()
  adjust()
  if (id) sessionStorage.setItem('harness.chat', id)
  else sessionStorage.removeItem('harness.chat')
  $('#messages').replaceChildren()
  $('main').classList.toggle('empty', !id)
  const loading = renderMessages(true)
  promptBox.focus()
  await loading
}
async function ensureChat() {
  if (!current) {
    const draft = promptBox.value
    const key = draftKey()
    drafts.delete(key)
    current = await call('chat', { project })
    if (fileDrafts.has(key)) {
      fileDrafts.set(current, fileDrafts.get(key))
      fileDrafts.delete(key)
    }
    sessionStorage.setItem('harness.chat', current)
    await sync()
    promptBox.value = draft
  }
  return current
}
function settings() {
  const a = state.account,
    p = state.providers,
    g = state.github || {}
  const go = p.accounts.includes('opencode-go')
  const accounts = p.accounts.map((x) =>
    x === 'opencode-go' ? 'OpenCode Go' : x === 'openai' ? 'OpenAI' : x
  )
  const row = (i, name, hint, act, text) =>
    '<div class="line">' +
    icon(i) +
    ' ' +
    label(name, hint) +
    '<div class="push">' +
    button(act, '', text) +
    '</div></div>'
  const githubSection = g.connected
    ? row(
        'github',
        'GitHub',
        '@' +
          g.login +
          (g.name ? ' · ' + g.name : '') +
          (g.scopes?.length ? ' · ' + g.scopes.join(', ') : ''),
        'githubRefresh',
        'Проверить'
      ) +
      '<div class="line">' +
      button('githubOpen', 'external-link', 'Токены GitHub') +
      '<div class="push">' +
      button('githubDisconnect', 'trash-2', 'Отключить') +
      '</div></div>' +
      (g.warning ? '<p>' + esc(g.warning) + '</p>' : '') +
      (g.secure
        ? '<p>Токен GitHub хранится в зашифрованном виде и не показывается в чатах.</p>'
        : '<p>Системное хранилище недоступно: подключение GitHub действует до выхода из Fomka Harness.</p>')
    : '<div class="line">' +
      icon('github') +
      ' ' +
      label('GitHub', g.warning || 'Не подключён') +
      '<div class="push">' +
      button('githubOpen', 'external-link', 'Открыть GitHub') +
      '</div></div>' +
      '<div class="line"><input id="github" type="password" autocomplete="off" placeholder="Личный токен · ghp_… или github_pat_…" aria-label="Токен GitHub"><button class="primary" data-act="githubConnect" data-id="github">Подключить</button></div>' +
      '<div class="notice" id="status-github" hidden></div>' +
      '<p>Создайте личный токен с доступом к нужным репозиториям. Токен хранится только в Fomka Harness и не передаётся в чаты.</p>'
  popup(
    'Подключения',
    row(
      'circle-user-round',
      'ChatGPT',
      a.loggedIn ? 'Вход через Codex · ' + (a.plan || 'Подключено') : a.error || 'Подписка ChatGPT',
      a.loggedIn ? 'refresh' : 'login',
      a.loggedIn ? 'Обновить' : 'Войти'
    ) +
      '<hr>' +
      githubSection +
      '<hr>' +
      row(
        'blocks',
        'OpenCode Desktop',
        p.warnings.opencode ||
          (accounts.length ? 'Подключено · ' + accounts.join(', ') : 'Нет сохранённых подключений'),
        'refresh',
        'Обновить'
      ) +
      '<div class="line">' +
      (p.models.opencode.length
        ? button('ocModels', 'boxes', go ? 'Выбрать модель Go' : 'Выбрать модель')
        : '') +
      (p.installed
        ? button('openCode', 'plus', accounts.length ? 'Добавить вход' : 'Войти через терминал')
        : '') +
      '</div>' +
      '<p>' +
      (go
        ? 'Вход Go уже доступен. Вводить тот же ключ ниже не нужно.'
        : 'Для прямого подключения вставьте ключ OpenCode Console ниже.') +
      '</p><hr>' +
      ['ocapi', 'openai', 'openrouter']
        .map(
          (id) =>
            '<div class="line">' +
            label(
              names[id],
              p.connected.includes(id) && !p.warnings[id] ? 'Подключено · моделей ' + p.models[id].length : ''
            ) +
            (id === 'ocapi' && p.models[id].length ? button('apiModels', 'boxes', 'Модели') : '') +
            (p.connected.includes(id) ? button('forget', 'trash-2', 'Отключить', id) : '') +
            '</div>' +
            '<div class="line"><input id="' +
            id +
            '" type="password" autocomplete="off" placeholder="' +
            (p.connected.includes(id)
              ? 'Новый ключ'
              : id === 'ocapi'
                ? 'Ключ Go или Console · oc_sk_…'
                : 'API-ключ') +
            '" aria-label="' +
            names[id] +
            '"><button class="primary" data-act="key" data-id="' +
            id +
            '">Сохранить</button></div><div class="notice" id="status-' +
            id +
            '" hidden></div>' +
            (p.warnings[id] ? '<p>' + esc(p.warnings[id]) + '</p>' : '')
        )
        .join('') +
      '<p>' +
      (p.secure
        ? 'Ключи API и токен GitHub шифруются системным хранилищем.'
        : 'Системное хранилище недоступно. Ключи и токен GitHub действуют до выхода из Fomka Harness.') +
      ' Расходы зависят от выбранного сервиса.</p>'
  )
}
function picker(helper, filter = '') {
  let items = []
  if (helper) items.push({ id: '', name: 'Без дополнительного агента', note: 'Отвечает основная модель' })
  if (!helper || !isLocal())
    items.push(
      { id: 'codex:', name: 'ChatGPT', note: 'Модель по умолчанию в Codex' },
      ...state.account.models.map((m) => ({ id: 'codex:' + m.id, name: m.name, note: 'ChatGPT' }))
    )
  for (const [provider, models] of Object.entries(state.providers.models)) {
    for (const model of models)
      items.push({
        id: provider + ':' + model,
        name: displayModel(provider, model),
        note:
          providerLabel(provider, model) +
          (!helper && state.providers.agents.includes(provider + ':' + model) ? ' · Агент' : ''),
      })
  }
  if (!helper) {
    const rank = ({ id }) => (id.startsWith('opencode:') ? 0 : id.startsWith('ocapi:') ? 1 : 2)
    items.sort((a, b) => rank(a) - rank(b))
  } else items = items.filter((m) => m.id !== route())
  popup(
    helper ? 'Агенты' : 'Выбор модели',
    '<input id="filter" placeholder="Поиск по сервису или модели">' +
      '<p>' +
      (helper
        ? isLocal()
          ? 'ChatGPT сможет отправить одно задание после вашего подтверждения.'
          : 'После основного ответа можно отправить вопрос и ответ выбранному агенту для проверки. Перед отправкой Fomka Harness запросит разрешение.'
        : 'Выберите основную модель чата. OpenCode Desktop работает с файлами и командами в режиме «Полный доступ». Поддержка инструментов зависит от модели.') +
      '</p>' +
      '<div class="choices"></div><hr>' +
      button('settings', 'plus', 'Подключить сервис')
  )
  const update = () => {
    const q = $('#filter').value.toLowerCase(),
      selected = helper ? chat()?.helper || '' : route()
    $('.choices').innerHTML =
      items
        .filter((m) =>
          (m.name + ' ' + m.note + ' ' + m.id + ' ' + (m.id.startsWith('ocapi:') ? 'OpenCode API' : ''))
            .toLowerCase()
            .includes(q)
        )
        .map((m) =>
          button(helper ? 'setHelper' : 'setModel', m.id === selected ? 'check' : 'box', m.name, m.id, m.note)
        )
        .join('') || '<p>Подходящих моделей нет</p>'
    icons()
  }
  $('#filter').oninput = update
  $('#filter').value = filter
  $('#filter').select()
  update()
}
function projectChoices(act) {
  return (
    button(act, 'inbox', 'Без проекта') +
    state.projects.map((p) => button(act, 'folder', p.title, p.id)).join('') +
    '<hr>' +
    button('project', 'plus', 'Создать проект')
  )
}
function search() {
  popup('Найти чат', '<input id="filter" placeholder="Название чата или проекта"><div class="choices"></div>')
  const update = () => {
    const q = $('#filter').value.toLowerCase()
    $('.choices').innerHTML =
      state.chats
        .map((c) => ({ ...c, group: state.projects.find((p) => p.id === c.project)?.title || 'Без проекта' }))
        .filter((c) => (c.title + ' ' + c.group).toLowerCase().includes(q))
        .slice(0, 150)
        .map((c) => button('select', 'message-square', c.title, c.id, c.group))
        .join('') || '<p>Нет подходящих чатов</p>'
    icons()
  }
  $('#filter').oninput = update
  update()
}
async function act(type, id, el) {
  switch (type) {
    case 'collapse':
      document.body.classList.toggle('collapsed')
      return
    case 'context':
      panelOpen = !panelOpen
      panel.hidden = !panelOpen
      sessionStorage.setItem('harness.panel', panelOpen ? '1' : '0')
      paintContextButton()
      if (panelOpen) {
        paintPanel()
        refreshDetails().catch(() => {})
      }
      return
    case 'export': {
      const saved = await call('export', { id: current })
      if (saved) notice('Сессия экспортирована в JSON.')
      return
    }
    case 'close':
      dialog.close()
      return
    case 'settings':
      settings()
      return
    case 'ocModels':
      picker(
        false,
        state.providers.accounts.includes('opencode-go') ? 'OpenCode Go · Desktop' : 'OpenCode Desktop'
      )
      return
    case 'apiModels':
      picker(false, 'OpenCode API')
      return
    case 'search':
      search()
      return
    case 'login':
      await call('login')
      notice('Завершите вход в браузере.')
      return
    case 'openCode':
      await call('openCode')
      notice('После входа нажмите «Обновить».')
      return
    case 'key':
    case 'forget':
      el.disabled = true
      const status = $('#status-' + id)
      status.hidden = true
      const previousText = el.textContent
      if (type === 'key') el.textContent = 'Проверяю…'
      try {
        Object.assign(
          state,
          await call('key', { provider: id, key: type === 'key' ? $('#' + id).value : null })
        )
        settings()
        notice(type === 'key' ? 'Ключ проверен и подключён.' : 'Ключ удалён.')
      } catch (e) {
        status.textContent = e.message
        status.hidden = false
        status.scrollIntoView({ block: 'nearest' })
      } finally {
        el.textContent = previousText
        el.disabled = false
      }
      return
    case 'refresh':
      el.disabled = true
      el.textContent = 'Обновляю…'
      Object.assign(state, await call('refresh'))
      settings()
      return
    case 'githubOpen':
      await call('githubOpen')
      return
    case 'githubConnect': {
      el.disabled = true
      const box = $('#status-github')
      const previous = el.textContent
      if (box) box.hidden = true
      el.textContent = 'Проверяю…'
      try {
        state.github = await call('githubConnect', { token: $('#github').value })
        settings()
        notice('GitHub подключён: @' + state.github.login)
      } catch (e) {
        if (box) {
          box.textContent = e.message
          box.hidden = false
          box.scrollIntoView({ block: 'nearest' })
        } else notice(e.message)
      } finally {
        el.textContent = previous
        el.disabled = false
      }
      return
    }
    case 'githubDisconnect':
      el.disabled = true
      try {
        state.github = await call('githubDisconnect')
        settings()
        notice('GitHub отключён.')
      } catch (e) {
        el.disabled = false
        throw e
      }
      return
    case 'githubRefresh':
      el.disabled = true
      el.textContent = 'Проверяю…'
      try {
        state.github = await call('githubRefresh')
        settings()
        notice(
          state.github.warning ||
            (state.github.connected
              ? 'GitHub отвечает: @' + state.github.login
              : 'GitHub не подключён.')
        )
      } catch (e) {
        el.disabled = false
        el.textContent = 'Проверить'
        throw e
      }
      return
    case 'attach':
      return $('#picker').click()
    case 'tools':
      popover(
        el,
        button('attach', 'paperclip', 'Прикрепить файлы') +
          button('project', 'folder-plus', 'Создать проект') +
          button('import', 'import', 'Импорт из ChatGPT') +
          button('settings', 'plug', 'Подключения')
      )
      return
    case 'project':
      popup(
        'Новый проект',
        '<input id="name" maxlength="100" placeholder="Название проекта"><div class="line">' +
          button('pick', 'folder', 'Выбрать папку') +
          '</div><p id="path">По умолчанию Fomka Harness создаст отдельную папку проекта.</p><div class="line end"><button data-act="close">Отмена</button><button class="primary" data-act="create">Создать</button></div>'
      )
      return
    case 'pick': {
      const path = await call('pick')
      if (path) {
        $('#path').textContent = path
        $('#path').dataset.path = path
      }
      return
    }
    case 'create': {
      const pid = await call('project', { title: $('#name').value, folder: $('#path').dataset.path })
      dialog.close()
      await sync()
      return select(null, pid)
    }
    case 'toggle':
      if (expanded.has(id)) {
        expanded.delete(id)
        renderNav()
        icons()
        return
      }
      return select(state.chats.find((c) => c.project === id)?.id || null, id)
    case 'new':
      return select(null)
    case 'newHere':
      return select(null, project)
    case 'newProjectChat':
      return select(null, id || null)
    case 'select':
      dialog.close()
      return select(id)
    case 'projectMenu':
    case 'chatMenu':
      actionTarget = { id, project: type === 'projectMenu' }
      popover(
        el,
        button('rename', 'pencil', 'Переименовать') +
          (actionTarget.project
            ? button('open', 'folder-open', 'Открыть папку', id)
            : button('move', 'folder-input', 'Переместить')) +
          '<hr>' +
          button('delete', 'trash-2', 'Удалить')
      )
      menu.lastElementChild.className = 'danger'
      return
    case 'rename': {
      const rows = actionTarget.project ? state.projects : state.chats
      popup(
        'Переименовать',
        '<input id="name" maxlength="100" value="' +
          esc(rows.find((r) => r.id === actionTarget.id).title) +
          '"><div class="line end"><button class="primary" data-act="saveName">Сохранить</button></div>'
      )
      $('#name').select()
      return
    }
    case 'saveName':
      await call('rename', { ...actionTarget, title: $('#name').value })
      dialog.close()
      return sync()
    case 'delete':
      if (await call('delete', actionTarget)) {
        await sync()
        await select(current, project)
      }
      return
    case 'move':
      popup('Переместить чат', '<div class="choices">' + projectChoices('moved') + '</div>')
      return
    case 'moved':
      await call('move', { id: actionTarget.id, project: id })
      dialog.close()
      await sync()
      return select(actionTarget.id)
    case 'chooseProject':
      popover(el, projectChoices('newProjectChat'))
      return
    case 'open':
    case 'folder':
      return call('openFolder', { id: type === 'open' ? id : project })
    case 'import': {
      const result = await call('import', { project })
      if (result) {
        await sync()
        if (result.first) await select(result.first)
        notice('Добавлено чатов · ' + result.count)
      }
      return
    }
    case 'models':
    case 'helper':
      picker(type === 'helper')
      return
    case 'setHelper':
    case 'setModel': {
      const cid = await ensureChat()
      await call('model', { id: cid, helper: type === 'setHelper', route: id })
      dialog.close()
      await sync()
      if (state.running.includes(cid) && type === 'setModel' && chat()?.route === id)
        notice('Новая модель ответит на следующее сообщение')
      promptBox.focus()
      return
    }
    case 'rights':
      popover(
        el,
        (route().startsWith('opencode:')
          ? button('normal', 'shield-check', 'Только текст') +
            button('reader', 'book-open', 'Чтение проекта', '', 'Читать и искать файлы без выполнения команд')
          : button(
              'normal',
              'shield-check',
              'С подтверждением',
              '',
              'Запрашивать разрешение на команды и изменения'
            )) + button('full', 'shield-alert', 'Полный доступ', '', 'Сохранить для этого чата и модели')
      )
      return
    case 'normal':
    case 'reader':
    case 'full':
      const access = await call('access', {
        id: await ensureChat(),
        readOnly: type === 'reader',
        full: type === 'full',
      })
      Object.assign(state, access)
      renderBar()
      return
    case 'memory':
      popover(
        el,
        button(
          'remember',
          'brain',
          group() ? 'Память проекта' : 'Память чатов',
          '',
          group() ? 'Искать по чатам этого проекта' : 'Искать среди чатов без проекта'
        ) + button('isolate', 'lock-keyhole', 'Изолировать чат', '', 'Исключить из поиска по памяти')
      )
      return
    case 'remember':
    case 'isolate':
      await call('memory', { id: await ensureChat(), enabled: type === 'remember' })
      return sync()
    case 'send': {
      if (state.running.includes(current) && !hasInput()) return call('stop', { id: current })
      const text = promptBox.value.trim()
      if (!hasInput() || sending) return
      const files = filesHere()
      sending = true
      const cid = await ensureChat().catch((e) => {
        sending = false
        throw e
      })
      sending = false
      promptBox.value = ''
      drafts.delete(cid)
      fileDrafts.delete(cid)
      showFiles()
      adjust()
      try {
        const attachments = await Promise.all(
          files.map(async (file) => ({
            name: file.name,
            type: file.type,
            bytes: new Uint8Array(await file.arrayBuffer()),
          }))
        )
        await call('send', { id: cid, text, attachments })
      } catch (e) {
        fileDrafts.set(cid, [...files, ...(fileDrafts.get(cid) || [])])
        if (current === cid) {
          showFiles()
          promptBox.value = [text, promptBox.value].filter(Boolean).join('\n')
          adjust()
        } else drafts.set(cid, text)
        if (!state.account.loggedIn && isLocal()) settings()
        throw e
      }
      return
    }
  }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('button[data-act]')
  menu.hidden = true
  if (el) act(el.dataset.act, el.dataset.id, el).catch((e) => notice(e.message))
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') menu.hidden = true
  if (dialog.open) {
    if (e.key === 'Enter' && e.target.id === 'name') $('#body .primary')?.click()
    if (e.key === 'Enter' && e.target.id === 'filter') $('.choices button')?.click()
    if (e.key === 'Enter' && e.target.type === 'password') e.target.nextElementSibling.click()
    return
  }
  if (e.ctrlKey && ['n', 'k'].includes(e.key.toLowerCase())) {
    e.preventDefault()
    act(e.key.toLowerCase() === 'n' ? 'newHere' : 'search').catch((e) => notice(e.message))
  }
  if (e.target === promptBox && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    if (hasInput()) $('#send').click()
  }
})
promptBox.oninput = adjust
window.addEventListener('resize', () => {
  menu.hidden = true
})
window.harness.watch(async (data) => {
  if (!state) return
  let navDirty = false
  if (data.info) {
    Object.assign(state, data.info)
    syncLive()
    navDirty = true
    renderBar()
    if (
      dialog.open &&
      $('#openai') &&
      ![...dialog.querySelectorAll('input[type=password]')].some(
        (input) => input.value || input === document.activeElement
      )
    )
      settings()
  }
  if (data.done) {
    if (liveRuns.delete(data.id)) navDirty = true
    liveEvents.delete(data.message)
  }
  if (data.started || data.done) {
    if (data.started) {
      beginLive(data.id, data.message)
      navDirty = true
    }
    if (navDirty) renderNav()
    if (current === data.id) await renderMessages(data.started)
  } else if (data.events) {
    if (trackLive(data.id, data.message, data.events)) navDirty = true
    if (navDirty) renderNav()
    if (current !== data.id) return
    if (!liveEvents.has(data.message)) liveEvents.set(data.message, [])
    liveEvents.get(data.message).push(...data.events)
    if (data.events.some((e) => e.type === 'token_usage')) refreshDetails().catch(() => {})
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = null
        const follow = atBottom()
        for (const [message, events] of liveEvents) {
          const apply = panels.get(message)
          if (apply) {
            apply(events)
            liveEvents.delete(message)
          }
        }
        if (follow) scroll()
      })
  } else if (navDirty) renderNav()
})
panel.hidden = !panelOpen
paintSpeed()
paintContextButton()
sync()
  .then(() => select(state.chats.find((c) => c.id === sessionStorage.getItem('harness.chat'))?.id || null))
  .catch((e) => notice(e.message))
