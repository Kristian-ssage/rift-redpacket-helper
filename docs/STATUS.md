# 项目进度与交接日志（STATUS）

> **强制规范**：每次合并/推送代码到 GitHub 后，**必须在最顶部追加一条交接记录**，让下一位同学的 Codex 拉取代码后 10 秒看懂现状，避免重复工作。

---

## 当前全局状态总览
- **当前阶段**：`T00` PRD/协作体系、`T01` 工程底座、`T05` KOOK 通知、`T05B` 频道 5 分钟投票、`T06A` 桌面原型均已完成并合入 `main`，且已完成 **KOOK 真实频道 4 类卡片实发联调**。下一步可并行认领 `T02`、`T03`、`T04`、`T05C`。
- **最新可用文档**：
  - 完整版 PRD：[docs/PRD.md](./PRD.md)
  - 群友确认版 PRD（Markdown）：[docs/PRD_BRIEF.md](./PRD_BRIEF.md)
  - 群友确认版 PRD（2 页 PDF）：[docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf](./峡谷红包局结算助手_PRD简略版_v1.0.pdf)
- **当前阻塞项**：真实赛后自动发卡需 `T06` 接入采集、评分、账单及桌面端网络、KOOK 实时投票事件和剪贴板。

---

## 交接日志（按时间倒序，最新写在最上面）

### [2026-12-09 18:29] Sal / Antigravity — 完成 KOOK 真实频道 4 类卡片实发联调 & 阶段交接
- **完成内容**：
  - 使用本地 `config.local.json`（已 `.gitignore`，未入库）向真实 KOOK 频道实发验证了 4 类卡片：**单局最终判决书卡**、**今晚开盘 & 小号自助认领卡**、**战犯公审 5 分钟投票按钮卡**、**紫色收队总账单卡**，4 张全部 HTTP 200 / `code=0` 一次送达，卡片样式与按钮渲染已实机确认。
  - 注意：`POST /api/v3/message/create` 的 `target_id` 必须是**文字频道 ID**（不能填服务器 Guild ID）；单个 `action-group` 最多放 4 个按钮（5 人认领按钮需分 2 组）。
- **验证结果**：`npm test` 33/33 通过，`npm run build` 通过；真实 KOOK 频道 4 类 `CardMessage` 全部实发成功（按钮实时回调需待 `T06` 接入 KOOK WebSocket）。
- **安全核对**：仓库工作区干净，`config.local.json` 严格被 `.gitignore` 忽略，无任何 Token 或敏感信息提交。
- **建议下一位同学/Agent 优先接手（均可直接并行，互不冲突）**：
  - **`T02`**（`src/lcu/`）：国服 LCU / SGP 纯只读首局探针与采集器（严格遵守 `AGENTS.md` 的 ACE 红线）
  - **`T03`**（`src/scoring/`）：五路对位评分 + 100 分归一化 + 孤身脱节坐标判定
  - **`T04`**（`src/billing/`）：账单规则状态机 + 4 条铁律（超时 5 分钟）+ 3 连跪熔断 + 当晚总账单
  - **`T05C`**（`src/notifier/`）：KOOK 开盘公告卡与小号自助认领（`puuid → KOOK user_id` 一人多号记忆 + 原地更新原卡）

### [2026-12-09 18:06] Sal / Antigravity — 新增「KOOK 开盘公告 & 小号自助认领卡」规则与 `T05C` 任务
- **完成内容**：
  - 确定账号打通方案：底层按 `puuid → KOOK user_id` 持久化，支持**一人多号**（大号小号自动记忆、总账单合并）。
  - 每次开黑启动确认金额后，机器人向 KOOK 发送交互式**【今晚开盘 & 小号认领卡】**：老号自动带出，换小号的队友直接在 KOOK 点对应游戏名按钮自助认领并原地更新原卡；房主桌面端保留随时修改兜底。
  - 在 `docs/TASKS.md` 新增 `T05C`（KOOK 开盘公告卡与小号自助认领），同步更新 `T06` 依赖与验收标准、完整 PRD 及 2 页简略版 PDF。
- **变更文件**：`docs/PRD.md`、`docs/PRD_BRIEF.md`、`docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf`、`docs/TASKS.md`、`docs/STATUS.md`。
- **建议下一棒接手**：`T02` / `T03` / `T04` / `T05C` 均可独立并行认领。

