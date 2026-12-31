// Isolate one event in Friday Being's Psyche model. Hold the social, rest and
// recovery terms at zero. Exposure measures recent wins with the same strategy.
export function contribution(event, minutes) {
  const exposure = event === 'repeat' ? 3 : 0
  const gain = 1 - (0.75 * exposure) / (exposure + 3)
  const points = event === 'interrupted' ? -35 : 7 * gain
  return points * 2 ** (-minutes / 8)
}
