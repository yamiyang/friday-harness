const menu = document.querySelector('#menu')
const navigation = document.querySelector('#navigation')
function setMenu(open) {
  navigation.classList.toggle('open', open)
  menu.setAttribute('aria-expanded', String(open))
}
document.addEventListener('click', (event) => {
  setMenu(menu.contains(event.target) && !navigation.classList.contains('open'))
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && navigation.classList.contains('open')) {
    setMenu(false)
    menu.focus()
  }
})

const demo = document.querySelector('#demo')
const review = document.querySelector('#review')
const outcome = document.querySelector('#outcome')
const approved = document.querySelector('#approved')
const replay = document.querySelector('#replay')
function restart() {
  review.hidden = false
  outcome.textContent = ''
  demo.classList.remove('running')
  // Restart the staggered transcript even when replaying the same destination.
  void demo.offsetWidth
  demo.classList.add('running')
}
replay.addEventListener('click', restart)
document.querySelector('a[href="#demo"]').addEventListener('click', restart)
for (const button of review.querySelectorAll('button')) {
  button.addEventListener('click', () => {
    const denied = button.dataset.answer === 'deny'
    review.hidden = true
    outcome.classList.toggle('denied', denied)
    if (denied) outcome.textContent = 'Write denied. No files changed.'
    else outcome.replaceChildren(approved.content.cloneNode(true))
    replay.focus({ preventScroll: true })
  })
}

const targets = {
  local: 'LocalBody',
  docker: 'Local Docker',
  ssh: 'SSH dev-server',
}
for (const group of document.querySelectorAll('.switches')) {
  const buttons = group.querySelectorAll('[data-mode]')
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const option of buttons) option.setAttribute('aria-pressed', String(option === button))
      const mode = button.dataset.mode
      if (demo.contains(group)) {
        const command = document.querySelector('[data-example="' + mode + '"]').textContent.trim()
        document.querySelector('#arg').textContent = command.slice('friday chat'.length).trim()
        document.querySelector('#target').textContent = targets[mode]
        document.querySelector('#where').textContent = targets[mode]
        restart()
      } else {
        for (const item of document.querySelectorAll('[data-example], [data-note]')) {
          item.hidden = (item.dataset.example || item.dataset.note) !== mode
        }
      }
    })
  }
}

const notice = document.querySelector('#notice')
let timeout
let previous
function resetNotice() {
  notice.textContent = ''
  previous?.setAttribute('href', '#copy')
}
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const code = button.parentElement.querySelector('code:not([hidden])')
    clearTimeout(timeout)
    resetNotice()
    try {
      await navigator.clipboard.writeText(code.textContent.trim())
      previous = button.querySelector('use')
      previous.setAttribute('href', '#tick')
      notice.textContent = 'Command copied'
    } catch {
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      notice.textContent = 'Command selected. Copy it manually.'
    }
    timeout = setTimeout(resetNotice, 2200)
  })
}