### [2026-12-09 18:00] Sal / Antigravity — 调整投票与仲裁窗口为 5 分钟
- **完成内容**：将 KOOK 频道按钮投票与桌面端仲裁倒计时窗口统一从 `30 秒` 调整为 `5 分钟`（`VOTING_WINDOW_MS = 300_000`），桌面端倒计时显示同步改为 `MM:SS`（`05:00` 起）与进度条上限 `300`，并同步更新 PRD、简略版 PDF、任务看板和协作规范。
- **变更文件**：`src/notifier/voting.ts`、`src/notifier/voting.test.ts`、`src/notifier/README.md`、`src/ui/App.tsx`、`src/ui/components/VerdictDesk.tsx`、`src/ui/components/StartupPanel.tsx`、`src/ui/mock/adapter.ts`、`docs/PRD.md`、`docs/PRD_BRIEF.md`、`docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf`、`docs/TASKS.md`、`AGENTS.md`、`README.md`。
- **验证结果**：`npm test` 33/33 全部通过，`npm run build` 前端构建通过，Chromium 投票预览冒烟验证通过。
- **建议下一棒接手**：继续推进 `T02`（国服采集）、`T03`（评分与孤身脱节判定）、`T04`（账单规则状态机）或 `T06`（正式桌面接线），涉及仲裁超时均以 **5 分钟（`300_000 ms`）** 为准。

