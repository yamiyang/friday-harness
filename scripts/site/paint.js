import { Element, useElement } from 'muser'
import { layoutText, metrics } from 'muser-text'

export const ink = '#131311',
  paper = '#f7f6f2',
  orange = '#ff4b06',
  muted = '#565550',
  line = '#dcdad4',
  deep = '#c63801'
export const sans = 'Geist,"PingFang SC","Microsoft YaHei",sans-serif',
  mono = 'Mono,monospace'
const paths = {
  github:
    'M12 .7a11.6 11.6 0 0 0-3.67 22.6c.58.1.8-.26.8-.57v-2.16c-3.25.7-3.93-1.38-3.93-1.38-.53-1.36-1.3-1.72-1.3-1.72-1.05-.73.09-.71.09-.71 1.17.08 1.8 1.21 1.8 1.21 1.04 1.8 2.74 1.28 3.41.98.1-.76.4-1.28.74-1.57-2.59-.3-5.32-1.31-5.32-5.8 0-1.28.46-2.33 1.21-3.15-.12-.29-.52-1.48.12-3.1 0 0 .98-.32 3.2 1.2a11 11 0 0 1 5.83 0c2.22-1.52 3.19-1.2 3.19-1.2.65 1.62.24 2.81.13 3.1a4.55 4.55 0 0 1 1.2 3.15c0 4.5-2.74 5.49-5.34 5.79.42.36.8 1.08.8 2.18v3.18c0 .31.21.68.8.57A11.6 11.6 0 0 0 12 .7Z',
  arrow: 'M3 12H21M13 4L21 12 13 20',
  link: 'M5 19L19 5M6 5H19V18',
  down: 'M12 3V21M5 14L12 21 19 14',
  stack: 'M2 7L12 2 22 7 12 12Z M2 12L12 17 22 12M2 17L12 22 22 17',
  turn: 'M8 18C4 17 2 15 2 12C2 4 22 4 22 12Q22 18 12 18M16 14L12 18 16 21',
  globe: 'M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12H22M8 12A4 10 0 1 0 16 12A4 10 0 1 0 8 12',
  chat: 'M20 14Q20 18 16 18H9L4 22V17Q2 16 2 13V8Q2 3 7 3H16Q21 3 21 8V14ZM7 10h.1m4.3 0h.1m4.3 0h.1',
  being: 'M2 11v2m4-6v10m4-14v18m4-13v8m4-11v14m4-9v4',
  agent: 'M2 4H22V20H2ZM6 9L9 12 6 15M12 15H17',
  menu: 'M1 8H23M1 16H23',
  cross: 'M4 4L20 20M4 20L20 4',
  copy: 'M9 9H21V21H9ZM15 5V3H3V15H5',
  tick: 'M4 12L9 17 20 6',
  replay: 'M3 4v6h6M3.6 10A8.5 8.5 0 1 1 5 17',
}
export const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
export function box(c, x, y, w, h, r, fill, border) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  if (fill) {
    c.fillStyle = fill
    c.fill()
  }
  if (border) {
    c.lineWidth = 1
    c.strokeStyle = border
    c.stroke()
  }
}
export function icon(c, key, x, y, size, color = ink) {
  c.save()
  c.translate(x - size / 2, y - size / 2)
  c.scale(size / 24, size / 24)
  c.strokeStyle = c.fillStyle = color
  c.lineWidth = 1.8
  c.lineCap = 'round'
  c.lineJoin = 'round'
  const path = new Path2D(paths[key])
  if (key === 'github') c.fill(path)
  else c.stroke(path)
  c.restore()
}
function font(c, size, weight, family, tracking = 0) {
  c.font = weight + ' ' + size + 'px ' + family
  c.letterSpacing = tracking + 'px'
}
function label(c, text, x, y, size, color, weight, align, family, limit, tracking) {
  font(c, size, weight, family, tracking)
  c.textAlign = align
  c.textBaseline = 'middle'
  c.fillStyle = color
  c.fillText(text, x, y, Math.max(1, limit))
}

