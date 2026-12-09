# T05 · KOOK 通知模块（独立可联调）

只依赖 `src/shared` 类型；不等 T02/T03/T04。T06 在锁定 `VerdictCard` / `NightLedger` 后调用一次即可。

```ts
import { createNotifier } from './index';
const notifier = createNotifier(config /* AppConfig 的 kook + copyToClipboard */, {
  // T06 用 Tauri 注入原生网络/剪贴板，前端不直接 fetch
  fetch: tauriFetch, clipboard: tauriClipboard, wait: tauriWait,
});
const r1 = await notifier.notifyVerdict(lockedCard);
const r2 = await notifier.notifyNightLedger(lockedLedger);
// r.send.status / r.clipboard.status / r.manualCopyText（永远可手动复制）
```

- `POST https://www.kookapp.cn/api/v3/message/create`，`type=10`，`content` 为 1 张卡的 JSON 字符串，`Authorization: Bot`，`redirect: 'error'`；不打印 Token 与请求/响应原文。
- `index.ts` 只导出 `ClipboardAdapter` 类型，浏览器 bundle 不会牵连 `node:child_process/fs/path`。未注入剪贴板时返回 `clipboard.status: 'unavailable'`；只有 `kook-preview.ts` 从 `./clipboard` 直接导入 `createSystemClipboard`。
- 官方 nonce 仅回显、无服务端幂等：幂等靠本实例 `channel + matchId/sessionId` 的并发归并 + 已送达/送达不明记录。
- 仅明确未发送的 HTTP 429 按 `X-Rate-Limit-Reset` / `Retry-After` 退避重试 ≤3 次，每次尝试独立构造请求与 `AbortSignal.timeout`；超时/断连、408、5xx、响应丢失一律 `unknown` 并剪贴板保底，本实例不再自动重复 POST。
- 只有 HTTP 成功 + `code=0` + `data.msg_id` 才 `delivered`（不认根级 `msg_id`）。

## CLI：`npm run kook:preview`

默认离线只输出模拟卡 payload 与纯文本，不读真实配置、不发请求、**不写系统剪贴板**。显式 `--copy` 才允许调用系统剪贴板；`--no-copy` 仍可识别。联调须 `--send --input <locked.json>`，配置用共享 `AppConfigSchema` 校验，token 只从 gitignore 的 `config.local.json`（或 `--config`）读取。

`createSystemClipboard()` 用 pbcopy / clip / wl-copy / xclip / xsel，零额外依赖；Windows `clip` 的 stdin 写成带 BOM 的 UTF-16LE 以保留中文，其余平台 UTF-8。无适配或复制失败时仍输出 `manualCopyText`。

## 验证

`npm test`（含 `notifier.test.ts` 16 项，共 19 项）、`npm run build`。已用浏览器目标打包核对 `createNotifier` 可以从桌面入口导入。

已知边界：付款指令本身极多导致 content 超 8000 时 `finalize` 会抛错（不裁剪指令）；五排场景最多 5 条指令不受影响。
T06 后续：注入 Tauri 原生 `fetch`/`clipboard`/`wait`，锁定账单后各调用一次 `notifyVerdict` / `notifyNightLedger`，复用同一实例做幂等。
