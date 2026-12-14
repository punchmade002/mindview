// Types shared by the main process, the preload bridge and the renderer.

// Agent classes. Each has its own arm design on the snowflake.
// builder: does the task. researcher: gathers information and examples from the web, writes notes only.
// educator: turns repeated work into skills (runs once a day). heretic: harsh critic, read-only.
export type AgentKind = 'builder' | 'researcher' | 'educator' | 'heretic';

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
  kind: AgentKind;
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
  // Set for a Claude Code session running outside MindView (terminal, desktop app, claude --bg).
  outside?: { kind: 'interactive' | 'background'; pid: number | null; jobId: string | null; canAdopt: boolean };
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

// Everything that shapes one agent's behaviour, for the Context tab.
export interface ContextReport {
  kind: AgentKind;
  model: string | null;
  permissionMode: string | null;
  cwd: string;
  branch: string;
  claudeVersion: string | null;
  outputStyle: string | null;
  projectHooks: boolean; // false = the repo's own hooks are switched off for this agent
  used: number | null;
  max: number | null;
  autoCompactAt: number | null;
  categories: { name: string; tokens: number; kind: string }[];
  promptSections: { name: string; tokens: number }[];
  mindviewPrompt: string; // the text MindView appends to the system prompt
  memory: { path: string; type: string; tokens: number; text: string | null }[];
  tools: { name: string; tokens: number }[];
  mcp: { server: string; tools: number; tokens: number }[];
  skills: { name: string; source: string; tokens: number }[];
  subagents: { name: string; source: string; tokens: number }[];
  hooks: { event: string; source: string; text: string; off: boolean }[];
  permissions: { behavior: string; rule: string; source: string }[];
  fence: string[];
  messages: { name: string; tokens: number }[];
  error?: string; // set when the session could not be asked (not started, or ended)
}

export interface MindViewApi {
  setup(): Promise<Setup>;
  pickRepo(): Promise<string | null>;
  spawn(task: string, kind?: AgentKind): Promise<{ ok: boolean; error?: string }>;
  send(agentId: string, text: string): Promise<void>;
  answer(askId: string, allow: boolean, message?: string): Promise<void>;
  stop(agentId: string): Promise<void>;
  adopt(agentId: string): Promise<string>; // bring an outside session into MindView
  archive(agentId: string): Promise<string>;
  undo(agentId: string): Promise<{ ok: boolean; error?: string }>;
  diff(agentId: string): Promise<string>;
  chat(agentId: string): Promise<ChatItem[]>;
  context(agentId: string): Promise<ContextReport | null>;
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
