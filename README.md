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
| `/research <question>` | Starts a researcher: searches and scrapes the web (JavaScript pages too), writes notes under `research/` only |
| `/heretic <3 or an idea>` | Starts a heretic: read-only, criticises an agent's work (by number) or your idea as harshly as it can prove |
| `/educate [focus]` | Starts an educator now: turns the last day's repeated work into skills in `.claude/skills/`. Also runs once a day on its own |
| `1`–`9` | Opens that agent: Chat (with prompt rail), Diff, Shell, Browser, Context |
| `C` `D` `T` `B` `X` | In an open agent: Chat, Diff, Shell, Browser, Context |
| plain question | Asks the coordinator, a read-only Claude session that only watches agents |
| `L` / `/localhost` | Dev servers by agent; open any in the built-in browser |
| `R` / `/review` | Every agent's changes, files touched by more than one agent first |
| `U` / `/rules`, `/rule <text>` | Rules every agent follows (`~/.mindview/rules.md`) |
| `/repo` | Choose the git repo agents work in |
| `Esc` or click the background | Close a panel |

Approvals: when an agent needs permission, the question appears above the ask line. `git push`, `gh pr create`, `vercel`, `supabase db push`, `npm publish` and `stripe` always ask, even where your Claude Code settings allow them.

Each class of agent has its own arm design: builders are dots, researchers capsules, educators diamonds, heretics chevrons. Lit units show context used.

Sessions already running: on startup, and every 10 seconds after, MindView asks your Claude Code (`claude agents --json`) for sessions running outside it, in a terminal, the desktop app or `claude --bg`, and shows them as ring arms after its own agents. Open one to read its transcript, diff and shell. MindView never types into them. **Bring into MindView** resumes the conversation as a MindView agent: a terminal session is forked, so the original keeps running; a background session is stopped first and continued here. Archiving an adopted agent never deletes its folder.

Context tab: everything that shapes one agent's behaviour, read live from its session: the context window by category, system prompt sections, MindView's added instructions, project memory files (CLAUDE.md) with their text, skills, subagents, MCP servers, tools, hooks, permission rules and the privacy fence.

Repo hooks are off: MindView agents do not run the repo's own Claude Code hooks, so an auto-push Stop hook cannot push. Set `"projectHooks": true` in `~/.mindview/config.json` to run them. MindView's own guard still runs, backed by permission rules.

Privacy fence: paths listed in `~/.mindview/fence.txt` (`.env`, `*.env.txt`, the mailing list, raw reel footage by default) are blocked for every agent.

Plan meters show your real session and weekly limits from the CLI's rate-limit events.

Settings live in `~/.mindview/` (`config.json`: `repo`, `maxAgents` default 4, `projectHooks` default false). Agent transcripts for the educator are kept in `~/.mindview/transcripts/`. Worktrees live in `~/.mindview/worktrees/<repo>/`. Archiving an agent keeps its worktree if it has uncommitted changes.

## Layout

- `src/main`: Electron main process. `fleet.ts` (agents, asks, ports), `agent.ts` (one Agent SDK session per worktree, approvals, push guard, fence, undo), `coordinator.ts` (read-only session with fleet tools), `git.ts`, `env.ts`, `store.ts`.
- `src/preload`: the IPC bridge.
- `src/renderer`: the window (no framework).
