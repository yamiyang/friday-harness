// This example can make billable requests. Only the model uses the network.
import { createFriday } from '@friday/agent'

const { FRIDAY_BASE_URL: baseURL, FRIDAY_API_KEY: apiKey, FRIDAY_MODEL: model } = process.env
if (!baseURL || !apiKey || !model) {
  console.error('Set FRIDAY_BASE_URL, FRIDAY_API_KEY and FRIDAY_MODEL before running this example.')
  process.exit(1)
}

const friday = createFriday({
  baseURL,
  apiKey,
  model,
  stream: process.env.FRIDAY_STREAM === '1',
  tokenParameter: process.env.FRIDAY_TOKEN_PARAMETER,
  limits: { steps: 3 },
})

const result = await friday.run('Explain what a write-ahead log protects against in one sentence.')
if (result.status === 'completed') console.log(result.output)
else {
  console.error('Friday failed', result.output)
  process.exitCode = 1
}
