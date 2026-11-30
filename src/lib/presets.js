// Ready-made flows, filled in with your accounts (backup slots left out). Edit and save any of them.
export function presets(slots) {
  const a = slots.filter((s) => !s.isBackup).map((s) => s.id);
  const pick = (i) => a[i % Math.max(1, a.length)] ?? null;
  return [
    {
      key: 'relay',
      name: 'Relay chain',
      blurb: 'Each agent works on the previous one’s output: draft → edit → fact-check → polish.',
      steps: [
        { type: 'ask', label: 'Draft', agents: [pick(0)], prompt: '{{input}}' },
        { type: 'ask', label: 'Edit', agents: [pick(1)], prompt: 'Edit this for clarity and tone. Reply with the full edited version.\n\n{{previous}}' },
        {
          type: 'ask',
          label: 'Fact-check',
          agents: [pick(2)],
          prompt: 'Fact-check this. Fix anything wrong and reply with the corrected version.\n\n{{previous}}',
        },
        { type: 'ask', label: 'Polish', agents: [pick(3)], prompt: 'Give this a final polish. Reply with the finished version only.\n\n{{previous}}' },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'critique',
      name: 'Draft, critique, revise',
      blurb: 'One agent writes, another critiques, the writer revises — until the critic says APPROVED.',
      steps: [{ type: 'loop', label: 'Critique loop', writer: pick(0), critic: pick(1), maxRounds: 3 }],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'split',
      name: 'Lead and helpers',
      blurb: 'A lead breaks the task into parts, helpers do them at the same time, the lead combines.',
      steps: [{ type: 'split', label: 'Split the work', lead: pick(0), helpers: a.slice(1) }],
      options: { approval: 'auto', maxMessages: 16 },
    },
    {
      key: 'judge',
      name: 'Everyone answers, a judge picks',
      blurb: 'Ask all but one agent, then the judge compares the answers and merges the best parts.',
      steps: [
        { type: 'ask', label: 'Everyone answers', agents: a.slice(0, -1).length ? a.slice(0, -1) : a, prompt: '{{input}}' },
        {
          type: 'ask',
          label: 'Judge',
          agents: [a[a.length - 1] ?? null],
          prompt:
            'Here are several answers to: "{{input}}"\n\n{{replies}}\n\nSay which is best and why, then write one improved answer that combines their strongest parts.',
        },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'agreement',
      name: 'Agreement check',
      blurb: 'Ask everyone, then have one agent list where the answers agree and where they differ.',
      steps: [
        { type: 'ask', label: 'Everyone answers', agents: a.slice(0, -1).length ? a.slice(0, -1) : a, prompt: '{{input}}' },
        {
          type: 'ask',
          label: 'Compare',
          agents: [a[a.length - 1] ?? null],
          prompt:
            'Compare these answers to "{{input}}". List (1) points they all agree on, (2) where they disagree and who says what, (3) what I should double-check.\n\n{{replies}}',
        },
      ],
      options: { approval: 'auto', maxMessages: 10 },
    },
    {
      key: 'roundtable',
      name: 'Round table',
      blurb: 'Agents take turns building on each other, then a moderator sums up.',
      steps: [{ type: 'roundtable', label: 'Discussion', agents: a.slice(0, Math.max(2, a.length - 1)), rounds: 2, moderator: a[a.length - 1] ?? null }],
      options: { approval: 'auto', maxMessages: 12 },
    },
  ];
}

export const STEP_TYPES = {
  ask: 'Ask agents',
  loop: 'Draft → critique → revise',
  split: 'Lead splits, helpers do parts',
  roundtable: 'Round table',
};

export function newStep(type, slots) {
  const a = slots.filter((s) => !s.isBackup).map((s) => s.id);
  if (type === 'loop') return { type, writer: a[0] ?? null, critic: a[1] ?? a[0] ?? null, maxRounds: 3 };
  if (type === 'split') return { type, lead: a[0] ?? null, helpers: a.slice(1) };
  if (type === 'roundtable') return { type, agents: a.slice(0, 2), rounds: 2, moderator: null };
  return { type: 'ask', agents: a.slice(0, 1), prompt: '{{previous}}' };
}
