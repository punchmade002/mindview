// The fleet: every agent, the asks waiting on the user, plan limits and dev-server ports.

import { mkdirSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AgentKind, Ask, ChatItem, FleetSnapshot, PlanLimits } from '../shared/types';
import { Agent, TRANSCRIPTS, type Scraper } from './agent';
import { diff } from './git';
import { EDUCATOR_TASK } from './kinds';
import { addWorktree, changedCount, currentBranch, removeWorktree, slugify } from './git';
import { listLive, MINDVIEW_WORKTREES, Outside, stopBackground } from './outside';
import { readConfig } from './store';

const FIRST_PORT = 5170;

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => s.close(() => resolve(true)))
      .listen(port, '127.0.0.1');
  });
}

function responds(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const r = request({ host: '127.0.0.1', port, method: 'HEAD', path: '/', timeout: 600 }, () => resolve(true));
    r.on('error', () => resolve(false));
    r.on('timeout', () => {
      r.destroy();
      resolve(false);
    });
    r.end();
  });
}

export class Fleet {
  agents: Agent[] = [];
  asks: Ask[] = [];
  outside: Outside[] = []; // Claude Code sessions running outside MindView
  limits: PlanLimits = { fiveHour: null, sevenDay: null, status: 'unknown', available: false };
  private seq = 0;

  constructor(
    private readonly emit: (s: FleetSnapshot) => void,
    private readonly emitChat: (agentId: string, item: ChatItem) => void,
    private readonly scrape?: Scraper,
  ) {
    setInterval(() => void this.pollServers(), 4000);
  }

  snapshot(): FleetSnapshot {
    return { agents: [...this.agents.map((a) => a.view()), ...this.outside.map((o) => o.view())], asks: this.asks, limits: this.limits };
  }

  changed = () => this.emit(this.snapshot());

  get(id: string) {
    return this.agents.find((a) => a.id === id);
  }

  // An agent or an outside session, by id or by its number on the snowflake.
  find(id: string): Agent | Outside | undefined {
    return this.get(id) ?? this.outside.find((o) => o.id === id);
  }
  byN(n: number): Agent | Outside | undefined {
    return this.agents.find((a) => a.n === n) ?? this.outside.find((o) => o.n === n);
  }

  private async nextPort(): Promise<number> {
    const used = new Set(this.agents.map((a) => a.port));
    for (let p = FIRST_PORT; p < FIRST_PORT + 200; p++) if (!used.has(p) && (await portFree(p))) return p;
    throw new Error('No free port between 5170 and 5370');
  }

  // A heretic aimed at an agent ("3", "agent 3") reads that agent's worktree and diff.
  private async heretic(task: string): Promise<{ task: string; dirs?: string[] }> {
    const m = task.trim().match(/^(?:agent\s*)?([1-9])\b\s*(.*)$/i);
    const target = m ? this.byN(Number(m[1])) : undefined;
    if (!target) return { task: `Tear this apart: ${task}` };
    const d = (await diff(target.worktree)).slice(0, 40000);
    return {
      task: `Tear apart agent ${target.n}'s work. Its task was: "${target instanceof Outside ? target.task() : target.task}". Its worktree is ${target.worktree} (branch ${target.branch}); read it there and run what you need. ${m![2] ? 'Focus: ' + m![2] + '. ' : ''}Its uncommitted diff:\n\n${d || '(none; check git log on its branch)'}`,
      dirs: [target.worktree],
    };
  }

  async spawn(task: string, repo: string, claudePath: string, kind: AgentKind = 'builder'): Promise<Agent> {
    const live = this.agents.filter((a) => a.status !== 'stopped' && a.status !== 'error').length;
    const cap = readConfig().maxAgents;
    if (live >= cap) throw new Error(`${cap} agents are running, the cap for your plan. Archive one first, or raise maxAgents in ~/.mindview/config.json.`);
    let dirs: string[] | undefined;
    if (kind === 'heretic') ({ task, dirs } = await this.heretic(task));
    if (kind === 'educator') {
      mkdirSync(TRANSCRIPTS, { recursive: true });
      task = EDUCATOR_TASK(TRANSCRIPTS) + (task ? ` Focus on: ${task}` : '');
      dirs = [TRANSCRIPTS];
    }
    this.seq += 1;
    const slug = slugify(kind === 'builder' ? task : `${kind} ${task}`);
    const { path, branch } = await addWorktree(repo, String(this.seq), slug);
    const port = await this.nextPort();
    let agent!: Agent;
    agent = new Agent(task, repo, path, branch, port, claudePath, this.agentHooks(() => agent), kind, { dirs, scrape: this.scrape });
    this.agents.push(agent);
    this.renumber();
    agent.start();
    this.changed();
    return agent;
  }

