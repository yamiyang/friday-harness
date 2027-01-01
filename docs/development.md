# Development standards

[Handbook](README.md) / Development standards

These rules apply from the first executable line of Friday Harness. **Must** marks a requirement for a change to be accepted. **Should** marks a default that can be changed with a written rationale.

## 1. Test first

1. **Red.** Write the smallest test that describes a missing behavior. Run it and confirm the intended assertion fails. A broken import or a missing dependency does not demonstrate a behavioral failure.
2. **Green.** Implement only enough behavior to satisfy the test. Run the focused suite and inspect the result.
3. **Refactor.** Remove duplication or improve names without changing observable behavior. Re-run the focused suite.
4. **Verify.** Run the full unit gate, type checks, dependency checks, and the relevant independent suites. Record the original failure and final results in the change description.

Local red states are expected. Every implementation commit proposed for integration must satisfy the [coverage policy](testing.md). Documentation-only changes must pass link, formatting, and language checks. They cannot be cited as evidence of runtime coverage.

The first behavior is the step budget boundary. With a limit of three, two used steps permit another decision. Three or four used steps must prevent a model call.

## 2. Source layout and interfaces

- Use Node.js, TypeScript in strict mode, ESM, and a pnpm workspace. Pin the package manager and commit the lockfile with the first engineering change.
- Put runtime code in `packages/<name>/src/`. Keep tests under `tests/`. Follow the [dependency table](architecture.md) and expose documented entry points. Cross-package deep imports and cycles are forbidden.
- Use discriminated unions for protocol outcomes and exhaustive handlers for variants. Validate unknown input at the boundary. Preserve stable error codes and attach diagnostic details separately.
- Keep messages serializable. Explicitly version persisted schemas. A schema change must include compatibility tests and a migration or documented rejection path for older data.
- Write code identifiers, comments, documentation, and review notes in English. Explain why a constraint exists when the implementation alone cannot tell the reader.
- Do not silence type errors, lint findings, or coverage failures to make a check pass. Negative type tests must explain the expected error.

## 3. Determinism and side effects

Keep the kernel free of I/O, mutable globals, wall-clock reads, and random ID generation. Supply time and identity explicitly. Never mutate an input event or historical state. Build the next state by folding accepted facts.

A strategy returns a proposed action. It cannot execute a command, bypass approval, write directly to the event log, or change its own budget. The runtime dispatches committed work through scoped ports.

Keep command IDs, logical operation keys, and attempt IDs distinct. A retry gets a new attempt ID while retaining the operation key. Any change to retries must test both a lost result and a duplicate result.

## 4. Trust boundaries

- Bind identity in the trusted entry point. Validate scope before looking up a receipt, snapshot, credential, or cached artifact. Treat model output, tool responses, and Skill content as untrusted input.
- Fail closed on a missing permission, unknown tool, mismatched resource version, or stale lease. A previous approval cannot authorize different arguments.
- Never record credentials in prompts, fixtures, logs, exception messages, snapshots, or repository files. Do not copy the host environment into a sandbox.
- Phase 1 uses scripted model responses only. Prohibit vendor SDKs, model endpoint configuration, live fallback requests, shell execution, and network-dependent tests.
- Phase 2 permits model HTTP only in `@friday/provider-compatible`. Keep provider options explicit, use a synthetic transport in tests and keep the live example outside automated verification. Use a synthetic model in every automated test. Keep MockBody in TestKit for unit tests only. Exercise real local adapters inside disposable test directories. Keep authorization in the host and kernel.
- Phase 3 permits remote Body HTTP in `@friday/body`. Only its host adapter may listen on loopback and invoke the Docker CLI. Keep the unit suite independent of Docker and the network. The separate Docker acceptance test uses synthetic model responses.
- Add every CLI route to the [command reference](commands.md) and its parser. Keep host file, shell, Docker and SSH I/O behind their Body adapters. Keep sensitive actions behind the CLI review policy. Only an explicit invocation flag may bypass interactive confirmation. Never bypass Body restrictions or kernel authority checks. Use test doubles in unit tests and an isolated OpenSSH service in CI.
- Keep profile and terminal access in the CLI host adapter. Inject console I/O, time and transport for command tests. A command may request review but cannot grant itself write access.

## 5. Change review

Keep each change focused on a behavior. Separate changes to coverage policy or test selection from routine feature work and explain their impact. Update the handbook with any change to a public contract.

Every implementation review must answer these questions.

- Which test failed first, and what behavior did it demonstrate?
- Which package owns the change? Does the dependency direction still hold?
- Can a retry, cancellation, or late response cause a duplicate side effect?
- Can a different tenant, workspace, or principal observe or modify this state?
- Can the new event stream be replayed without calling a port?
- Did all four coverage counters reach 100% for every executable source file using unit tests alone?

**Enforcement status.** These are project requirements. The offline-core workflow runs coverage controls, compilation, unit and independent suites, the demo, and mutation tests on pushes and pull requests. Check the repository settings for server-enforced branch protection. Until required checks are available, reviewers must verify the results before accepting an implementation change.