// Buttons are retained Muser children. Pointer hit testing and hover redraws belong
// to the component, including when its parent moves during responsive layout.
class Control extends Element {
  state = { hover: false, focus: false }
  created() {
    this.addEventListener('in', () => {
      this.changeCursor('pointer')
      this.setState({ hover: true })
    })
    this.addEventListener('out', () => {
      this.changeCursor('')
      this.setState({ hover: false })
    })
    this.addEventListener('click', () => this.props.run(this.props.id))
  }
  render() {
    return ({ ctx: c }) => {
      const { width: w, height: h } = this.config
      const {
        text,
        size = 15,
        color = ink,
        weight = 620,
        background,
        r = 8,
        border,
        left,
        right,
        align = 'center',
        family = sans,
        tracking = 0,
        gap = 9,
        pad = 12,
        ic = size * 1.24,
        spread,
      } = this.props
      const { hover, focus } = this.state
      c.save()
      c.scale(this.PR, this.PR)
      const fg = hover && !background && color === ink ? deep : color
      box(c, 0.5, 0.5, w - 1, h - 1, r, background, border)
      if (hover && !this.props.hitOnly)
        box(c, 0.5, 0.5, w - 1, h - 1, r, color === '#fff' ? '#ffffff1e' : '#18120c0d')
      if (focus) {
        box(c, 2, 2, w - 4, h - 4, r, null, fg)
        box(c, 3, 3, w - 6, h - 6, r, null, fg)
      }
      const l = left ? ic + (text ? gap : 0) : 0,
        rr = right ? ic + (text ? gap : 0) : 0
      font(c, size, weight, family, tracking)
      const width = Math.min(w - l - rr - 2, metrics(c, text).width)
      const start = align === 'left' || spread ? pad : (w - width - l - rr) / 2
      if (left) icon(c, left, start + ic / 2, h / 2, ic, fg)
      if (text)
        label(
          c,
          text,
          start + l,
          h / 2 + 0.6,
          size,
          fg,
          weight,
          'left',
          family,
          spread ? w - l - rr - 2 * pad : w - l - rr - 2,
          tracking,
        )
      if (right)
        icon(c, right, spread ? w - pad - ic / 2 : start + l + width + rr - ic / 2, h / 2, ic, fg)
      c.restore()
    }
  }
}

export class Pen {
  constructor(c, host, state, w, ratio = 1) {
    this.c = c
    this.host = host
    this.s = state
    this.w = w
    this.pr = ratio
    this.en = state.en
    this.mobile = w <= 800
    this.pad = w * (w > 800 && w < 1060 ? 0.04 : w < 450 ? 0.05 : 0.063)
    this.actions = []
    this.words = []
  }
  t(zh, en) {
    return this.en ? en : zh
  }
  tr(pair) {
    return pair[Number(this.en)]
  }
  box(...args) {
    if (this.host) box(this.c, ...args)
  }
  line(x, y, x2, y2, color = line, width = 1) {
    if (!this.host) return
    const c = this.c
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(x2, y2)
    c.strokeStyle = color
    c.lineWidth = width
    c.stroke()
  }
  text(
    text,
    x,
    y,
    size = 15,
    color = ink,
    weight = 520,
    align = 'left',
    family = sans,
    limit = 4000,
    spacing = 0,
  ) {
    if (!this.host) return
    this.words.push(text)
    label(this.c, text, x, y, size, color, weight, align, family, limit, spacing)
  }
  measure(text, size = 15, weight = 520, family = sans, spacing = 0) {
    font(this.c, size, weight, family, spacing)
    return metrics(this.c, text).width
  }
  para(text, x, y, width, size = 16, color = muted, opts = {}) {
    const {
      family = sans,
      weight = 480,
      lh = Math.ceil(size * 1.7),
      center = false,
      tracking = 0,
    } = opts
    const c = this.c
    font(c, size, weight, family, tracking)
    const layout = layoutText(text, {
      measure: (v) => metrics(c, v).width,
      width,
      lineHeight: lh,
      wrap: family === mono ? 'code' : 'word',
    })
    if (this.host) {
      this.words.push(text)
      for (const row of layout.lines)
        label(
          c,
          row.text,
          center ? x + width / 2 : x,
          y + row.y + lh / 2,
          size,
          color,
          weight,
          center ? 'center' : 'left',
          family,
          width,
          tracking,
        )
    }
    return y + layout.height
  }
  button(id, text, x, y, w, h, opts = {}) {
    if (!this.host) return
    const c = this.c
    x = Math.round(x)
    y = Math.round(y)
    w = Math.round(w)
    h = Math.round(h)
    this.actions.push({
      id,
      text: opts.name || text,
      x,
      y,
      w,
      h,
      href: opts.href,
      pressed: opts.pressed,
      expanded: opts.expanded,
    })
    c.save()
    c.resetTransform()
    useElement(Control, { key: id, width: w, height: h, alpha: true })({
      id,
      text,
      run: this.host.run,
      ...opts,
    }).paste({ x, y })
    c.restore()
  }
  link(id, text, x, y, href, w = 0) {
    w = w || this.measure(text, 15, 620) + 32
    this.button(id, text, x, y, w, 36, { right: 'link', href, align: 'left', pad: 0, ic: 16 })
    return x + w
  }
}

