import assert from 'node:assert/strict';
import { test } from 'node:test';
import sample from '../../src/shared/mock-match.json';
import type { MatchSnapshot } from '../../src/shared';
import { auditMatchFixture, calibrateMatches } from './calibrate';

function cloneSample(id: string): MatchSnapshot {
  const copy = structuredClone(sample) as MatchSnapshot;
  copy.matchId = id;
  for (const p of copy.players) p.playerId = p.playerId.replace('mock-player-', 'fixture-player-');
  copy.premadePlayerIds = copy.premadePlayerIds!.map((id) => id.replace('mock-player-', 'fixture-player-'));
  return copy;
}

test('字段核对器：mock-match 通过完整分路、challenges 与坐标范围检查', () => {
  const report = auditMatchFixture(cloneSample('audit-01'));
  assert.equal(report.ok, true);
  assert.equal(report.ourRolesComplete, true);
  assert.equal(report.enemyRolesComplete, true);
  assert.equal(report.challengesCoverage, 1);
  assert.equal(report.outOfBoundsCoords, 0);
});

test('字段核对器：缺失分路或越界坐标时输出明确告警', () => {
  const broken = cloneSample('audit-broken');
  broken.players[0]!.role = null;
  broken.timeline!.frames[0]!.participants[0]!.position = { x: 99999, y: -10 };
  const report = auditMatchFixture(broken);
  assert.equal(report.ok, false);
  assert.equal(report.ourRolesComplete, false);
  assert.equal(report.outOfBoundsCoords, 1);
  assert.ok(report.warnings.length >= 2);
});

test('双版回放按时间去重，校准候选改变真实评分并核算盲填一致率', () => {
  const first = cloneSample('m1');
  const second = cloneSample('m2');
  const third = cloneSample('m3');
  first.endedAt = '2026-01-01T01:00:00Z';
  second.endedAt = '2026-01-01T02:00:00Z';
  third.endedAt = '2026-01-01T03:00:00Z';
  first.players[0]!.stats.turretDamage = 12000;
  second.players[0]!.stats.turretDamage = 3000;
  third.players[4]!.stats.visionScore = 50;
  const report = calibrateMatches([third, first, second, third], {
    feedback: [{ matchId: 'm1', subject: 'fixture-player-03', payers: ['fixture-player-03'] }],
  });
  assert.equal(report.matchCount, 3);
  assert.deepEqual(report.rows.map((row) => row.matchId), ['m1', 'm2', 'm3']);
  assert.equal(report.stats.v2.length, 5);
  assert.equal(Math.round(report.stats.v2.reduce((sum, item) => sum + item.meanScore, 0)), 500);
  assert.equal(report.fields.find((item) => item.field === 'visionScore')?.paired, 1);
  assert.equal(report.fields.find((item) => item.field === 'damageSelfMitigated')?.paired, 0);
  assert.equal(report.agreement.v1.rate, 1);
  assert.equal(report.agreement.v2.rate, 0);
  assert.ok(report.changedPlayers > 0);
  assert.ok(Object.values(report.roleCalibration ?? {}).some((role) => role.offset));
  assert.ok(report.rows.some((row) => row.flip.length > 0));
});

test('演练模式保留双版与门禁报告，样本不参与调参', () => {
  const report = calibrateMatches([cloneSample('demo')], { demonstration: true });
  assert.equal(report.roleCalibration, undefined);
  assert.equal(report.changedPlayers, 0);
  assert.equal(report.matchCount, 0);
  assert.ok(report.stats.v2.every((stat) => stat.matches === 0));
  assert.equal(report.rows[0]?.v2.scored.algorithmVersion, 'v2');
  assert.equal(report.rows[0]?.v1.scored.algorithmVersion, 'v1');
});

