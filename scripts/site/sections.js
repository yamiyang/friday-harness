import { pulseChart } from './psyche.js'
import { clamp, ink, paper, muted, orange, deep, mono, line, sans } from './paint.js'
import { brand } from './home.js'
import projects from './projects.json'
export const modes = ['local', 'docker', 'ssh']
export const commands = ['friday chat', 'friday chat --docker', 'friday chat --ssh dev-server']
const targets = ['LocalBody', 'Local Docker', 'SSH dev-server']
const layers = projects
const soft = '#eeede8',
  dark = '#1c1b19',
  ash = '#c0bcb4',
  ember = '#ff8757'
const project = (id) => projects.find((p) => p.id === id)
function bounds(p, bg = paper) {
  const x = Math.max(p.pad, (p.w - 1400) / 2)
  p.box(0, 0, p.w, p.host?.config.height || 0, 0, bg)
  return {
    x,
    w: p.w - 2 * x,
    margin: p.mobile ? 56 : clamp(p.w * 0.08, 110, 145),
    stack: p.w <= 900,
    font: clamp(0.0118 * p.w, 15, 19),
  }
}
function tag(p, x, y, n, text) {
  p.text(n, x, y, 13, ink, 550, 'left', mono)
  p.text('/', x + 29, y, 13, orange, 650, 'left', mono)
  p.text(text, x + 50, y, 13, ink, 550, 'left', mono)
}
function heading(p, x, y, w, title) {
  const size = p.mobile ? clamp(0.061 * p.w, 26, 38) : clamp(0.04 * p.w, 36, 76)
  return p.para(title, x, y, w, size, ink, {
    lh: Math.ceil(size * 1.18),
    weight: 680,
    tracking: -size * 0.047,
  })
}
// One flow per layer. Keep the same labels in the visual and accessible reading order.
function diagram(p, x, y, w, h, item) {
  if (!p.host) return
  const narrow = w < 415
  const pad = narrow ? 16 : 27
  const middle = x + w / 2
  p.box(x, y, w, h, 18, dark)
  const c = p.c
  c.save()
  c.fillStyle = '#ffffff20'
  for (let dx = 16; dx < w - 12; dx += 16)
    for (let dy = 60; dy < h - 69; dy += 16) c.fillRect(x + dx, y + dy, 1.2, 1.2)
  c.restore()
  p.text(
    '0' + (layers.indexOf(item) + 1) + ' / ' + item.legend,
    x + pad,
    y + 29,
    12,
    ember,
    550,
    'left',
    mono,
  )
  p.text('FRIDAY ' + item.name.toUpperCase(), x + w - pad, y + 29, 11, ash, 480, 'right', mono)
  if (item.id === 'being') return pulseChart(p, x, y, w, h, pad)
  const space = Math.min(w - 2 * pad, 470)
  const gap = narrow ? 10 : 25
  const rows = item.flow.map((row, i) => {
    const cy = y + 90 + (i * (h - 200)) / 2
    const bw = row.length === 1 ? Math.min(space * 0.82, 235) : (space - gap) / 2
    return row.map((label, index) => ({
      x: middle + (index - (row.length - 1) / 2) * (bw + gap),
      y: cy,
      w: bw,
      text: p.tr(label),
    }))
  })
  const half = narrow ? 21 : 26
  for (let i = 1; i < rows.length; i++) {
    const from = rows[i - 1],
      to = rows[i]
    const start = from[0].y + half,
      end = to[0].y - half,
      joint = (start + end) / 2
    for (const a of from) {
      p.line(a.x, start, a.x, joint, ember, 1.5)
      p.line(a.x, joint, middle, joint, ember, 1.5)
    }
    for (const b of to) {
      p.line(middle, joint, b.x, joint, ember, 1.5)
      p.line(b.x, joint, b.x, end - 3, ember, 1.5)
      for (const d of [-1, 1]) p.line(b.x + d * 4, end - 7, b.x, end - 2, ember, 1.5)
    }
    if (from.length + to.length > 2) p.box(middle - 3, joint - 3, 6, 6, 3, orange)
  }
  rows.forEach((row, i) => {
    for (const node of row) {
      const active = item.focus === i
      p.box(
        node.x - node.w / 2,
        node.y - half,
        node.w,
        half * 2,
        9,
        active ? orange : '#302f2b',
        active ? orange : '#64625c',
      )
      p.text(node.text, node.x, node.y, narrow ? 14 : 17, '#fff', 640, 'center', sans, node.w - 14)
    }
  })
  p.line(x + pad, y + h - 65, x + w - pad, y + h - 65, '#45443e')
  const caption = p.tr(item.caption)
  const fs = narrow ? 13 : 14
  const style = { center: true, lh: 19 }
  const lines = p.measure(caption, fs, 480) > w - 2 * pad ? 2 : 1
  p.para(caption, x + pad, y + h - 33 - lines * 9.5, w - 2 * pad, fs, '#f0eee6', style)
}

