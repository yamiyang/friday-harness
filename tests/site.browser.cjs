const { chromium, webkit } = require('playwright'),
  assert = require('node:assert/strict')
;(async () => {
  const commands = {
    local: 'friday chat',
    docker: 'friday chat --docker',
    ssh: 'friday chat --ssh dev-server',
  }
  const driver = process.argv[2] === 'webkit' ? webkit : chromium
  const browser = await driver.launch()
  try {
    for (const [width, height] of [
      [1440, 960],
      [1280, 800],
      [390, 844],
      [768, 1024],
      [320, 650],
      [1920, 1080],
    ]) {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: 'reduce',
      })
      const page = await context.newPage()
      page.setDefaultTimeout(6000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.url())
      })
      await page.addInitScript(() =>
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (text) => (window.result = text) },
        }),
      )
      await page.goto(process.env.SITE_URL || 'http://127.0.0.1:7846/website/')
      page.on('request', (request) => {
        if (['xhr', 'fetch', 'eventsource'].includes(request.resourceType()))
          errors.push(request.url())
      })
      page.on('websocket', (socket) => errors.push(socket.url()))
      await page.evaluate(() => document.fonts.ready)

      assert.match(await page.title(), /Friday/)
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      if (width < 740) {
        await page.locator('#menu').click()
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'false')
        await page.locator('#menu').click()
        await page.locator('nav a[href="#features"]').click()
        assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'false')
      }
      await page.locator('a[href="#demo"]').first().click()
      for (const area of ['#demo', '#quickstart']) {
        const choices = page.locator(area + ' [data-mode]')
        assert.deepEqual(await choices.allTextContents(), ['Local', 'Docker', 'SSH'])
        assert.equal(await choices.first().getAttribute('aria-pressed'), 'true')
      }
      const status = page.locator('.thinking .progress')
      assert.match(await page.locator('.thinking').innerText(), /Preparing the manifest[.]/)
      assert.equal(await status.evaluate((node) => node.getAnimations().length), 0)
      const colors = await page
        .locator('.thinking, .tool-label, .auth')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color))
      assert.equal(new Set(colors).size, 3)
      assert.equal(await page.locator('#arg').textContent(), '')
      assert.equal(await page.locator('#target').textContent(), 'LocalBody')
      assert.equal(await page.locator('[data-example]:visible').textContent(), commands.local)
      for (const key of ['ssh', 'docker', 'local']) {
        await page.locator('#demo [data-mode=' + key + ']').click()
        assert.equal(
          (await page.locator('.cmd').textContent()).trim().replace(/\s+/g, ' '),
          '$ ' + commands[key],
        )
        assert.equal(
          await page.locator('#where').textContent(),
          { local: 'LocalBody', docker: 'Local Docker', ssh: 'SSH dev-server' }[key],
        )
        const outcome = page.locator('#outcome')
        assert.equal(await outcome.textContent(), '')
        await page.locator('[data-answer=deny]').click()
        assert.match(await outcome.innerText(), /denied/i)
        assert.doesNotMatch(await outcome.textContent(), /Result|written|● Friday/)
        await page.locator('#replay').click()
        assert.equal(await outcome.textContent(), '')
        await page.locator('[data-answer=approve]').click()
        assert.match(
          await outcome.innerText(),
          /↳ Result\s+written\s+● Friday.*package\.json written/i,
        )
        const resultColor = await outcome
          .locator('.result')
          .evaluate((node) => getComputedStyle(node).color)
        assert.notEqual(resultColor, await outcome.evaluate((node) => getComputedStyle(node).color))
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      }
      if (width === 1440) {
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.locator('#replay').click()
        const frames = await status.evaluate((node) => {
          const [animation] = node.getAnimations()
          animation.pause()
          const { delay, duration } = animation.effect.getComputedTiming()
          return [0, 0.5, 1].map((progress) => {
            animation.currentTime = delay + progress * duration
            return getComputedStyle(node).clipPath
          })
        })
        assert.equal(new Set(frames).size, 3)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        assert.equal(await page.locator('#outcome').textContent(), '')
      }
      await page.locator('.intro a[href="#quickstart"]').first().click()
      for (const key of ['ssh', 'docker', 'local']) {
        await page.locator('#quickstart [data-mode=' + key + ']').click()
        await page.locator('#quickstart [data-copy]').last().click()
        assert.equal(await page.evaluate(() => window.result), commands[key])
      }
      await page.locator('[data-copy]').first().click()
      assert.match(
        await page.evaluate(() => window.result),
        /install -g --ignore-scripts https:.*fridai.tgz$/,
      )
      await page.evaluate(() => {
        navigator.clipboard.writeText = async () => {
          throw new Error('Permission denied')
        }
      })
      await page.locator('[data-copy]').nth(1).click()
      assert.equal(
        await page.evaluate(() => window.getSelection().toString().trim()),
        'friday init',
      )
      assert.match(await page.locator('#notice').textContent(), /manually/)
      assert.deepEqual(errors, [])
      console.log('passed', width)
      await context.close()
    }
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
