import assert from 'node:assert/strict';
import { test } from 'node:test';
import sample from '../../src/shared/mock-match.json';
import type { MatchSnapshot } from '../../src/shared';
import { auditMatchFixture, calibrateRoleWeights } from './calibrate';

function cloneSample(id: string): MatchSnapshot {
  const copy = structuredClone(sample) as MatchSnapshot;
  copy.matchId = id;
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

test('前 10 场权重校准：统计五路均分并对持续偏离 >3 分的分路给出温和微调建议', () => {
  const matches = [cloneSample('m1'), cloneSample('m2'), cloneSample('m3')];
  const report = calibrateRoleWeights(matches);
  assert.equal(report.matchCount, 3);
  assert.equal(report.roleStats.length, 5);

  const avgAcrossRoles =
    report.roleStats.reduce((sum, item) => sum + item.meanScore, 0) / report.roleStats.length;
  assert.equal(Math.round(avgAcrossRoles * 10) / 10, 100);
  assert.ok(report.suggestedRoleWeights.TOP);
  assert.ok(report.suggestedRoleWeights.UTILITY);
});
