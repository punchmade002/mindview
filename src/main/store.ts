// Small on-disk settings in ~/.mindview: the chosen repo, the agent cap, rules and the privacy fence.

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DIR = join(homedir(), '.mindview');
const CONFIG = join(DIR, 'config.json');
const RULES = join(DIR, 'rules.md');
const FENCE = join(DIR, 'fence.txt');

mkdirSync(DIR, { recursive: true });

interface Config {
  repo: string | null;
  maxAgents: number;
  projectHooks: boolean; // run the repo's own Claude Code hooks (e.g. an auto-push Stop hook)
}

const DEFAULT_RULES = `# Rules every MindView agent follows
- Commit your work in your own worktree as you go. Never push; MindView asks the user first.
- Never stage or read files the privacy fence lists.
- If you start a dev server, use the port in the MINDVIEW_PORT environment variable.
`;

const DEFAULT_FENCE = `# One pattern per line. Agents may not read, edit or stage matching paths.
# A pattern is a plain substring of the path, or a /regex/.
.env
/\\.env\\.txt$/
/mailing list
promo/reels raw/
`;

export function readConfig(): Config {
  try {
    return { repo: null, maxAgents: 4, projectHooks: false, ...JSON.parse(readFileSync(CONFIG, 'utf8')) };
  } catch {
    return { repo: null, maxAgents: 4, projectHooks: false };
  }
}

export function writeConfig(patch: Partial<Config>): Config {
  const next = { ...readConfig(), ...patch };
  writeFileSync(CONFIG, JSON.stringify(next, null, 2));
  return next;
}

export function readRules(): string {
  if (!existsSync(RULES)) writeFileSync(RULES, DEFAULT_RULES);
  return readFileSync(RULES, 'utf8');
}

export function addRule(text: string): string {
  readRules();
  appendFileSync(RULES, `- ${text.replace(/\n/g, ' ').trim()}\n`);
  return readRules();
}

export function readFence(): Array<string | RegExp> {
  if (!existsSync(FENCE)) writeFileSync(FENCE, DEFAULT_FENCE);
  return readFileSync(FENCE, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      if (l.length > 2 && l.startsWith('/') && l.endsWith('/')) {
        try {
          return new RegExp(l.slice(1, -1));
        } catch {
          return l;
        }
      }
      return l;
    });
}

export function fenced(text: string, fence = readFence()): string | null {
  for (const p of fence) {
    if (typeof p === 'string' ? text.includes(p) : p.test(text)) return String(p);
  }
  return null;
}
