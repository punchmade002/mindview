// MindView window. At rest: the snowflake, plan meters and one ask line. Everything else is a key away.

import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Terminal } from '@xterm/xterm';
import type { AgentKind, AgentView, ChatItem, ContextReport, FleetSnapshot, MindViewApi, Setup } from '../shared/types';

declare global {
  interface Window {
    mindview: MindViewApi;
  }
}

const mv = window.mindview;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const C = { ink: 'oklch(.95 .004 280)', line: 'oklch(.36 .008 280)', hot: 'oklch(.7 .19 15)' };
const KL: Record<AgentKind, string> = { builder: 'Builder', researcher: 'Researcher', educator: 'Educator', heretic: 'Heretic' };
const kindOf = (a: AgentView) => (a.outside ? (a.outside.kind === 'background' ? 'Outside MindView, background' : 'Outside MindView, terminal') : KL[a.kind]);
const LBL: Record<AgentView['status'], string> = { starting: 'Starting', working: 'Working', waiting: 'Waiting on you', idle: 'Idle', stopped: 'Stopped', error: 'Error' };

let setup: Setup;
let snap: FleetSnapshot = { agents: [], asks: [], limits: { fiveHour: null, sevenDay: null, status: 'unknown', available: false } };
let hover: string | null = null;
let open: { agent?: string; tool?: 'localhost' | 'review' | 'rules' } | null = null;
type Tab = 'chat' | 'diff' | 'shell' | 'browser' | 'context';
let tab: Tab = 'chat';
const chats = new Map<string, ChatItem[]>();
let term: Terminal | null = null;
let termFor: string | null = null;

const byId = (id: string | null | undefined) => snap.agents.find((a) => a.id === id);
const pct = (a: AgentView) => (a.context ? a.context.used / a.context.max : 0);
const usd = (n: number) => '$' + n.toFixed(2);
const when = (t: number) => {
  const d = new Date(t),
    hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + hm;
};

// ── snowflake ──
const svg = $('#flake') as unknown as SVGSVGElement;
function draw() {
  const n = snap.agents.length,
    R0 = 74,
    RM = 440,
    k = 9,
    st = (RM - R0) / (k - 1);
  let g = '';
  if (!n) {
    for (let i = 0; i < 6; i++) {
      let d = '';
      for (let j = 0; j < k; j++) d += `<circle cx="${R0 + j * st}" cy="0" r="${11 - j * 0.45}" fill="none" stroke="${C.line}" stroke-width="3"/>`;
      g += `<g transform="rotate(${-90 + i * 60})" opacity=".5">${d}</g>`;
    }
  }
  snap.agents.forEach((a, i) => {
    const ang = -90 + (i * 360) / Math.max(n, 1),
      lit = Math.max(a.status === 'starting' ? 0 : 1, Math.round(pct(a) * k)),
      on = hover === a.id,
      fade = hover && !on,
      w = a.status === 'waiting';
    let d = '';
    for (let j = 0; j < k; j++) d += a.outside ? ring(R0 + j * st, j, j < lit) : unit(a.kind, R0 + j * st, j, j < lit, st);
    if (w) d += `<circle cx="${RM + 40}" cy="0" r="7" fill="${C.hot}"/>`;
    const dim = a.status === 'idle' || a.status === 'stopped' ? 0.55 : 1;
    g += `<g transform="rotate(${ang})" class="arm" data-id="${a.id}" style="cursor:pointer" opacity="${fade ? 0.25 : dim}">${d}<rect x="${R0 - 20}" y="-40" width="${RM - R0 + 80}" height="80" fill="transparent"/></g>`;
    const r = (ang * Math.PI) / 180,
      c = Math.cos(r),
      L = RM + (w ? 70 : 34);
    g += `<text class="lbl" x="${c * L}" y="${Math.sin(r) * L}" dy=".35em" text-anchor="${Math.abs(c) < 0.25 ? 'middle' : c > 0 ? 'start' : 'end'}" fill="${w ? C.hot : C.ink}" opacity="${fade ? 0.3 : 1}" style="pointer-events:none">${a.n}</text>`;
  });
  g += `<g id="core" style="cursor:pointer"><circle r="56" fill="none" stroke="${C.line}" stroke-width="3"/><circle r="30" fill="${C.ink}"/></g>`;
  svg.innerHTML = g;
  sizeText();
}
// One unit of an arm. Lit units show context used. Each class of agent has its own shape, all white.
function unit(kind: AgentKind, x: number, j: number, lit: boolean, st: number): string {
  const paint = lit ? `fill="${C.ink}"` : `fill="none" stroke="${C.line}" stroke-width="3"`;
  if (kind === 'researcher') {
    const w = st * 0.62,
      h = lit ? 26 - j * 1.2 : 16 - j * 0.6;
    return `<rect x="${x - w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${h / 2}" ${paint}/>`;
  }
  if (kind === 'educator') {
    const r = lit ? 19 - j * 0.85 : 12 - j * 0.5;
    return `<rect x="${-r}" y="${-r}" width="${2 * r}" height="${2 * r}" rx="2" transform="translate(${x} 0) rotate(45)" ${paint}/>`;
  }
  if (kind === 'heretic') {
    const h = lit ? 22 - j * 0.9 : 15 - j * 0.6,
      w = h * 0.8;
    return `<polyline points="${x - w / 2},${-h} ${x + w / 2},0 ${x - w / 2},${h}" fill="none" stroke="${lit ? C.ink : C.line}" stroke-width="${lit ? 8 : 3}" stroke-linejoin="miter" stroke-linecap="square"/>`;
  }
  return `<circle cx="${x}" cy="0" r="${lit ? 18 - j * 0.8 : 11 - j * 0.45}" ${paint}/>`;
}
// Sessions running outside MindView: rings, so they read as watched rather than run here.
function ring(x: number, j: number, lit: boolean): string {
  return `<circle cx="${x}" cy="0" r="${lit ? 15 - j * 0.65 : 11 - j * 0.45}" fill="none" stroke="${lit ? C.ink : C.line}" stroke-width="${lit ? 6 : 3}"/>`;
}
function sizeText() {
  const fs = (17 * 1120) / (svg.clientWidth || 600);
  svg.querySelectorAll('.lbl').forEach((t) => t.setAttribute('font-size', String(fs)));
}
const flakeRO = new ResizeObserver(sizeText);
flakeRO.observe(svg);
svg.addEventListener('pointermove', (e) => {
  const g = (e.target as Element).closest('.arm') as HTMLElement | null,
    id = g?.dataset.id ?? null;
  if (id !== hover) {
    hover = id;
    draw();
    renderRead();
  }
});
svg.addEventListener('pointerleave', () => {
  if (hover) {
    hover = null;
    draw();
    renderRead();
  }
});
svg.addEventListener('click', (e) => {
  const t = e.target as Element;
  if (t.closest('#core')) return $('#q').focus();
  const g = t.closest('.arm') as HTMLElement | null;
  if (g?.dataset.id) openAgent(g.dataset.id);
});

