export function star(c, x, y, size) {
  c.save()
  c.translate(x, y)
  c.strokeStyle = '#ff4b06'
  c.lineWidth = size * 0.15
  c.lineCap = 'butt'
  for (let i = 0; i < 4; i++) {
    c.beginPath()
    c.moveTo(-size / 2, 0)
    c.lineTo(size / 2, 0)
    c.stroke()
    c.rotate(Math.PI / 4)
  }
  c.restore()
}
