// One agent = one Claude Code session (through the Agent SDK) in its own git worktree.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';
import {
  createSdkMcpServer,
  query,
  tool,
  type SDKSystemMessage,
  type CanUseTool,
  type HookCallback,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentKind, AgentStatus, AgentView, Ask, ChatItem, ContextReport, PlanLimits } from '../shared/types';
import { agentEnv } from './env';
import { changedCount } from './git';
import { KINDS } from './kinds';
import { fenced, readConfig, readFence, readRules } from './store';

export type Scraper = (url: string) => Promise<string>;
export const TRANSCRIPTS = join(homedir(), '.mindview', 'transcripts');

// Permission rules that back up the PreToolUse guard: they hold even if a hook cannot run.
const ASK_RULES = ['git push', 'gh pr create', 'gh pr merge', 'gh release', 'gh repo create', 'vercel', 'supabase db push', 'supabase db reset', 'supabase migration up', 'supabase functions deploy', 'npm publish', 'pnpm publish', 'yarn publish', 'stripe'].map(
  (c) => `Bash(${c}:*)`,
);

// Commands that reach outside the machine. They always wait for the user,
// even where the user's own Claude Code settings would allow them.
const OUTWARD: Array<[RegExp, string]> = [
  [/\bgit\s+push\b/, 'push to a remote'],
  [/\bgh\s+(pr\s+(create|merge)|release|repo\s+create)\b/, 'change GitHub'],
  [/\bvercel\b/, 'run Vercel'],
  [/\bsupabase\s+(db\s+(push|reset)|migration\s+up|functions\s+deploy)\b/, 'change Supabase'],
  [/\b(npm|pnpm|yarn)\s+publish\b/, 'publish a package'],
  [/\bstripe\b/, 'run Stripe'],
];

export interface AgentHooks {
  changed(): void;
  chat(item: ChatItem): void;
  ask(ask: Ask): void;
  askDone(askId: string): void;
  limits(l: Partial<PlanLimits>): void;
}

