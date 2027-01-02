export const MAX_FILE = 24576
export const MAX_READ = 1048576

export function relativePath(path: string, allowDot = false) {
  if (allowDot && path === '.') return true
  if (!path || path.length > 1024 || /[\\\x00-\x1f]/.test(path)) return false
  return path.split('/').every((part) => part && part !== '.' && part !== '..')
}

export function clipText(text: string, cap: number) {
  if (text.length <= cap) return text
  let end = cap
  const code = text.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end--
  return text.slice(0, end)
}

export function numberedRange(content: string, offset: number, limit: number) {
  const lines = content.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (!lines.length) return '[no lines]'
  if (offset > lines.length) return `[offset ${offset} is beyond end of file (${lines.length} lines)]`
  const shown = lines.slice(offset - 1, offset - 1 + limit)
  const end = offset + shown.length - 1
  const result = shown.map((line, index) => `${offset + index}| ${line}`)
  if (end < lines.length)
    result.push(`[lines ${offset}-${end} of ${lines.length}; use offset=${end + 1} to continue]`)
  return result.join('\n')
}

export type EditResult =
  | { ok: true; content: string }
  | { ok: false; code: 'NO_MATCH' | 'AMBIGUOUS_MATCH' }

export function editText(
  content: string,
  oldText: string,
  newText: string,
  replaceAll: boolean,
): EditResult {
  const first = content.indexOf(oldText)
  if (first === -1) return { ok: false, code: 'NO_MATCH' }
  if (!replaceAll) {
    if (content.indexOf(oldText, first + oldText.length) !== -1)
      return { ok: false, code: 'AMBIGUOUS_MATCH' }
    return {
      ok: true,
      content: content.slice(0, first) + newText + content.slice(first + oldText.length),
    }
  }
  let result = ''
  let from = 0
  for (;;) {
    const at = content.indexOf(oldText, from)
    if (at === -1) break
    result += content.slice(from, at) + newText
    from = at + oldText.length
  }
  return { ok: true, content: result + content.slice(from) }
}

export type PatchLine = { type: ' ' | '-' | '+'; text: string; noNewline?: boolean }
export type PatchHunk = {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: PatchLine[]
}
export type ParsedPatch = { path: string; hunks: PatchHunk[] }

function headerPath(value: string, prefix: string) {
  if (value === '/dev/null') return undefined
  const path = value.startsWith(prefix) ? value.slice(2) : value
  return relativePath(path) ? path : undefined
}

export function parsePatch(patch: string): { ok: true; patch: ParsedPatch } | { ok: false } {
  const raw = patch.split('\n')
  if (raw.at(-1) === '') raw.pop()
  const hunks: PatchHunk[] = []
  let oldHeader: string | undefined
  let newHeader: string | undefined
  let current: PatchHunk | undefined
  let last: PatchLine | undefined
  for (const line of raw) {
    if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(line)
      if (!match) return { ok: false }
      const oldStart = Number(match[1])
      const oldCount = match[2] === undefined ? 1 : Number(match[2])
      const newStart = Number(match[3])
      const newCount = match[4] === undefined ? 1 : Number(match[4])
      if (oldStart < 1 || newStart < 1) return { ok: false }
      current = { oldStart, oldCount, newStart, newCount, lines: [] }
      hunks.push(current)
      last = undefined
      continue
    }
    if (!current) {
      if (line.startsWith('--- ')) {
        if (oldHeader !== undefined) return { ok: false }
        oldHeader = line.slice(4).trim()
      } else if (line.startsWith('+++ ')) {
        if (newHeader !== undefined) return { ok: false }
        newHeader = line.slice(4).trim()
      }
      continue
    }
    if (line.startsWith('\\ ')) {
      if (!last) return { ok: false }
      last.noNewline = true
      continue
    }
    if (!line) return { ok: false }
    const type = line[0]
    if (type !== ' ' && type !== '-' && type !== '+') return { ok: false }
    last = { type, text: line.slice(1) }
    current.lines.push(last)
  }
  if (!oldHeader || !newHeader || !hunks.length) return { ok: false }
  const oldPath = headerPath(oldHeader, 'a/')
  const newPath = headerPath(newHeader, 'b/')
  if (!oldPath || !newPath || oldPath !== newPath) return { ok: false }
  for (const hunk of hunks) {
    const oldLines = hunk.lines.filter((line) => line.type !== '+').length
    const newLines = hunk.lines.filter((line) => line.type !== '-').length
    if (oldLines !== hunk.oldCount || newLines !== hunk.newCount) return { ok: false }
  }
  return { ok: true, patch: { path: newPath, hunks } }
}

export function applyPatch(
  content: string,
  patch: ParsedPatch,
): { ok: true; content: string } | { ok: false } {
  const trailing = content.endsWith('\n')
  const lines = content === '' ? [] : content.split('\n')
  if (content !== '' && trailing) lines.pop()
  const output: string[] = []
  let cursor = 0
  for (const hunk of patch.hunks) {
    const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1
    if (start < cursor || start > lines.length) return { ok: false }
    for (let index = cursor; index < start; index++) output.push(lines[index]!)
    let at = start
    for (const line of hunk.lines) {
      if (line.type === '+') {
        output.push(line.text)
        continue
      }
      if (lines[at] !== line.text) return { ok: false }
      if (line.type === ' ') output.push(line.text)
      at++
    }
    cursor = at
  }
  for (let index = cursor; index < lines.length; index++) output.push(lines[index]!)
  const lastHunk = patch.hunks.at(-1)!
  const lastLine = lastHunk.lines.at(-1)
  const noNewline = lastLine?.noNewline === true && lastLine.type !== '-'
  const endsWithNewline = noNewline ? false : trailing
  return {
    ok: true,
    content: output.join('\n') + (output.length && endsWithNewline ? '\n' : ''),
  }
}

export function globValid(pattern: string) {
  if (!pattern || pattern.length > 1024 || /[\\\x00-\x1f]/.test(pattern)) return false
  if (pattern.startsWith('/')) return false
  return pattern.split('/').every((part) => part && part !== '.' && part !== '..')
}

export function globRegExp(pattern: string) {
  let out = '^'
  for (let index = 0; index < pattern.length; index++) {
    const ch = pattern[index]!
    if (ch === '*') {
      if (pattern[index + 1] === '*') {
        index++
        if (pattern[index + 1] === '/') {
          index++
          out += '(.*/)?'
        } else out += '.*'
      } else out += '[^/]*'
    } else if (ch === '?') out += '[^/]'
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(out + '$')
}
