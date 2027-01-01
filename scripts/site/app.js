import { introduce } from './entrance.js'
import { Muser } from 'muser'
import { Surface, Pen } from './paint.js'
import { home, navigation, routes } from './home.js'
import { features, demo, quickstart, footer, commands, modes } from './sections.js'
import { createInstrument, resting } from './machine.js'
import projects from './projects.json'

const motion = matchMedia('(prefers-reduced-motion: reduce)')
const reduce = () => matchMedia(motion.media).matches
const language = new URLSearchParams(location.search).get('lang')
const model = {
  en: language === 'en',
  mobile: false,
  menu: false,
  scrolled: scrollY > 2,
  route: 'home',
  layer: 'being',
  pulse: 'delivered',
  posters: {},
  view: { ...resting },
  back: false,
  split: false,
  device: null,
  speed: 1,
  on: true,
  lab: 'agent',
  mode: 'local',
  answer: '',
  detail: false,
  next: false,
  progress: 23,
  start: 'agent',
  workspace: 'local',
  notice: '',
  copied: '',
}

const panels = {}
const host = (id) => document.getElementById(id)
const width = () => Math.max(300, document.documentElement.clientWidth)
const dpr = () => Math.min(2, devicePixelRatio)
const navWidth = () => (model.mobile ? width() - 20 : width())
const size = (id) => (id === 'nav' ? navWidth() : width())
let app,
  noticeTimer,
  anim,
  typing,
  drag,
  closed = false
function refresh(id) {
  if (!closed) return panels[id].refresh()
}
function layout(...ids) {
  if (closed) return
  for (const id of ids) panels[id].layout(size(id), dpr())
}
function localize() {
  document.documentElement.lang = model.en ? 'en' : 'zh-CN'
  document.title = 'Friday — ' + (model.en ? 'An AI being that feels joy.' : '会高兴的 AI 生命体')
}
function menu(open) {
  model.menu = open
  host('nav').hidden = model.mobile && !open
  refresh('home')
}
function reflow() {
  // Some browsers report 1 × 1 between two real viewports.
  if (document.documentElement.clientWidth < 2 || innerHeight < 2) return
  model.mobile = width() <= 800
  menu(false)
  layout(...Object.keys(panels))
  highlight()
}
function highlight() {
  const target =
    routes.filter((id) => host(id).getBoundingClientRect().top <= innerHeight * 0.32).at(-1) ||
    'home'
  const scrolled = scrollY > 2
  if (target !== model.route || scrolled !== model.scrolled) {
    model.scrolled = scrolled
    model.route = target
    refresh('nav')
  }
}
function navigate(id, push = true) {
  const layer = projects.some((p) => p.id === id)
  if (layer) {
    model.layer = id
    layout('features')
  }
  const path = layer ? 'features' : id
  if (!routes.includes(path)) return
  menu(false)
  if (push && location.hash !== '#' + id) history.pushState(null, '', '#' + id)
  const y = host(path).getBoundingClientRect().top + scrollY
  window.scrollTo({ top: y, behavior: reduce() || !push ? 'instant' : 'smooth' })
  if (path === 'demo') replay()
}
function replay() {
  model.answer = ''
  cancelAnimationFrame(typing)
  const start = performance.now()
  function animate(now) {
    model.progress = reduce() ? 23 : Math.min(23, Math.round((now - start) / 42))
    refresh('demo')
    if (model.progress < 23) typing = requestAnimationFrame(animate)
  }
  animate(start)
}
function clearNotice() {
  clearTimeout(noticeTimer)
  model.notice = model.copied = ''
  document.querySelector('pre[data-copy-fallback]')?.remove()
}
async function copy(key) {
  clearNotice()
  const text = {
    init: 'friday init',
    npm: projects.find((p) => p.id === model.start).npm,
    scoped: projects.find((p) => p.id === model.start).scoped,
    install: projects.find((p) => p.id === model.start).cmd,
    run: commands[modes.indexOf(model.workspace)],
    clock: 'friday-being start',
  }[key]
  model.noticeKey = key
  try {
    await navigator.clipboard.writeText(text)
    model.copied = key
    model.notice = model.en ? 'Command copied' : '已复制命令'
  } catch {
    // A native selection is necessary for Ctrl/Cmd+C when clipboard access is disabled.
    const source = document.createElement('pre')
    source.dataset.copyFallback = ''
    source.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden'
    source.textContent = text
    document.body.append(source)
    const range = document.createRange()
    range.selectNodeContents(source)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    model.notice = model.en ? 'Selected. Copy manually.' : '已选中命令，请手动复制。'
  }
  refresh('quickstart')
  noticeTimer = setTimeout(() => {
    clearNotice()
    refresh('quickstart')
  }, 3400)
}
function move(split, back) {
  cancelAnimationFrame(anim)
  model.split = split
  model.back = back
  const start = performance.now(),
    from = model.view
  const yaw = split ? -0.29 : back ? Math.PI + resting.yaw : resting.yaw
  const closest = yaw + 2 * Math.PI * Math.round((from.yaw - yaw) / (2 * Math.PI))
  const to = { yaw: closest, pitch: split ? 0.2 : resting.pitch, split: Number(split) }
  function frame(now) {
    const t = reduce() || !model.device?.frame ? 1 : Math.max(0, Math.min(1, (now - start) / 615))
    const ease = t * t * (3 - 2 * t)
    const view = { ...to }
    if (t < 1)
      for (const key of Object.keys(to)) view[key] = from[key] + (to[key] - from[key]) * ease
    model.view = view
    model.device?.change(view)
    if (t < 1) anim = requestAnimationFrame(frame)
  }
  frame(start)
  refresh('home')
}

