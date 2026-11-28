# Attribution

This project would not exist without the work below. Thank you.

## Numen (言出法随) by Dwinovo

- **Project:** Numen / 言出法随
- **Author:** Dwinovo and the Numen contributors
- **Upstream:** https://github.com/Dwinovo/minecraft-numen
- **License:** LGPL-3.0-only (see `LICENSE`, `licenses/GPL-3.0.txt`)

The companion body, the server-side fake player, the tool layer, pathfinding,
building, the permission layer and the Lua program API are Dwinovo's work.
This port translates part of that design — the `buddy.*` API shape, the task
result contract and the receipt format — to the mineflayer body.

## Buddy (the mod)

- **Project:** Buddy
- **Source:** https://github.com/Buddy-MC/Buddy-Mod
- **License:** LGPL-3.0-only

Buddy is a body-only fork of Numen. The MSP node (`MspCodec`, `MspSignal`,
`MspServer`, `MspConnection`, `MspConfig`, `MspPresence`, `MspDiscovery`,
`MspPublisher`, `MspManifest`), the per-buddy claim model, the task FIFO
(`MspTasks`), the node tool surface (`MspTools`) and the mission/notification
semantics are Buddy's work. This repository is a JavaScript translation of
those parts plus a new mineflayer body.

## What this port changed

- MSP frames, envelope, handshake, dedupe, presence and discovery were
  translated from Java to JavaScript, keeping the wire format byte-compatible
  with `msp-ts` / `msp-py`.
- Tasks, claims, event pushes, heartbeats, stalled detection, cancellation and
  node liveness follow the Buddy model; the body is a mineflayer client instead
  of a server-side `ServerPlayer`.
- The body API is a subset of `buddy.*`. The script layer runs Lua 5.4 on
  wasmoon with a JSON bridge and Lua 5.2 compatibility shims; the upstream mod
  uses a Lua 5.2 engine.
- No upstream art, names or branding are included. "Numen" and "言出法随" are
  reserved names of the original project.

## Third-party Node components

These keep their own licenses; versions are pinned in `package-lock.json`.

| Component | License | Project |
|---|---|---|
| mineflayer | MIT | https://github.com/PrismarineJS/mineflayer |
| mineflayer-pathfinder | MIT | https://github.com/PrismarineJS/mineflayer-pathfinder |
| wasmoon (Lua 5.4 WASM) | MIT | https://github.com/ceifa/wasmoon |
| vec3 | MIT | https://github.com/andrewrk/node-vec3 |
| minecraft-data / prismarine-* (transitive) | MIT | https://github.com/PrismarineJS |

## Thank you

Thank you to Dwinovo, the Numen and Buddy contributors, and the PrismarineJS
community whose libraries make a Node Minecraft body possible.
