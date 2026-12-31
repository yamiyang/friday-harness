export const encodeEvent = (data: string) => 'data: ' + data + '\n\n'

/** An event that is cut off by the end of the connection is dropped, as the format requires. */
export async function* decodeEvents(
  chunks: AsyncIterable<Uint8Array>,
  limit: number,
): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let rest = ''
  let data: string[] = []
  let size = 0
  for await (const chunk of chunks) {
    // A trailing CR may be the first half of a CRLF, so it stays in the remainder.
    const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r\n|\n|\r(?!$)/)
    rest = lines.pop()!
    for (const line of lines) {
      if (line === '') {
        if (data.length) yield data.join('\n')
        data = []
        size = 0
      } else if (/^data(:|$)/.test(line)) {
        data.push(line.slice(5).replace(/^ /, ''))
        size += line.length
      }
    }
    if (rest.length + size > limit) throw Error('BODY_TOO_LARGE')
  }
}
