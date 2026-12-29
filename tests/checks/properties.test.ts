import { test, expect } from 'vitest'
import fc from 'fast-check'
import { initial, decide, evolve } from '@friday/kernel'
import { scopeKey, type Command, type Reply } from '@friday/protocol'

test('property: step and token reservations are bounded, terminal states cannot reopen', () => {
  fc.assert(
    fc.property(fc.nat(8), fc.nat(12), fc.nat(12), (steps, tokens, reserve) => {
      const original = initial()
      const s = evolve(
        original,
        decide(original, {
          type: 'start',
          user: 'task',
          manifest: { skills: [], versions: {}, digest: '1', tools: [] },
          limits: { steps, tokens, reserve, retries: 1, context: 1000 },
        }),
      )
      expect(s.step).toBeLessThanOrEqual(steps)
      expect(s.used + s.reserved).toBeLessThanOrEqual(tokens)
      expect(original).toEqual(initial())
      const end = s.status === 'failed' ? s : evolve(s, decide(s, { type: 'cancel' }))
      expect(() => decide(end, { type: 'resume' })).toThrow('TERMINAL')
    }),
    { seed: 4321, numRuns: 250 },
  )
})
test('property: scope keys separate arbitrary nonempty names and delimiters', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (x, y) => {
      const s = { tenant: 'a' + x, workspace: 'w' + y, principal: 'user', session: 's', run: 'r' }
      expect(scopeKey(s)).not.toEqual(
        scopeKey({ ...s, tenant: s.tenant + 'w', workspace: 'v' + y }),
      )
    }),
    { seed: 1122, numRuns: 200 },
  )
})
// @ts-expect-error a tool decision must carry an action
const badReply: Reply = { kind: 'tool' }
// @ts-expect-error approvals bind both ID and exact arguments
const badApproval: Command = { type: 'approve', id: 'tool-1' }
void [badReply, badApproval]
