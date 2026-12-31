import { mono, sans, orange } from './paint.js'

import { contribution } from './pulse.js'
const format = (v) => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(1)
export function pulseChart(p, x, y, w, h, pad) {
  const { c, s } = p
  const small = w < 415,
    key = s.pulse
  const start = x + pad,
    span = w - 2 * pad,
    top = y + 132,
    bottom = y + h - 121
  const down = key === 'interrupted'
  const baseline = down ? top : bottom
  const scale = (bottom - top) / (down ? 40 : 8)
  const X = (t) => start + (span * t) / 32
  const Y = (kind, t) => baseline - scale * contribution(kind, t)
  p.text(
    format(contribution(key, 0)),
    start,
    y + 83,
    small ? 34 : 44,
    '#fff',
    640,
    'left',
    sans,
    span * 0.5,
    -1.5,
  )
  p.text(
    p.t('即时愉悦度变化', 'Initial pleasure change'),
    start + span,
    y + 82,
    small ? 12 : 14,
    '#e1dfda',
    500,
    'right',
    sans,
    span * 0.58,
  )
  for (const t of [0, 8, 16, 24, 32]) {
    const a = t === 0 ? 'left' : t === 32 ? 'right' : 'center'
    p.line(X(t), top, X(t), bottom, '#ffffff21')
    p.text(
      t === 0 ? p.t('此刻', 'Now') : t + (p.en ? 'm' : ' 分'),
      X(t),
      bottom + 18,
      small ? 10 : 12,
      '#cac6be',
      540,
      a,
      mono,
    )
  }
  p.line(start, baseline, start + span, baseline, '#ffffff59')
  function trace(kind, ghost) {
    c.save()
    c.beginPath()
    for (let i = 0; i <= 128; i++) {
      const t = i / 4
      c.lineTo(X(t), Y(kind, t))
    }
    if (ghost) c.setLineDash([4, 5])
    c.strokeStyle = ghost ? '#aea79b' : orange
    c.lineWidth = ghost ? 1.5 : 3
    c.stroke()
    if (!ghost) {
      c.lineTo(start + span, baseline)
      c.lineTo(start, baseline)
      c.closePath()
      const g = c.createLinearGradient(0, Y(key, 0), 0, baseline)
      g.addColorStop(0, '#ff4b0677')
      g.addColorStop(1, '#ff4b0606')
      c.fillStyle = g
      c.fill()
    }
    c.restore()
  }
  if (key === 'repeat') trace('delivered', true)
  trace(key, false)
  for (const t of [0, 8, 16, 24, 32]) {
    p.box(X(t) - 3.5, Y(key, t) - 3.5, 7, 7, 4, '#ff8955')
  }
  p.text(
    format(contribution(key, 8)),
    X(8),
    Y(key, 8) + (down ? 19 : -20),
    13,
    '#fff',
    600,
    'center',
    mono,
  )
  const labels = p.en
    ? ['First reply', 'Repeated', 'Interrupted']
    : ['首次完成', '重复完成', '任务中断']
  const ids = ['delivered', 'repeat', 'interrupted']
  const gap = small ? 4 : 8,
    bw = (span - gap * 2) / 3
  ids.forEach((id, i) =>
    p.button('pulse-' + id, labels[i], start + i * (bw + gap), y + h - 81, bw, 37, {
      pressed: key === id,
      background: key === id ? orange : '#353430',
      color: '#fff',
      size: small ? 12 : 14,
      r: 8,
    }),
  )
  const note =
    key === 'repeat'
      ? p.t(
          '虚线为首次完成，实线为同一策略连续第四次完成。',
          'Dashed = first reply. Solid = fourth in a row.',
        )
      : p.t(
          '示例只计算这一次事件对愉悦度的影响。',
          'One event in isolation. Other signals held at zero.',
        )
  p.text(note, x + w / 2, y + h - 21, small ? 11 : 12, '#cecac1', 480, 'center', sans, span)
}