  // Find Claude Code sessions already running on this Mac. Runs at startup, then every 10 seconds.
  private scanning = false;
  startScanning(claudePath: string) {
    const tick = async () => {
      if (this.scanning) return;
      this.scanning = true;
      try {
        await this.scan(claudePath);
      } finally {
        this.scanning = false;
      }
    };
    void tick();
    setInterval(() => void tick(), 10000);
  }

  private async scan(claudePath: string) {
    const ours = new Set(this.agents.map((a) => a.sessionId).filter(Boolean));
    const live = (await listLive(claudePath)).filter(
      (l) => l.pid && !(l.sessionId && ours.has(l.sessionId)) && !l.cwd.startsWith(MINDVIEW_WORKTREES),
    );
    const keyOf = (l: (typeof live)[number]) => l.sessionId ?? `pid:${l.pid}`;
    const before = this.outside.length;
    const keep: Outside[] = [];
    for (const l of live) {
      const o = this.outside.find((x) => x.key === keyOf(l)) ?? new Outside(l);
      await o.refresh(l).catch(() => undefined);
      keep.push(o);
    }
    this.outside = keep.sort((a, b) => a.live.startedAt - b.live.startedAt);
    if (before || keep.length) {
      this.renumber();
      this.changed();
    }
  }

  // Resume an outside session as a MindView agent. A terminal session is forked, so the original keeps
  // running untouched; a background session is stopped first, then continued here.
  async adopt(id: string, claudePath: string): Promise<string> {
    const o = this.outside.find((x) => x.id === id);
    if (!o?.live.sessionId) return 'That session has no saved conversation to bring in.';
    const live = this.agents.filter((a) => a.status !== 'stopped' && a.status !== 'error').length;
    const cap = readConfig().maxAgents;
    if (live >= cap) return `${cap} MindView agents are running, the cap. Archive one first.`;
    const fork = o.live.kind !== 'background';
    if (!fork && o.live.id) await stopBackground(claudePath, o.live.id);
    const port = await this.nextPort();
    const branch = (await currentBranch(o.live.cwd)) ?? '';
    let agent!: Agent;
    agent = new Agent(o.task(), o.live.cwd, o.live.cwd, branch, port, claudePath, this.agentHooks(() => agent), 'builder', {
      scrape: this.scrape,
      resume: { sessionId: o.live.sessionId, fork, items: o.items },
    });
    this.outside = this.outside.filter((x) => x !== o);
    this.agents.push(agent);
    this.renumber();
    agent.start();
    this.changed();
    return fork
      ? `Forked it into MindView as agent ${agent.n}. The terminal session is still running; close it there when you are done with it.`
      : `Moved it into MindView as agent ${agent.n}.`;
  }

  private agentHooks(self: () => Agent) {
    return {
      changed: this.changed,
      chat: (item: ChatItem) => this.emitChat(self().id, item),
      ask: (ask: Ask) => {
        this.asks.push(ask);
        this.changed();
      },
      askDone: (id: string) => {
        this.asks = this.asks.filter((a) => a.id !== id);
        this.changed();
      },
      limits: (l: Partial<PlanLimits>) => {
        this.limits = { ...this.limits, ...l };
        this.changed();
      },
    };
  }

  // Numbers run clockwise from the top: MindView's agents first, then outside sessions by start time.
  private renumber() {
    this.agents.forEach((a, i) => (a.n = i + 1));
    this.outside.forEach((o, i) => (o.n = this.agents.length + i + 1));
  }

  answer(askId: string, allow: boolean, message?: string) {
    const ask = this.asks.find((a) => a.id === askId);
    if (ask) this.get(ask.agentId)?.answer(askId, allow, message);
  }

  // Archiving never throws work away: a worktree with changes is kept on disk.
  async archive(id: string): Promise<string> {
    const a = this.get(id);
    if (!a) return 'No such agent';
    a.close();
    const dirty = await changedCount(a.worktree);
    if (!a.owned) {
      this.agents = this.agents.filter((x) => x !== a);
      this.asks = this.asks.filter((x) => x.agentId !== id);
      this.renumber();
      this.changed();
      return `Archived. Its folder ${a.worktree} is yours and was left as it is.`;
    }
    if (!dirty) await removeWorktree(a.repo, a.worktree);
    this.agents = this.agents.filter((x) => x !== a);
    this.asks = this.asks.filter((x) => x.agentId !== id);
    this.renumber();
    this.changed();
    return dirty ? `Kept ${a.worktree} on branch ${a.branch}: it has ${dirty} uncommitted changes.` : 'Archived.';
  }

  private async pollServers() {
    let any = false;
    for (const a of this.agents) {
      const up = await responds(a.port);
      if (up !== a.serverUp) {
        a.serverUp = up;
        any = true;
      }
    }
    if (any) this.changed();
  }

  closeAll() {
    for (const a of this.agents) a.close();
  }
}
