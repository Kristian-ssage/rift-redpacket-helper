# 项目进度与交接日志（STATUS）

> **强制规范**：每次合并/推送代码到 GitHub 后，**必须在最顶部追加一条交接记录**，让下一位同学的 Codex 拉取代码后 10 秒看懂现状，避免重复工作。

---

## 当前全局状态总览
- **当前阶段**：`T01` 工程底座和 `T06A` 交互原型完成，`T02`～`T05` 可按看板分别认领
- **最新可用文档**：
  - 完整版 PRD：[docs/PRD.md](./PRD.md)
  - 群友确认版 PRD（Markdown）：[docs/PRD_BRIEF.md](./PRD_BRIEF.md)
  - 群友确认版 PRD（2 页 PDF）：[docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf](./峡谷红包局结算助手_PRD简略版_v1.0.pdf)
- **当前阻塞项**：`T02`～`T05` 开发无前置阻塞，真实国服字段和 Windows 运行留待真机验证。

---

## 交接日志（按时间倒序，最新写在最上面）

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
