import { createHash, createPublicKey, randomBytes, verify, type JsonWebKey } from 'node:crypto'
import { headers } from './http.js'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const permission = 'chatgpt.tokens.use.direct'
const registration = 'dynamic_agent_client'

export function chatGPTAuthorization(transport: typeof fetch = fetch, now = Date.now) {
  const nonce = () => randomBytes(32).toString('base64url')
  function begin(host: string, redirect: string, issued?: string) {
    const url = new URL(issuer + '/api/accounts/authorize')
    const state = nonce()
    const oidc = nonce()
    const verifier = nonce()
    url.search = new URLSearchParams({
      client_id: issued ?? registration,
      ...(issued ? {} : { agent_name_hint: 'Friday' }),
      ext_agent_host_id: host,
      response_type: 'code',
      redirect_uri: redirect,
      scope: 'openid profile email offline_access resource.invoke ' + permission,
      resource,
      state,
      nonce: oidc,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString()
    return { url: url.href, state, nonce: oidc, verifier, redirect, issued }
  }
  async function read<T>(url: string, init?: RequestInit): Promise<T> {
    const signal = AbortSignal.timeout(20000)
    const response = await headers(transport(url, { ...init, signal, redirect: 'error' }), signal)
    if (!response.ok) throw Error('CHATGPT_AUTHORIZATION')
    return (await response.json()) as T
  }
  async function discovery() {
    const value = await read<{ issuer: string; token_endpoint: string; jwks_uri: string }>(
      issuer + '/.well-known/openid-configuration',
    )
    if (value.issuer !== issuer) throw Error('CHATGPT_DISCOVERY')
    return {
      token: official(value.token_endpoint),
      keys: official(value.jwks_uri),
    }
  }
  function official(value: string) {
    const url = new URL(value)
    if (url.origin !== issuer || url.username || url.password) throw Error('CHATGPT_DISCOVERY')
    return url.href
  }
  function credentials(
    value: {
      access_token: string
      refresh_token: string
      expires_in: number
      scope?: string
    },
    priorScope = '',
  ) {
    const scope = value.scope ?? priorScope
    if (
      !scope.split(/\s+/).includes(permission) ||
      !/^\S+$/.test(value.access_token ?? '') ||
      !/^\S+$/.test(value.refresh_token ?? '') ||
      !Number.isSafeInteger(value.expires_in) ||
      value.expires_in <= 0
    )
      throw Error('CHATGPT_PERMISSION')
    return {
      access: value.access_token,
      refresh: value.refresh_token,
      expires: now() + value.expires_in * 1000,
      scope,
    }
  }
  async function exchange(pending: ReturnType<typeof begin>, query: URLSearchParams) {
    const code = query.get('code')
    const client = query.get('client_id') ?? pending.issued
    if (
      query.get('state') !== pending.state ||
      query.has('error') ||
      !code ||
      !client ||
      client === registration ||
      (pending.issued && pending.issued !== client)
    )
      throw Error('CHATGPT_CALLBACK')
    const config = await discovery()
    const token = await read<Parameters<typeof credentials>[0] & { id_token: string }>(
      config.token,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: client,
          code,
          code_verifier: pending.verifier,
          redirect_uri: pending.redirect,
          resource,
        }),
      },
    )
    const saved = credentials(token)
    const [head, payload, signature, extra] = String(token.id_token).split('.')
    if (!head || !payload || !signature || extra !== undefined) throw Error('CHATGPT_IDENTITY')
    const header = JSON.parse(Buffer.from(head, 'base64url').toString())
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw Error('CHATGPT_IDENTITY')
    const jwks = await read<{ keys: (JsonWebKey & { kid: string })[] }>(config.keys)
    const key = jwks.keys.find((entry) => entry.kid === header.kid && entry.kty === 'RSA')
    if (
      !key ||
      !verify(
        'RSA-SHA256',
        Buffer.from(head + '.' + payload),
        createPublicKey({ key, format: 'jwk' }),
        Buffer.from(signature, 'base64url'),
      )
    )
      throw Error('CHATGPT_IDENTITY')
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    if (
      claims.iss !== issuer ||
      claims.aud !== client ||
      claims.nonce !== pending.nonce ||
      !Number.isSafeInteger(claims.exp) ||
      claims.exp <= now() / 1000 ||
      typeof claims.sub !== 'string' ||
      !claims.sub
    )
      throw Error('CHATGPT_IDENTITY')
    return {
      ...saved,
      client,
      subject: claims.sub,
      label: typeof claims.email === 'string' ? claims.email : claims.sub,
    }
  }
  async function refresh(client: string, refreshToken: string, scope: string) {
    const { token } = await discovery()
    return credentials(
      await read(token, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: client,
          refresh_token: refreshToken,
          resource,
        }),
      }),
      scope,
    )
  }
  async function models(access: string) {
    const result = await read<{ data: { id: string }[] }>(resource + '/models', {
      headers: { Authorization: 'Bearer ' + access },
    })
    return result.data
      .map(({ id }: { id: string }) => id)
      .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
  }
  return { begin, exchange, refresh, models }
}
