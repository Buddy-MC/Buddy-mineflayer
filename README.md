# buddy-mineflayer

Buddy 的第二种身体：把同一套 **MSP** 控制面架在 [mineflayer](https://github.com/PrismarineJS/mineflayer) 上，
让外接大脑驱动一个**普通 Minecraft 客户端**加入任何接受 vanilla 协议的服务器。

```
brain (msp-ts / msp-py) ──MSP/TCP──> buddy-mineflayer (Node)
                                      ├─ msp/    帧、握手、claim、任务 FIFO、信号
                                      ├─ bot/    mineflayer + pathfinder
                                      ├─ lua/    wasmoon + worker，同步的 buddy.* API
                                      └─ skill/  skill / todo / memory
```

## 它是什么

- **普通客户端**：mineflayer 用真实账号（或离线模式）登录，服务器看到的是一个普通玩家。
- **聊天限速**：每个 body 的 `buddy_say` 最多每 2 秒发一条；窗口内到达的多条消息会合并成
  一条（超 256 字保留末尾），避免模型连续汇报触发服务器的 `disconnect.spam`。
- **MSP 节点**：4 字节大端帧、8 字段信封、HELLO/ACK、按节点 id 去重、PING/PONG、
  `buddy_*` 工具、每 buddy 的 claim / 收件箱 / 任务 FIFO / 心跳 / stalled / 取消。
- **Agent 世界描述**：`buddy_world` 返回 `srv:<hash(host:port)>`、`kind=mineflayer`、
  `account_model=existing-account`、`persistence=server-playerdata`；`buddy_despawn`
  断开一个 bot，服务器的 `playerdata` 保留，再次 `buddy_create` 用同一账号回来。
  这样 Brain 的 BUDDIES → 进入/退出世界可以直接驱动 mineflayer。
- **身体 API 子集**：`buddy.status`、`scan`、`move`、`work`、`fight`、`inv`、`gear`、
  `container`、`furnace`、`time`、`use`、`build.block`。完整清单见 `buddy_guide`。
- **Lua 脚本层**：每个任务跑一段 Lua 5.4 程序（wasmoon），`buddy.*` 调用是**同步**的，
  和 mod 里的用法一致；内置 Lua 5.2 兼容垫片（`unpack`、`loadstring`）。

## 它不是什么

- 不是服务端假玩家，也**没有服务端权限层**：能做的就是一个玩家账号能做的。
- 没有客户端 UI：头部气泡、thinking 状态、征询卡片都没有；`buddy_bubble` / `buddy_think`
  返回 `ok: false`。
- 不支持模组服：Forge/Fabric 的自定义握手和包不在 mineflayer 的 vanilla 协议里。
- 不负责反作弊绕过或服务器规则：**先取得服主同意**，并遵守服务器条款。

## 快速开始

要求 Node 22+。

```bash
cd buddy-mineflayer
npm install
cp config/buddy/mineflayer/config.example.json config/buddy/mineflayer/config.json
# 编辑 config.json：server.host / server.port / buddies / owner
npm start
```

MSP 默认监听 `127.0.0.1:8767`（mod 默认 8766，错开端口可以让两者同时跑），节点 id `buddy-mf`。
外接大脑连上来后：

1. `buddy_list` 看到同伴；
2. `buddy_claim`（claim token 若配置了）；
3. `buddy_do { tool: "lua", args: { code: "..." } }` 开始干活；
4. 进度和结束走 `buddy.task` / `buddy.task.progress` / `buddy.task.result`。

## 配置

`config/buddy/mineflayer/config.json`（首次运行会自动生成一份默认配置）：

| 字段 | 说明 |
|---|---|
| `msp.enabled` | 是否启动 MSP 节点 |
| `msp.node_id` | `^[a-z0-9_-]+$`，默认 `buddy-mf` |
| `msp.host` / `msp.port` | 监听地址；默认只绑定回环 |
| `msp.nodes_dir` | 共享目录，默认 `~/.msp/nodes` |
| `msp.allow_peers` | 空数组 = 允许所有对端；否则只允许列出的节点 id |
| `msp.claim_token` | 非空时 `buddy_claim` 必须带匹配的 token |
| `msp.sync_wait_ms` | `buddy_call` 最多等多久 |
| `msp.stall_after_ms` | 任务多久没有结束时发 `stalled`；0 = 关 |
| `msp.auto_cancel_ms` | 任务跑多久自动取消；0 = 关 |
| `server.host/port/version` | 目标服务器；`version` 默认 `1.21.1` |
| `server.auth` | `offline` 或 `microsoft` |
| `owner` | `buddy.status.owner()` 和聊天事件用的主人名 |
| `chat` | `mention`（默认：主人或提到机器人时推送）、`all`、`off` |
| `reconnect` | 掉线后是否自动重连（指数退避） |
| `skills_dir` | skill 目录；默认指向同级 `../Buddy-Mod/buddy/common/.../skills` |
| `data_dir` | 札记等本地数据；默认 `buddy-mineflayer/data/` |
| `lua.max_calls` / `wall_ms` | 一段程序的上限 |
| `buddies` | 启动时自动连接的身体；`buddy_create` 也可以现场加 |

### 账号

- **离线服务器**：`auth: "offline"`，`username` 就是游戏内名字。
- **正版服务器**：`auth: "microsoft"`，`username` 填账号邮箱；首次登录会在终端给出
  device code 链接。`buddies[].name` 只是标签，游戏内名字由账号决定。
- **第三方登录**：当前只支持 `offline` / `microsoft`。authlib-injector / Yggdrasil
  外置登录（LittleSkin、Ely.by 等）需要额外的 auth provider，不能只改配置。
- **多个身体**：每个身体需要一个独立账号。正版服可以预置
  `{ "name": "Builder", "username": "account@example.com", "auth": "microsoft" }`，
  然后 `buddy_create { name: "Builder" }` 会复用这条配置。
- **代理服**（Velocity/BungeeCord）：v1 没有处理代理握手；请直连后端或自行加 transport。

## 身体 API

`buddy_guide` 会给大脑一份带签名的完整清单。当前实现了：

- `buddy.status.self/owner/world`
- `buddy.scan.blocks/entities/entity/block`
- `buddy.move.walk/follow/away/look/stop`
- `buddy.work.dig/collect/fish`
- `buddy.fight.attack`
- `buddy.inv.items/count/craft/drop/eat/lookup`
- `buddy.gear.hold/wear/remove`
- `buddy.container.put/take`、`buddy.furnace.input/fuel/take`
- `buddy.time.wait`
- `buddy.use.sleep/wake/item/block/entity`
- `buddy.build.block`（mineflayer 扩展：放一块；上游的 `build.place` / `shape.*` 未移植）

没移植的：`locate.*`（要种子/服务端能力）、`shape.*`、`build.place`、`scan.map`、
`use.sign`、`creative.*`、大部分工作站（附魔/铁砧/织布机/村民交易……）。
技能里调用这些函数会得到 Lua 的 "attempt to call a nil value"；`pcall` 可以兜住。
仓库自带的 `buddy/skills` 是纯知识 Markdown（不调用 API），可以直接原样读取；
需要改写的只有你自己写的、依赖未移植函数的程序。

### 回执

`lua` 工具返回 `{ success, message }`，`message` 就是回执：

```
ok · 3 calls · 2.1 s

stderr:
line 5 buddy.work.dig: dug minecraft:iron_ore at (120, 12, -35)

returned:
{dug = 1, blocks = {...}}

stdout:
...
```

- 第一行是结局；失败时是 `error · ...` 加错误。
- 失败的调用即使被 `pcall` 接住，也会以 `line N path: message` 记进 stderr。
- `print` 进 stdout，`return` 进 returned。
- 一段程序受 `lua.max_calls` 和 `lua.wall_ms` 限制；取消任务会终止 Lua worker 并停下身体动作。

## 与 mod 的差异

| | Buddy mod | buddy-mineflayer |
|---|---|---|
| 身体 | 服务端 `ServerPlayer`，需要服务端装 mod | mineflayer 客户端，vanilla 协议 |
| 可用服务器 | 装了 mod 的服务器 | 接受 vanilla 客户端且允许机器人的服务器 |
| 权限层 | 服务端规则 + 主人征询 | 无；只有玩家的权限 |
| 脚本 | Lua 5.2（Java 引擎） | Lua 5.4（wasmoon）+ 5.2 垫片 |
| UI | 气泡、thinking、征询卡片 | 无 |
| 物理/寻路 | 原版服务端路径 | mineflayer-pathfinder 近似 |
| 模组内容 | 支持 | 不支持 |
| Agent lifecycle | `buddy_world` / `buddy_despawn` / 稳定 body UUID | `buddy_world` / `buddy_despawn`；body UUID 由账号决定 |
| 皮肤 | Mod 内换肤（MineSkin + Mojang 签名） | 账号/服务器插件；没有本地换肤 |

MSP wire 格式与 `msp-ts` / `msp-py` 保持兼容；大脑那一侧不需要改。

## 安全与规则

- MSP 没有认证。保持 `host` 在回环，必要时设 `claim_token`，不要把端口暴露到不可信网络。
- 机器人账号的凭据在本机；正版登录会缓存 token，请注意机器安全。
- 服务器可能禁止机器人或使用反作弊（Grim/NCP/Matrix 等）。先问服主；被踢/被封是账号风险。
- “任何服务器”准确说是：**任何接受 vanilla 协议、没有强制模组、允许这个账号和机器人的服务器**。

## 测试

```bash
npm test
```

覆盖：MSP 帧/信封、HELLO/ACK、claim/token、任务/取消/信号、Lua 同步桥、`ipairs`/`pairs`、
错误与 `pcall`、调用上限、取消、skill/todo/memory。

另做了端到端实机冒烟（未随仓库提交）：临时起一个 **1.20.1 离线超平坦服**，
mineflayer 以 `Buddy` 登录，经 MSP 握手 → claim → `lua` 程序，跑通
`status.self`、`scan.blocks`、`move.walk`、`work.dig`、`inv.craft`、
`build.block`、`container.put/take`；回执 `ok · 13 calls · 2.7 s`，
合成 4 根木棍、放下一块泥土和一个箱子、箱子存取各 4 件。

2026-11-30 又在**全新 1.20.1 世界**上调通了 Brain 的 Agent lifecycle：

- `buddy_world` 返回 `srv:ce20f1b1099b840e`、`kind=mineflayer`；
- Brain `Builder` 进入世界 → mineflayer 登录 → claim → session；
- 退出 → bot 下线，`online` 归零，服务器保留 `playerdata`；
- 再次进入 → 同一账号 UUID 回来，body UUID / binding 不变；
- 同时创建 `Builder` + `Miner` 两个 bot，`online=2`；单独退出 `Miner` 后
  `Builder` 的 session 仍然存活。

尚未实机验收：`furnace.*`、`fight.attack`、`work.collect`（掉落物）、`work.fish`、
`use.sleep/wake`、`use.*` 的其它分支、第三方 authlib 登录，以及 **1.21.1 服**
（mineflayer 官方测试列表包含 1.21.1）。

## 授权

- 代码 **LGPL-3.0-only**。MSP 层与任务模型译自 Buddy（Numen fork），保留原始版权与
  本仓库的 `LICENSE`、`NOTICE`、`ATTRIBUTION.md`（以及 `licenses/GPL-3.0.txt`）。
- mineflayer、mineflayer-pathfinder（MIT）、wasmoon（MIT）、vec3（MIT）各自保留其许可，
  版本钉在 `package-lock.json`。
- 不包含 Numen/Buddy 的美术资源；“Numen”“言出法随”是原项目保留名称。
