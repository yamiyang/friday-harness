import assert from 'node:assert/strict'
import { scriptedModel, virtualCluster } from '@friday/testkit'

const cluster = virtualCluster()
const scope = { tenant: 'demo', workspace: 'shop', principal: 'dev', session: 'issue-1', run: '1' }
const patch = { name: 'fs.write', args: { path: 'VERSION', content: '1.0.1' } }
const model = scriptedModel([
  { tool: { name: 'fs.read', args: { path: 'VERSION' } } },
  { tool: patch },
  { tool: { name: 'test.run', args: {} } },
  { chunks: ['Mock tests passed.'] },
])

const first = cluster.open(scope, {
  model,
  files: { VERSION: '1.0.0' },
  grants: ['fs.read', 'fs.write', 'test.run'],
})
const trace = ({ seq, fact }) => console.log(String(seq).padStart(2, '0'), fact.name)
first.subscribe(trace)
const pending = first.run('Bump the version and run the tests.')
assert.deepEqual(pending.approval, patch)
assert.equal(first.hands.revision, 0)
first.checkpoint()

cluster.clock.advance(100)
console.log('Lease expired. Restoring on worker B.')
const second = cluster.recover(scope)
second.subscribe(trace)
const result = second.approve('tool-2', patch)
assert.equal(result.status, 'completed')
assert.deepEqual(second.replay(), result)
assert.equal(second.hands.revision, 1)
model.assertConsumed()
console.log(result.output, 'Workspace revision', second.hands.revision)
