import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { bearer, bindingKey, createWorker, type Binding } from './worker.js'
import { startDocker } from './docker.js'
import { launch } from './shell.js'

type Env = Record<string, string | undefined>
const runner = (args: string[], signal: AbortSignal) => launch('docker', args, { signal })
function docker(args: string[]) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'docker',
      args,
      {
        env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
        shell: false,
        timeout: 30000,
        maxBuffer: 24576,
        encoding: 'utf8',
      },
      (error, value) => (error ? reject(Error('DOCKER_ERROR')) : resolve(value)),
    )
  })
}

export function settings(env: Env) {
  const scope = JSON.parse(env.FRIDAY_BODY_SCOPE!) as Binding
  bindingKey(scope)
  const token = env.FRIDAY_BODY_TOKEN!
  bearer(token)
  return { scope, token }
}

export async function serveDocker(env: Env) {
  const port = Number(env.FRIDAY_BODY_PORT ?? 8787)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('INVALID_BODY_PORT')
  const options = settings(env)
  const box = await startDocker(env.FRIDAY_BODY_IMAGE!, docker, runner)
  const dispatch = createWorker({ ...options, box, exec: env.FRIDAY_BODY_EXEC === '1' })
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/v1/body' ||
        req.headers['content-type'] !== 'application/json'
      )
        throw Error()
      const chunks: Buffer[] = []
      let size = 0
      for await (const part of req) {
        size += part.length
        if (size > 196608) throw Error()
        chunks.push(part)
      }
      const reply = dispatch(
        req.headers.authorization ?? '',
        JSON.parse(Buffer.concat(chunks).toString()),
      )
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(reply))
    } catch {
      res.writeHead(403)
      res.end('DENIED')
    }
  })
  server.maxConnections = 32
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
  } catch (error) {
    await box.close()
    throw error
  }
  return {
    port,
    async close() {
      server.close()
      server.closeAllConnections()
      await box.close()
    },
  }
}

const alpine = 'alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f'
async function defaultImage() {
  const inspect = () => docker(['image', 'inspect', '--format', '{{.Id}}', alpine])
  try {
    return (await inspect()).trim()
  } catch {
    await docker(['pull', '--quiet', alpine])
    return (await inspect()).trim()
  }
}
export async function startSession({
  scope,
  image,
  exec,
}: {
  scope: Binding
  image?: string
  exec?: boolean
}) {
  bindingKey(scope)
  const token = crypto.randomUUID()
  const box = await startDocker(image ?? (await defaultImage()), docker, runner)
  const worker = createWorker({ box, token, scope, exec })
  return { dispatch: (msg: unknown) => worker(bearer(token), msg), close: box.close }
}
