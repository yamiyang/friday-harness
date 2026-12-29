# FridAI

Friday is a coding agent for Node.js 22.18+ on macOS and Linux. Both `friday` and `fridai` run the same CLI. Use a trusted project directory.

## First run

Run `friday init` once. Set the OpenAI-compatible API root and model in `~/.friday/config.json`. Export `FRIDAY_API_KEY` through your shell or secret manager. Never store a key in the profile.

```sh
friday doctor
friday body show
friday chat
```

**LocalBody is the new default.** With no saved selection, the CLI uses real files in the current directory. This also applies to upgrades from virtual profiles. File reads can send contents to your model provider and incur charges. Each write requires terminal approval and persists after exit. Use `/exit` to leave chat.

Shell execution stays off by default. `FRIDAY_LOCAL_EXEC=1 friday chat --local` enables individual command requests. Review each command carefully. It runs with your account permissions and can access other directories and the network. LocalBody is intended for trusted personal projects.

## Other destinations

```sh
friday chat --docker
friday chat --ssh dev-server
friday body add build --ssh dev-server
friday body use build
friday body use local
```

Docker and SSH start empty temporary containers without mounting your project. The Linux SSH host needs noninteractive SSH, a verified host key, Node.js and Docker. For a separately managed HTTP worker use `friday chat --remote`. See the [command reference](https://github.com/yamiyang/friday/blob/main/docs/commands.md) and [LocalBody guide](https://github.com/yamiyang/friday/blob/main/docs/local-body.md).
