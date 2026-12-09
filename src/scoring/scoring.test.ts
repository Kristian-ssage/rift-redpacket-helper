import assert from 'node:assert/strict';
import { test } from 'node:test';
import sample from '../shared/mock-match.json';
import type { MatchSnapshot, TimelineFrame } from '../shared';
import {
  interpolateParticipantPosition,
  normalizeTeamScores,
  scoreMatch,
} from './index';

function cloneSample(): MatchSnapshot {
  return structuredClone(sample) as MatchSnapshot;
}

test('mock-match 样本：队内均值严格 100，识别落后抢大龙免死金牌与中单孤身脱节阵亡', () => {
  const result = scoreMatch(cloneSample());
  assert.equal(result.scores.length, 5);

  const avg =
    result.scores.reduce((sum, item) => sum + item.normalizedScore, 0) / result.scores.length;
  assert.equal(Math.round(avg * 10) / 10, 100);

  const jungle = result.scores.find((p) => p.role === 'JUNGLE')!;
  const middle = result.scores.find((p) => p.role === 'MIDDLE')!;
  assert.equal(jungle.hasImmunity, true);
  assert.equal(middle.hasImmunity, false);
  assert.equal(middle.isolatedDeathAtMs, 2_032_000);
  assert.equal(
    result.scores.filter((p) => p.isolatedDeathAtMs !== null).length,
    1,
  );
  assert.ok(result.highlights.some((h) => h.description.includes('抢下大龙')));
  assert.ok(result.highlights.some((h) => h.description.includes('孤身脱节阵亡')));
});

test('五路防误伤：低参团单带上单推塔补分、0 输出工具人辅助靠视野与控制拿高分', () => {
  const match = cloneSample();
  match.timeline = null;
  const top = match.players.find((p) => p.teamId === 100 && p.role === 'TOP')!;
  top.stats.killParticipation = 0.2;
  top.stats.turretDamage = 12500;
  top.stats.goldEarned = 16500;
  top.stats.damageTaken = 46000;

  const sup = match.players.find((p) => p.teamId === 100 && p.role === 'UTILITY')!;
  sup.stats.damageToChampions = 2000;
  sup.stats.visionScore = 130;
  sup.stats.crowdControlSeconds = 85;
  sup.stats.allyShielding = 9000;
  sup.stats.killParticipation = 0.9;
  sup.stats.deaths = 1;

  const { scores } = scoreMatch(match);
  const topScore = scores.find((p) => p.role === 'TOP')!;
  const supScore = scores.find((p) => p.role === 'UTILITY')!;
  assert.ok(topScore.normalizedScore >= 100, `单带上单应不低于均值: ${topScore.normalizedScore}`);
  assert.ok(supScore.normalizedScore >= 105, `高视野高控辅助应获高分: ${supScore.normalizedScore}`);
});

test('100 分归一化防止极端离群值导致全员塌缩', () => {
  const scores = normalizeTeamScores([3.0, 0.02, 0.0, -0.01, -0.01]);
  const mean = scores.reduce((s, v) => s + v, 0) / scores.length;
  assert.equal(Math.round(mean * 10) / 10, 100);
  assert.ok(scores[0]! > 115, '绝对大腿仍应进入 >115 收款组');
  for (const score of scores.slice(1)) {
    assert.ok(score >= 85, `正常发挥队友不应被离群值拉崩: ${score}`);
  }
});

test('高光免死金牌：五杀触发、经济领先抢龙不触发、开关关闭不触发', () => {
  const match = cloneSample();
  // 把我方 1800s 经济调成领先敌方，抢大龙不应触发免死金牌
  for (const frame of match.timeline!.frames) {
    if (frame.timestampMs === 1_800_000 || frame.timestampMs === 1_860_000) {
      for (const p of frame.participants) {
        if (p.participantId <= 5) p.totalGold = 15000;
      }
    }
  }
  match.timeline!.events.unshift({
    type: 'multiKill',
    timestampMs: 1_500_000,
    participantId: 4,
    count: 5,
  });

  const enabled = scoreMatch(match, { highlightImmunity: true });
  assert.equal(enabled.scores.find((p) => p.role === 'JUNGLE')!.hasImmunity, false);
  assert.equal(enabled.scores.find((p) => p.role === 'BOTTOM')!.hasImmunity, true);

  const disabled = scoreMatch(match, { highlightImmunity: false });
  assert.equal(disabled.scores.every((p) => !p.hasImmunity), true);
});

