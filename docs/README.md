# Friday engineering handbook

These documents define the V2 design and the engineering requirements for Phase 1. The [verification record](verification.md) lists the offline core checks and their limitations. See [ADR 001](decisions/001-recovery.md) for the recovery and authorization boundaries.

| If you are working on | Start with | What to check |
| --- | --- | --- |
| A run, tool, or worker | [Architecture](architecture.md) | Ownership, state transitions, and recovery |
| A change to the repository | [Development standards](development.md) | Dependency rules, test-first workflow, and review |
| A test or a release | [Testing and acceptance](testing.md) | Coverage scope, negative controls, and end-to-end outcomes |

## Maintaining the handbook

Keep documentation, examples, and code comments in English. Describe a proposed capability as a target until a test demonstrates it. Update the relevant document in the same change as the behavior it governs.

When a change affects tenant access, durable events, plugin authority, or recovery, record its rationale, alternatives, compatibility impact, and migration plan in a decision record under `docs/decisions/`. Link the record here when it is added.
