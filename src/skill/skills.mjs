// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import fs from 'node:fs/promises';
import path from 'node:path';

const PAGE_LINES = 200;
const cache = new Map();
const CACHE_MS = 5000;

function parseFrontmatter(text) {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== '---') return { meta: {}, body: text };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return { meta: {}, body: text };
  const meta = {};
  let lastKey = null;
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (match) {
      lastKey = match[1];
      meta[lastKey] = match[2].trim().replace(/^["']|["']$/g, '');
    } else if (lastKey && line.trim() !== '') {
      meta[lastKey] = `${meta[lastKey]} ${line.trim()}`.trim();
    }
  }
  return { meta, body: lines.slice(end + 1).join('\n') };
}

async function walk(dir, depth, found) {
  if (depth > 4) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, depth + 1, found);
    else if (entry.isFile() && entry.name === 'SKILL.md') found.push(full);
  }
}

async function index(rawDir) {
  const dir = path.resolve(rawDir);
  const hit = cache.get(dir);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.skills;
  const files = [];
  await walk(dir, 0, files);
  const skills = new Map();
  for (const file of files) {
    let text;
    try {
      text = (await fs.readFile(file, 'utf8')).replace(/\r\n?/g, '\n');
    } catch {
      continue;
    }
    const { meta, body } = parseFrontmatter(text);
    const name = (meta.name || path.basename(path.dirname(file))).trim();
    if (!name || skills.has(name)) continue;
    skills.set(name, {
      name,
      description: (meta.description || '').trim(),
      dir: path.dirname(file),
      file,
      body,
    });
  }
  cache.set(dir, { at: Date.now(), skills });
  return skills;
}

function page(text, wanted) {
  const lines = text.split('\n');
  const total = Math.max(1, Math.ceil(lines.length / PAGE_LINES));
  const n = Math.max(1, Math.min(total, Number(wanted) || 1));
  const slice = lines.slice((n - 1) * PAGE_LINES, n * PAGE_LINES).join('\n');
  const footer = n < total ? `\n\n(page ${n} of ${total} — ask for page ${n + 1})` : '';
  return { text: `${slice}${footer}`, page: n, total };
}

/** Read one skill or one of its supporting files, paged. */
export async function readSkill(skillsDir, args) {
  const skills = await index(skillsDir);
  if (skills.size === 0) {
    throw new Error(`no skills found under ${skillsDir}; set skills_dir in the config`);
  }
  const wanted = typeof args.skill === 'string' ? args.skill : null;
  if (!wanted) throw new Error("argument 'skill' is missing: the skill's name");
  const skill = skills.get(wanted);
  if (!skill) {
    throw new Error(`unknown skill: ${wanted}; the skills are: ${[...skills.keys()].join(', ')}`);
  }
  if (typeof args.file === 'string' && args.file.trim()) {
    const filePath = path.resolve(skill.dir, args.file);
    if (filePath !== skill.dir && !filePath.startsWith(`${skill.dir}${path.sep}`)) {
      throw new Error(`support file escapes its skill directory: ${args.file}`);
    }
    const text = (await fs.readFile(filePath, 'utf8')).replace(/\r\n?/g, '\n');
    const paged = page(text, args.page);
    return `<skill_file name="${skill.name}" path="${args.file}">\n${paged.text}\n</skill_file>`;
  }
  const paged = page(skill.body.trim(), args.page);
  return `<skill_content name="${skill.name}">\n${paged.text}\n</skill_content>`;
}

export async function listSkills(skillsDir) {
  const skills = await index(skillsDir);
  return [...skills.values()].map((skill) => ({ name: skill.name, description: skill.description }));
}