function activate(id) {
  const [type, key] = id.split('-')
  if (type === 'menu') return menu(!model.menu)
  if (type === 'go' || type === 'pin') return navigate(key)
  if (id === 'brand' || id === 'to-top' || id === 'footer-brand') return navigate('home')
  if (id === 'scroll' || id === 'explore') return navigate('features')
  if (id === 'start') return navigate('quickstart')
  if (id === 'language') {
    model.en = !model.en
    localize()
    if (location.protocol !== 'file:') {
      const url = new URL(location.href)
      url.searchParams.set('lang', model.en ? 'en' : 'zh')
      history.replaceState(null, '', url)
    }
    return reflow()
  }
  if (id === 'rotate') return move(false, !model.back)
  if (id === 'explode') return move(!model.split, false)
  if (type === 'pulse') {
    model.pulse = key
    return refresh('features')
  }
  if (type === 'node') {
    model.layer = key
    history.replaceState(null, '', '#' + key)
    layout('features')
    return
  }
  if (type === 'try') {
    model.lab = key
    layout('demo')
    return navigate('demo')
  }
  if (type === 'copy') return copy(key)
  if (type === 'start' || type === 'run') {
    clearNotice()
    if (type === 'start') model.start = key
    else model.workspace = key
    return layout('quickstart')
  }
  if (type === 'lab') {
    model.lab = key
    layout('demo')
    if (key === 'agent') replay()
    return
  }
  if (type === 'demo') {
    model.mode = key
    return replay()
  }
  if (id === 'replay') return replay()
  if (id === 'approve' || id === 'deny') model.answer = id
  if (id === 'recall') model.detail = !model.detail
  if (id === 'new-chat') model.next = !model.next
  refresh('demo')
}