class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(m: SDKUserMessage) {
    this.queue.push(m);
    this.wake?.();
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    while (!this.closed) {
      if (this.queue.length) {
        yield this.queue.shift()!;
        continue;
      }
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

export function summarize(tool: string, input: Record<string, unknown>): string {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (tool) {
    case 'Bash':
      return `$ ${s('command')}`;
    case 'Edit':
    case 'Write':
    case 'Read':
    case 'NotebookEdit':
      return `${tool.toLowerCase()} ${s('file_path') || s('notebook_path')}`;
    case 'Grep':
    case 'Glob':
      return `${tool.toLowerCase()} ${s('pattern')}`;
    case 'WebFetch':
      return `fetch ${s('url')}`;
    case 'WebSearch':
      return `search ${s('query')}`;
    case 'Task':
    case 'Agent':
      return `subagent: ${s('description')}`;
    default:
      return tool;
  }
}

function pathsIn(input: Record<string, unknown>): string {
  return ['file_path', 'notebook_path', 'path', 'command', 'pattern']
    .map((k) => (typeof input[k] === 'string' ? (input[k] as string) : ''))
    .join(' ');
}

export class Agent {
  readonly id = randomUUID();
  n = 0;
  status: AgentStatus = 'starting';
  last = 'Starting';
  costUsd = 0;
  context: { used: number; max: number } | null = null;
  filesChanged = 0;
  serverUp = false;
  items: ChatItem[] = [];
  private checkpoints: string[] = []; // uuids of the user messages, oldest first
  private inbox = new Inbox();
  private q: Query | null = null;
  private pending = new Map<string, (r: PermissionResult) => void>();
  private turnError: string | null = null;
  private init: SDKSystemMessage | null = null;
  private appended = '';
  private projectHooks = false;

  constructor(
    readonly task: string,
    readonly repo: string,
    readonly worktree: string,
    readonly branch: string,
    readonly port: number,
    private readonly claudePath: string,
    private readonly hooks: AgentHooks,
    readonly kind: AgentKind = 'builder',
    private readonly extra: { dirs?: string[]; scrape?: Scraper; resume?: { sessionId: string; fork: boolean; items: ChatItem[] } } = {},
  ) {
    if (extra.resume) this.items = [...extra.resume.items, { kind: 'note', text: extra.resume.fork ? 'Forked into MindView. The original session keeps running where it was.' : 'Brought into MindView.', at: Date.now() }];
  }
  sessionId: string | null = null;
  // Only worktrees MindView made are ever removed on archive; an adopted session works in the user's own folder.
  get owned() {
    return !this.extra.resume;
  }

  view(): AgentView {
    return {
      id: this.id,
      n: this.n,
      kind: this.kind,
      task: this.task,
      repo: this.repo,
      worktree: this.worktree,
      branch: this.branch,
      port: this.port,
      status: this.status,
      last: this.last,
      costUsd: this.costUsd,
      context: this.context,
      filesChanged: this.filesChanged,
      checkpoints: this.checkpoints.length,
      serverUp: this.serverUp,
    };
  }

  private add(item: ChatItem) {
    this.items.push(item);
    this.hooks.chat(item);
  }

  private set(status: AgentStatus, last?: string) {
    this.status = status;
    if (last) this.last = last.replace(/\s+/g, ' ').slice(0, 160);
    this.hooks.changed();
  }

  start() {
    const guard: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const ti = (input.tool_input ?? {}) as Record<string, unknown>;
      const hit = fenced(pathsIn(ti), readFence());
      if (hit) {
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason: `The privacy fence blocks paths matching ${hit}. Leave them alone.`,
          },
        };
      }
      const only = KINDS[this.kind].writeOnlyUnder;
      if (only && input.tool_name === 'Write') {
        const fp = typeof ti.file_path === 'string' ? ti.file_path : '';
        if (!fp.startsWith(join(this.worktree, only))) {
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: `As a ${this.kind} you only write under ${only} in your worktree.`,
            },
          };
        }
      }
      if (input.tool_name === 'Bash') {
        const cmd = typeof ti.command === 'string' ? ti.command : '';
        const out = OUTWARD.find(([re]) => re.test(cmd));
        if (out) {
          return {
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'ask',
              permissionDecisionReason: `This would ${out[1]}. MindView always asks the user first.`,
            },
          };
        }
      }
      return {};
    };

    const canUseTool: CanUseTool = (tool, input, opts) =>
      new Promise<PermissionResult>((resolve) => {
        const ask: Ask = {
          id: randomUUID(),
          agentId: this.id,
          n: this.n,
          tool,
          summary: summarize(tool, input),
          reason: opts.decisionReason,
          defaultToNo: opts.defaultToNo,
        };
        const done = (r: PermissionResult) => {
          this.pending.delete(ask.id);
          this.hooks.askDone(ask.id);
          if (this.status === 'waiting') this.set('working', r.behavior === 'allow' ? 'Approved, carrying on' : 'Told no, rethinking');
          resolve(r);
        };
        this.pending.set(ask.id, (r) => done(r.behavior === 'allow' ? { ...r, updatedInput: input } : r));
        opts.signal.addEventListener('abort', () => this.pending.has(ask.id) && done({ behavior: 'deny', message: 'Cancelled' }));
        this.set('waiting', `Needs you: ${ask.summary}`);
        this.hooks.ask(ask);
      });

    const profile = KINDS[this.kind];
    this.projectHooks = readConfig().projectHooks;
    this.appended = [`You are agent ${this.n} in MindView, a ${profile.label.toLowerCase()}, working in your own git worktree on branch ${this.branch}.`, profile.prompt, readRules()]
      .filter(Boolean)
      .join('\n\n');
    const mcpServers =
      profile.scrape && this.extra.scrape
        ? {
            web: createSdkMcpServer({
              name: 'web',
              tools: [
                tool(
                  'scrape',
                  'Open a web page in a real browser (runs its JavaScript) and return its title, visible text and links. Use for pages WebFetch cannot read.',
                  { url: z.string().url() },
                  async ({ url }) => ({ content: [{ type: 'text' as const, text: await this.extra.scrape!(url) }] }),
                ),
              ],
            }),
          }
        : undefined;

    this.q = query({
      prompt: this.inbox,
      options: {
        cwd: this.worktree,
        pathToClaudeCodeExecutable: this.claudePath,
        env: agentEnv({ MINDVIEW_PORT: String(this.port), PORT: String(this.port) }),
        settingSources: ['user', 'project', 'local'],
        // The repo's own hooks (barebones' auto-push Stop hook, say) are off unless the user turns them on.
        // MindView's guard below still runs: it is registered by this process, and the ask rules back it up.
        settings: { ...(this.projectHooks ? {} : { disableAllHooks: true }), permissions: { ask: ASK_RULES } },
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.appended },
        additionalDirectories: this.extra.dirs,
        disallowedTools: profile.disallowedTools.length ? profile.disallowedTools : undefined,
        allowedTools: profile.freeTools.length ? profile.freeTools : undefined,
        mcpServers,
        ...(this.extra.resume ? { resume: this.extra.resume.sessionId, forkSession: this.extra.resume.fork } : {}),
        enableFileCheckpointing: true,
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [guard], onFailure: 'block' }] },
      },
    });
    if (this.extra.resume) this.set('idle', 'Brought into MindView. Message it to carry on');
    else this.send(this.task);
    void this.pump();
  }

  private async pump() {
    try {
      for await (const m of this.q!) await this.handle(m);
      this.set('stopped', 'Session ended');
    } catch (e) {
      this.add({ kind: 'note', text: String(e instanceof Error ? e.message : e), at: Date.now() });
      this.set('error', 'Stopped with an error');
    }
  }

  private async handle(m: SDKMessage) {
    switch (m.type) {
      case 'system': {
        if (m.subtype === 'init') {
          this.init = m;
          this.sessionId = m.session_id;
        }
        return;
      }
      case 'assistant': {
        if (m.parent_tool_use_id) return; // subagent chatter stays inside its tool call
        if (m.error) {
          this.turnError = m.error;
          this.add({ kind: 'note', text: `Error: ${m.error}`, at: Date.now() });
        }
        for (const b of m.message.content) {
          if (b.type === 'text' && b.text.trim()) {
            this.add({ kind: 'agent', text: b.text, at: Date.now() });
            this.set(this.status === 'waiting' ? 'waiting' : 'working', b.text.split('\n')[0]);
          } else if (b.type === 'tool_use') {
            const line = summarize(b.name, (b.input ?? {}) as Record<string, unknown>);
            this.add({ kind: 'tool', text: line, at: Date.now() });
            if (this.status !== 'waiting') this.set('working', line);
          }
        }
        return;
      }
      case 'result': {
        this.costUsd = m.total_cost_usd ?? this.costUsd;
        this.filesChanged = await changedCount(this.worktree);
        try {
          const c = await this.q!.getContextUsage({ detail: 'summary' });
          this.context = { used: c.totalTokens, max: c.maxTokens };
        } catch {
          /* older CLI */
        }
        this.saveTranscript();
        const err = this.turnError;
        this.turnError = null;
        if (err === 'authentication_failed') this.set('error', 'Claude Code is not signed in. Run claude /login in a terminal, then message this agent again');
        else if (err === 'rate_limit') this.set('error', 'Plan limit reached. It can carry on after the reset');
        else if (err) this.set('error', `Stopped: ${err}`);
        else this.set('idle', m.subtype === 'success' ? 'Done. Waiting for your next message' : `Stopped: ${m.subtype}`);
        return;
      }
      case 'rate_limit_event': {
        const i = m.rate_limit_info;
        const w = { utilization: i.utilization ?? null, resetsAt: i.resetsAt ? i.resetsAt * (i.resetsAt < 1e12 ? 1000 : 1) : null };
        this.hooks.limits({
          status: i.status,
          available: true,
          ...(i.rateLimitType === 'five_hour' ? { fiveHour: w } : {}),
          ...(i.rateLimitType === 'seven_day' ? { sevenDay: w } : {}),
        });
        return;
      }
      default:
        return;
    }
  }

  send(text: string, from: 'you' | 'coordinator' = 'you') {
    const uuid = randomUUID();
    this.checkpoints.push(uuid);
    this.add({ kind: from, text, at: Date.now() });
    this.inbox.push({
      type: 'user',
      uuid,
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      origin: { kind: 'human' },
    });
    this.set('working', 'Reading your message');
  }

  answer(askId: string, allow: boolean, message?: string) {
    this.pending.get(askId)?.(allow ? { behavior: 'allow' } : { behavior: 'deny', message: message || 'The user said no.' });
  }

  async stop() {
    for (const id of [...this.pending.keys()]) this.answer(id, false, 'Stopped by the user.');
    await this.q?.interrupt().catch(() => undefined);
    this.set('idle', 'Stopped by you');
  }

  // Put the files back as they were before the latest message, then forget that checkpoint.
  async undo(): Promise<{ ok: boolean; error?: string }> {
    const uuid = this.checkpoints.at(-1);
    if (!uuid || !this.q) return { ok: false, error: 'Nothing to undo' };
    const r = await this.q.rewindFiles(uuid).catch((e: unknown) => ({ canRewind: false, error: String(e) }));
    if ('canRewind' in r && !r.canRewind) return { ok: false, error: (r as { error?: string }).error || 'Cannot rewind' };
    this.checkpoints.pop();
    this.filesChanged = await changedCount(this.worktree);
    this.add({ kind: 'note', text: 'Files restored to before your last message.', at: Date.now() });
    this.hooks.changed();
    return { ok: true };
  }

  // For the educator: a plain transcript of every agent, rewritten after each turn.
  private saveTranscript() {
    try {
      const dir = join(TRANSCRIPTS, basename(this.repo));
      mkdirSync(dir, { recursive: true });
      const body = this.items.map((i) => `## ${i.kind} · ${new Date(i.at).toISOString()}\n\n${i.text}\n`).join('\n');
      writeFileSync(join(dir, `${this.branch.replace(/[^\w.-]+/g, '_')}.md`), `# ${this.kind}: ${this.task}\n\nBranch ${this.branch}\n\n${body}`);
    } catch {
      /* a transcript is a convenience; never stop the agent over it */
    }
  }

  // Everything that shapes this agent's behaviour, read live from its session.
  async contextReport(): Promise<ContextReport> {
    const fence = readFence().map(String);
    const r: ContextReport = {
      kind: this.kind,
      model: this.init?.model ?? null,
      permissionMode: this.init?.permissionMode ?? null,
      cwd: this.worktree,
      branch: this.branch,
      claudeVersion: this.init?.claude_code_version ?? null,
      outputStyle: this.init?.output_style ?? null,
      projectHooks: this.projectHooks,
      used: null,
      max: null,
      autoCompactAt: null,
      categories: [],
      promptSections: [],
      mindviewPrompt: this.appended,
      memory: [],
      tools: [],
      mcp: [],
      skills: [],
      subagents: [],
      hooks: [],
      permissions: [],
      fence,
      messages: [],
    };
    if (!this.q) return { ...r, error: 'The session has not started.' };
    try {
      const c = await this.q.getContextUsage({ detail: 'full' });
      r.used = c.totalTokens;
      r.max = c.maxTokens;
      r.autoCompactAt = c.isAutoCompactEnabled ? (c.autoCompactThreshold ?? null) : null;
      r.model = c.model || r.model;
      r.categories = c.categories.map((x) => ({ name: x.name, tokens: x.tokens, kind: x.kind }));
      r.promptSections = c.systemPromptSections ?? [];
      r.memory = c.memoryFiles.map((f) => {
        let text: string | null = null;
        try {
          text = fenced(f.path, readFence()) ? null : readFileSync(f.path, 'utf8').slice(0, 40000);
        } catch {
          /* unreadable */
        }
        return { ...f, text };
      });
      r.tools = (c.systemTools ?? []).map((t) => ({ name: t.name, tokens: t.tokens }));
      const byServer = new Map<string, { tools: number; tokens: number }>();
      for (const t of c.mcpTools) {
        const e = byServer.get(t.serverName) ?? { tools: 0, tokens: 0 };
        e.tools += 1;
        e.tokens += t.tokens;
        byServer.set(t.serverName, e);
      }
      r.mcp = [...byServer].map(([server, e]) => ({ server, ...e }));
      r.skills = (c.skills?.skillFrontmatter ?? []).map((k) => ({ name: k.name, source: k.pluginName ?? k.source, tokens: k.tokens }));
      r.subagents = c.agents.map((a) => ({ name: a.agentType, source: a.source, tokens: a.tokens }));
      const mb = c.messageBreakdown;
      if (mb)
        r.messages = [
          { name: 'Your messages', tokens: mb.userMessageTokens },
          { name: 'Its replies', tokens: mb.assistantMessageTokens },
          { name: 'Tool calls', tokens: mb.toolCallTokens },
          { name: 'Tool results', tokens: mb.toolResultTokens },
          { name: 'Attachments', tokens: mb.attachmentTokens },
        ].filter((x) => x.tokens > 0);
    } catch (e) {
      r.error = `Could not read context: ${e instanceof Error ? e.message : String(e)}`;
    }
    // Not in the SDK's published types yet; both answer the CLI's /hooks and /permissions views.
    const q = this.q as Query & {
      getHooksListing?: () => Promise<{ hooks: { event: string; sourceLabel: string; commandText: string; disabled?: true }[]; policy: { allDisabled: boolean } }>;
      listPermissionRules?: () => Promise<{ state: { rules: { behavior: string; rule: string; source: string; notInEffect?: boolean }[] } }>;
    };
    try {
      const h = await q.getHooksListing?.();
      r.hooks = (h?.hooks ?? []).map((x) => ({ event: x.event, source: x.sourceLabel, text: x.commandText, off: !!x.disabled || !!h?.policy.allDisabled }));
    } catch {
      /* older CLI */
    }
    try {
      const p = await q.listPermissionRules?.();
      r.permissions = (p?.state.rules ?? []).filter((x) => !x.notInEffect).map((x) => ({ behavior: x.behavior, rule: x.rule, source: x.source }));
    } catch {
      /* older CLI */
    }
    return r;
  }

  close() {
    for (const id of [...this.pending.keys()]) this.answer(id, false, 'Archived.');
    this.inbox.close();
    this.q?.close();
  }
}