export function features(p) {
  const { x, w, margin, stack, font } = bounds(p)
  tag(p, x, margin, '01', 'ARCHITECTURE')
  let y = heading(p, x, margin + 24, w, p.t('拆开 Friday，看看里面。', 'Inside Friday.'))
  y =
    p.para(
      p.t(
        'Harness 给它思考和行动的能力。Being 让它有自己的生活。你们在 Chat 里见面。',
        'Harness handles reasoning and action. Being has its own memories and daily rhythm. Chat is where you meet.',
      ),
      x,
      y + 12,
      w,
      font,
    ) + 20
  const item = project(p.s.layer)
  const tw = w / 3
  p.line(x, y + 56, x + w, y + 56)
  for (const [i, layer] of layers.entries()) {
    const active = layer === item
    const tx = x + i * tw
    const label = layer.name + '   ' + p.tr(layer.role)
    const display = tw > p.measure(label, 16, 620) + 68 ? label : layer.name
    p.button('node-' + layer.id, display, tx, y, tw, 55, {
      left: tw < 112 ? null : layer.id,
      pressed: active,
      name: label,
      size: tw < 130 ? 15 : 16,
      ic: 20,
      color: active ? deep : muted,
      weight: active ? 690 : 560,
    })
    if (active) p.box(tx, y + 54, tw, 3, 1, orange)
  }
  y += stack ? 76 : 90
  const ax = stack ? x : x + w * 0.515,
    aw = x + w - ax
  const drawText = (top) => {
    const size = clamp(p.w * 0.021, 21, 32)
    let dy =
      p.para(p.tr(item.question), ax, top, aw, size, ink, {
        weight: 680,
        tracking: -0.035 * size,
        lh: Math.ceil(size * 1.3),
      }) + 20
    item.detail.forEach((pair, i) => {
      p.text('0' + (i + 1), ax, dy + 10, 12, deep, 570, 'left', mono)
      p.text(p.tr(item.labels[i]), ax + 30, dy + 10, font, ink, 690)
      dy =
        p.para(p.tr(pair), ax + 30, dy + 26, aw - 30, font, muted, { lh: Math.ceil(font * 1.55) }) +
        17
    })
    const next = p.link('try-' + item.id, p.t('演示', 'Try it'), ax, dy)
    const end = p.link(
      'docs-' + item.id,
      p.t('文档', 'Docs'),
      next + 10,
      dy,
      item.repo + '/blob/main/docs/architecture.md',
    )
    p.link('repo-' + item.id, 'GitHub', end + 10, dy, item.repo)
    return dy + 36
  }
  const dh = stack ? (w < 415 ? 350 : 396) : 415
  const end = drawText(y + (stack ? dh + 26 : 0))
  diagram(p, x, y, stack ? w : w * 0.465, stack ? dh : Math.max(dh, end - y), item)
  return Math.max(end, y + dh) + margin * 0.72
}
function tabs(p, x, y, w, key, selected) {
  const isLab = key === 'lab',
    ww = Math.min(isLab ? 298 : 410, w)
  if (isLab) p.box(x, y, ww, 44, 25, '#e2e0d9')
  else p.line(x, y + 48, x + w, y + 48)
  projects.forEach(({ id, name }, index) => {
    const active = id === selected
    const bx = x + (ww / 3) * index
    p.button(key + '-' + id, name, bx + 3, y + 4, ww / 3 - 6, 36, {
      size: isLab ? 14 : ww < 350 ? 14 : 17,
      r: 20,
      left: isLab ? null : id,
      background: isLab && active ? '#fff' : null,
      color: !isLab && active ? deep : ink,
      pressed: active,
    })
    if (!isLab && active) p.line(bx + 7, y + 47, bx + ww / 3 - 7, y + 47, orange, 3)
  })
}
function workspaces(p, x, y, w, key, selected) {
  const ww = Math.min(w, 224) / 3
  modes.forEach((mode, i) => {
    const active = mode === selected
    p.button(key + '-' + mode, ['Local', 'Docker', 'SSH'][i], x + i * ww, y, ww - 4, 34, {
      size: 13,
      pressed: active,
      background: active ? orange : null,
      color: active || key === 'demo' ? '#fff' : ink,
    })
  })
}
function terminal(p, x, y, w) {
  const { s } = p
  const small = w < 475
  const h = small ? 510 : 458,
    rh = small ? 81 : 59
  p.box(x, y, w, h, 16, dark)
  const key = s.lab,
    title = project(key).name
  p.box(x, y, w, 54, [16, 16, 0, 0], '#282724')
  p.box(x, y + h - rh, w, rh, [0, 0, 16, 16], '#282724')
  p.text(key === 'agent' ? 'Friday CLI' : 'Friday ' + title, x + 20, y + 27, 14, '#fff', 600)
  const lx = x + (small ? 16 : 32),
    rw = w - 2 * (lx - x)
  const fs = clamp(w * 0.023, 12, 17)
  let pos = y + 80
  function log(value, color = '#fff', gap = 0) {
    pos = p.para(value, lx, pos + gap, rw, fs, color, { lh: Math.ceil(fs * 1.68), family: mono })
  }
  const by = y + h - rh + 12
  if (key === 'agent') {
    const idx = modes.indexOf(s.mode)
    p.button('replay', 'Replay', x + w - 113, y + 7, 102, 39, {
      left: 'replay',
      size: 13,
      color: '#fff',
    })
    log('$ ' + commands[idx], ember)
    log('Friday  ·  ' + targets[idx], ash)
    log('❯ Create package.json with {"private":true}', '#fff', 17)
    log('✦ Thinking… ' + 'Preparing the manifest.'.slice(0, s.progress), ash, 18)
    log('↳ Tool   fs.write("package.json")', ember)
    log('Approve ' + targets[idx] + ' fs.write → package.json?', '#fff2d8', 16)
    pos += 10
    if (s.answer === 'approve') {
      log('↳ Result  written', ember)
      log('● Friday  package.json written · 16 bytes')
    } else if (s.answer === 'deny') log('Write denied. No files changed.')
    else {
      p.button('approve', 'Approve', lx, pos, 116, 40, {
        background: orange,
        left: 'tick',
        color: '#fff',
        size: 14,
      })
      p.button('deny', 'Deny', lx + 128, pos, 74, 40, {
        border: '#ffffff66',
        color: '#fff',
        size: 14,
      })
    }
    workspaces(p, x + 12, by, w - 24, 'demo', s.mode)
    p.text(
      p.t('交互演示，不会执行真实命令', 'Simulation · No commands run'),
      x + w - 18,
      small ? by + 51 : by + 17,
      12,
      ash,
      530,
      'right',
    )
  } else if (key === 'being') {
    p.text('M1 – M3', x + w - 18, y + 27, 13, ash, 520, 'right', mono)
    log(p.t('私有记忆索引', 'Private memory index'), ash)
    pos += 17
    const list = p.en
      ? ['Project names', 'Release checks', 'Favorite editor']
      : ['项目命名', '发布检查', '常用编辑器']
    list.forEach((label, i) => {
      const text = 'M' + (i + 1) + '     ' + label
      if (i === 1)
        p.button('recall', text, lx, pos, rw, 53, {
          expanded: s.detail,
          spread: true,
          align: 'left',
          right: 'down',
          color: '#fff',
          background: '#37241d',
          border: orange,
          pad: 18,
        })
      else {
        p.box(lx, pos, rw, 53, 9, null, '#fff4')
        p.text(text, lx + 18, pos + 27, 15, ash)
      }
      pos += 65
      if (i === 1 && s.detail) {
        log(
          'memory.read → ' + p.t('核对版本号和测试报告。', 'Check the version and test report.'),
          ember,
        )
        pos += 13
      }
    })
    p.text(
      p.t('示例索引，不读取本机数据', 'Example only · No local data accessed'),
      lx,
      by + 17,
      12,
      ash,
      520,
      'left',
      sans,
      rw,
    )
  } else {
    p.text(p.t('会话示例', 'Example chat'), x + w - 18, y + 27, 13, ash, 520, 'right')
    p.text(
      p.t('会话 0', 'Conversation 0') + (s.next ? 2 : 1),
      x + w / 2,
      pos + 8,
      13,
      ash,
      520,
      'center',
    )
    pos += 46
    function bubble(text, owner) {
      const width = Math.min(p.measure(text, 16) + 36, rw * 0.91)
      const bx = owner ? lx + rw - width : lx
      const host = p.host
      p.host = null
      const end = p.para(text, bx + 16, pos + 12, width - 32)
      p.host = host
      p.box(bx, pos, width, end - pos + 12, 17, owner ? paper : '#383734')
      pos = p.para(text, bx + 16, pos + 12, width - 32, 16, owner ? ink : '#fff') + 30
    }
    bubble(
      s.next
        ? p.t('上线前先查什么？', 'What do we check before release?')
        : p.t(
            '记住，上线前先核对版本号和测试报告。',
            'Remember to check the version and test report before release.',
          ),
      true,
    )
    log(s.next ? '✓ memory.read' : '✓ memory.remember', ember)
    pos += 9
    bubble(
      s.next
        ? p.t('先核对版本号和测试报告。', 'Check the version and test report.')
        : p.t('记住了，核对版本号和测试报告。', 'Saved as a release check.'),
      false,
    )
    p.text(
      p.t('演示内容，不调用模型', 'Simulation · No model calls'),
      x + 18,
      by + (small ? 0 : 17),
      12,
      ash,
    )
    p.button(
      'new-chat',
      s.next ? p.t('回到原会话', 'First chat') : p.t('切换到新会话', 'New chat'),
      x + w - 152,
      by + (small ? 19 : 0),
      136,
      36,
      { background: orange, right: 'arrow', pressed: s.next, color: '#fff', size: 13 },
    )
  }
  return y + h
}
export function demo(p) {
  const { x, w, stack, font, margin } = bounds(p, soft)
  const { info, more, id } = project(p.s.lab)
  const width = stack ? w : w * 0.37
  tag(p, x, margin, '02', 'INTERACTIVE')
  tabs(p, x, margin + 33, width, 'lab', id)
  let pos = heading(p, x, margin + 102, width, p.tr(info[0])) + 22
  pos = p.para(p.tr(info[1]), x, pos, width, font) + 11
  pos =
    p.para(
      p.tr(info[2]) +
        (id === 'agent' ? p.t(' ls、pwd、git status。', ' ls, pwd and git status.') : ''),
      x,
      pos,
      width,
      font,
    ) + 12
  p.link('lab-docs', p.tr(info[3]), x, pos, more)
  const end = terminal(
    p,
    stack ? x : x + w * 0.45,
    stack ? pos + 64 : margin - 6,
    stack ? w : w * 0.55,
  )
  return Math.max(end, pos + 48) + margin
}
export function quickstart(p) {
  const { x, w, margin, stack } = bounds(p)
  const { name, id, install, guide, cmd, npm, scoped, repo } = project(p.s.start)
  tag(p, x, margin, '03', 'QUICK START')
  const y =
    heading(p, x, margin + 26, w, p.t('从你需要的那一层开始。', 'Start with the layer you need.')) +
    40
  tabs(p, x, y, w, 'start', id)
  const width = stack ? w : w * 0.37
  let pos = y + 92
  p.text(
    'Friday ' + name,
    x,
    pos + 10,
    clamp(p.w * 0.022, 23, 37),
    ink,
    680,
    'left',
    sans,
    width,
    -0.8,
  )
  pos = p.para(p.tr(install[0]), x, pos + 52, width) + 18
  pos = p.para('Node.js 22.23.2  /  pnpm 11.20.0\nmacOS  /  Linux', x, pos, width, 14) + 15
  p.link('guide', p.tr(install[1]), x, pos, guide)
  const lx = stack ? x : x + w * 0.44,
    rw = stack ? w : w * 0.56
  let cursor = stack ? pos + 63 : y + 83
  function snippet(key, text) {
    const opts = { family: mono, lh: 23, weight: 450 },
      fs = rw < 500 ? 12 : 14
    const host = p.host
    p.host = null
    const end = p.para(text, lx + 16, cursor + 15, rw - 74, fs, ink, opts)
    p.host = host
    p.box(lx, cursor, rw, end - cursor + 15, 11, '#fff', line)
    p.para(text, lx + 16, cursor + 15, rw - 74, fs, ink, opts)
    p.button('copy-' + key, '', lx + rw - 49, cursor + 5, 42, 42, {
      left: p.s.copied === key ? 'tick' : 'copy',
      name: p.t('复制命令', 'Copy command') + ' ' + key,
    })
    if (p.s.notice && p.s.noticeKey === key)
      p.text(p.s.notice, lx + 4, end + 31, 13, deep, 550, 'left', sans, rw - 6)
    cursor = end + 47
  }
  function note(text) {
    cursor = p.para(text, lx, cursor, rw, 15) + 15
  }
  if (id === 'being') note(p.tr(install[2]) + '  FRIDAY_BASE_URL · FRIDAY_MODEL · FRIDAY_API_KEY')
  note(
    p.t(
      '安装 npm 预览版。任选一个包，使用相同的命令。',
      'Install the npm preview. Choose one package. Both provide the same command.',
    ),
  )
  snippet('npm', npm)
  snippet('scoped', scoped)
  note(p.t('从源码安装', 'Build from source'))
  snippet('install', cmd)
  if (id === 'agent') {
    note(p.tr(install[2]))
    snippet('init', 'friday init')
    workspaces(p, lx, cursor, rw, 'run', p.s.workspace)
    cursor += 48
    const index = modes.indexOf(p.s.workspace)
    snippet('run', commands[index])
    if (index === 0) {
      note(p.tr(install[3]) + ' friday chat --local.')
      p.link(
        'permissions',
        p.tr(install[4]),
        lx,
        cursor - 10,
        repo + '/blob/main/docs/local-body.md',
      )
      cursor += 34
    } else note(p.tr(install[index + 4]))
    note('friday chat --trust ' + p.tr(install[7]))
  } else if (id === 'being') {
    note(p.tr(install[3]))
    snippet('clock', 'friday-being start')
  } else {
    note(p.tr(install[2]))
    p.link('shared', p.tr(install[3]), lx, cursor, repo + '/blob/main/docs/deployment.md')
    cursor += 42
  }
  return Math.max(pos + 60, cursor) + margin
}
export function footer(p) {
  const { x, w } = bounds(p)
  p.line(x, 0, x + w, 0)
  brand(p, 'footer-brand', x, 28, true)
  p.button('to-top', p.t('回到顶部 ↑', 'Back to top ↑'), x + w - 115, 30, 115, 40, { size: 14 })
  const size = p.mobile ? Math.min(w / 3, 133) : 151
  projects.forEach(({ id, name, repo }, i) =>
    p.button(
      'footer-' + id,
      'Friday ' + name,
      p.mobile ? x + i * size : (p.w - size * 3) / 2 + i * size,
      p.mobile ? 76 : 30,
      size,
      40,
      { right: p.mobile ? null : 'link', href: repo, size: p.mobile ? 12 : 14 },
    ),
  )
  return p.mobile ? 148 : 104
}
