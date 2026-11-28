// SPDX-License-Identifier: LGPL-3.0-only
// Ported from buddy-api/common/src/main/java/com/buddymc/buddy/api/agent/tool/MemoryTool.java
// and the NoteBook store it writes through.

import fs from 'node:fs';
import path from 'node:path';

const PAGE_LINES = 200;
const TYPES = ['owner', 'world', 'lesson'];
const SOFT_MAX = 100;

/** A small JSON-backed note book; notes outlive the session. */
export class NoteBook {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, first_at: Date.now(), notes: [] };
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && Array.isArray(parsed.notes)) {
        this.data = {
          version: 1,
          first_at: Number(parsed.first_at) || Date.now(),
          notes: parsed.notes.filter((note) => note && typeof note.name === 'string'),
        };
      }
    } catch {
      // first run, or a hand-edited file we cannot read
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.file);
  }

  run(args) {
    const command = typeof args.command === 'string' ? args.command : '';
    try {
      switch (command) {
        case 'remember':
          return this.remember(args);
        case 'recall':
          return this.recall(args);
        case 'forget':
          return this.forget(args);
        default:
          throw new Error(`command is remember, recall or forget; got ${command ? `"${command}"` : 'nothing'}`);
      }
    } catch (bad) {
      return { success: false, message: bad.message };
    }
  }

  remember(args) {
    const description = text(args, 'description');
    if (!description) throw new Error('description is missing');
    const type = text(args, 'type') ?? 'world';
    if (!TYPES.includes(type)) throw new Error(`type is ${TYPES.join(', ')}; got "${type}"`);
    let name = text(args, 'name');
    if (name) assertName(name);
    else name = nextFreeName(this.data.notes);
    const existing = this.data.notes.find((note) => note.name === name);
    const day = Math.floor((Date.now() - this.data.first_at) / 86400000) + 1;
    const note = {
      name,
      description,
      type,
      content: text(args, 'content') ?? '',
      day,
      at: Date.now(),
    };
    if (existing) Object.assign(existing, note);
    else this.data.notes.push(note);
    this.save();
    const count = this.data.notes.length;
    return {
      success: true,
      message: count >= SOFT_MAX
        ? `remembered ${name} — you now keep ${count} notes; look for ones to merge or forget`
        : `remembered ${name}; you keep ${count} notes`,
    };
  }

  recall(args) {
    const name = text(args, 'name');
    if (!name) {
      const index = this.index();
      return { success: true, message: index || '(you have no notes)' };
    }
    const note = this.data.notes.find((candidate) => candidate.name === name);
    if (!note) {
      return {
        success: false,
        message: `no note named ${name}; your notes are: ${this.data.notes.map((n) => n.name).join(', ') || '(none)'}`,
      };
    }
    const body = page(note.content || '(no body)', args.page);
    return { success: true, message: `${note.name} (written on day ${note.day}):\n${body}` };
  }

  forget(args) {
    const name = text(args, 'name');
    if (!name) throw new Error('name is missing');
    const before = this.data.notes.length;
    this.data.notes = this.data.notes.filter((note) => note.name !== name);
    if (this.data.notes.length === before) {
      return {
        success: false,
        message: `no note named ${name}; your notes are: ${this.data.notes.map((n) => n.name).join(', ') || '(none)'}`,
      };
    }
    this.save();
    return { success: true, message: `forgot ${name}` };
  }

  index() {
    return this.data.notes
      .map((note) => `- ${note.name} [${note.type}]: ${note.description}`)
      .join('\n');
  }
}

function text(args, key) {
  const value = args?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function nextFreeName(notes) {
  const used = new Set(notes.map((note) => note.name));
  let i = 1;
  while (used.has(`note-${i}`)) i += 1;
  return `note-${i}`;
}

function assertName(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) {
    throw new Error(`note name must be letters, digits, '-' or '_'; got "${name}"`);
  }
}

function page(text_, wanted) {
  const lines = String(text_).split('\n');
  const total = Math.max(1, Math.ceil(lines.length / PAGE_LINES));
  const n = Math.max(1, Math.min(total, Number(wanted) || 1));
  const slice = lines.slice((n - 1) * PAGE_LINES, n * PAGE_LINES).join('\n');
  return n < total ? `${slice}\n\n(page ${n} of ${total} — ask for page ${n + 1})` : slice;
}
