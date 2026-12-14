// MindView main process: the window, IPC, the fleet, the coordinator and a shell per agent.

import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IPty } from 'node-pty';
import type { AgentKind, ChatItem, FleetSnapshot, Setup } from '../shared/types';
import { TRANSCRIPTS } from './agent';
import { Coordinator } from './coordinator';
import { findClaude } from './env';
import { Fleet } from './fleet';
import { isRepo } from './git';
import { addRule, readConfig, readRules, writeConfig } from './store';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// node-pty is native. Load it on first use so a bad build only breaks the Shell tab.
let ptyLib: typeof import('node-pty') | null = null;
function loadPty(): typeof import('node-pty') {
  ptyLib ??= require('node-pty') as typeof import('node-pty');
  return ptyLib;
}

let win: BrowserWindow | null = null;
const send = (channel: string, ...args: unknown[]) => win?.webContents.send(channel, ...args);

// The researchers' web scraper: a hidden, sandboxed window with its own cookie jar renders the page,
// so JavaScript-built sites come back as readable text. One page at a time.
let scraping = Promise.resolve('');
function scrape(url: string): Promise<string> {
  const run = async () => {
    if (!/^https?:\/\//.test(url)) return 'Only http and https pages can be scraped.';
    const w = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { partition: 'scraper', sandbox: true, contextIsolation: true, javascript: true } });
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    try {
      await Promise.race([w.loadURL(url), new Promise((_, no) => setTimeout(() => no(new Error('timed out after 25s')), 25000))]);
      await new Promise((r) => setTimeout(r, 1200)); // let client-side rendering settle
      const page = (await w.webContents.executeJavaScript(
        `({ title: document.title, url: location.href, text: document.body ? document.body.innerText : '', links: [...document.querySelectorAll('a[href]')].slice(0, 150).map(a => (a.innerText.trim().slice(0, 80) || '-') + ' -> ' + a.href) })`,
      )) as { title: string; url: string; text: string; links: string[] };
      return `# ${page.title}\n${page.url}\n\n${page.text.replace(/\n{3,}/g, '\n\n').slice(0, 60000)}\n\n## Links\n${page.links.join('\n')}`;
    } catch (e) {
      return `Could not scrape ${url}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      w.destroy();
    }
  };
  scraping = scraping.then(run, run);
  return scraping;
}

const claudePath = findClaude();
const fleet = new Fleet(
  (s: FleetSnapshot) => send('fleet', s),
  (id: string, item: ChatItem) => send('chat', id, item),
  scrape,
);

// The educator runs once a day on the chosen repo, when there is room under the agent cap.
const STATE = join(homedir(), '.mindview', 'state.json');
function educatorDue(): boolean {
  try {
    return Date.now() - (JSON.parse(readFileSync(STATE, 'utf8')).lastEducator ?? 0) > 24 * 3600e3;
  } catch {
    return true;
  }
}
// Only worth a run when some agent worked on this repo in the last day.
function recentWork(repo: string): boolean {
  try {
    const dir = join(TRANSCRIPTS, basename(repo));
    return readdirSync(dir).some((f) => Date.now() - statSync(join(dir, f)).mtimeMs < 24 * 3600e3);
  } catch {
    return false;
  }
}
async function dailyEducator() {
  const repo = readConfig().repo;
  if (!repo || !claudePath || !educatorDue() || !recentWork(repo)) return;
  try {
    await fleet.spawn('', repo, claudePath, 'educator');
    writeFileSync(STATE, JSON.stringify({ lastEducator: Date.now() }));
  } catch {
    /* at the cap: try again next hour */
  }
}
setInterval(() => void dailyEducator(), 3600e3);
let coordinator: Coordinator | null = null;
const ptys = new Map<string, IPty>();

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#141318',
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  // Dev aid: MINDVIEW_SMOKE=/path.png saves a screenshot after load and quits.
  const smoke = process.env.MINDVIEW_SMOKE;
  if (smoke) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        const img = await win!.webContents.capturePage();
        writeFileSync(smoke, img.toPNG());
        app.quit();
      }, 1500),
    );
  }
  // Links and window.open go to the user's browser, never a new Electron window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadFile(join(here, 'renderer', 'index.html'));
}

ipcMain.handle('setup', (): Setup => {
  const c = readConfig();
  return { claudePath, repo: c.repo, rules: readRules(), maxAgents: c.maxAgents };
});

ipcMain.handle('pickRepo', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Choose a git repository', properties: ['openDirectory'] });
  const dir = r.filePaths[0];
  if (!dir) return null;
  if (!(await isRepo(dir))) {
    await dialog.showMessageBox(win!, { type: 'warning', message: 'That folder is not a git repository.', detail: 'MindView gives every agent its own git worktree, so it needs a repo.' });
    return null;
  }
  writeConfig({ repo: dir });
  return dir;
});

ipcMain.handle('spawn', async (_e, task: string, kind: AgentKind = 'builder') => {
  const repo = readConfig().repo;
  if (!claudePath) return { ok: false, error: 'Claude Code is not installed. Install it, run claude /login once, then restart MindView.' };
  if (!repo) return { ok: false, error: 'Choose a repo first: type /repo.' };
  try {
    await fleet.spawn(task, repo, claudePath, kind);
    if (kind === 'educator') writeFileSync(STATE, JSON.stringify({ lastEducator: Date.now() }));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle('send', (_e, id: string, text: string) => fleet.get(id)?.send(text));
ipcMain.handle('answer', (_e, askId: string, allow: boolean, message?: string) => fleet.answer(askId, allow, message));
ipcMain.handle('stop', (_e, id: string) => fleet.get(id)?.stop());
ipcMain.handle('archive', (_e, id: string) => {
  ptys.get(id)?.kill();
  ptys.delete(id);
  return fleet.archive(id);
});
ipcMain.handle('undo', async (_e, id: string) => (await fleet.get(id)?.undo()) ?? { ok: false, error: 'No such agent' });
ipcMain.handle('diff', async (_e, id: string) => {
  const a = fleet.find(id);
  return a ? (await import('./git')).diff(a.worktree) : '';
});
ipcMain.handle('chat', (_e, id: string) => fleet.find(id)?.items ?? []);
ipcMain.handle('context', async (_e, id: string) => (await fleet.find(id)?.contextReport()) ?? null);
ipcMain.handle('adopt', (_e, id: string) => (claudePath ? fleet.adopt(id, claudePath) : 'Claude Code is not installed.'));
ipcMain.handle('ask', async (_e, question: string) => {
  if (!claudePath) return 'Claude Code is not installed, so the coordinator cannot answer yet.';
  coordinator ??= new Coordinator(fleet, claudePath, readConfig().repo ?? app.getPath('home'));
  return coordinator.ask(question);
});
ipcMain.handle('addRule', (_e, text: string) => addRule(text));

ipcMain.handle('ptyOpen', (_e, id: string, cols: number, rows: number) => {
  const a = fleet.find(id);
  if (!a || ptys.has(id)) return;
  let p: IPty;
  try {
    p = loadPty().spawn(process.env.SHELL || '/bin/zsh', ['-l'], {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: a.worktree,
    env: { ...process.env, ...('port' in a && a.port ? { MINDVIEW_PORT: String(a.port), PORT: String(a.port) } : {}) } as Record<string, string>,
    });
  } catch (e) {
    send('pty', id, `The shell could not start: ${String(e)}\r\nRun npm run rebuild in the mindview folder.\r\n`);
    return;
  }
  p.onData((d) => send('pty', id, d));
  p.onExit(() => ptys.delete(id));
  ptys.set(id, p);
});
ipcMain.on('ptyInput', (_e, id: string, data: string) => ptys.get(id)?.write(data));
ipcMain.on('ptyResize', (_e, id: string, cols: number, rows: number) => ptys.get(id)?.resize(cols, rows));
ipcMain.on('openExternal', (_e, url: string) => {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
});

app.whenReady().then(() => {
  createWindow();
  if (claudePath) fleet.startScanning(claudePath); // pick up Claude Code sessions already running
  setTimeout(() => void dailyEducator(), 60e3);
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  for (const p of ptys.values()) p.kill();
  fleet.closeAll();
  coordinator?.close();
});
