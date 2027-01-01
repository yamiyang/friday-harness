const { chromium, webkit } = require('playwright')
const assert = require('node:assert/strict')
const url = process.env.SITE_URL || 'http://127.0.0.1:7846/website/'
const driver = process.argv[2] === 'webkit' ? webkit : chromium
;(async () => {
  const browser = await driver.launch()
  try {
    const live = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'no-preference',
    })
    live.setDefaultTimeout(6000)
    const liveErrors = []
    live.on('pageerror', (e) => liveErrors.push(e.message))
    await live.addInitScript(() => {
      window.wordmarks = {}
      for (const context of [CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D]) {
        if (!context) continue
        const draw = context.prototype.fillText
        context.prototype.fillText = function (text, ...args) {
          if (text === 'Friday' && this.font.includes('Times New Roman')) {
            window.wordmarks[this.font] = true
          }
          return draw.call(this, text, ...args)
        }
      }
    })
    await live.goto(url)
    await live.waitForSelector('#entrance:visible')
    await live.waitForSelector('#entrance', { state: 'hidden' })
    for (const key of ['brand', 'footer-brand'])
      assert.equal(await live.locator('[data-key=' + key + ']').textContent(), 'Friday')
    const fonts = await live.evaluate(() => Object.keys(window.wordmarks))
    assert.ok(fonts.filter((font) => font.includes('italic')).length >= 3, fonts.join(', '))
    // Verify the orange asterisk in the painted wordmarks, including the header and footer.
    for (const id of ['nav', 'home', 'footer']) {
      const orangePixels = await live.locator('#' + id).evaluate((canvas) => {
        const box = canvas.querySelector('[data-key$=brand]')?.dataset.bounds
        const [x, y, w, h] = box ? box.split(',').map(Number) : [80, 180, 560, 220]
        const rgba = canvas.getContext('2d').getImageData(x, y, w, h).data
        let count = 0
        for (let i = 0; i < rgba.length; i += 4)
          if (rgba[i] > 240 && rgba[i + 1] < 125 && rgba[i + 2] < 80) count++
        return count
      })
      assert.ok(orangePixels > (id === 'home' ? 400 : 10), 'Missing orange star in ' + id)
    }
    const navAlpha = () =>
      live.evaluate(
        () => document.querySelector('#nav').getContext('2d').getImageData(2, 44, 1, 1).data[3],
      )
    assert.equal(await navAlpha(), 0)
    await live.evaluate(() => window.scrollTo(0, 40))
    await live.waitForFunction(
      () =>
        document.querySelector('#nav').getContext('2d').getImageData(2, 44, 1, 1).data[3] === 255,
    )
    await live.evaluate(() => window.scrollTo(0, 0))
    await live.waitForFunction(
      () => document.querySelector('#nav').getContext('2d').getImageData(2, 44, 1, 1).data[3] === 0,
    )
    if ((await live.locator('#home').getAttribute('data-renderer')) === 'webgl') {
      const countLit = (previous) => {
        const c = document.querySelector('#home').getContext('2d')
        const data = c.getImageData(882, 515, 190, 60).data
        let lit = 0
        for (let i = 0; i < data.length; i += 4)
          if (data[i] > 155 && data[i + 1] < 150 && data[i + 2] < 110) lit++
        return previous === undefined ? lit : Math.abs(lit - previous) > 15
      }
      const display = () => live.evaluate(countLit)
      const level = await display()
      assert.ok(level > 100)
      await live.waitForFunction(countLit, level)
      await live.mouse.click(1089, 432)
      await live.waitForFunction(() => document.querySelector('#home').dataset.speed === '2')
      await live.mouse.click(1100, 690)
      await live.waitForFunction(() => document.querySelector('#home').dataset.power === 'off')
      assert.equal(await display(), 0)
      await live.mouse.click(1100, 690)
      await live.waitForFunction(() => document.querySelector('#home').dataset.power === 'on')
      assert.ok((await display()) > 100)
    }
    assert.deepEqual(liveErrors, [])
    await live.close()
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
    })
    phone.setDefaultTimeout(4500)
    await phone.goto(url)
    await phone.waitForSelector('#home[data-ready]')
    if ((await phone.locator('#home').getAttribute('data-renderer')) === 'webgl') {
      // Locate the device relative to the bottom of the hero, independent of text wrapping.
      const bottom = await phone
        .locator('#home')
        .evaluate((canvas) => canvas.getBoundingClientRect().bottom)
      await phone.touchscreen.tap(216, bottom - 241)
      await phone.waitForSelector('#home[data-speed="2"]')
      await phone.touchscreen.tap(221, bottom - 107)
      await phone.waitForSelector('#home[data-power="off"]')
      await phone.touchscreen.tap(120, bottom - 280)
      await phone.waitForSelector('#home[data-power="on"]')
    }
    await phone.close()

    console.log('Passed Muser entrance, expanding navigation and device interactions')
    for (const [width, height] of [
      [1440, 960],
      [1280, 800],
      [390, 844],
      [768, 1024],
      [320, 650],
      [1920, 1080],
    ]) {
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: width === 390 ? 2 : 1,
        reducedMotion: 'reduce',
      })
      page.setDefaultTimeout(4000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.url())
      })
      page.on('request', (r) => {
        if (['xhr', 'fetch', 'eventsource'].includes(r.resourceType())) errors.push(r.url())
      })
      page.on('websocket', (s) => errors.push(s.url()))
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (text) => (window.result = text) },
        }),
      )
      await page.goto(url)
      await page.waitForSelector('canvas#home[data-ready]')
      assert.equal(await page.locator('#entrance').isVisible(), false)
      const find = (id) => page.locator('[data-key="' + id + '"]')
      const content = (id) => page.locator('#' + id).textContent()
      const settle = () =>
        page.evaluate(
          () =>
            new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
        )
      const click = async (id) => {
        const el = find(id)
        await el.waitFor({ state: 'attached' })
        const pos = await el.evaluate((el) => {
          const c = el.closest('canvas')
          const [x, y, w, h] = el.dataset.bounds.split(',').map(Number)
          if (c.id !== 'nav')
            window.scrollBy(0, c.getBoundingClientRect().top + y + h / 2 - innerHeight / 2)
          const r = c.getBoundingClientRect()
          return { x: r.left + x + w / 2, y: r.top + y + h / 2 }
        })
        assert.ok(
          pos.x > 0 && pos.x < width && pos.y > 0 && pos.y < height,
          id + JSON.stringify(pos),
        )
        await page.mouse.click(pos.x, pos.y)
        await settle()
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      assert.match(await content('home'), /会高兴的 AI 生命体/)
      assert.match(await content('features'), /情绪与奖惩/)
      assert.match(await content('features'), /记忆索引/)
      assert.match(await content('features'), /入睡/)
      assert.match(await content('features'), /\+7\.0/)
      await click('pulse-repeat')
      assert.match(await content('features'), /\+4\.4/)
      await click('pulse-interrupted')
      assert.match(await content('features'), /−35\.0/)
      await click('pulse-delivered')
      assert.equal(await find('node-being').getAttribute('aria-pressed'), 'true')
      await click('language')
      assert.equal(await page.locator('html').getAttribute('lang'), 'en')
      assert.match(await content('home'), /An AI being that feels joy\./)
      await click('explode')
      await click('pin-being')
      assert.match(await content('features'), /Critic/)
      await click('rotate')
      assert.equal(await find('rotate').getAttribute('aria-pressed'), 'true')
      await click('rotate')
      if (width <= 800) {
        await click('menu')
        await page.keyboard.press('Escape')
        await settle()
        assert.equal(await find('menu').getAttribute('aria-expanded'), 'false')
        await click('menu')
      }
      await click('go-features')
      await click('node-chat')
      assert.match(await content('features'), /same local Being/)
      assert.match(await content('features'), /end-to-end encrypted/)
      await click('node-agent')
      assert.match(await content('features'), /kernel checks/)
      assert.match(await content('features'), /replay/i)
      assert.match(await content('features'), /Body/)
      assert.match(await content('features'), /state machine/)
      await click('node-being')
      assert.match(await content('features'), /Psyche/)
      assert.match(await content('features'), /Critic/)
      await click('try-being')
      assert.equal(await find('lab-being').getAttribute('aria-pressed'), 'true')
      await click('recall')
      assert.match(await content('demo'), /memory.read/)
      assert.match(await content('demo'), /Release checks/)
      assert.match(await content('demo'), /test report/)
      await click('lab-chat')
      await click('new-chat')
      assert.match(await content('demo'), /memory.read/)
      assert.doesNotMatch(await content('demo'), /memory.remember/)
      assert.match(await content('demo'), /test report/)
      assert.doesNotMatch(await content('demo'), /coffee|latte/i)
      await click('new-chat')
      assert.match(await content('demo'), /memory.remember/)
      await click('lab-agent')
      for (const key of ['being', 'chat', 'agent']) {
        await click('start-' + key)
        for (const variant of ['npm', 'scoped']) {
          await click('copy-' + variant)
          assert.equal(
            await page.evaluate(() => window.result),
            'npm install -g ' +
              (variant === 'npm' ? 'friday-' : '@kinyo/') +
              (key === 'agent' ? 'harness' : key) +
              '@next',
          )
        }
        await click('copy-install')
        const repository = { agent: 'friday-harness', being: 'friday-being', chat: 'friday' }[key]
        assert.match(
          await page.evaluate(() => window.result),
          new RegExp(repository + '[.]git\\ncd ' + repository),
        )
      }
      for (const [id, cmd, label] of [
        ['ssh', 'friday chat --ssh dev-server', 'SSH dev-server'],
        ['docker', 'friday chat --docker', 'Local Docker'],
        ['local', 'friday chat', 'LocalBody'],
      ]) {
        await click('demo-' + id)
        const log = await content('demo')
        for (const s of [
          cmd,
          label,
          '✦ Thinking…',
          'Preparing the manifest.',
          '↳ Tool',
          'fs.write → package.json?',
        ])
          assert.ok(log.includes(s), s)
        await click('deny')
        assert.match(await content('demo'), /denied/i)
        assert.doesNotMatch(await content('demo'), /written|↳ Result/)
        await click('replay')
        await click('approve')
        assert.match(await content('demo'), /↳ Result.*written.*● Friday.*package.json written/s)
        await click('run-' + id)
        await click('copy-run')
        assert.equal(await page.evaluate(() => window.result), cmd)
      }
      await page.evaluate(
        () =>
          (navigator.clipboard.writeText = async () => {
            throw Error()
          }),
      )
      await click('copy-init')
      assert.equal(
        await page.evaluate(() => window.getSelection().toString().trim()),
        'friday init',
      )
      assert.match(await content('quickstart'), /manually/)
      if (width === 1440) {
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await click('replay')
        await page.waitForFunction(
          () => !document.querySelector('#demo').textContent.includes('Preparing the manifest.'),
        )
        await page.waitForFunction(() =>
          document.querySelector('#demo').textContent.includes('Preparing the manifest.'),
        )
        await page.evaluate(() => window.scrollTo(0, 0))
        if ((await page.locator('#home').getAttribute('data-renderer')) === 'webgl') {
          const before = await page.locator('#home').screenshot()
          await page.mouse.move(980, 450)
          await page.mouse.down()
          await page.mouse.move(1250, 490, { steps: 5 })
          await page.mouse.up()
          await page.waitForFunction(
            () =>
              document.querySelector('[data-key=rotate]').getAttribute('aria-pressed') === 'true',
          )
          assert.notDeepEqual(await page.locator('#home').screenshot(), before)
        }
      }
      assert.deepEqual(errors, [])
      console.log('Passed', width)
      await page.close()
    }
    const test = await browser.newPage({
      viewport: { width: 1320, height: 810 },
      reducedMotion: 'reduce',
    })
    const issues = []
    test.on('pageerror', (e) => issues.push(e.message))
    await test.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (mode, ...args) {
        return mode === 'webgl2' ? null : get.call(this, mode, ...args)
      }
    })
    await test.goto(url)
    await test.waitForSelector('#home[data-ready]')
    const frame = async () =>
      test.locator('#home').evaluate((canvas) => {
        const c = canvas.getContext('2d')
        const { width: w, height: h } = canvas
        const data = c.getImageData(
          Math.floor(0.55 * w),
          Math.floor(0.24 * h),
          Math.floor(0.36 * w),
          Math.floor(0.5 * h),
        ).data
        const samples = []
        let paper = 0
        for (let i = 0; i < data.length; i += 52) {
          samples.push(data[i + 1])
          if (data[i + 1] > 150) paper++
        }
        return { samples, paper }
      })
    const a = await frame()
    assert.ok(a.paper > 800, 'device visible without WebGL')
    const press = async (key) => {
      const [x, y] = await test.locator('[data-key="' + key + '"]').evaluate((el) => {
        const [x, y, w, h] = el.dataset.bounds.split(',').map(Number)
        return [x + w / 2, y + h / 2]
      })
      await test.mouse.click(x, y)
      await test.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
      )
    }
    await press('explode')
    const b = await frame()
    await press('rotate')
    const c = await frame()
    // WebKit may dither canvas reads. Measure the fraction of visibly different pixels.
    const delta = (a, b) =>
      a.samples.filter((v, i) => Math.abs(v - b.samples[i]) > 8).length / a.samples.length
    for (const difference of [delta(a, b), delta(b, c), delta(a, c)])
      assert.ok(difference > 0.1, difference)
    await press('rotate')
    assert.ok(delta(a, await frame()) < 0.001, 'assembled view restored')
    await test.setViewportSize({ width: 1, height: 1 })
    await test.waitForTimeout(80)
    await test.setViewportSize({ width: 375, height: 790 })
    await test.waitForFunction(() => document.querySelector('#home').width === 375)
    await test.locator('[data-key=language]').evaluate((el) => el.focus())
    await test.keyboard.press('Enter')
    await test.waitForFunction(() => document.documentElement.lang === 'en')
    assert.deepEqual(issues, [])
    console.log('Passed pixel changes, fallback, resize and keyboard')
    await test.close()
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
