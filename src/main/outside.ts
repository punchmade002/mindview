// Claude Code sessions running outside MindView (a terminal, the desktop app, `claude --bg`).
// MindView finds them with the CLI's own `claude agents --json`, shows them on the snowflake and reads
// their transcripts. It never types into them. "Bring into MindView" resumes the conversation in a
// MindView session instead (a fork for terminal sessions, so the original keeps running untouched).

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getSessionInfo, getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import type { AgentStatus, AgentView, ChatItem, ContextReport } from '../shared/types';
import { summarize } from './agent';
import { agentEnv } from './env';
import { changedCount, currentBranch } from './git';
import { readFence } from './store';

// One entry of `claude agents --json`, as documented at code.claude.com/docs/en/agent-view.
export interface LiveSession {
  cwd: string;
  kind: 'interactive' | 'background';
  startedAt: number;
  id?: string; // background sessions: for claude attach / stop
  state?: string;
  pid?: number;
  status?: 'busy' | 'waiting' | 'idle';
  waitingFor?: string;
  sessionId?: string;
  name?: string;
}

export const MINDVIEW_WORKTREES = join(homedir(), '.mindview', 'worktrees');

export function listLive(claudePath: string): Promise<LiveSession[]> {
  return new Promise((resolve) => {
    execFile(claudePath, ['agents', '--json'], { env: agentEnv(), timeout: 15000, maxBuffer: 4 << 20 }, (err, out) => {
      if (err) return resolve([]);
      try {
        const v = JSON.parse(out) as unknown;
        resolve(Array.isArray(v) ? (v as LiveSession[]) : []);
      } catch {
        resolve([]);
      }
    });
  });
}

export function stopBackground(claudePath: string, jobId: string): Promise<void> {
  return new Promise((resolve) => execFile(claudePath, ['stop', jobId], { env: agentEnv(), timeout: 20000 }, () => resolve()));
}

const STATUS: Record<string, AgentStatus> = { busy: 'working', waiting: 'waiting', idle: 'idle' };

type Block = { type: string; text?: string; name?: string; input?: unknown };
type Msg = { role?: string; content?: string | Block[]; model?: string; usage?: Record<string, number> };

export class Outside {
  readonly id = randomUUID();
  n = 0;
  items: ChatItem[] = [];
  branch = '';
  filesChanged = 0;
  context: { used: number; max: number } | null = null;
  model: string | null = null;
  private stamp = 0;

  constructor(public live: LiveSession) {}

  get key() {
    return this.live.sessionId ?? `pid:${this.live.pid}`;
  }
  get worktree() {
    return this.live.cwd;
  }

  // Re-read the transcript only when it changed on disk.
  async refresh(live: LiveSession) {
    this.live = live;
    this.branch = (await currentBranch(live.cwd)) ?? '';
    this.filesChanged = await changedCount(live.cwd).catch(() => 0);
    if (!live.sessionId) return;
    const info = await getSessionInfo(live.sessionId, { dir: live.cwd }).catch(() => undefined);
    if (!info || info.lastModified === this.stamp) return;
    this.stamp = info.lastModified;
    const msgs = await getSessionMessages(live.sessionId, { dir: live.cwd }).catch(() => []);
    const items: ChatItem[] = [];
    for (const m of msgs) {
      if (m.parent_tool_use_id) continue;
      const msg = (m.message ?? {}) as Msg;
      const at = Date.now();
      if (m.type === 'user') {
        if (typeof msg.content === 'string') items.push({ kind: 'you', text: msg.content, at });
        else for (const b of msg.content ?? []) if (b.type === 'text' && b.text?.trim()) items.push({ kind: 'you', text: b.text, at });
      } else if (m.type === 'assistant') {
        if (msg.model) this.model = msg.model;
        const u = msg.usage;
        if (u) {
          const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          // The window size is not in the transcript: 200k unless the model or the usage says 1M.
          if (used) this.context = { used, max: /\[1m\]/i.test(msg.model ?? '') || used > 200000 ? 1000000 : 200000 };
        }
        for (const b of Array.isArray(msg.content) ? msg.content : []) {
          if (b.type === 'text' && b.text?.trim()) items.push({ kind: 'agent', text: b.text, at });
          else if (b.type === 'tool_use') items.push({ kind: 'tool', text: summarize(b.name ?? 'tool', (b.input ?? {}) as Record<string, unknown>), at });
        }
      }
    }
    this.items = items.filter((i) => !(i.kind === 'you' && /^<(command|local-command|system-reminder)/.test(i.text)));
  }

  task(): string {
    return this.live.name || this.items.find((i) => i.kind === 'you')?.text.split('\n')[0].slice(0, 160) || 'Claude Code session';
  }

  view(): AgentView {
    const l = this.live;
    const status: AgentStatus = l.pid ? (STATUS[l.status ?? ''] ?? 'working') : 'stopped';
    const lastAgent = [...this.items].reverse().find((i) => i.kind === 'agent' || i.kind === 'tool');
    const where = l.kind === 'background' ? 'background session' : 'terminal session';
    return {
      id: this.id,
      n: this.n,
      kind: 'builder',
      task: this.task(),
      repo: l.cwd,
      worktree: l.cwd,
      branch: this.branch,
      port: 0,
      status,
      last: status === 'waiting' ? `Needs you in its ${where}: ${l.waitingFor ?? 'input'}` : (lastAgent?.text.split('\n')[0].slice(0, 160) ?? `Running as a ${where}`),
      costUsd: 0,
      context: this.context,
      filesChanged: this.filesChanged,
      checkpoints: 0,
      serverUp: false,
      outside: { kind: l.kind, pid: l.pid ?? null, jobId: l.id ?? null, canAdopt: !!l.sessionId },
    };
  }

  contextReport(): ContextReport {
    return {
      kind: 'builder',
      model: this.model,
      permissionMode: null,
      cwd: this.live.cwd,
      branch: this.branch,
      claudeVersion: null,
      outputStyle: null,
      projectHooks: true,
      used: this.context?.used ?? null,
      max: this.context?.max ?? null,
      autoCompactAt: null,
      categories: [],
      promptSections: [],
      mindviewPrompt: '',
      memory: [],
      tools: [],
      mcp: [],
      skills: [],
      subagents: [],
      hooks: [],
      permissions: [],
      fence: readFence().map(String),
      messages: [],
      error: 'This session runs outside MindView, so only its transcript can be read. Bring it into MindView to see everything that shapes it.',
    };
  }
}