const events = new AbortController()
function listen(target, name, listener, options = {}) {
  target.addEventListener(name, listener, { ...options, signal: events.signal })
}
function bind() {
  const canvas = host('home')
  listen(host('nav'), 'pointermove', (e) => {
    if (model.mobile) return
    model.pointer = { x: e.offsetX, y: e.offsetY }
    refresh('nav')
  })
  listen(host('nav'), 'pointerleave', () => {
    model.pointer = undefined
    refresh('nav')
  })
  const at = (e) => {
    const r = canvas.getBoundingClientRect(),
      a = model.area
    if (!a || !model.device?.frame) return
    const x = (e.clientX - r.left - a.x) / a.size
    const y = (e.clientY - r.top - a.y) / a.size
    if (x < 0.07 || x > 0.93 || y < 0.065 || y > 0.94) return
    const part = model.device.pick(x, y)
    if (part === 'power' || part === 'face' || part === 'dial') return part
    if (part === 'body' && !model.split) return part
  }
  let phase = 0,
    angle = 0,
    joyUntil = 0,
    elapsed = 0,
    dial = 0
  const speeds = [1, 2, 0.5]
  function operate(part) {
    if (part === 'power' || !model.on) model.on = !model.on
    else if (part === 'dial') {
      dial = (dial + 1) % speeds.length
      model.speed = speeds[dial]
    }
    joyUntil = performance.now() + 850
    model.device.change({
      on: model.on,
      press: false,
      joy: model.on,
      blink: false,
      angle: reduce() ? (dial * 2 * Math.PI) / 3 : angle,
    })
  }
  listen(canvas, 'pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return
    const part = at(e)
    if (!part) return
    drag = { x: e.clientX, y: e.clientY, view: model.view, part }
    canvas.setPointerCapture(e.pointerId)
    if (part === 'power') model.device.change({ press: true })
  })
  listen(canvas, 'pointermove', (e) => {
    if (!drag) {
      const part = at(e)
      if (part) {
        canvas.style.cursor = part === 'body' ? 'grab' : 'pointer'
        canvas.title = {
          body: model.en ? 'Drag to rotate' : '拖动旋转',
          face: model.en ? 'Say hello' : '打个招呼',
          power: model.en ? 'Power' : '开关电源',
          dial: model.en ? 'Change tempo' : '切换节奏',
        }[part]
      } else if (canvas.title) {
        canvas.title = ''
        canvas.style.cursor = ''
      }
      return
    }
    if (!canvas.hasPointerCapture(e.pointerId)) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 5) return
    drag.moved = true
    if (model.split) return
    cancelAnimationFrame(anim)
    canvas.style.cursor = 'grabbing'
    model.view = {
      yaw: drag.view.yaw + dx * 0.009,
      pitch: Math.min(0.51, Math.max(-0.35, drag.view.pitch + dy * 0.004)),
      split: 0,
    }
    model.back = Math.cos(model.view.yaw) < 0
    model.device.change({ ...model.view, press: false })
  })
  listen(canvas, 'pointerup', (e) => {
    if (!drag || !canvas.hasPointerCapture(e.pointerId)) return
    if (!drag.moved && drag.part !== 'body') operate(drag.part)
  })
  listen(canvas, 'lostpointercapture', () => {
    if (drag?.part === 'power') model.device.change({ press: false })
    drag = null
    canvas.style.cursor = ''
    canvas.title = ''
  })
  // Advance the display on its own clock. Freeze it as soon as the hero leaves view.
  let clock
  const observer = new IntersectionObserver(([entry]) => {
    clearInterval(clock)
    if (entry.isIntersecting && model.device?.frame) clock = setInterval(tick, 50)
  })
  observer.observe(canvas)
  listen(motion, 'change', () => {
    if (reduce()) {
      angle = (dial * 2 * Math.PI) / 3
      model.device?.change({ phase: 0, angle, blink: false, joy: false })
    }
    refresh('nav')
  })
  let last = performance.now()
  function tick() {
    const now = performance.now()
    const dt = Math.min(0.125, (now - last) / 1000)
    last = now
    if (!model.device?.frame || !model.on || document.hidden || drag || !host('entrance').hidden)
      return
    if (motion.matches) {
      if (joyUntil && now >= joyUntil) {
        joyUntil = 0
        model.device.change({ joy: false, blink: false })
      }
      return
    }
    elapsed += dt
    phase += dt * model.speed * 2.65
    angle += ((dial * 2 * Math.PI) / 3 - angle) * (1 - Math.exp(-dt * 15))
    model.device.change({
      phase,
      angle,
      blink: elapsed % 2.3 > 2.12,
      joy: now < joyUntil || elapsed % 6.8 > 6.12,
    })
  }
  listen(window, 'keydown', (e) => {
    if (e.key === 'Escape' && model.menu) {
      menu(false)
      canvas.querySelector('[data-key="menu"]')?.focus({ preventScroll: true })
    }
  })
  listen(window, 'click', (e) => {
    if (
      model.menu &&
      e.target !== host('nav') &&
      !(e.target === canvas && e.clientY - canvas.getBoundingClientRect().top < 64)
    )
      menu(false)
  })
  listen(window, 'resize', reflow)
  listen(window, 'scroll', highlight, { passive: true })
  listen(window, 'hashchange', () => navigate(location.hash.slice(1) || 'home', false))
  listen(window, 'pagehide', (e) => {
    if (e.persisted) return
    closed = true
    events.abort()
    clearInterval(clock)
    observer.disconnect()
    clearTimeout(noticeTimer)
    cancelAnimationFrame(anim)
    cancelAnimationFrame(typing)
    app.destroy()
    model.device?.destroy()
  })
}
async function start() {
  localize()
  model.mobile = width() <= 800
  host('nav').hidden = model.mobile
  const posters = Object.entries(host('home').dataset).map(async ([key, src]) => {
    const im = new Image()
    im.src = src
    await im.decode()
    model.posters[key] = im
  })
  await Promise.allSettled([
    ...posters,
    document.fonts.load('500 16px Geist'),
    document.fonts.load('500 16px Mono'),
  ])
  try {
    model.device = createInstrument(() => refresh('home'))
  } catch (e) {
    console.warn('Using Friday device posters', e)
  }
  const ctx = document.createElement('canvas').getContext('2d')
  for (const [id, paint] of Object.entries({
    nav: navigation,
    home,
    features,
    demo,
    quickstart,
    footer,
  })) {
    const w = size(id),
      canvas = host(id)
    const h = Math.ceil(paint(new Pen(ctx, null, model, w)))
    canvas.style.width = w + 'px'
    canvas.style.height = h + 'px'
    panels[id] = new Surface({
      canvas,
      paint,
      model,
      run: activate,
      width: w,
      height: h,
      pixelRatio: dpr(),
    })
  }
  app = new Muser(Object.values(panels))
  app.render()
  bind()
  introduce(host('entrance'), [...routes, 'footer', 'nav'].map(host), motion)
  if (location.hash) navigate(location.hash.slice(1), false)
  highlight()
}
start()