test('孤身脱节判定防误伤：25 分钟前、超时 60 秒、队友插值距离近、正面团灭均不误伤', () => {
  // 1) 正面高地团灭（队友在 3 秒内接连阵亡）→ 不判脱节
  const teamWipe = cloneSample();
  teamWipe.timeline!.events.splice(2, 0, {
    type: 'championKill',
    timestampMs: 2_034_500,
    victimId: 1,
    killerId: 6,
    assistingParticipantIds: [7, 8],
    position: { x: 4000, y: 5200 },
  });
  const wipeRes = scoreMatch(teamWipe);
  assert.equal(wipeRes.scores.every((p) => p.isolatedDeathAtMs === null), true);

  // 2) 线性插值到阵亡时刻，有存活队友在 2000 码内 → 不判脱节
  const allyNearby = cloneSample();
  // 在 1980s 到 2040s 之间让队友 #2 从 (8500, 9500) 走向 (9300, 10000)，2032s 时距中单 (9500, 10200) < 500 码
  for (const frame of allyNearby.timeline!.frames) {
    if (frame.timestampMs === 1_980_000) {
      frame.participants.find((p) => p.participantId === 2)!.position = { x: 8500, y: 9500 };
    }
    if (frame.timestampMs === 2_040_000) {
      frame.participants.find((p) => p.participantId === 2)!.position = { x: 9300, y: 10000 };
    }
  }
  const nearRes = scoreMatch(allyNearby);
  assert.equal(nearRes.scores.every((p) => p.isolatedDeathAtMs === null), true);

  // 3) 25 分钟前阵亡或超过 60 秒 → 不判脱节
  const early = cloneSample();
  early.durationMs = 1_480_000;
  early.timeline!.events = [
    {
      type: 'championKill',
      timestampMs: 1_450_000,
      victimId: 3,
      killerId: 8,
      assistingParticipantIds: [],
      position: { x: 9500, y: 10200 },
    },
    { type: 'gameEnd', timestampMs: 1_480_000, winningTeamId: 200 },
  ];
  assert.equal(scoreMatch(early).scores.every((p) => p.isolatedDeathAtMs === null), true);
});

test('已阵亡队友的残留坐标不算「存活队友」；时间轴缺失时优雅降级', () => {
  const match = cloneSample();
  // 把队友 #1 设为已阵亡且坐标紧挨中单，但其余存活队友都在 7000 码外 → 仍应判定中单孤身脱节
  for (const frame of match.timeline!.frames) {
    if (frame.timestampMs === 1_980_000 || frame.timestampMs === 2_040_000) {
      const p1 = frame.participants.find((p) => p.participantId === 1)!;
      p1.position = { x: 9400, y: 10100 };
      p1.alive = false;
    }
  }
  const withDeadAlly = scoreMatch(match);
  assert.equal(withDeadAlly.scores.find((p) => p.role === 'MIDDLE')!.isolatedDeathAtMs, 2_032_000);

  // 时间轴缺失（降级仅用结算面板算分）
  const noTimeline = cloneSample();
  noTimeline.timeline = null;
  const degraded = scoreMatch(noTimeline);
  assert.equal(degraded.scores.length, 5);
  assert.equal(degraded.highlights.length, 0);
  assert.equal(degraded.scores.every((p) => !p.hasImmunity && p.isolatedDeathAtMs === null), true);
});

test('坐标线性插值精度校验', () => {
  const frames: TimelineFrame[] = [
    {
      timestampMs: 1_800_000,
      participants: [{ participantId: 1, position: { x: 1000, y: 2000 }, totalGold: 10000, experience: 10000, alive: true }],
    },
    {
      timestampMs: 1_860_000,
      participants: [{ participantId: 1, position: { x: 4000, y: 5000 }, totalGold: 10500, experience: 10500, alive: true }],
    },
  ];
  const mid = interpolateParticipantPosition(frames, 1, 1_830_000);
  assert.deepEqual(mid, { x: 2500, y: 3500 });
});
