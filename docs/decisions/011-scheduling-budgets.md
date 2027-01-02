# ADR 011 · Turn queue and proactive budgets

**Accepted** · Applies to `@friday/agent` and the `@kinyo/harness` SDK.

## Context

A host such as Friday Being receives work from several sources. An A2A private
message, a group mention or an owner message needs attention quickly. Ordinary
group polling and subconscious work can wait. Being should submit pending work
to Harness instead of keeping its own version counters or dirty flags and
running overlapping turns for the same agent.

A long turn also needs explicit step, wall-clock and token budgets. The model
should be reminded before a budget runs out so it can finish its answer. A hard
stop at the threshold would discard useful work. Reminders must reach the model
without becoming part of the user-visible answer or the conversation archive.

## Decision

### Priority queue

`@friday/agent` exports `createTurnQueue(options)`. A job names an `id`, an
`agent`, a `priority` (`low`, `normal`, `urgent`, default `normal`) and a
`run(signal)` function. The queue returns a handle with the eventual result,
current state and a `cancel()` method.

- **Ordering.** Pending jobs start in descending priority order and FIFO within
  one priority. At most one job runs per agent at a time. The default global
  concurrency is unlimited; `concurrency` can cap how many agents run at once.
- **Enqueue and duplicates.** Enqueue never starts work synchronously. Enqueuing
  an `id` that is still pending or running returns the existing handle, so a
  duplicate delivery cannot run twice. A settled id may be used again.
- **Preemption.** When a pending job has a strictly higher priority than a
  running job for the same agent, or than a running job occupying a full global
  concurrency slot, the queue aborts the running job's signal and requeues it
  after its current attempt settles. The preempted job keeps its original
  handle, priority and queue position. A job can opt out with
  `preemptible: false`, and the queue can disable preemption with `preempt:
false`. A job that finishes normally before noticing the abort completes
  instead of running again.
- **Cancellation.** Cancelling a pending job removes it. Cancelling a running
  job aborts its signal and settles its handle as cancelled immediately. Its
  agent slot stays occupied until the underlying `run` promise settles, so a
  cancelled job cannot overlap a replacement. Cancellation is cooperative: a
  job that ignores the signal still occupies its slot until it returns.
- **Failures.** A thrown error settles only that job with `failed`; other jobs
  continue. No job is dropped except by explicit cancellation.
- **Events.** An optional `onEvent` callback observes enqueued, started,
  preempted, requeued, cancelled and settled transitions. Observer failures are
  ignored and cannot change scheduling.

Being maps its sources to priorities: `urgent` for A2A private messages, group
mentions and owner messages; `normal` for ordinary direct work; `low` for
ordinary group polling and subconscious work. Being passes the queue signal to
`session.send(user, review, images, signal)`; the fourth argument is optional
and cancels the active turn when aborted.

### Proactive budgets

`RunOptions` accepts an opt-in `budget` object:

```ts
interface BudgetOptions {
  steps?: number
  timeMs?: number
  tokens?: number
  /** Fractions of a budget consumed at which to remind the model once. */
  thresholds?: readonly number[] // default [0.8, 0.9]
}
```

- `steps` and `tokens` set the kernel's step and output-token limits. `timeMs`
  sets the turn's wall-clock limit. They map onto the existing `limits` and
  `turnTimeoutMs` fields; setting the same field to different values throws
  `AMBIGUOUS_BUDGET`. Without `budget`, existing behavior and defaults are
  unchanged.
- Before each model request, the agent compares the current step count, used
  plus reserved tokens, and elapsed time against each budget. When a threshold
  is crossed for the first time, the reminder is appended to the request's
  system input (`ChatInput.system`) and emitted once as a `system` agent event.
  Each threshold fires at most once per turn. If one request crosses several
  thresholds or budgets, they are combined into one system message.
- The reminder is not written to `state.output`, the tool history, the
  conversation archive or later turns. Displaying a `system` event remains the
  host's responsibility; an observer failure cannot stop the turn.
- Reminders never relax or bypass a budget. Exhaustion still stops the turn:
  the kernel ends with `step_limit_reached` or `budget_exhausted`, and the time
  limit cancels with `turn_timeout`.

## Alternatives and consequences

- **Being-side version and dirty flags.** Rejected. Ordering, single-flight and
  preemption belong in Harness, where the turn lifecycle and cancellation signal
  live. Being only submits jobs and maps sources to priorities.
- **Hard stop at a warning threshold.** Rejected. Stopping at 80% would discard
  a turn that could still finish with a concise answer. Reminders let the model
  decide how to wrap up; only exhaustion stops.
- **Reminder in the user message or tool history.** Rejected. That would alter
  the user-visible answer or leak into later requests and the archive. The
  existing `ChatInput.system` and `AgentEvent` system channel carry reminders
  without protocol changes.
- **Durable cross-process scheduling.** The queue is in-process, matching the
  SDK's in-memory journals. A host that needs scheduling across process
  restarts persists its own pending jobs and re-enqueues them with the same ids.

## Compatibility and migration

The queue and `budget` are additive exports and options. Existing
`createFriday`, `createFridaySession`, `limits` and `turnTimeoutMs` calls keep
their behavior; `session.send` keeps its positional arguments and accepts an
optional fourth signal. No protocol, event schema or persisted format changes.