test('P1-2 回放横跨午夜和 4 小时边界保留同晚连败，超过 4 小时或时间未知重置', () => {
  const make = (id: string, endedAt: string) => {
    const match = cloneSample(id);
    match.endedAt = endedAt;
    match.winningTeamId = 200;
    return match;
  };
  const late = make('late', '2026-01-02T07:01:00+08:00');
  const first = make('first', '2026-01-01T23:00:00+08:00');
  const midnight = make('midnight', '2026-01-02T00:15:00+08:00');
  const edge = make('edge', '2026-01-02T04:15:00+08:00');
  late.endedAt = '2026-01-02T08:16:00+08:00';
  const unknownOne = make('unknown-1', '');
  const unknownTwo = make('unknown-2', 'invalid');
  const report = calibrateMatches([unknownTwo, midnight, late, edge, unknownOne, first]);
  assert.deepEqual(report.rows.map((row) => [row.matchId, row.v1.draft.nextConsecutiveLosses]), [
    ['first', 1], ['midnight', 2], ['edge', 3], ['late', 1], ['unknown-1', 1], ['unknown-2', 1],
  ]);
  assert.equal(report.rows.find((row) => row.matchId === 'edge')?.v1.draft.kind, 'fuse');
  assert.ok(report.audits.filter((audit) => audit.warnings.some((w) => w.includes('连败熔断无法复现'))).length === 2);
});

test('P1-3 演练与不合格样本仅审计或离线演示，排除出拟合、均分与盲填', () => {
  const real = cloneSample('real-valid');
  const explicitDemo = { ...cloneSample('explicit-demo'), demonstration: true };
  const mockId = cloneSample('mock-match-regression');
  const afk = cloneSample('afk');
  afk.players[0]!.afk = true;
  const aram = { ...cloneSample('aram'), mapId: 12, gameMode: 'ARAM' };
  const notFive = { ...cloneSample('not-five'), premadePlayerIds: null };
  const short = { ...cloneSample('short'), durationMs: 240000 };
  const samples = [mockId, notFive, afk, real, explicitDemo, aram, short];
  const report = calibrateMatches(samples, {
    feedback: samples.map((sample) => ({ matchId: sample.matchId, subject: null })),
  });
  assert.deepEqual(report.fitMatchIds, [real.matchId]);
  assert.ok(report.stats.v1.every((row) => row.matches === 1));
  assert.equal(report.agreement.v2.compared, 1);
  assert.equal(report.audits.filter((a) => a.excludedReason).length, 6);
  assert.equal(report.rows.filter((row) => row.sample === 'demo').length, 2);
  assert.equal(report.roleCalibration, undefined);
});

test('P1-4 十二场不同实盘形状只拟合前十场，独立重跑留出局并报告固定同位', () => {
  const matches = Array.from({ length: 12 }, (_, i) => {
    const match = cloneSample(`cal-${String(i + 1).padStart(2, '0')}`);
    match.endedAt = new Date(Date.UTC(2026, 9, 4, 20, i * 30)).toISOString();
    match.players[0]!.stats.turretDamage = 3600 + i * 750;
    match.players[1]!.stats.damageToChampions = 24000 + i * 210;
    match.players[2]!.stats.assists = 4 + i % 4;
    match.players[4]!.stats.visionScore = 70 + i * 3;
    if (i >= 10) {
      match.players[2]!.stats.deaths = 14;
      match.players[3]!.stats.damageToChampions = 60000;
    }
    return match;
  });
  const report = calibrateMatches([...matches].reverse());
  const fitOnly = calibrateMatches(matches.slice(0, 10));
  assert.deepEqual(report.fitMatchIds, matches.slice(0, 10).map((m) => m.matchId));
  assert.deepEqual(report.roleCalibration, fitOnly.roleCalibration);
  assert.ok(report.changedPlayers > 0);
  assert.deepEqual(report.holdout.matchIds, ['cal-11', 'cal-12']);
  assert.ok(report.holdout.changedPlayers > 0);
  assert.ok(report.holdout.before.every((s) => s.matches === 2));
  assert.equal(report.positionCoupling.length, 5);
  assert.ok(report.positionCoupling.every((p) => p.fraction === 1 && p.appearances === 12));
});
