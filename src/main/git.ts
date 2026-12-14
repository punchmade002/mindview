// Git helpers: one worktree and branch per agent, and diffs for review.

import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 });
  return stdout;
}

export async function currentBranch(dir: string): Promise<string | null> {
  try {
    return (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() || null;
  } catch {
    return null;
  }
}

export async function isRepo(dir: string): Promise<boolean> {
  try {
    return (await git(dir, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
      .slice(0, 4)
      .join('-') || 'task'
  );
}

// Worktrees live outside the repo so they never show up in its git status.
export async function addWorktree(repo: string, id: string, slug: string): Promise<{ path: string; branch: string }> {
  const root = join(homedir(), '.mindview', 'worktrees', basename(repo));
  mkdirSync(root, { recursive: true });
  const path = join(root, `${id}-${slug}`);
  const branch = `mindview/${id}-${slug}`;
  await git(repo, ['worktree', 'add', '-b', branch, path, 'HEAD']);
  return { path, branch };
}

export async function removeWorktree(repo: string, path: string): Promise<void> {
  await git(repo, ['worktree', 'remove', '--force', path]).catch(() => undefined);
}

// Everything the agent changed since it started: tracked changes plus new files.
export async function diff(worktree: string): Promise<string> {
  const tracked = await git(worktree, ['diff', 'HEAD', '--no-color']).catch(() => '');
  const untracked = (await git(worktree, ['ls-files', '--others', '--exclude-standard']).catch(() => ''))
    .split('\n')
    .filter(Boolean);
  const added = untracked.map((f) => `new file  ${f}`).join('\n');
  return [tracked.trim(), added].filter(Boolean).join('\n\n');
}

export async function changedCount(worktree: string): Promise<number> {
  const out = await git(worktree, ['status', '--porcelain']).catch(() => '');
  return out.split('\n').filter(Boolean).length;
}