// ── readout and meters ──
function renderRead() {
  const a = byId(hover),
    el = $('#read');
  if (!a) {
    const cost = snap.agents.reduce((s, x) => s + x.costUsd, 0);
    el.innerHTML = snap.agents.length ? `<div class="st">${snap.agents.length} agents · ${usd(cost)} in API terms</div>` : '';
    return;
  }
  el.innerHTML = `<div><h2>${a.n} <span class="kind">${kindOf(a)}</span></h2><div class="st ${a.status}">${LBL[a.status]}. ${esc(a.last)}</div></div>
  <div class="sel">${esc(a.task)}</div>
  <dl>
   <div><dt>Context</dt><dd>${a.context ? `<span class="num">${Math.round(a.context.used / 1000)}k / ${Math.round(a.context.max / 1000)}k</span><div class="bar"><b class="${pct(a) > 0.8 ? 'hot' : ''}" style="width:${pct(a) * 100}%"></b></div>` : '<span class="dim">After its first reply</span>'}</dd></div>
   <div><dt>Files changed</dt><dd>${a.filesChanged}</dd></div>
   ${a.outside
     ? `<div><dt>Where</dt><dd><code>${esc(a.worktree)}</code>${a.branch ? `<br><code>${esc(a.branch)}</code>` : ''}</dd></div>`
     : `<div><dt>Where</dt><dd><code>${esc(a.branch)}</code><br><code>localhost:${a.port}</code> <span class="dim">${a.serverUp ? 'serving' : 'no server yet'}</span></dd></div>
   <div><dt>Cost</dt><dd><span class="num">${usd(a.costUsd)}</span> <span class="dim">API equivalent, on your plan</span></dd></div>`}
  </dl>`;
}
function renderPlan() {
  const l = snap.limits,
    row = (name: string, w: { utilization: number | null; resetsAt: number | null } | null | undefined) => {
      if (!w || w.utilization == null) return '';
      const left = Math.max(0, 100 - w.utilization);
      return `<div><div class="pl"><span><b>${Math.round(left)}%</b> ${name} left</span><span>${w.resetsAt ? 'resets ' + when(w.resetsAt) : ''}</span></div><div class="bar"><b class="${left < 20 ? 'hot' : ''}" style="width:${left}%"></b></div></div>`;
    };
  const rows = row('session', l.fiveHour) + row('weekly', l.sevenDay);
  $('#plan').innerHTML = rows || (l.status === 'rejected' ? '<div class="pl hot">Plan limit reached</div>' : '');
}

