// The fleet: every agent, the asks waiting on the user, plan limits and dev-server ports.

import { createServer, request } from 'node:http';
import type { Ask, ChatItem, FleetSnapshot, PlanLimits } from '../shared/types';
import { Agent } from './agent';
import { addWorktree, changedCount, removeWorktree, slugify } from './git';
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
  limits: PlanLimits = { fiveHour: null, sevenDay: null, status: 'unknown', available: false };
  private seq = 0;

  constructor(
    private readonly emit: (s: FleetSnapshot) => void,
    private readonly emitChat: (agentId: string, item: ChatItem) => void,
  ) {
    setInterval(() => void this.pollServers(), 4000);
  }

  snapshot(): FleetSnapshot {
    return { agents: this.agents.map((a) => a.view()), asks: this.asks, limits: this.limits };
  }

  changed = () => this.emit(this.snapshot());

  get(id: string) {
    return this.agents.find((a) => a.id === id);
  }

  private async nextPort(): Promise<number> {
    const used = new Set(this.agents.map((a) => a.port));
    for (let p = FIRST_PORT; p < FIRST_PORT + 200; p++) if (!used.has(p) && (await portFree(p))) return p;
    throw new Error('No free port between 5170 and 5370');
  }

  async spawn(task: string, repo: string, claudePath: string): Promise<Agent> {
    const live = this.agents.filter((a) => a.status !== 'stopped' && a.status !== 'error').length;
    const cap = readConfig().maxAgents;
    if (live >= cap) throw new Error(`${cap} agents are running, the cap for your plan. Archive one first, or raise maxAgents in ~/.mindview/config.json.`);
    this.seq += 1;
    const slug = slugify(task);
    const { path, branch } = await addWorktree(repo, String(this.seq), slug);
    const port = await this.nextPort();
    let agent!: Agent;
    agent = new Agent(task, repo, path, branch, port, claudePath, {
      changed: this.changed,
      chat: (item) => this.emitChat(agent.id, item),
      ask: (ask) => {
        this.asks.push(ask);
        this.changed();
      },
      askDone: (id) => {
        this.asks = this.asks.filter((a) => a.id !== id);
        this.changed();
      },
      limits: (l) => {
        this.limits = { ...this.limits, ...l };
        this.changed();
      },
    });
    this.agents.push(agent);
    this.renumber();
    agent.start();
    this.changed();
    return agent;
  }

  private renumber() {
    this.agents.forEach((a, i) => (a.n = i + 1));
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
