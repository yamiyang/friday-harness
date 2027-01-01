import { star } from './mark.js'
import { NavigationBarPainter } from 'muser-ui/navigation'
import { clamp, ink, paper, muted, orange, line, deep, mono, sans } from './paint.js'
export const routes = ['home', 'features', 'demo', 'quickstart']
const bar = new NavigationBarPainter()
export function navigation(p) {
  const { w, s, c } = p
  const h = s.mobile ? 202 : 82
  if (!p.host) return h
  const labels = p.en
    ? ['Home', 'Architecture', 'Demo', 'Quick start']
    : ['首页', '系统架构', '交互演示', '快速开始']
  if (s.mobile) {
    c.save()
    c.shadowColor = '#341b0924'
    c.shadowBlur = 7 * p.pr
    c.shadowOffsetY = 2 * p.pr
    p.box(8, 8, w - 16, h - 16, 16, '#fff', '#0000000c')
    c.restore()
    routes.forEach((key, i) => {
      const active = s.route === key
      p.button('go-' + key, labels[i], 14, 13 + 44 * i, w - 28, 44, {
        size: 14,
        r: 10,
        background: active ? '#ffe4d8' : null,
        color: active ? deep : ink,
        pressed: active,
      })
    })
    return h
  }
  const widths = labels.map((l) => p.measure(l, 15, 580) + 36)
  const space = w - 2 * p.pad - (w < 1000 ? 330 : 390)
  const scale = Math.min(1, space / widths.reduce((a, b) => a + b, 0))
  const nav = bar.paint(
    c,
    w,
    h,
    {
      value: s.route,
      options: routes.map((value, i) => ({ value, label: labels[i] })),
      onChange: (value) => p.host.run('go-' + value),
      expanded: s.scrolled,
      itemWidths: widths.map((x) => x * scale),
      center: w / 2 - Math.max(0, (1000 - w) * 0.19),
      background: paper,
      theme: {
        font: '580 15px ' + sans,
        text: ink,
        muted: ink,
        accent: deep,
        soft: '#ffe4d8',
        border: line,
        surface: '#fff',
      },
    },
    s.pointer,
  )
  if (nav.moving)
    queueMicrotask(() => {
      if (!p.host.disposed) p.host.refresh()
    })
  for (const item of nav.items)
    p.button('go-' + item.value, '', item.x, item.y, item.w, item.h, {
      name: item.label,
      pressed: s.route === item.value,
      hitOnly: true,
      r: 18,
    })
  header(p, nav.expanded < 0.78)
  return h
}
const wordmark = 'Friday'
function drawWordmark(c, x, baseline, size, centered = false) {
  c.save()
  c.font = 'italic bold ' + size + 'px "Times New Roman",Times,serif'
  c.letterSpacing = -0.058 * size + 'px'
  c.fillStyle = ink
  c.textBaseline = 'alphabetic'
  c.textAlign = 'left'
  const word = c.measureText(wordmark)
  const end = word.actualBoundingBoxRight
  const diameter = size * 0.31
  const width = word.actualBoundingBoxLeft + end + diameter + size * 0.04
  const start = x + word.actualBoundingBoxLeft - (centered ? width / 2 : 0)
  c.fillText(wordmark, start, baseline)
  star(c, start + end + diameter / 2 + size * 0.04, baseline - size * 0.566, diameter)
  c.restore()
}
export function brand(p, id, x, y, small) {
  const size = small ? 28 : 36
  if (!p.host) return
  drawWordmark(p.c, x, y + size * 0.25, size)
  p.button(id, '', x, y - 22, small ? 86 : 110, 44, { name: wordmark, hitOnly: true })
}
function floor(p, x, y, w, h) {
  const c = p.c
  const g = c.createLinearGradient(x, y + h * 0.59, x, y + h)
  g.addColorStop(0, '#ffffff00')
  g.addColorStop(1, '#ffffff6b')
  const cx = x + w / 2
  for (let i = -13; i <= 13; i++) p.line(cx, y + 0.49 * h, cx + i * w * 0.159, y + h, g, 1)
  for (const r of [0.61, 0.645, 0.684, 0.731, 0.8, 0.887, 0.998])
    p.line(x, y + h * r, x + w, y + h * r, g, 1)
}
function drawDevice(p, x, y, w, h) {
  const { mobile, s, c } = p
  c.save()
  c.beginPath()
  c.rect(x, y, w, h)
  c.clip()
  p.box(x, y, w, h, 0, orange)
  floor(p, x, y, w, h)
  const a = mobile ? Math.min(w * 1.055, 608) : Math.min(w * 1.08, h * 0.88)
  const cx = x + w / 2 - a * 0.1 * s.view.split
  const cy = y + h / 2 - a * (mobile ? 0.08 : 0.035)
  c.save()
  c.translate(cx, cy + a * 0.365)
  c.rotate(0.09)
  c.scale(1, 0.2)
  const shadow = c.createRadialGradient(0, 0, 0, 0, 0, a * 0.457)
  shadow.addColorStop(0, '#591600b0')
  shadow.addColorStop(1, '#77240000')
  c.fillStyle = shadow
  c.fillRect(-a, -a, a * 2, a * 2)
  c.restore()
  p.host.config.canvas.dataset.renderer = s.device?.frame ? 'webgl' : 'poster'
  const image = s.device?.frame || s.posters[s.split ? 'split' : s.back ? 'back' : 'front']
  if (image?.width) c.drawImage(image, cx - a / 2, cy - a / 2, a, a)
  s.area = { x: cx - a / 2, y: cy - a / 2, size: a }
  p.host.config.canvas.dataset.power = s.device?.frame?.dataset.power || 'on'
  p.host.config.canvas.dataset.speed = s.speed
  if (s.split) {
    const pw = clamp(0.19 * a, 102, 146)
    for (const [i, id] of ['Chat', 'Being', 'Agent'].entries()) {
      const py = cy + [-0.185, 0.055, 0.26][i] * a
      const px = Math.min(x + w - pw - 10, x + w / 2 + 0.2 * a)
      p.line(px - a * 0.055, py, px, py, '#fff')
      p.button('pin-' + id.toLowerCase(), id === 'Agent' ? 'Harness' : id, px, py - 18, pw, 36, {
        background: '#fff',
        right: 'link',
        size: mobile ? 13 : 16,
        spread: true,
        pad: 10,
        ic: 16,
      })
    }
  }
  c.restore()
  const size = mobile ? 13 : 14,
    bh = mobile ? 38 : 42
  const buttons = [
    [
      'explode',
      s.split ? p.t('组合架构', 'Assemble') : p.t('拆解架构', 'Explode view'),
      'stack',
      s.split,
    ],
    [
      'rotate',
      s.back ? p.t('查看正面', 'View front') : p.t('查看背面', 'View back'),
      'turn',
      s.back,
    ],
  ]
  const bw = buttons.map(([, txt]) =>
    Math.min(w * 0.46, p.measure(txt, size, 620) + (mobile ? 52 : 66)),
  )
  let bx = x + (w - bw[0] - bw[1] - 12) / 2
  buttons.forEach(([id, label, left, pressed], n) => {
    p.button(id, label, bx, y + h - (mobile ? 54 : 69), bw[n], bh, {
      background: '#fff',
      r: 28,
      size,
      left,
      pressed,
    })
    bx += bw[n] + 12
  })
}
export function home(p) {
  const { w, mobile, c, pad, en, s } = p
  const left = mobile ? w : Math.round(w * 0.46)
  const f = mobile ? Math.min(0.25 * w, 142) : 0.1246 * w
  const head = mobile ? clamp(0.059 * w, 24, 36) : clamp(w * (en ? 0.026 : 0.027), 26, 68)
  const sub = mobile ? clamp(0.036 * w, 12, 15) : clamp(0.0118 * w, 15, 26)
  const copyW = mobile ? Math.min(w - 2 * pad, 390) : left - pad - 0.02 * w
  const x = mobile ? (w - copyW) / 2 : pad
  const height = clamp(innerHeight, 640, w * 0.74)
  const buttonH = mobile ? 46 : clamp(0.04 * w, 50, 76)
  function copy(top, paint) {
    const y = top + f + (mobile ? 16 : 0.021 * w)
    const title = p.t('会高兴的 AI 生命体', 'An AI being that feels joy.')
    const body = p.t(
      '你说第一句话，它才醒来。你们相处的日子，慢慢变成它的记忆和习惯。',
      'Friday wakes when you first speak to it. Over time, your conversations shape its memories and habits.',
    )
    if (paint) drawWordmark(c, mobile ? w / 2 : x, top + f * 0.82, f, mobile)
    const titleOpts = {
      weight: 740,
      center: mobile,
      lh: Math.ceil(head * 1.24),
      tracking: -0.042 * head,
    }
    const after = p.para(title, x, y, copyW, head, ink, titleOpts)
    const end = p.para(body, x, after + (mobile ? 9 : 0.009 * w), copyW, sub, muted, {
      center: mobile,
      tracking: -sub * 0.015,
    })
    const by = end + (mobile ? 24 : 0.03 * w)
    const bw = mobile
      ? Math.min(170, (copyW - 10) / 2)
      : Math.min(clamp(w * 0.124, 150, 240), (copyW - 14) / 2)
    const bx = mobile ? (w - 2 * bw - 10) / 2 : x
    const props = {
      size: mobile ? 14 : clamp(w * 0.0121, 15, 23),
      spread: true,
      r: 10,
      pad: mobile ? 14 : bw * 0.13,
    }
    p.button('start', p.t('快速开始', 'Get started'), bx, by, bw, buttonH, {
      ...props,
      background: '#f54602',
      color: '#fff',
      right: 'arrow',
    })
    p.button(
      'explore',
      p.t('探索架构', 'Architecture'),
      bx + bw + (mobile ? 10 : 14),
      by,
      bw,
      buttonH,
      { ...props, background: '#fff', border: line, right: 'stack' },
    )
    return by + buttonH
  }
  // Measure the same runs that are drawn so font and language changes reflow the canvas.
  const host = p.host
  p.host = null
  const ch = copy(0, false)
  p.host = host
  const top = mobile ? 83 : (height - ch) / 2 - w * 0.005
  const y = mobile ? top + ch + 30 : 0
  const h = mobile ? Math.min(610, w * 1.055) + 18 : Math.max(height, ch + 200)
  if (!host) return y + h
  p.box(0, 0, w, y + h, 0, paper)
  drawDevice(p, mobile ? 0 : left, y, mobile ? w : w - left, h)
  copy(top, true)
  if (mobile) header(p, false)
  else {
    p.button('scroll', p.t('向下探索', 'Scroll to explore'), pad, h - 68, 155, 38, {
      left: 'down',
      size: 13,
      align: 'left',
      pad: 0,
      weight: 550,
    })
    p.button('muser', 'Built with Muser', left - (w < 980 ? 172 : 196), h - 68, 166, 38, {
      right: 'link',
      size: w < 980 ? 10 : 12,
      family: mono,
      weight: 500,
      href: 'https://github.com/yamiyang/muser',
    })
  }
  return y + h
}

function header(p, light) {
  const { w, pad, en, mobile, s } = p
  const ty = mobile ? 33 : 41
  brand(p, 'brand', pad, ty, mobile || w < 1000)
  const githubW = mobile ? 92 : w < 1000 ? 112 : 137
  const gx = w - pad - githubW - (mobile ? 37 : 0)
  p.button('language', en ? '中文' : 'EN', gx - (mobile ? 65 : 80), ty - 20, 59, 40, {
    left: 'globe',
    size: 14,
    gap: 5,
    color: light ? '#fff' : ink,
  })
  p.button('github', 'GitHub', gx, ty - 20, githubW, 40, {
    background: ink,
    color: '#fff',
    left: mobile ? null : 'github',
    right: 'link',
    size: mobile ? 13 : 15,
    ic: 17,
    gap: 8,
    href: 'https://github.com/yamiyang/friday',
  })
  if (mobile)
    p.button('menu', '', w - pad - 30, ty - 20, 34, 40, {
      left: s.menu ? 'cross' : 'menu',
      ic: 23,
      name: p.t('导航', 'Menu'),
      expanded: s.menu,
    })
}