// ── coordinator log and asks ──
const log = $('#log');
function say(html: string, cls = 'c') {
  const d = document.createElement('div');
  d.className = 'm ' + cls;
  d.innerHTML = html;
  log.appendChild(d);
  while (log.children.length > 10) log.firstChild!.remove();
  log.scrollTop = log.scrollHeight;
  return d;
}
const who = (a: AgentView) => `<span class="who" data-id="${a.id}">${a.n}</span>`;
log.addEventListener('click', (e) => {
  const w = (e.target as Element).closest('.who') as HTMLElement | null;
  if (w?.dataset.id) openAgent(w.dataset.id);
});
function renderAsks() {
  $('#asks').innerHTML = snap.asks
    .map(
      (k) =>
        `<div class="ask"><span><b>${k.n}</b><code>${esc(k.summary)}</code>${k.reason ? `<br><span class="dim">${esc(k.reason)}</span>` : ''}</span><button class="tb ${k.defaultToNo ? '' : 'go'}" data-ask="${k.id}" data-allow="1">Allow</button><button class="tb ${k.defaultToNo ? 'go' : ''}" data-ask="${k.id}" data-allow="0">Deny</button><button class="tb" data-open="${k.agentId}">Open</button></div>`,
    )
    .join('');
}
$('#asks').addEventListener('click', (e) => {
  const b = (e.target as Element).closest('button') as HTMLButtonElement | null;
  if (!b) return;
  if (b.dataset.open) return openAgent(b.dataset.open);
  if (b.dataset.ask) void mv.answer(b.dataset.ask, b.dataset.allow === '1');
});

// ── palette and ask line ──
type Cmd = [string, string, string, (rest: string) => void];
const CMDS: Cmd[] = [
  ['/new', 'Start a builder on a task', 'N', (rest) => (rest ? void spawn(rest) : prefill('/new '))],
  ['/research', 'Start a researcher: finds information and examples on the web', '', (rest) => (rest ? void spawn(rest, 'researcher') : prefill('/research '))],
  ['/heretic', 'Start a heretic on an agent (“3”) or an idea', '', (rest) => (rest ? void spawn(rest, 'heretic') : prefill('/heretic '))],
  ['/educate', 'Start an educator now: turns repeated work into skills (also runs daily)', '', (rest) => void spawn(rest, 'educator')],
  ['/repo', 'Choose the git repo agents work in', '', () => void pickRepo()],
  ['/localhost', 'Dev servers by agent', 'L', () => openTool('localhost')],
  ['/review', 'Every agent’s changes in one place', 'R', () => openTool('review')],
  ['/rules', 'What every agent must follow', 'U', () => openTool('rules')],
  ['/rule', 'Add a rule for all agents', '', (rest) => (rest ? void addRule(rest) : prefill('/rule '))],
];
let palSel = 0,
  palList: Cmd[] = [];
