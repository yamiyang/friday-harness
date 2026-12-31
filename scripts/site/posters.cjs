// Bundle the same Muser Three component in isolation. Keep the exporter out of the public site.
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { writeFileSync } = require('node:fs')
const root = resolve(process.argv[2])
const three = root + '/packages/muser-three'
const tool = createRequire(three + '/package.json')
const { chromium } = tool('playwright')
const { outputFiles } = tool('esbuild').buildSync({
  entryPoints: ['scripts/site/machine.js'],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'scene',
  alias: { 'muser-three': three + '/src/index.ts', muser: root + '/dist/index.js' },
  nodePaths: [three + '/node_modules'],
})
async function run() {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2 })
    await page.addScriptTag({ content: outputFiles[0].text })
    const images = await page.evaluate(async () => {
      const device = scene.createInstrument(() => {})
      const output = document.createElement('canvas')
      output.width = output.height = 1200
      const c = output.getContext('2d')
      const images = {}
      for (const [name, state] of [
        ['front', scene.resting],
        ['split', { yaw: -0.29, pitch: 0.2, split: 1 }],
        ['back', { ...scene.resting, yaw: Math.PI - 0.54 }],
      ]) {
        await device.change(state)
        c.clearRect(0, 0, 1200, 1200)
        c.drawImage(device.frame, 0, 0, 1200, 1200)
        if (!c.getImageData(600, 600, 1, 1).data[3]) throw Error('Empty ' + name)
        images[name] = output.toDataURL('image/webp', 0.94).split(',')[1]
      }
      device.destroy()
      return images
    })
    for (const [name, bytes] of Object.entries(images))
      writeFileSync('website/assets/' + name + '.webp', Buffer.from(bytes, 'base64'))
  } finally {
    await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
