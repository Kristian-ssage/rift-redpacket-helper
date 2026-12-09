<img src="assets/icon.svg" width="56" height="56" alt="">

# 峡谷红包局结算助手（Rift RedPacket Helper）

《英雄联盟》国服固定五排专用的赛后自动算分与红包结算工具：**仅房主一人开启**，每局结束后 1 分钟内自动将**唯一最终判决书**直推 **KOOK 频道**（同步支持复制转微信群），散场一键生成「当晚最大赢家 / 头号慈善家」总账单。

---

## 文档导航

| 文档 | 说明 |
| :--- | :--- |
| **[AGENTS.md](./AGENTS.md)** | **多人 & 多 Codex 协作铁律（动工前必读）**：拉取同步、先占坑再开发、目录隔离、ACE 安全红线、完工即 push 规范 |
| **[docs/PRD.md](./docs/PRD.md)** | **完整版 PRD v1.0**：业务流程、Input/Output、五路对位打分、坐标孤身脱节判定、4 条铁律、KOOK 直推、ACE 安全红线 |
| **[docs/PRD_BRIEF.md](./docs/PRD_BRIEF.md)** | 群友确认简略版（Markdown 源稿） |
| **[docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf](./docs/峡谷红包局结算助手_PRD简略版_v1.0.pdf)** | 群友确认版 2 页 A4 PDF（适合直接发群） |
| **[docs/TASKS.md](./docs/TASKS.md)** | **任务认领看板**：列出各模块及交互原型任务，支持 `T01` 完成后 4 个 Codex 并行零冲突开发 |
| **[docs/STATUS.md](./docs/STATUS.md)** | **实时进度与交接日志**：每次推代码必须更新，避免重复造轮子 |

---

## 本地开发

前端使用 Node.js 22.12+（Node 22）或 Node.js 24+。启动桌面端还需要 Rust stable 和系统构建依赖。Windows 依赖见 [Tauri 环境要求](https://v2.tauri.app/start/prerequisites/)。

```sh
npm ci
npm test
npm run build
npm run tauri -- dev
```

`npm run dev` 可以单独启动前端。当前窗口是可交互的模拟原型。确认今晚金额后选一局模拟赛况，即可体验仲裁、KOOK 结算卡和收队总账单。各业务模块都从 [src/shared/index.ts](./src/shared/index.ts) 引入共享类型，使用 [mock-match.json](./src/shared/mock-match.json) 在无客户端的环境联调。配置校验及默认值见 [config.example.json](./config.example.json) 和 `AppConfigSchema`。真实 KOOK 配置使用受 Git 忽略的 `config.local.json`，实际持久化和设置页由后续模块接入。

| 接手任务 | 共享输入与输出 |
| :--- | :--- |
| T02 采集 | 产出 `MatchSnapshot`。赛前五排成员与赛后玩家使用同一套 `playerId`，时间轴通过单局 `participantId` 关联。 |
| T03 评分 | 消费 `MatchSnapshot`，返回 `ScoredMatch`。时间以毫秒计，空字段表示缺失。计分权重的指标键由 T03 与 T07 对齐。 |
| T04 账单 | 消费评分与当晚额度，产出 `ArbitrationRequest`、`VerdictCard` 与 `NightLedger`。 |
| T05 通知 | 消费锁定后的 `VerdictCard` 或 `NightLedger`，用 `playerId` 查 KOOK 用户映射。 |
| T06 界面 | 用 `AppConfigSchema` 校验配置，按 `ArbitrationRequest` 展示仲裁并返回 `ArbitrationDecision`。 |

---

## 给协作者（以及你们的 Codex）的 30 秒上手口令

让你的 Codex 接手开发时，可以直接发这段提示词：

> 请先执行 `git fetch origin && git checkout main && git pull --rebase origin main`，完整阅读 `AGENTS.md`、`docs/STATUS.md`、`docs/TASKS.md` 和 `docs/PRD.md`。挑选一个当前状态为 `TODO` 且前置依赖已完成的任务，先按 `AGENTS.md` 的规定在 `docs/TASKS.md` 登记 `IN_PROGRESS` 并 push 占坑，再切分支完成开发、自测、更新 `docs/TASKS.md` 和 `docs/STATUS.md` 并推送到 GitHub。

---

## 核心特性速览（v1.0）
- **低门槛可调金额**：每次打开工具先确认当晚额度，默认预填 **微躺 2 元 / 突破口 5 元（封顶） / 战犯 5 元（4 包） / 安慰包每人 1 元**。
- **客观算分 + 坐标防冤案**：五路对位打分 + 100 分归一化 + 前 10 场体感校准权重 + 25 分钟后“周围 0 队友”孤身脱节精准判定。
- **防破防闭环**：高光免死金牌、MVP 单张豁免牌（直接缩奖池）、4/4 全票公审（5 分钟超时归 0）、3 连跪自动熔断。
- **KOOK 自动直推 + 当晚总账单**：官方 Bot `CardMessage` 自动发卡 `@` 队友，散场一键出最大赢家与头号慈善家榜单。
- **国服 ACE 安全合规**：100% 纯只读连 `LeagueClientUx.exe`，绝不碰对局进程、不读写内存、不注入、不 Hook 微信。