const q = $<HTMLInputElement>('#q');
function prefill(v: string) {
  q.value = v;
  q.focus();
  renderPal();
}
function renderPal() {
  const p = $('#pal');
  if (!q.value.startsWith('/') || q.value.includes(' ')) return p.classList.remove('on');
  const f = q.value.slice(1).toLowerCase();
  palList = CMDS.filter((c) => c[0].slice(1).startsWith(f));
  if (!palList.length) return p.classList.remove('on');
  palSel = Math.min(palSel, palList.length - 1);
  p.innerHTML = palList.map((c, i) => `<button type="button" class="${i === palSel ? 'sel' : ''}" data-i="${i}"><code>${c[0]}</code><span>${c[1]}</span></button>`).join('');
  p.classList.add('on');
}
$('#pal').addEventListener('click', (e) => {
  const b = (e.target as Element).closest('button') as HTMLElement | null;
  if (b) run(palList[Number(b.dataset.i)], '');
});
function run(c: Cmd, rest: string) {
  q.value = '';
  renderPal();
  c[3](rest);
}
q.addEventListener('input', () => {
  palSel = 0;
  renderPal();
});
q.addEventListener('keydown', (e) => {
  if (!$('#pal').classList.contains('on')) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    palSel = (palSel + (e.key === 'ArrowDown' ? 1 : -1) + palList.length) % palList.length;
    renderPal();
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    prefill(palList[palSel][0] + ' ');
  }
});
$('#ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = q.value.trim();
  if (!v) return;
  if (v.startsWith('/')) {
    const [head, ...rest] = v.split(' ');
    const c = CMDS.find((x) => x[0] === head) ?? ($('#pal').classList.contains('on') ? palList[palSel] : undefined);
    if (c) return run(c, rest.join(' ').trim());
  }
  q.value = '';
  renderPal();
  if (!snap.agents.length) return void spawn(v);
  const n = v.match(/^([1-9])$/);
  if (n && snap.agents[Number(n[1]) - 1]) return openAgent(snap.agents[Number(n[1]) - 1].id);
  say(esc(v), 'u');
  const pending = say('<span class="dim">Thinking…</span>');
  void mv.ask(v).then((answer) => {
    pending.innerHTML = linkNumbers(esc(answer));
  });
});
// Turn "agent 3" or a lone "3" into a link that opens that agent.
function linkNumbers(html: string) {
  return html.replace(/\b(?:agent |Agent )?([1-9])\b(?![\d%.:k])/g, (m, d: string) => {
    const a = snap.agents[Number(d) - 1];
    return a ? m.replace(d, who(a)) : m;
  });
}
async function spawn(task: string, kind: AgentKind = 'builder') {
  if (!setup.repo) {
    say('Choose a repo first.');
    if (!(await pickRepo())) return;
  }
  const r = await mv.spawn(task, kind);
  if (!r.ok) say(esc(r.error ?? 'Could not start the agent.'));
}
async function pickRepo() {
  const r = await mv.pickRepo();
  if (r) {
    setup.repo = r;
    say(`Agents will work in <code>${esc(r)}</code>.`);
    placeholder();
  }
  return r;
}
async function addRule(text: string) {
  setup.rules = await mv.addRule(text);
  say(`Rule added. New agents follow it from their first message: “${esc(text)}”`);
}
function placeholder() {
  q.placeholder = !setup.claudePath
    ? 'Install Claude Code and run claude /login first'
    : !setup.repo
      ? 'Type /repo to choose a git repo'
      : snap.agents.length
        ? 'Ask about your agents, or /new for another'
        : 'What should the first agent do?';
  $('#keys').textContent = open?.agent
    ? 'C chat · D diff · T shell · B browser · X context · Esc or click outside to close'
    : snap.agents.length
      ? `1–${Math.min(9, snap.agents.length)} open an agent · / commands · N new · L localhost · R review`
      : '/ commands';
}

