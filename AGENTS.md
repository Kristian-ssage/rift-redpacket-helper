# AGENTS.md — 多人 & 多 Codex 协作规范（必读）

本仓库由多位同学各自的 **Codex / AI Coding Agent** 协同开发《峡谷红包局结算助手》。  
**任何 Agent 或开发者在开始写代码前，必须严格遵守以下 5 条铁律，防止重复开发、文件冲突与踩到国服 ACE 反作弊红线。**

---

## 一、 防重复开发 5 步铁律（强制执行）

### Step 1 · 动工前必先拉取最新代码并读进度（Sync First）
每次开启新任务前，**必须**先执行：
```bash
git fetch origin
git checkout main
git pull --rebase origin main
```
随后**必须完整阅读**以下三份文件，确认当前进展：
1. `docs/STATUS.md` — 查看上一位同学/Agent 刚刚完成了什么、改了哪些文件、留了什么交接说明。
2. `docs/TASKS.md` — 查看哪些任务仍是 `TODO`，哪些已是 `IN_PROGRESS` 或 `DONE`。
3. `docs/PRD.md` — 核对产品规则与边界，禁止擅自篡改已冻结的 4 条防扯皮铁律。

### Step 2 · 先锁任务再写代码（Claim Before Coding）
- 从 `docs/TASKS.md` 中选择一个状态为 **`TODO`** 且**前置依赖均为 `DONE`** 的任务。
- **严禁直接开发已被标为 `IN_PROGRESS` 或 `DONE` 的任务**（如发现超时未更新，先联系认领人确认）。
- 认领方式：立刻在 `main` 上修改 `docs/TASKS.md`，将该任务改为：
  - 状态：`IN_PROGRESS`
  - 认领人：`同学名 / Codex`
  - 分支：`feat/<TaskID>-<short-name>`
  - 更新时间：`YYYY-MM-DD HH:MM`
- **立即 commit 并 push 到 `origin/main`**，让其他人的 Codex 拉取后能立刻看到该任务已被占坑：
  ```bash
  git add docs/TASKS.md
  git commit -m "chore(tasks): claim T03 scoring engine"
  git push origin main
  ```
  *(如果 push 被拒，说明有人刚刚先一步更新了 `main`：先 `git pull --rebase origin main`，确认任务没撞车再重新 push。)*

### Step 3 · 独立分支 + 目录归属隔离（No Cross-Module Stomping）
- 认领成功后，从最新 `main` 切出功能分支开发：
  ```bash
  git checkout -b feat/<TaskID>-<short-name>
  ```
- **严格遵守目录归属**（见下方「模块边界表」），只修改自己认领任务对应的目录与测试文件。
- **共享契约原则**：`src/shared/` 下的类型/Schema 为跨模块接口契约。若必须调整共享类型，须先在 `docs/STATUS.md` 写明变更原因与影响范围，避免静默破坏他人分支。

### Step 4 · 自检与安全红线审查（Verify Before Push）
推送前必须满足：
1. 新增/修改的逻辑有对应的单元测试或可复现验证脚本，且本地运行全绿。
2. 未提交任何敏感信息（**严禁提交真实 KOOK Bot Token、个人密码、未脱敏真实玩家隐私信息**；配置文件一律用 `.example` 模板，真实配置加入 `.gitignore`）。
3. 100% 符合下方「国服 ACE 反作弊安全红线」。

### Step 5 · 完工立即更新文档并 Push（Handoff Immediately）
**A 做完必须立刻更新到 GitHub，B 才能无缝接力，绝不允许只在本地做完不推送！**
1. 更新 `docs/TASKS.md`：将任务状态改为 `DONE`，填入 PR/Commit 链接与实际产出路径。
2. 更新 `docs/STATUS.md`：在「交接日志」**最顶部**追加一条记录，写清：
   - 完成时间 & 认领人
   - 完成了哪几个 Task / 关键改动文件
   - 验证方式与结果（跑了什么测试/命令）
   - 已知限制、待联调点、以及**建议下一位同学优先接手的任务**
3. 合并前同步最新 `main`（`git fetch origin && git rebase origin/main`），推送分支并提 PR（或在团队约定下 fast-forward 合并进 `main` 并 `git push origin main`）。

---

## 二、 模块目录归属表（并行开发防冲突）

| Task ID | 模块职责 | 独占目录 | 可否与其他模块并行 |
| :--- | :--- | :--- | :--- |
| `T01` | 项目脚手架 + 共享数据契约 & 配置 Schema | `src/shared/`, 根目录构建配置 | 前置底座（最先完成） |
| `T02` | 国服 LCU / SGP 纯只读探针与赛后采集器 | `src/lcu/` | T01 后可与 T03/T04/T05 并行 |
| `T03` | 五路对位评分 + 100 分归一化 + 孤身脱节坐标判定 | `src/scoring/` | T01 后可并行（用 Mock/样本 JSON 测） |
| `T04` | 账单规则状态机 + 4 铁律 + 3 连跪熔断 + 当晚总账单 | `src/billing/` | T01 后可并行（纯逻辑 + 单测） |
| `T05` | KOOK 官方 Bot CardMessage 推送 + 剪贴板保底 | `src/notifier/` | T01 后可并行 |
| `T06` | 桌面端 UI（启动定额、配置页、30 秒悬浮条、收队总账单） | `src/ui/` | T01~T05 核心接口稳定后集成 |
| `T07` | 首局国服真机联调 + 前 10 场五路权重校准脚本 | `scripts/calibrate/`, `fixtures/` | 首局 JSON 落盘后执行 |

---

## 三、 国服 ACE 反作弊安全红线（不可违背）

本工具面向《英雄联盟》国服，任何提交违反以下任意一条将被直接拒绝合入：
- ❌ **严禁**触碰对局主进程 `League of Legends.exe`（严禁 `OpenProcess`、`ReadProcessMemory`、`WriteProcessMemory`、DLL 注入、API Hook）。
- ❌ **严禁**绘制任何游戏内 Overlay（如 DirectX Hook）；30 秒仲裁悬浮条仅在游戏结束退回大厅后以普通桌面窗口弹出。
- ❌ **严禁**任何 LCU 写入/自动化操作接口（如自动接受、自动 BP、改符文、自动发局内聊天）；本工具必须 **100% 纯只读（GET）**。
- ❌ **严禁**对局进行中（In-Game）轮询 Live Client Data 接口，禁止高频并发刷 SGP/LCU 接口。
- ❌ **严禁** Hook 微信内存或进程发消息（仅允许 KOOK 官方 API `POST /api/v3/message/create` 与系统剪贴板复制）。

---

## 四、 Commit 规范（简洁清晰）

使用 Conventional Commits 格式，方便协作者看 `git log` 一眼懂进度：
- `feat(scoring): implement 5-role normalized score & isolated death check`
- `fix(lcu): retry timeline fetch 3 times on EndOfGame delay`
- `docs(status): log T03 completion and handoff notes`
- `chore(tasks): claim T05 kook notifier`
- `test(billing): add edge-case tests for MVP exemption zero-pool`
