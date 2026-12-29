# Friday Agent

Friday is a headless agent runtime for Node.js and TypeScript. Its first milestone is an offline SDK that can pause for approval, resume on another simulated worker, and reconstruct a run without repeating its actions.

**Project status** — Design and engineering standards. This repository has no runnable release yet.

## Start here

- [Architecture](docs/architecture.md) explains how a run moves from a user request to a verified result and how Friday handles an uncertain write.
- [Development standards](docs/development.md) define the package boundaries, test-first workflow, and review requirements.
- [Testing and acceptance](docs/testing.md) defines the per-file coverage gate, failure cases, and Phase 1 release criteria.

Phase 1 uses scripted models, in-memory storage, and simulated tools only. It requires no model credentials. The design targets both personal deployments and multi-tenant clusters. Real process isolation, durable storage, and production scheduling are later milestones.

[Documentation index](docs/README.md)