// ── drawer ──
const D = $('#drawer');
function showDrawer() {
  document.body.classList.add('drawer');
  D.classList.add('on');
  D.setAttribute('aria-hidden', 'false');
  placeholder();
}
function closeDrawer() {
  open = null;
  document.body.classList.remove('drawer');
  D.classList.remove('on');
  D.setAttribute('aria-hidden', 'true');
  if (setup) placeholder();
}
$('#dclose').onclick = closeDrawer;
async function openAgent(id: string, t: Tab = 'chat') {
  open = { agent: id };
  tab = t;
  if (!chats.has(id) || byId(id)?.outside) chats.set(id, await mv.chat(id));
  renderDrawer();
  showDrawer();
}
function openTool(name: 'localhost' | 'review' | 'rules') {
  open = { tool: name };
  renderDrawer();
  showDrawer();
}
const TABS: Array<[Tab, string]> = [
  ['chat', 'Chat'],
  ['diff', 'Diff'],
  ['shell', 'Shell'],
  ['browser', 'Browser'],
  ['context', 'Context'],
];
const TAB_KEYS: Record<string, Tab> = { c: 'chat', d: 'diff', t: 'shell', b: 'browser', x: 'context' };
function renderHead(a: AgentView) {
  $('#dtitle').textContent = String(a.n);
  $('#dsub').className = 'st ' + a.status;
  $('#dsub').textContent = `${kindOf(a)} · ${LBL[a.status]}. ${a.task}`;
  if (a.outside) {
    if (tab === 'browser') tab = 'chat';
    $('#hdact').innerHTML = `<code class="dim">${esc(a.worktree)}</code>${a.outside.canAdopt ? `<button class="tb go" data-act="adopt">Bring into MindView</button>` : ''}`;
    $('#tabs').innerHTML = TABS.filter((t) => t[0] !== 'browser')
      .map((t) => `<button class="tb" role="tab" data-tab="${t[0]}" aria-selected="${tab === t[0]}">${t[1]}</button>`)
      .join('');
    return;
  }
  $('#hdact').innerHTML = `<code class="dim">${esc(a.branch)} · :${a.port}</code><button class="tb" data-act="undo" ${a.checkpoints ? '' : 'disabled'}>Undo last message</button><button class="tb" data-act="stop">Stop</button><button class="tb" data-act="archive">Archive</button>`;
  $('#tabs').innerHTML = TABS.map((t) => `<button class="tb" role="tab" data-tab="${t[0]}" aria-selected="${tab === t[0]}" title="Key ${Object.keys(TAB_KEYS).find((k) => TAB_KEYS[k] === t[0])!.toUpperCase()}">${t[1]}</button>`).join('');
}
function renderDrawer() {
  const m = $('#dmain');
  if (!open) return;
  if (open.agent) {
    const a = byId(open.agent);
    if (!a) return closeDrawer();
    renderHead(a);
    if (tab === 'chat') {
      m.innerHTML = `<div class="cw"><div id="dbody"></div><div id="rail"><div id="thumb"></div></div></div>${
        a.outside
          ? `<div id="dsend" class="dim">${a.outside.kind === 'background' ? 'This runs as a background session.' : 'This runs in your terminal.'} Bring it into MindView to message it here.</div>`
          : `<form id="dsend"><input id="dq" placeholder="Message agent ${a.n}" aria-label="Message this agent"></form>`
      }`;
      const b = $('#dbody');
      b.innerHTML = (chats.get(a.id) ?? []).map((i) => line(i, a)).join('');
      b.scrollTop = b.scrollHeight;
      b.addEventListener('scroll', rail);
      requestAnimationFrame(rail);
      if (!a.outside) $('#dsend').addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = $<HTMLInputElement>('#dq'),
          v = inp.value.trim();
        if (!v) return;
        inp.value = '';
        void mv.send(a.id, v);
      });
      document.getElementById('dq')?.focus();
    } else if (tab === 'diff') {
      m.innerHTML = `<div class="pane diff" id="dpane"><div class="dim">Loading…</div></div>`;
      void mv.diff(a.id).then((d) => {
        const p = document.getElementById('dpane');
        if (p) p.innerHTML = d ? renderDiff(d) : '<div class="empty">No changes yet.</div>';
      });
    } else if (tab === 'context') {
      m.innerHTML = `<div class="pane" id="cpane"><div class="dim">Reading agent ${a.n}’s session…</div></div>`;
      void mv.context(a.id).then((r) => {
        const p = document.getElementById('cpane');
        if (p && open?.agent === a.id && tab === 'context') p.innerHTML = r ? renderContext(r) : '<div class="empty">This agent has ended.</div>';
      });
    } else if (tab === 'shell') {
      m.innerHTML = `<div id="term"></div>`;
      mountTerm(a);
    } else {
      m.innerHTML = `<div class="addr"><code>localhost:${a.port}</code><button class="tb" id="reload">Reload</button><button class="tb" id="ext">Open in browser</button></div>${a.serverUp ? `<iframe id="web" src="http://localhost:${a.port}/"></iframe>` : `<div class="empty">Nothing is serving on port ${a.port} yet. Agents are told to use this port; you can also start a server in the Shell tab.</div>`}`;
      $('#reload').onclick = () => renderDrawer();
      $('#ext').onclick = () => mv.openExternal(`http://localhost:${a.port}/`);
    }
    return;
  }
  $('#hdact').innerHTML = '';
  $('#tabs').innerHTML = '';
  $('#dsub').className = 'st';
  if (open.tool === 'localhost') {
    $('#dtitle').textContent = 'Localhost';
    $('#dsub').textContent = 'A port for every agent, picked for you';
    m.innerHTML = `<div class="pane">${snap.agents.map((a) => `<div class="row"><code>:${a.port}</code><span class="who" data-id="${a.id}">${a.n}</span><span><code>${esc(a.branch)}</code><br><span class="dim">${a.serverUp ? 'serving' : 'not serving'}</span></span><button class="tb ${a.serverUp ? 'go' : ''}" data-browse="${a.id}">Open</button></div>`).join('') || '<div class="empty">No agents yet.</div>'}</div>`;
  } else if (open.tool === 'review') {
    $('#dtitle').textContent = 'Review';
    $('#dsub').textContent = 'Every agent’s changes, files touched by more than one agent first';
    m.innerHTML = `<div class="pane diff" id="rpane"><div class="dim">Loading…</div></div>`;
    void Promise.all(snap.agents.map(async (a) => [a, await mv.diff(a.id)] as const)).then((all) => {
      const files = new Map<string, number[]>();
      for (const [a, d] of all) for (const f of filesIn(d)) files.set(f, [...(files.get(f) ?? []), a.n]);
      const overlaps = [...files].filter(([, ns]) => ns.length > 1);
      const head = overlaps.length ? `<div class="sec hot">Overlaps</div>${overlaps.map(([f, ns]) => `<div><code>${esc(f)}</code> <span class="dim">changed by ${ns.join(' and ')}</span></div>`).join('')}` : '';
      const body = all.map(([a, d]) => `<div class="sec">${who(a)} · <code>${esc(a.branch)}</code></div>${d ? renderDiff(d) : '<div class="dim">No changes.</div>'}`).join('');
      const p = document.getElementById('rpane');
      if (p) p.innerHTML = head + body || '<div class="empty">No agents yet.</div>';
    });
  } else {
    $('#dtitle').textContent = 'Rules';
    $('#dsub').textContent = 'From ~/.mindview/rules.md. Add one with /rule.';
    m.innerHTML = `<div class="pane"><pre class="sel">${esc(setup.rules)}</pre></div>`;
  }
}
// ── context: everything that shapes the agent ──
const kt = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n));
function rows(list: Array<[string, string]>, empty = 'None') {
  return list.length ? list.map(([l, r]) => `<div class="cr"><span>${l}</span><span class="num dim">${r}</span></div>`).join('') : `<div class="dim">${empty}</div>`;
}
function renderContext(r: ContextReport) {
  const max = r.max || 1;
  const used = r.categories.filter((c) => c.kind !== 'free' && c.tokens > 0).sort((x, y) => y.tokens - x.tokens);
  const facts = [r.model, r.permissionMode && `${r.permissionMode} permissions`, r.claudeVersion && `Claude Code ${r.claudeVersion}`, r.outputStyle && r.outputStyle !== 'default' && `${r.outputStyle} style`].filter(Boolean).join(' · ');
  return `${r.error ? `<div class="hot">${esc(r.error)}</div>` : ''}
  <div class="dim">${esc(facts)}</div><div class="dim"><code>${esc(r.cwd)}</code></div>
  <div class="sec">Context window</div>
  ${r.used != null ? `<div class="pl"><span><b>${kt(r.used)}</b> of ${kt(max)} used</span><span>${r.autoCompactAt ? 'compacts at ' + kt(r.autoCompactAt) : 'no auto-compact'}</span></div><div class="bar"><b class="${r.used / max > 0.8 ? 'hot' : ''}" style="width:${(r.used / max) * 100}%"></b></div>` : '<div class="dim">After its first reply</div>'}
  ${used.map((c) => `<div class="cr"><span>${esc(c.name)}</span><span class="num dim">${kt(c.tokens)}</span><div class="bar"><b style="width:${(c.tokens / max) * 100}%"></b></div></div>`).join('')}
  ${r.messages.length ? `<div class="sec">Conversation</div>${rows(r.messages.map((x) => [esc(x.name), kt(x.tokens)]))}` : ''}
  <div class="sec">System prompt</div>
  ${rows(r.promptSections.map((x) => [esc(x.name), kt(x.tokens)]), 'Sections appear after its first reply')}
  <details><summary>Added by MindView, for this ${KL[r.kind].toLowerCase()}</summary><pre class="sel">${esc(r.mindviewPrompt)}</pre></details>
  <div class="sec">Project memory</div>
  ${r.memory.length ? r.memory.map((f) => `<details><summary><code>${esc(f.path)}</code> <span class="dim">${esc(f.type)} · ${kt(f.tokens)}</span></summary>${f.text == null ? '<div class="dim">Not shown: unreadable or behind the privacy fence.</div>' : `<pre class="sel">${esc(f.text)}</pre>`}</details>`).join('') : '<div class="dim">No CLAUDE.md or memory files loaded.</div>'}
  <div class="sec">Skills</div>${rows(r.skills.map((x) => [esc(x.name), `${esc(x.source)} · ${kt(x.tokens)}`]))}
  <div class="sec">Subagents</div>${rows(r.subagents.map((x) => [esc(x.name), `${esc(x.source)} · ${kt(x.tokens)}`]))}
  <div class="sec">MCP servers</div>${rows(r.mcp.map((x) => [esc(x.server), `${x.tools} tools · ${kt(x.tokens)}`]))}
  <div class="sec">Built-in tools</div><div class="dim">${r.tools.map((t) => esc(t.name)).join(', ') || 'None'}</div>
  <div class="sec">Hooks</div>
  <div class="dim">${r.projectHooks ? 'The repo’s own hooks run for this agent.' : 'The repo’s own hooks are off for MindView agents. Set projectHooks to true in ~/.mindview/config.json to run them.'}</div>
  ${rows(r.hooks.map((h) => [`<code>${esc(h.text)}</code>`, `${esc(h.event)} · ${esc(h.source)}${h.off ? ' · off' : ''}`]), 'No hooks from settings files')}
  <div class="sec">Permission rules</div>${rows(r.permissions.map((x) => [`<code>${esc(x.rule)}</code>`, `${x.behavior} · ${esc(x.source)}`]))}
  <div class="sec">Privacy fence</div><div class="dim">${r.fence.map((f) => `<code>${esc(f)}</code>`).join(' &nbsp; ')}</div>
  <div class="sec"><button class="tb go" id="crefresh">Refresh</button></div>`;
}
function filesIn(d: string) {
  return [...d.matchAll(/^diff --git a\/(\S+)|^new file {2}(.+)$/gm)].map((x) => x[1] ?? x[2]);
}
function renderDiff(d: string) {
  return d
    .split('\n')
    .slice(0, 4000)
    .map((l) => `<div class="${l.startsWith('diff --git') || l.startsWith('new file') ? 'h' : l.startsWith('+') && !l.startsWith('+++') ? 'a' : l.startsWith('-') && !l.startsWith('---') ? 'r' : ''}">${esc(l) || ' '}</div>`)
    .join('');
}
$('#dmain').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.id === 'crefresh') return renderDrawer();
  if (t.dataset.browse) return void openAgent(t.dataset.browse, 'browser');
  const w = t.closest('.who') as HTMLElement | null;
  if (w?.dataset.id) void openAgent(w.dataset.id);
});
$('#tabs').addEventListener('click', (e) => {
  const b = (e.target as Element).closest('[data-tab]') as HTMLElement | null;
  if (b) {
    tab = b.dataset.tab as Tab;
    renderDrawer();
  }
});
$('#hdact').addEventListener('click', async (e) => {
  const b = (e.target as Element).closest('[data-act]') as HTMLElement | null;
  const a = byId(open?.agent);
  if (!b || !a) return;
  if (b.dataset.act === 'undo') {
    const r = await mv.undo(a.id);
    if (!r.ok) say(`Could not undo ${who(a)}: ${esc(r.error)}`);
  }
  if (b.dataset.act === 'stop') await mv.stop(a.id);
  if (b.dataset.act === 'adopt') {
    (b as HTMLButtonElement).disabled = true;
    say(esc(await mv.adopt(a.id)));
    closeDrawer();
  }
  if (b.dataset.act === 'archive') {
    const msg = await mv.archive(a.id);
    say(esc(msg));
    closeDrawer();
  }
});
function line(i: ChatItem, a: AgentView) {
  const lbl = { you: 'You', coordinator: 'Coordinator', agent: 'Agent ' + a.n, tool: '', note: '' }[i.kind];
  return i.kind === 'tool' || i.kind === 'note' ? `<div class="t ${i.kind}"><code>${esc(i.text)}</code></div>` : `<div class="t ${i.kind}"><small>${lbl}</small>${esc(i.text)}</div>`;
}
function rail() {
  const b = document.getElementById('dbody'),
    r = document.getElementById('rail');
  if (!b || !r) return;
  const h = r.clientHeight,
    H = b.scrollHeight || 1;
  r.querySelectorAll('i').forEach((x) => x.remove());
  b.querySelectorAll<HTMLElement>('.t.you,.t.coordinator').forEach((el, k) => {
    const i = document.createElement('i');
    i.className = el.classList.contains('you') ? 'you' : 'coordinator';
    i.style.top = Math.min(h - 5, (el.offsetTop / H) * h) + 'px';
    i.dataset.k = String(k);
    i.title = (el.textContent ?? '').slice(0, 80);
    r.appendChild(i);
  });
  const t = $('#thumb');
  t.style.top = (b.scrollTop / H) * h + 'px';
  t.style.height = Math.max(12, (b.clientHeight / H) * h) + 'px';
}
D.addEventListener('click', (e) => {
  const r = (e.target as Element).closest('#rail');
  if (!r) return;
  const b = $('#dbody'),
    rc = r.getBoundingClientRect(),
    k = (e.target as HTMLElement).dataset.k;
  if (k) return b.querySelectorAll('.t.you,.t.coordinator')[Number(k)]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  b.scrollTop = ((e.clientY - rc.top) / rc.height) * b.scrollHeight - b.clientHeight / 2;
});

