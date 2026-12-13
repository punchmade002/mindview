# MindView

A minimalist desktop harness for running many Claude Code agents at once. Each agent is an arm of a white snowflake; everything else is one key away.

Personal build: it runs **your own** Claude Code CLI on **your own** plan. MindView never reads, stores or passes on login tokens. Sign in once with `claude /login`; the CLI keeps its credentials.

## Run it (macOS)

```sh
npm install        # also rebuilds node-pty for Electron
npm start
```

Needs Node 22+, git, and Claude Code installed and signed in (`claude /login`).

## Use it

| Key / command | Does |
| --- | --- |
| type a task | With no agents yet, starts the first one |
| `/new <task>` or `N` | Starts an agent in its own git worktree and branch, with its own port |
| `1`–`9` | Opens that agent: Chat (with prompt rail), Diff, Shell, Browser |
| plain question | Asks the coordinator, a read-only Claude session that only watches agents |
| `L` / `/localhost` | Dev servers by agent; open any in the built-in browser |
| `R` / `/review` | Every agent's changes, files touched by more than one agent first |
| `U` / `/rules`, `/rule <text>` | Rules every agent follows (`~/.mindview/rules.md`) |
| `/repo` | Choose the git repo agents work in |
| `Esc` | Close a panel |

Approvals: when an agent needs permission, the question appears above the ask line. `git push`, `gh pr create`, `vercel`, `supabase db push`, `npm publish` and `stripe` always ask, even where your Claude Code settings allow them.

Privacy fence: paths listed in `~/.mindview/fence.txt` (`.env`, `*.env.txt`, the mailing list, raw reel footage by default) are blocked for every agent.

Plan meters show your real session and weekly limits from the CLI's rate-limit events.

Settings live in `~/.mindview/` (`config.json`: `repo`, `maxAgents`, default 4). Worktrees live in `~/.mindview/worktrees/<repo>/`. Archiving an agent keeps its worktree if it has uncommitted changes.

## Layout

- `src/main`: Electron main process. `fleet.ts` (agents, asks, ports), `agent.ts` (one Agent SDK session per worktree, approvals, push guard, fence, undo), `coordinator.ts` (read-only session with fleet tools), `git.ts`, `env.ts`, `store.ts`.
- `src/preload`: the IPC bridge.
- `src/renderer`: the window (no framework).
