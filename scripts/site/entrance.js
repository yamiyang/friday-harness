import { Entrance } from 'muser-entrance'

// Compose only the visible Muser surfaces, including the transparent fixed bar.
export function introduce(canvas, surfaces, motion) {
  if (motion.matches || location.hash || scrollY || document.hidden) return
  const w = document.documentElement.clientWidth,
    h = innerHeight
  const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(2400000 / (w * h)))
  canvas.width = Math.round(w * ratio)
  canvas.height = Math.round(h * ratio)
  const c = canvas.getContext('2d')
  for (const layer of surfaces) {
    const r = layer.getBoundingClientRect()
    if (!layer.hidden && r.top < h)
      c.drawImage(layer, r.left * ratio, r.top * ratio, r.width * ratio, r.height * ratio)
  }
  // Some browsers disallow reading local file images back from a canvas.
  let scene
  try {
    scene = new Entrance(c.getImageData(0, 0, canvas.width, canvas.height), ratio, 0)
  } catch {
    canvas.width = canvas.height = 0
    return
  }
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }
  let raf
  function finish() {
    controller.abort()
    cancelAnimationFrame(raf)
    canvas.hidden = true
    canvas.width = canvas.height = 0
  }
  for (const event of ['pointerdown', 'keydown', 'scroll', 'wheel', 'resize', 'pagehide'])
    window.addEventListener(event, finish, options)
  motion.addEventListener('change', finish, options)
  const start = performance.now()
  function draw(now) {
    const elapsed = Math.max(0, now - start)
    if (elapsed >= Entrance.duration) return finish()
    scene.paint(c, elapsed)
    raf = requestAnimationFrame(draw)
  }
  canvas.hidden = false
  draw(start)
}