// ── shell ──
function mountTerm(a: AgentView) {
  const host = $('#term');
  if (!term) {
    term = new Terminal({ fontFamily: 'SF Mono, Menlo, monospace', fontSize: 13, theme: { background: '#141318', foreground: '#eeeef2' }, cursorBlink: true });
    term.onData((d) => termFor && mv.ptyInput(termFor, d));
  }
  term.open(host);
  if (termFor !== a.id) {
    term.reset();
    termFor = a.id;
  }
  const fit = () => {
    const cols = Math.max(20, Math.floor((host.clientWidth - 4) / 7.8)),
      rows = Math.max(5, Math.floor(host.clientHeight / 17));
    term!.resize(cols, rows);
    mv.ptyResize(a.id, cols, rows);
    return [cols, rows] as const;
  };
  const [c, r] = fit();
  void mv.ptyOpen(a.id, c, r);
  term.focus();
}
mv.onPty((id, d) => {
  if (id === termFor) term?.write(d);
});

// ── keys ──
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if ($('#pal').classList.contains('on')) {
      q.value = '';
      return renderPal();
    }
    return closeDrawer();
  }
  const t = e.target as HTMLElement;
  if (t.closest?.('input,textarea,.xterm') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '/') {
    e.preventDefault();
    return prefill('/');
  }
  if (/^[1-9]$/.test(e.key) && snap.agents[Number(e.key) - 1]) return void openAgent(snap.agents[Number(e.key) - 1].id, open?.agent ? tab : 'chat');
  const tk = TAB_KEYS[e.key.toLowerCase()];
  if (tk && open?.agent) {
    tab = tk;
    return renderDrawer();
  }
  const c = CMDS.find((x) => x[2] && x[2].toLowerCase() === e.key.toLowerCase());
  if (c) {
    e.preventDefault();
    c[3]('');
  }
});

