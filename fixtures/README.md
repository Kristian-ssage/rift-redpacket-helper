# 对局样本与权重校准目录（fixtures）

- `fixtures/private/` 已被 `.gitignore` 忽略，**严禁提交包含真实玩家未脱敏隐私信息的国服原始对局 JSON**。
- 使用 `src/lcu/windows-probe.ts` 采集首局国服五排对局后，脱敏 `MatchSnapshot` JSON 将自动落盘到 `fixtures/private/<matchId>.json`。
- 攒够 1~10 场后运行校准与字段核对脚本：
  ```bash
  npm run calibrate
  ```
  即可检查 `teamPosition`、`challenges`、时间轴 `(x, y)` 坐标范围，并输出五路均分统计与 `AppConfig.roleWeights` 微调建议。
