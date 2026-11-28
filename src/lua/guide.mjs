// SPDX-License-Identifier: LGPL-3.0-only
// Part of Buddy (https://github.com/Buddy-MC/Buddy).

import { CATALOG } from '../body/actions.mjs';

export function buildGuide(config) {
  const maxCalls = config?.lua?.max_calls ?? 200;
  const maxMinutes = Math.round((config?.lua?.wall_ms ?? 300000) / 60000);
  const skills = config?.skills_path ?? '(not configured)';
  return `# Buddy body on mineflayer

You drive a real Minecraft client connected to the server as an ordinary player. There is no
server-side fake player and no permission layer: the body can do exactly what a player holding
that account can do. Unloaded chunks, server-side lookups and modded blocks are not available.

## MSP tools

- lua {code} — run a Lua 5.4 program against the body; every buddy.* call is synchronous.
- skill {skill, file?, page?} — read a Markdown skill from ${skills}.
- todo {items} — replace the whole plan (one string per step).
- memory {command, name?, description?, type?, content?, page?} — notes that outlive the session.

Use buddy_call for a quick action and buddy_do for a long one. Each buddy has one task queue:
a long task blocks the next task for that buddy, but not other buddies.

## Calling rules

- Positions are tables: {x = 120, y = 64, z = -35}. A scan entry can be passed as-is.
- Item and block names may be written with or without the minecraft: prefix.
- A failed call raises a Lua error. Catch it with pcall when you want to go on; the receipt's
  stderr still records it with the line.
- print(...) writes stdout; return writes the program's value. Both appear in the receipt.
- A run stops at ${maxCalls} API calls or ${maxMinutes} minutes. A body action that is running
  when the task is cancelled is aborted too.
- The receipt's first line is the outcome (ok/error, call count, seconds); after it come stderr,
  the returned value and stdout.

## Lua API

${CATALOG.map((item) => `${item.signature}\n    ${item.summary}`).join('\n\n')}

## Not available on this body

- buddy.locate.* (structure/biome search needs server authority or the seed)
- buddy.build.place and buddy.shape.* (design/shape engines); use buddy.build.block for one block
- modded stations beyond chests and furnaces; buddy.scan.map; buddy.use.sign; buddy.creative.*
- client-side head bubbles and thinking (buddy_bubble / buddy_think return ok=false)
- consent cards: there is no owner client to answer them; keep to the server's rules yourself
- exact vanilla physics/pathfinding: mineflayer approximates it, and anti-cheat plugins may object

Ask the server owner before running a bot, and follow the server's rules.`;
}