// ── click the background to get out ──
// Anything that is not a control, an arm, the drawer or the ask line closes the open panel and palette.
document.addEventListener('pointerdown', (e) => {
  const t = e.target as Element;
  if (!t.closest('#ask') && $('#pal').classList.contains('on')) {
    q.value = '';
    renderPal();
  }
  if (!open || t.closest('#drawer,.arm,#core,button,a,input,textarea,form,summary,.who,#asks')) return;
  closeDrawer();
});

// ── live updates ──
mv.onFleet((s) => {
  const before = new Set(snap.agents.map((a) => a.id));
  snap = s;
  const fresh = s.agents.filter((a) => !before.has(a.id));
  for (const a of fresh) if (!a.outside && before.size) say(`Started ${who(a)} on <code>${esc(a.branch)}</code>, port ${a.port}.`);
  const found = fresh.filter((a) => a.outside);
  if (found.length) say(`Found ${found.length === 1 ? 'a Claude Code session' : found.length + ' Claude Code sessions'} already running outside MindView: ${found.map(who).join(', ')}. Open one to read it, or bring it in.`);
  draw();
  renderRead();
  renderPlan();
  renderAsks();
  placeholder();
  if (open?.agent) {
    const a = byId(open.agent);
    if (!a) closeDrawer();
    else {
      renderHead(a);
      if (a.outside && tab === 'chat')
        void mv.chat(a.id).then((list) => {
          if ((chats.get(a.id)?.length ?? 0) === list.length) return;
          chats.set(a.id, list);
          if (open?.agent === a.id && tab === 'chat') renderDrawer();
        });
    }
  }
});
mv.onChat((id, item) => {
  const list = chats.get(id) ?? [];
  list.push(item);
  chats.set(id, list);
  const a = byId(id);
  if (open?.agent === id && tab === 'chat' && a) {
    const b = document.getElementById('dbody');
    if (b) {
      const atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
      b.insertAdjacentHTML('beforeend', line(item, a));
      if (atEnd) b.scrollTop = b.scrollHeight;
      rail();
    }
  }
});

void mv.setup().then((s) => {
  setup = s;
  draw();
  renderRead();
  renderPlan();
  placeholder();
  if (!s.claudePath) say('MindView runs your own Claude Code. Install it, run <code>claude /login</code> in a terminal once, then reopen MindView.');
  else if (!s.repo) say('Type <code>/repo</code> to choose the git repo your agents work in.');
});
