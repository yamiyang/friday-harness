# ADR 008 · File review and terminal access

**Accepted** · Updates the CLI review behavior in ADRs 003 through 007.

## Context

Confirming every text edit interrupts multi-file tasks. A local shell can reach the rest of the machine. A host needs to distinguish routine edits from actions that merit a decision, including reads of likely credentials.

## Decision

The CLI enables read review in the SDK and evaluates [each pending action](../../packages/cli/src/permissions.ts) in the host. Ordinary file edits and reads proceed automatically. Sensitive paths, risky writes and commands outside the [inspection grammar](../../packages/body/src/inspection.ts) require confirmation. Since alpha.7, the CLI and Body use the same parser for simple terminal inspections. Recognized requests pass only validated positional arguments to fixed scripts. Compound commands remain subject to review. The [CLI guide](../cli.md#when-friday-asks) defines unattended behavior.

Only an explicit CLI flag enables full trust for the current invocation. It changes who supplies the review decision. The kernel still binds that decision to the exact request. Scope, live grants, capability discovery, Body validation, cancellation and receipt checks stay in force. A prompt, project file or model response cannot set the flag. The SDK keeps its existing defaults.

Local CLI sessions offer the terminal by default. Operators can remove it with `FRIDAY_LOCAL_EXEC=0`. Container controls remain independent. This change requires no persisted schema or wire protocol migration.

## Consequences

A noninteractive task can now replace ordinary files. Check scripts before upgrading. File patterns can miss sensitive data or flag harmless paths. Use version control and a narrow working directory. Under full trust a host command can access the network and other files with the caller's privileges. Use an isolated Body for work from untrusted sources.
