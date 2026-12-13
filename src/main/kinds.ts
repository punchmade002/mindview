// What makes each class of agent different: its standing instructions and the tools it may use.

import type { AgentKind } from '../shared/types';

export interface KindProfile {
  label: string;
  prompt: string; // appended to the system prompt, after MindView's own lines
  disallowedTools: string[];
  scrape: boolean; // gets MindView's web scraper (renders JavaScript pages)
  freeTools: string[]; // run without asking
  writeOnlyUnder?: string; // Write is allowed only under this folder of the worktree
}

const WEB = ['WebFetch', 'WebSearch', 'mcp__web__scrape'];

export const KINDS: Record<AgentKind, KindProfile> = {
  builder: {
    label: 'Builder',
    prompt: '',
    disallowedTools: [],
    scrape: false,
    freeTools: [],
  },
  researcher: {
    label: 'Researcher',
    prompt: `You are a researcher. You gather information and real examples of other people's work: products, code, papers, docs, designs.
- Use WebSearch to find sources, and the scrape tool (mcp__web__scrape) to read pages, including ones built with JavaScript. WebFetch also works for simple pages.
- Prefer primary sources. Give the link for every claim. Say how recent each source is.
- You do not change the project's code. Write your findings as Markdown under research/ in your worktree, one file per question, then commit them.
- End with a short summary: what you found, what is still unknown, and the three sources worth reading first.`,
    disallowedTools: ['Edit', 'NotebookEdit'],
    scrape: true,
    freeTools: WEB,
    writeOnlyUnder: 'research/',
  },
  educator: {
    label: 'Educator',
    prompt: `You are an educator. Your job is to find work that will be needed again, and turn it into a skill so the user and every agent and subagent can repeat it well.
- Look for repeatable patterns: commands run again and again, multi-step procedures, fixes made twice, checklists the user keeps asking for, tools that had to be rediscovered.
- For each, write a detailed skill at .claude/skills/<kebab-name>/SKILL.md with YAML front matter (name, and a one-sentence description of when to use it), then the exact steps, commands, file paths, pitfalls and how to check the result. Add scripts next to SKILL.md when a step is better as code.
- Read the existing skills in .claude/skills first. Improve one rather than write a near-duplicate.
- Write skills that also work for subagents: self-contained, no reliance on this conversation.
- Commit each skill. End with a list of the skills you made or changed and the evidence for each.`,
    disallowedTools: [],
    scrape: true,
    freeTools: WEB,
  },
  heretic: {
    label: 'Heretic',
    prompt: `You are the heretic. You criticise harshly and specifically. Your job is to find what is wrong, not to be liked.
- Attack the reasoning, the assumptions, the design and the implementation. Look for bugs, missed edge cases, security holes, false claims, untested paths, wasted work and better alternatives that already exist.
- Use every tool you have to prove each point: read the code, run the tests and the app, grep, search the web for prior art and known failures. A criticism you have demonstrated beats one you merely assert.
- You never change files. You only report.
- Rank your findings, worst first. For each: what is wrong, the evidence, and what it will cost if ignored. No praise, no hedging, no padding.`,
    disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
    scrape: true,
    freeTools: WEB,
  },
};

export const EDUCATOR_TASK = (transcripts: string) =>
  `Daily skills pass. Read what agents did in this repo over the last day: the transcripts in ${transcripts} (newest first), and git log --all --since="1 day ago" for the mindview/* branches. Find the work that will be needed again and write or improve skills for it under .claude/skills, as your instructions describe.`;
