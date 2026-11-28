// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/api/agent/tool/TodoTool.java.

const MARKS = {
  ' ': 'pending',
  '>': 'doing',
  x: 'done',
  X: 'done',
  '-': 'dropped',
};

/** The plan is just this call's arguments; keep the latest whole plan for the runtime state. */
export class TodoBook {
  constructor() {
    this.items = [];
  }

  write(args) {
    if (!Array.isArray(args.items) || args.items.length === 0) {
      throw new Error("argument 'items' is missing: the whole plan, one string per step");
    }
    const items = args.items.map((raw) => parseItem(String(raw)));
    this.items = items;
    const counts = { pending: 0, doing: 0, done: 0, dropped: 0 };
    for (const item of items) counts[item.status] += 1;
    return {
      success: true,
      message: `plan saved: ${items.length} step${items.length === 1 ? '' : 's'} `
        + `(${counts.doing} doing, ${counts.pending} to do, ${counts.done} done, ${counts.dropped} dropped)`,
    };
  }
}

function parseItem(raw) {
  const match = raw.trim().match(/^\[( |x|X|>|-)\]\s*(.+)$/);
  if (!match) {
    throw new Error(`plan item "${raw}" must start with [ ] (to do), [>] (doing), [x] (done) or [-] (dropped)`);
  }
  const content = match[2].trim();
  if (!content) throw new Error(`plan item "${raw}" has a mark but nothing to do`);
  return { content, status: MARKS[match[1]] };
}