### [2026-12-09 17:55] Sal / Codex — 完成 `T05B`：KOOK 频道投票与房主兜底
- **完成内容**：频道按钮、投票资格、每人一票、30 秒锁定及原卡更新。频道投票不可用时，房主可在原截止时间内代点。晚到回执和迟到点击无法重开投票或改动锁定结果。
- **变更位置**：[`src/notifier/voting.ts`](../src/notifier/voting.ts)、[`src/notifier/cards.ts`](../src/notifier/cards.ts)、[`docs/PRD.md`](./PRD.md)。实现提交 [86c3afb](https://github.com/yangrenjie728/rift-redpacket-helper/commit/86c3afbfaf6e07691c55cedc59226110797a8283)。
- **验证结果**：33 项测试通过，前端构建通过。浏览器用模拟事件点通 4 票同意、免单与断线后房主代点。未发真实频道消息。
- **待联调**：T06 负责接入 KOOK WebSocket、原生 HTTP、结算及房主弹窗。复用一局对应的 `VotingSession`，用同一截止时间倒计时，只在确认待投票卡未发布时调用 T05 发送最终卡。详见 [通知模块说明](../src/notifier/README.md)。

### [2026-12-09 17:37] Sal / Codex — 完成 `T05`：KOOK 卡片通知
- **完成内容**：从锁定账单生成单局 CardMessage 和紫色收队卡。支持定向 @ 付款人、免单出卡和剪贴板保底。KOOK 限流时按响应头退避，送达不明时保留纯文本，避免盲目重发。单实例内按频道和局号或场次合并重复触发。
- **变更位置**：[`src/notifier/`](../src/notifier/)、[`package.json`](../package.json)。实现提交 [c7086fc](https://github.com/yangrenjie728/rift-redpacket-helper/commit/c7086fce934e30cec8b55e269c34f5c51cecaa82)。运行 `npm run kook:preview` 可离线检查消息。
- **验证结果**：19 项测试通过，含 16 项通知模块测试。前端构建和浏览器目标导入检查通过。CLI 用模拟传输确认 POST、消息 ID 与脱敏输出，未访问真实 KOOK 频道。
- **待联调**：`T06` 复用同一通知器，锁单后调用 `notifyVerdict`，收队时调用 `notifyNightLedger`。注入原生网络和剪贴板，Windows 真机与真实频道投递待验证。重启后需依赖持久化发送状态处理重复触发，接口说明见 [通知模块 README](../src/notifier/README.md)。

### [2026-12-09 17:03] Sal / Codex — 完成 `T06A`：桌面端交互原型
- **体验入口**：`npm ci` 后运行 `npm run dev`。确认今晚金额后，可选择模拟免单、双核带飞、功过相抵、战犯公审等赛况，体验 30 秒仲裁、唯一最终卡和收队总账单。
- **变更位置**：[`src/ui/`](../src/ui/) 和 [`src/main.tsx`](../src/main.tsx)，模拟数据集中在 [`adapter.ts`](../src/ui/mock/adapter.ts)。实现提交 [509efdb](https://github.com/yangrenjie728/rift-redpacket-helper/commit/509efdbf1a44a9c9f967e09a7b033713c49b9e3c)。
- **验证结果**：3 项共享测试、前端构建、macOS arm64 Tauri 调试编译通过。Chromium 点击核对了改价、MVP 豁免、四票通过、超时免单、账单合计及窄屏导航，演示无外部请求。
- **待联调**：`T06` 正式接入 `T02`～`T05` 的采集、评分、账单与推送。仲裁当前画在页面内，赛后独立桌面小窗口留待正式接线。KOOK 卡片和到账录入为演示。熔断使用预设赛况，功过相抵的安慰包暂按其余四人各发给当事人演示，具体规则由 `T04` 确认。

### [2026-12-09 16:47] Sal / Codex — 完成 `T01`：桌面工程脚手架与共享契约
- **完成内容**：Tauri 2 + Rust + React + TypeScript，锁定前端与 Rust 依赖。定义对局、时间轴、评分、仲裁、最终卡和当晚账单的共享类型，校验启动默认金额 2 / 5 / 5 / 1 元与三个开关，提供一场双方各五路的纯模拟对局。
- **变更位置**：[`src/shared/`](../src/shared/)、[`src-tauri/`](../src-tauri/)、[`config.example.json`](../config.example.json)、[`README.md`](../README.md)。实现提交 [afd55a0](https://github.com/yangrenjie728/rift-redpacket-helper/commit/afd55a088422d101f67c442450b60c795b8e57d8)。
- **验证结果**：`npm test` 3 项通过，`npm run build` 通过，macOS arm64 执行 `npm run tauri -- build --debug --no-bundle -- --locked` 成功。
- **待联调**：当前应用进入工程启动页。Windows 真机、真实五排字段和 KOOK 通道尚待对应模块测试。模拟时间轴仅覆盖样例事件，不能用于验证国服采样频率或位置精度。当晚账单结构区分应发与实际抢包到账，缺少实际到账数据时无法据此排出真实赢家。
- **下一步**：各自认领 `T02`（采集）、`T03`（评分）、`T04`（账单）或 `T05`（KOOK 推送），共享输入输出见 [README](../README.md#本地开发)。

### [2026-12-07 17:23] Sal / Antigravity — 完成 `T00`：PRD 定稿与多人 Codex 协作体系搭建
- **完成内容**：
  - 产出完整版 [docs/PRD.md](./PRD.md) 与群友确认版 [docs/PRD_BRIEF.md](./PRD_BRIEF.md)、[docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf](./峡谷红包局结算助手_PRD简略版_v1.0.pdf)。
  - 将原先规划在 v1.1 的 3 项特性（时间轴坐标“孤身脱节阵亡”判定、前 10 场五路权重校准、散场“当晚总账单”一键汇总）正式并入 v1.0。
  - 明确每次启动工具先确认本晚金额，默认低门槛预填：**微躺 2 元 / 突破口 5 元（封顶） / 战犯赎罪 5 元（4 包） / 安慰包每人 1 元（共 4 元）**。
  - 明确默认输出渠道为 **KOOK 官方 Bot API（`POST /api/v3/message/create`，CardMessage `type: 10`）** + 剪贴板双保底，并写明国服 **ACE 反作弊纯只读安全红线**。
  - 建立 `AGENTS.md`（5 步防重复开发铁律）、`docs/TASKS.md`（可并行模块看板）与本交接日志。
- **变更文件**：
  - `AGENTS.md`
  - `README.md`
  - `docs/PRD.md`
  - `docs/PRD_BRIEF.md`
  - `docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf`
  - `docs/TASKS.md`
  - `docs/STATUS.md`
- **验证结果**：PDF 经视觉检查确认 2 页 A4 无截断、数值前后一致。
- **建议下一棒接手**：
  - 优先认领 **`T01`（工程脚手架 + 共享数据契约 & Mock JSON）**；
  - `T01` 合并到 `main` 后，其余同学即可同时并行认领 `T02`（国服 LCU/SGP 采集）、`T03`（评分+脱节判定）、`T04`（账单规则+总账单）、`T05`（KOOK 推送）。

---

<!-- 新交接记录模板（复制粘贴到最顶部使用）：
### [YYYY-MM-DD HH:MM] 你的名字 / Codex — 完成 `TXX`：简短标题
- **完成内容**：
  - ...
- **变更文件**：
  - `src/...`
- **验证结果**：
  - 运行 `...`，全部通过（X passed）
- **注意点 / 接口变更**：
  - 无 / ...
- **建议下一棒接手**：
  - ...
-->
