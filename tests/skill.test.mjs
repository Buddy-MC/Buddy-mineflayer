import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSkills, readSkill } from '../src/skill/skills.mjs';
import { TodoBook } from '../src/skill/todo.mjs';
import { NoteBook } from '../src/skill/memory.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillsDir = path.resolve(here, '../../Buddy-Mod/buddy/common/src/main/resources/buddy/skills');

test('skills: the bundled knowledge skills are indexed and readable', async () => {
  const names = (await listSkills(skillsDir)).map((skill) => skill.name);
  assert.ok(names.includes('mining_and_ores'));
  assert.ok(names.includes('building_design'));
  const text = await readSkill(skillsDir, { skill: 'mining_and_ores' });
  assert.match(text, /^<skill_content name="mining_and_ores">/);
  assert.match(text, /Mining and ores/);
});

test('skills: support files are read inside the skill directory only', async () => {
  const file = await readSkill(skillsDir, { skill: 'building_design', file: 'references/baroque.md' });
  assert.match(file, /^<skill_file name="building_design" path="references\/baroque\.md">/);
  await assert.rejects(
    readSkill(skillsDir, { skill: 'building_design', file: '../SKILL.md' }),
    /escapes its skill directory/,
  );
  await assert.rejects(readSkill(skillsDir, { skill: 'nope' }), /unknown skill/);
});

test('todo: the whole plan is validated and replaced', () => {
  const book = new TodoBook();
  const result = book.write({ items: ['[x] walk to the mine', '[>] dig iron', '[ ] smelt'] });
  assert.equal(result.success, true);
  assert.match(result.message, /3 steps/);
  assert.throws(() => book.write({ items: ['dig iron'] }), /must start with/);
  assert.throws(() => book.write({ items: [] }), /items/);
});

test('memory: remember, recall, index and forget survive a reload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-mf-notes-'));
  try {
    const file = path.join(dir, 'notes.json');
    const book = new NoteBook(file);
    const remembered = book.run({ command: 'remember', description: 'main base -340,68,120', type: 'world' });
    assert.equal(remembered.success, true);
    assert.match(remembered.message, /remembered note-1/);

    const index = book.run({ command: 'recall' });
    assert.match(index.message, /- note-1 \[world\]: main base/);

    const body = book.run({ command: 'remember', name: 'base', description: 'base', content: 'line one\nline two' });
    assert.equal(body.success, true);
    const recalled = book.run({ command: 'recall', name: 'base' });
    assert.match(recalled.message, /line one/);

    const reloaded = new NoteBook(file);
    assert.match(reloaded.run({ command: 'recall' }).message, /base/);

    const forgot = reloaded.run({ command: 'forget', name: 'base' });
    assert.equal(forgot.success, true);
    assert.equal(reloaded.run({ command: 'recall', name: 'base' }).success, false);

    const bad = reloaded.run({ command: 'remember', description: 'x', name: 'not a name!' });
    assert.equal(bad.success, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
