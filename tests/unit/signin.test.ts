import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { chatGPTAuthorization } from '@friday/provider-compatible'

const issuer = 'https://auth.openai.com'
const callback = 'http://127.0.0.1:1455/auth/callback'
const scope = 'openid offline_access chatgpt.tokens.use.direct'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const now = 1_000
const access = { access_token: 'mock', refresh_token: 'refresh', expires_in: 3600 }

function fixture() {
  const jwt = (claims: Record<string, unknown>, header = { alg: 'RS256', kid: 'key' }) => {
    const body =
      b64(header) + '.' + b64({ iss: issuer, aud: 'issued', exp: 60, sub: 'account', ...claims })
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')
  }
  const transport = vi.fn<typeof fetch>()
  const auth = chatGPTAuthorization(transport, () => now)
  const pending = auth.begin('urn:uuid:mock', callback)
  const query = new URLSearchParams({ state: pending.state, client_id: 'issued', code: 'code' })
  const discovery = { issuer, token_endpoint: issuer + '/oauth/token', jwks_uri: issuer + '/keys' }
  const creds = {
    ...access,
    scope,
    id_token: jwt({ nonce: pending.nonce, email: 'mock@example.test' }),
  }
  const keys = { keys: [{ kid: 'key', ...publicKey.export({ format: 'jwk' }) }] }
  const reply = (...payloads: unknown[]) => {
    for (const payload of payloads) transport.mockResolvedValueOnce(Response.json(payload))
  }
  return { jwt, transport, auth, pending, query, discovery, creds, keys, reply }
}

test('register with PKCE, verify the signed identity and refresh without exposing tokens to model discovery', async () => {
  const f = fixture()
  const url = new URL(f.pending.url)
  expect(url.origin + url.pathname).toBe(issuer + '/api/accounts/authorize')
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: 'dynamic_agent_client',
    agent_name_hint: 'Friday',
    nonce: f.pending.nonce,
    state: f.pending.state,
    redirect_uri: callback,
    code_challenge_method: 'S256',
  })
  expect(url.searchParams.get('code_challenge')).not.toBe(f.pending.verifier)
  f.reply(f.discovery, f.creds, f.keys)
  expect(await f.auth.exchange(f.pending, f.query)).toEqual({
    access: 'mock',
    refresh: 'refresh',
    expires: 3601000,
    scope,
    client: 'issued',
    subject: 'account',
    label: 'mock@example.test',
  })
  expect(Object.fromEntries(f.transport.mock.calls[1]![1]?.body as URLSearchParams)).toMatchObject({
    grant_type: 'authorization_code',
    redirect_uri: callback,
    client_id: 'issued',
    code_verifier: f.pending.verifier,
  })
  f.reply(
    f.discovery,
    { ...access, refresh_token: 'rotated' },
    { data: [{ id: 'model' }, { id: 0 }, { id: '' }] },
  )
  expect(await f.auth.refresh('issued', 'refresh', scope)).toMatchObject({ refresh: 'rotated' })
  expect(await f.auth.models('mock')).toEqual(['model'])
  expect(f.transport.mock.calls.at(-1)).toMatchObject([
    'https://api.openai.com/v1/models',
    { headers: { Authorization: 'Bearer mock' }, redirect: 'error' },
  ])
})

test('reuse the issued registration, reject wrong callbacks before accessing the network', async () => {
  const f = fixture()
  const known = f.auth.begin('urn:uuid:mock', callback, 'issued')
  expect(new URL(known.url).searchParams.get('agent_name_hint')).toBeNull()
  for (const query of [
    { state: 'wrong', code: 'c' },
    { state: known.state, error: 'access_denied', code: 'c' },
    { state: known.state },
    { state: known.state, code: 'c', client_id: 'wrong' },
  ])
    await expect(
      f.auth.exchange(
        known,
        new URLSearchParams(
          Object.entries(query).map(([key, value]) => [key, String(value)] as [string, string]),
        ),
      ),
    ).rejects.toThrow('CHATGPT_CALLBACK')
  await expect(
    f.auth.exchange(f.pending, new URLSearchParams({ state: f.pending.state, code: 'c' })),
  ).rejects.toThrow('CHATGPT_CALLBACK')
  await expect(
    f.auth.exchange(
      f.pending,
      new URLSearchParams({ state: f.pending.state, code: 'c', client_id: 'dynamic_agent_client' }),
    ),
  ).rejects.toThrow('CHATGPT_CALLBACK')
  expect(f.transport).not.toHaveBeenCalled()
  f.reply(f.discovery, { ...f.creds, id_token: f.jwt({ nonce: known.nonce }) }, f.keys)
  expect(
    await f.auth.exchange(known, new URLSearchParams({ state: known.state, code: 'c' })),
  ).toMatchObject({ label: 'account' })
})

test('reject untrusted discovery, HTTP errors and incomplete grants', async () => {
  const f = fixture()
  for (const discovery of [
    { ...f.discovery, issuer: 'wrong' },
    { ...f.discovery, jwks_uri: 'https://else.test/keys' },
  ]) {
    f.reply(discovery)
    await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_DISCOVERY')
  }
  f.transport.mockResolvedValueOnce(new Response(null, { status: 401 }))
  await expect(f.auth.models('mock')).rejects.toThrow('CHATGPT_AUTHORIZATION')
  for (const invalid of [
    { scope: undefined },
    { access_token: undefined },
    { refresh_token: undefined },
    { access_token: 'bad token' },
    { refresh_token: 'bad token' },
    { expires_in: 0 },
    { expires_in: 1.5 },
  ]) {
    f.reply(f.discovery, { ...f.creds, ...invalid })
    await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_PERMISSION')
  }
})

test('reject identity claims, unexpected signing headers, unknown keys and invalid signatures', async () => {
  const f = fixture()
  for (const claims of [
    { nonce: 'other' },
    { iss: 'other' },
    { aud: 'another-client' },
    { exp: 1 },
    { exp: '60' },
    { sub: '' },
    { sub: 123 },
  ]) {
    f.reply(
      f.discovery,
      { ...f.creds, id_token: f.jwt({ nonce: f.pending.nonce, ...claims }) },
      f.keys,
    )
    await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_IDENTITY')
  }
  for (const id_token of [
    '',
    'e30',
    'e30.e30',
    'e30.e30.e30.extra',
    f.jwt({}, { alg: 'none', kid: 'key' }),
    f.jwt({}, { alg: 'RS256' } as { alg: string; kid: string }),
  ]) {
    f.reply(f.discovery, { ...f.creds, id_token })
    await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_IDENTITY')
  }
  for (const key of [
    { kid: 'wrong', kty: 'RSA' },
    { kid: 'key', kty: 'EC' },
  ]) {
    f.reply(f.discovery, f.creds, { keys: [key] })
    await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_IDENTITY')
  }
  f.reply(
    f.discovery,
    { ...f.creds, id_token: f.creds.id_token.replace(/\.[^.]+$/, '.YWJj') },
    f.keys,
  )
  await expect(f.auth.exchange(f.pending, f.query)).rejects.toThrow('CHATGPT_IDENTITY')
})
