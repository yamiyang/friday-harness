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

The model receives real requests that may incur charges. Tools use Mock Hands. Each new session starts with a virtual VERSION file containing `1.0.1`. Writes require explicit terminal approval. Type `/exit` to leave chat.

Use `fridai --help` for options or `friday run "Say hello" --json` for automation. The two commands share the same profile.
