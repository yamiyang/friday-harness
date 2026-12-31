import { readFileSync, writeFileSync } from 'node:fs'
const text = (file) => readFileSync('website/' + file, 'utf8')
const data = (file, mime) =>
  'data:' + mime + ';base64,' + readFileSync('website/assets/' + file).toString('base64')
const css = text('style.css').replace(/assets\/(geist(?:-mono)?\.woff2)/g, (_, file) =>
  data(file, 'font/woff2'),
)
const scripts = ['app.js'].map(
  (path) => '<script>' + text(path).replaceAll('</script', '<\\/script') + '</script>',
)
const credits = ['credits.txt', 'geist-license.txt', 'geist-mono-license.txt']
  .map((file) => text('assets/' + file))
  .join('\n')
const html = text('index.html')
  .replace(/<link rel="preload"[^>]+>/, '')
  .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + css + '</style>')
  .replace(/<script defer[^>]+><\/script>/g, '')
  .replace(/assets\/mark.svg/g, () => data('mark.svg', 'image/svg+xml'))
  .replace(/assets\/(\w+\.webp)/g, (_, file) => data(file, 'image/webp'))
  .replace(
    '</body>',
    () => scripts.join('\n') + '\n<!--\n' + credits.replaceAll('--', '- -') + '\n-->\n</body>',
  )
writeFileSync(process.argv[2], html)
