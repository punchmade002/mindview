// Types shared by the main process, the preload bridge and the renderer.

export type AgentStatus = 'starting' | 'working' | 'waiting' | 'idle' | 'stopped' | 'error';

export type ChatItem =
  | { kind: 'you'; text: string; at: number }
  | { kind: 'coordinator'; text: string; at: number }
  | { kind: 'agent'; text: string; at: number }
  | { kind: 'tool'; text: string; at: number }
  | { kind: 'note'; text: string; at: number };

export interface AgentView {
  id: string;
  n: number; // position on the snowflake, 1-based, clockwise from top
  task: string;
  repo: string;
  worktree: string;
  branch: string;
  port: number;
  status: AgentStatus;
  last: string; // one line: what it is doing now
  costUsd: number;
  context: { used: number; max: number } | null;
  filesChanged: number;
  checkpoints: number;
  serverUp: boolean;
}

export interface Ask {
  id: string;
  agentId: string;
  n: number;
  tool: string;
  summary: string; // one line a person can approve
  reason?: string;
  defaultToNo?: boolean;
}

export interface PlanWindow {
  utilization: number | null; // 0-100 used
  resetsAt: number | null; // epoch ms
}

export interface PlanLimits {
  fiveHour: PlanWindow | null;
  sevenDay: PlanWindow | null;
  status: 'allowed' | 'allowed_warning' | 'rejected' | 'unknown';
  available: boolean; // false on API key sessions
}

export interface Setup {
  claudePath: string | null; // null = Claude Code CLI not found
  repo: string | null;
  rules: string;
  maxAgents: number;
}

export interface FleetSnapshot {
  agents: AgentView[];
  asks: Ask[];
  limits: PlanLimits;
}

export interface MindViewApi {
  setup(): Promise<Setup>;
  pickRepo(): Promise<string | null>;
  spawn(task: string): Promise<{ ok: boolean; error?: string }>;
  send(agentId: string, text: string): Promise<void>;
  answer(askId: string, allow: boolean, message?: string): Promise<void>;
  stop(agentId: string): Promise<void>;
  archive(agentId: string): Promise<string>;
  undo(agentId: string): Promise<{ ok: boolean; error?: string }>;
  diff(agentId: string): Promise<string>;
  chat(agentId: string): Promise<ChatItem[]>;
  ask(question: string): Promise<string>; // coordinator
  addRule(text: string): Promise<string>;
  ptyOpen(agentId: string, cols: number, rows: number): Promise<void>;
  ptyInput(agentId: string, data: string): void;
  ptyResize(agentId: string, cols: number, rows: number): void;
  openExternal(url: string): void;
  onFleet(cb: (s: FleetSnapshot) => void): () => void;
  onChat(cb: (agentId: string, item: ChatItem) => void): () => void;
  onPty(cb: (agentId: string, data: string) => void): () => void;
}
