// SPDX-License-Identifier: LGPL-3.0-only
// Tool surface of a mineflayer body. The names match the mod's body tools.

export const BODY_TOOL_SPECS = [
  {
    name: 'lua',
    description: 'Runs a Lua 5.4 program that acts through your API, and returns one receipt when it ends. '
      + 'This is how you do anything in the world: every function is listed by buddy_guide.\n'
      + '- Every buddy.* call is synchronous: it returns when the body has finished it.\n'
      + '- Write steps as one program when the next step depends on what a call returned.\n'
      + '- A failed call raises a Lua error; catch it with pcall when you want to go on.\n'
      + '- print() writes to stdout; return writes a value; both appear in the receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'The Lua program.' },
      },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'skill',
    description: 'Reads a skill — reference knowledge on one topic, written as Markdown — and returns its text. '
      + 'Read one when the work touches its topic. A skill may name a supporting file; load it with file.',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'The skill name, as the skills directory lists it.' },
        file: { type: 'string', description: 'Relative path of a supporting file the skill names, e.g. references/baroque.md.' },
        page: { type: 'integer', description: 'Which page of a long text; omit for the first.', minimum: 1, maximum: 99 },
      },
      required: ['skill'],
      additionalProperties: false,
    },
  },
  {
    name: 'todo',
    description: 'Writes down your plan for work of several physical phases. Each call gives the whole plan and '
      + 'replaces the one before. One string per step, starting with [ ] (to do), [>] (doing), [x] (done) or [-] (dropped).',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'The whole plan, one string per step in order.',
          items: { type: 'string' },
          minItems: 1,
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory',
    description: 'Keeps your own notes, which outlive this session.\n'
      + '- command "remember": description is the one line; name is the handle (writing a name again replaces it); '
      + 'content is a longer body.\n'
      + '- command "recall": with a name, reads that note; with no name, returns the index.\n'
      + '- command "forget": drops one note for good.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: ['remember', 'recall', 'forget'] },
        name: { type: 'string' },
        description: { type: 'string' },
        type: { type: 'string', enum: ['owner', 'world', 'lesson'] },
        content: { type: 'string' },
        page: { type: 'integer', minimum: 1, maximum: 99 },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
];

export const BODY_TOOL_NAMES = BODY_TOOL_SPECS.map((tool) => tool.name);
