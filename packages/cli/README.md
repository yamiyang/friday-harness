# Friday Harness

Friday is a coding agent for Node.js 22.18+ on macOS and Linux. Both npm packages expose `friday`. Use a trusted project directory.

## First run

Run `friday init` once. Set the OpenAI-compatible API root and model in `~/.friday/config.json`. Export `FRIDAY_API_KEY` through your shell or secret manager. Never store a key in the profile.

```sh
friday doctor
friday body show
friday chat
```

**LocalBody is the new default.** With no saved selection, the CLI uses real files in the current directory. This also applies to upgrades from virtual profiles. File reads can send contents to your model provider and incur charges. Ordinary edits run automatically and persist after exit, even in JSON mode. Use `/exit` to leave chat.

The local terminal is available by default. Simple inspections like `ls -la`, `pwd` and `git status -sb` run automatically. Friday asks before other commands, sensitive file access, changes to key configuration files and clearing files. Without an interactive terminal, those requests are denied. Set `FRIDAY_LOCAL_EXEC=0` to remove the local terminal tool.

Use `friday chat --trust` or `friday run --trust "Run the tests"` only if you trust the project, model and inputs. This skips all confirmations for that invocation. Local commands run as your account and can access other directories and the network. The setting is never saved.

Interactive sessions mark model activity in purple, tools in cyan, approvals in yellow and replies in green. When your gateway streams `reasoning_content` or `reasoning`, Friday shows that text as it arrives. Otherwise you see the activity label. A separate result shows a file preview, a write receipt or command output and its exit code. Run `friday chat --verbose` for longer previews. Set `NO_COLOR=1` to keep the labels without color.

These details appear only on an interactive terminal. Keep the session private. Output previews can contain project data. See [terminal behavior](https://github.com/yamiyang/friday-harness/blob/main/docs/cli.md#terminal-colors).

## Other destinations

```sh
friday chat --docker
friday chat --ssh dev-server
friday body add build --ssh dev-server
friday body use build
friday body use local
```

Docker and SSH start empty temporary containers without mounting your project. The Linux SSH host needs noninteractive SSH, a verified host key, Node.js and Docker. For a separately managed HTTP worker use `friday chat --remote`. See the [command reference](https://github.com/yamiyang/friday-harness/blob/main/docs/commands.md) and [LocalBody guide](https://github.com/yamiyang/friday-harness/blob/main/docs/local-body.md).
