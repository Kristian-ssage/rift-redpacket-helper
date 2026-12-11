# 脱敏对局与离线校准

国服五排结束后，可在裁判台点「导出脱敏 JSON」，或使用 Windows 探针的落盘入口。样本放在 Git 忽略的 `fixtures/private/`，玩家与预组队名单使用同一组局内匿名 ID。

```bash
npm run calibrate
npm run calibrate -- fixtures/private --config config.local.json --blind fixtures/private/blind-feedback.json
```

脚本按对局 ID 去重、按赛后时间回放。相邻对局间隔不超过 4 小时时累计连败，缺时间戳的样本单独回放。空目录使用仓库演练样本。不合格对局与演练样本仅列入审计或演示，前 10 场合格实盘用于拟合，第 11 场起核对留出样本的得分与账单变化。

盲填文件为 JSON 数组，每条使用对应脱敏快照里的 `matchId` 与 `playerId`。只填实际判断的项目。空名单表示没有相应人选，省略表示该题未填。公审局对照全票通过的支付方案。

```json
[
  { "matchId": "example", "payers": ["anon-player-3"], "subject": "anon-player-3" }
]
```

V2 使用 `roleCalibration` 的分路零点 `offset`（−0.12 至 0.12）、增益 `scale` 和指标基准倍率 `baselines`（两者均为 0.85 至 1.15）。候选参数由房主自行应用。报告标明可跨局核实的固定位置与个人水平耦合；局内匿名 ID 无法用于跨局身份核实。T07 仍需核对国服真机字段、时间轴和候选参数。