// Canvas fallback children provide a keyboard and screen reader equivalent.
// They have no visual layout. All visible text and controls are painted by Muser.
function semantics(root, pen) {
  const canvas = root.config.canvas
  const summary = pen.words.join('\n')
  const keys = JSON.stringify(pen.actions)
  if (root.summary !== summary) {
    root.summary = summary
    if (!root.description) {
      root.description = document.createElement('span')
      canvas.replaceChildren(root.description)
    }
    root.description.textContent = summary
  }
  if (keys === root.keys) return
  root.keys = keys
  const previous = document.activeElement?.dataset?.key
  for (const el of Array.from(canvas.children).slice(1)) el.remove()
  for (const { id, text, x, y, w, h, href, pressed, expanded } of pen.actions) {
    const el = document.createElement(href ? 'a' : 'button')
    if (href) el.href = href
    el.textContent = text
    el.dataset.key = id
    el.dataset.bounds = [x, y, w, h].join(',')
    if (pressed !== undefined) el.setAttribute('aria-pressed', pressed)
    if (expanded !== undefined) el.setAttribute('aria-expanded', expanded)
    el.onfocus = () => {
      root.childMap[id].setState({ focus: true })
      const cy = canvas.getBoundingClientRect().top + y + h / 2
      if (canvas.id !== 'nav' && (cy < 85 || cy > innerHeight - 35))
        window.scrollBy(0, cy - innerHeight / 2)
    }
    el.onblur = () => root.childMap[id].setState({ focus: false })
    el.onclick = (e) => {
      e.preventDefault()
      e.stopPropagation()
      root.run(id)
    }
    canvas.append(el)
    if (previous === id) el.focus({ preventScroll: true })
  }
  root.actions = pen.actions
}
const measuring = document.createElement('canvas').getContext('2d')
export class Surface extends Element {
  state = { revision: 0 }
  constructor({ canvas, paint, run, model, width, height, pixelRatio }) {
    super({ canvas, width, height, pixelRatio, alpha: true, passiveWheel: true })
    this.draw = paint
    this.model = model
    this.run = (id) => {
      const hit = this.actions?.find((el) => el.id === id)
      if (hit?.href) window.open(hit.href, '_blank', 'noopener,noreferrer')
      else run(id)
    }
  }
  refresh() {
    return this.setState({ revision: this.state.revision + 1 })
  }
  layout(width, ratio) {
    const h = Math.ceil(this.draw(new Pen(measuring, null, this.model, width)))
    this.config.canvas.style.width = width + 'px'
    this.config.canvas.style.height = h + 'px'
    this.resize(width, h, ratio)
    this.refresh()
  }
  render() {
    return ({ ctx: c }) => {
      void this.state.revision
      const { width, height, canvas } = this.config
      const pen = new Pen(c, this, this.model, width, this.PR)
      c.save()
      c.clearRect(0, 0, c.canvas.width, c.canvas.height)
      c.scale(this.PR, this.PR)
      this.draw(pen)
      c.restore()
      semantics(this, pen)
      canvas.dataset.ready = 'true'
    }
  }
}
