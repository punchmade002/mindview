// The coordinator: a Claude session that answers questions about the agents and never does work.
// It has no built-in tools at all (no files, no shell). Its only tools read MindView's fleet state.

import { createSdkMcpServer, query, tool, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentEnv } from './env';
import type { Fleet } from './fleet';
import { diff } from './git';

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

export class Coordinator {
  private q: Query | null = null;
  private feed: ((m: SDKUserMessage) => void) | null = null;
  private waiting: Array<(answer: string) => void> = [];
  private buffer = '';

  constructor(
    private readonly fleet: Fleet,
    private readonly claudePath: string,
    private readonly cwd: string,
  ) {}

  private start() {
    const fleet = this.fleet;
    const byN = (n: number) => fleet.agents.find((a) => a.n === n);
    const server = createSdkMcpServer({
      name: 'fleet',
      tools: [
        tool('list_agents', 'Every agent: number, task, status, what it is doing now, cost, context, files changed, port, branch, and asks waiting on the user.', {}, async () =>
          text(JSON.stringify({ agents: fleet.agents.map((a) => a.view()), asks: fleet.asks, limits: fleet.limits }, null, 1)),
        ),
        tool('agent_chat', 'The latest messages of one agent, by its number.', { n: z.number().int(), last: z.number().int().min(1).max(80).optional() }, async ({ n, last }) => {
          const a = byN(n);
          return text(a ? JSON.stringify(a.items.slice(-(last ?? 30))) : `No agent ${n}`);
        }),
        tool('agent_diff', 'The diff of everything one agent changed, by its number.', { n: z.number().int() }, async ({ n }) => {
          const a = byN(n);
          return text(a ? (await diff(a.worktree)).slice(0, 60000) || 'No changes' : `No agent ${n}`);
        }),
      ],
    });

    async function* stream(self: Coordinator): AsyncGenerator<SDKUserMessage> {
      while (true) yield await new Promise<SDKUserMessage>((r) => (self.feed = r));
    }

    this.q = query({
      prompt: stream(this),
      options: {
        cwd: this.cwd,
        pathToClaudeCodeExecutable: this.claudePath,
        env: agentEnv(),
        tools: [],
        mcpServers: { fleet: server },
        allowedTools: ['mcp__fleet__list_agents', 'mcp__fleet__agent_chat', 'mcp__fleet__agent_diff'],
        settingSources: [],
        model: 'haiku',
        systemPrompt: [
          'You are the MindView coordinator. You watch a fleet of coding agents, named only by number (1, 2, 3, clockwise on a snowflake).',
          'You never do work yourself and cannot edit files. You answer questions about the agents using your fleet tools.',
          'Answer in one to four short plain sentences. Refer to agents by number. Say who is waiting on the user first when relevant.',
          'If asked to do work, say you only watch the agents and suggest starting an agent with the task.',
        ].join('\n'),
      },
    });
    void (async () => {
      for await (const m of this.q!) {
        if (m.type === 'assistant') {
          for (const b of m.message.content) if (b.type === 'text') this.buffer += (this.buffer ? '\n' : '') + b.text;
        } else if (m.type === 'result') {
          const answer = this.buffer.trim() || (m.subtype === 'success' ? 'No answer.' : `Coordinator stopped: ${m.subtype}`);
          this.buffer = '';
          this.waiting.shift()?.(answer);
        }
      }
    })().catch((e) => {
      for (const w of this.waiting.splice(0)) w(`Coordinator error: ${String(e)}`);
      this.q = null;
    });
  }

  ask(question: string): Promise<string> {
    if (!this.q) this.start();
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      const send = () => {
        if (!this.feed) return void setTimeout(send, 50);
        const f = this.feed;
        this.feed = null;
        f({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: question }, parent_tool_use_id: null, origin: { kind: 'human' } });
      };
      send();
    });
  }

  close() {
    this.q?.close();
  }
}
