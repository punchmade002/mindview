// Finds the user's own Claude Code CLI and builds the environment agents run in.
//
// MindView runs the unmodified `claude` binary the user installed and signed in to with
// `claude /login`. It never reads, stores or passes login tokens: the CLI keeps its own
// credentials. Variables that would switch the CLI to another account or to API billing
// are removed so agents always run on the user's own plan.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STRIP = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
];

let cachedPath: string | null = null;

// Apps opened from the Finder get a bare PATH. Ask the login shell for the real one.
function loginShellPath(): string {
  if (cachedPath) return cachedPath;
  const shell = process.env.SHELL || '/bin/zsh';
  try {
    const out = execFileSync(shell, ['-ilc', 'printf "%s" "$PATH"'], { encoding: 'utf8', timeout: 5000 });
    cachedPath = out.trim().split('\n').pop() || process.env.PATH || '';
  } catch {
    cachedPath = process.env.PATH || '';
  }
  return cachedPath;
}

export function agentEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !STRIP.includes(k)) env[k] = v;
  env.PATH = loginShellPath();
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'mindview/0.1.0';
  return { ...env, ...extra };
}

export function findClaude(): string | null {
  const candidates = [
    join(homedir(), '.claude', 'local', 'claude'),
    join(homedir(), '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
  for (const dir of loginShellPath().split(':')) if (dir) candidates.push(join(dir, 'claude'));
  return candidates.find((p) => existsSync(p)) ?? null;
}
