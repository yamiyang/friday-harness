# FridAI

FridAI connects an OpenAI-compatible model to a virtual workspace. Node.js 22.18 or later is required. Both `fridai` and `friday` run the same CLI.

## First run

```sh
fridai init
```

Edit `~/.friday/config.json` to set the API root and model ID. Set `FRIDAY_API_KEY` in the environment. The profile stores the variable name. Keep the key out of the file.

```sh
friday doctor
fridai run "Read VERSION using fs_read" --verbose
friday chat
```

The model receives real requests that may incur charges. Tools use Mock Body by default. Each new session starts with a virtual VERSION file containing `1.0.1`. Writes require explicit terminal approval. Type `/exit` to leave chat.

Use `fridai --help` for options or `friday run "Say hello" --json` for automation. The two commands share the same profile.

## Managed Docker and SSH

```sh
friday chat --docker
friday body add build --ssh dev-server
friday chat --body build
```

The Linux SSH destination needs Node.js and Docker. Verify the host key first. For one invocation, use `friday chat --ssh dev-server`. To change the persistent default, use `friday body use build`. Switch back with `friday body use mock`. See the [command reference](https://github.com/yamiyang/friday/blob/main/docs/commands.md) for options, approvals and workspace lifetime.

## Standalone HTTP execution

Use the [Docker worker guide](https://github.com/yamiyang/friday/blob/main/docs/remote-body.md) to configure a private worker on Linux. Start it with `friday worker`. Use `friday chat --remote` to connect from the Brain. A remote session has a disposable workspace and no host project mount. The CLI requires approval for each write and shell command. Shell execution also requires explicit worker opt-in.
