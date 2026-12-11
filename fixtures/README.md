# 脱敏对局与离线校准

国服五排结束后，可在对局结果页点「导出脱敏战绩」，或使用 Windows 探针的落盘入口。样本放在 Git 忽略的 `fixtures/private/`，玩家与预组队名单使用同一组局内匿名 ID。

```bash
npm run calibrate
npm run calibrate -- fixtures/private --config config.local.json --blind fixtures/private/blind-feedback.json
```

脚本递归扫描指定目录，跳过 `*.feedback.json` 和 `blind-feedback.json`，按对局 ID 去重后按时间回放。未核实五排名单的经典对局和演练样本参与离线的 V1/V2 分数与字段覆盖对照。正式回放只接受经核实的原生导出。面板局使用导出中记录的评分方式复现正式金额。正式回放按 4 小时时间间隔分段累计连败，前 10 场合格五排用于拟合，第 11 场起留出校验。默认目录为空时使用仓库演练样本。

盲填文件为 JSON 数组，每条使用对应脱敏快照里的 `matchId` 与 `playerId`。只填实际判断的项目。空名单表示没有相应人选，省略表示该题未填。公审局对照全票通过的支付方案。

```json
[
  { "matchId": "example", "payers": ["anon-player-3"], "subject": "anon-player-3" }
]
```

V2 使用 `roleCalibration` 的分路零点 `offset`（−0.12 至 0.12）、增益 `scale` 和指标基准倍率 `baselines`（两者均为 0.85 至 1.15）。候选参数由房主自行应用。报告标明可跨局核实的固定位置与个人水平耦合；局内匿名 ID 无法用于跨局身份核实。T07 仍需核对国服真机字段、时间轴和候选参数。
