import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AppConfigSchema,
  ROLES,
  type MatchPlayerRef,
  type PlayerScore,
  type ScoredMatch,
} from '../shared';
import {
  ARBITRATION_TIMEOUT_MS,
  evaluateMatch,
  resolveArbitration,
  summarizeNightLedger,
} from './index';

const defaultConfig = AppConfigSchema.parse({});

const PLAYERS: MatchPlayerRef[] = [
  { playerId: 'p1', displayName: '上单' },
  { playerId: 'p2', displayName: '打野' },
  { playerId: 'p3', displayName: '中单' },
  { playerId: 'p4', displayName: 'AD' },
  { playerId: 'p5', displayName: '辅助' },
];

function makeScored(
  rawScores: number[],
  extra: Partial<Record<number, Pick<PlayerScore, 'hasImmunity' | 'isolatedDeathAtMs'>>> = {},
): ScoredMatch {
  return {
    scores: ROLES.map((role, index) => ({
      ...PLAYERS[index]!,
      role,
      normalizedScore: rawScores[index] ?? 100,
      hasImmunity: extra[index]?.hasImmunity ?? false,
      isolatedDeathAtMs: extra[index]?.isolatedDeathAtMs ?? null,
    })),
    highlights: [],
  };
}

test('铁律 2（缺一侧即归零）：胜局只有 >115 或只有 <85 一律全员 0 元免单', () => {
  const onlyHigh = evaluateMatch({
    matchId: 'm1',
    won: true,
    scored: makeScored([122, 102, 95, 92, 89]),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
  });
  assert.equal(onlyHigh.kind, 'peaceful');
  assert.equal(onlyHigh.request, null);
  assert.equal(onlyHigh.lockedCard?.totalPoolYuan, 0);
  assert.deepEqual(onlyHigh.lockedCard?.payments, []);

  const onlyLow = evaluateMatch({
    matchId: 'm2',
    won: true,
    scored: makeScored([114, 112, 110, 100, 64]),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
  });
  assert.equal(onlyLow.kind, 'peaceful');
  assert.equal(onlyLow.lockedCard?.totalPoolYuan, 0);
});

test('铁律 1 & 3（固定两档 + MVP 豁免直接缩奖池不补差价 + 豁免后无人付款转免单）', () => {
  const now = 1_000_000;
  const draft = evaluateMatch({
    matchId: 'm3',
    won: true,
    // p2(126) & p3(118) 收款；p1(78) 微躺 2 元，p5(68) 突破口 5 元
    scored: makeScored([78, 126, 118, 110, 68]),
    config: defaultConfig,
    consecutiveLossesBefore: 2,
    nowMs: now,
  });
  assert.equal(draft.kind, 'carry');
  assert.equal(draft.nextConsecutiveLosses, 0); // 胜局重置连败
  assert.equal(draft.deadlineMs, now + ARBITRATION_TIMEOUT_MS);
  assert.equal(draft.request?.kind, 'exemption');
  if (draft.request?.kind === 'exemption') {
    assert.equal(draft.request.mvp.playerId, 'p2');
    assert.deepEqual(draft.request.candidates.map((c) => c.playerId), ['p1', 'p5']);
  }

  // MVP 豁免 p5(5元) → 奖池从 7 元缩为 2 元，p1 不补差价
  const exempted = resolveArbitration(draft, { kind: 'exemptPlayer', playerId: 'p5' }, { nowMs: now + 10_000 });
  assert.equal(exempted.exemptedPlayer?.playerId, 'p5');
  assert.equal(exempted.totalPoolYuan, 2);
  assert.equal(exempted.payments.length, 1);
  assert.equal(exempted.payments[0]!.payer.playerId, 'p1');
  assert.equal(exempted.payments[0]!.amountYuan, 2);
  assert.equal(exempted.payments[0]!.packetCount, 2);

  // 超时（>= 5 分钟）→ 按不豁免锁定，总额 7 元
  const timedOut = resolveArbitration(
    draft,
    { kind: 'exemptPlayer', playerId: 'p5' },
    { nowMs: now + ARBITRATION_TIMEOUT_MS },
  );
  assert.equal(timedOut.exemptedPlayer, null);
  assert.equal(timedOut.totalPoolYuan, 7);

  // 单付款人被豁免后奖池直接归 0
  const singlePayerDraft = evaluateMatch({
    matchId: 'm4',
    won: true,
    scored: makeScored([125, 105, 100, 95, 75]),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
    nowMs: now,
  });
  const zeroPool = resolveArbitration(
    singlePayerDraft,
    { kind: 'exemptPlayer', playerId: 'p5' },
    { nowMs: now + 1_000 },
  );
  assert.equal(zeroPool.exemptedPlayer?.playerId, 'p5');
  assert.equal(zeroPool.totalPoolYuan, 0);
  assert.deepEqual(zeroPool.payments, []);
});

test('高光免死金牌保底安全区：胜局不付款、败局不当战犯', () => {
  const winImmune = evaluateMatch({
    matchId: 'm5',
    won: true,
    scored: makeScored([122, 108, 102, 100, 68], { 4: { hasImmunity: true, isolatedDeathAtMs: null } }),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
  });
  // 唯一 <85 分玩家有免死金牌 → 付款侧为空 → 缺一侧归零
  assert.equal(winImmune.kind, 'peaceful');
  assert.equal(winImmune.lockedCard?.totalPoolYuan, 0);

  const lossImmune = evaluateMatch({
    matchId: 'm6',
    won: false,
    scored: makeScored([108, 106, 104, 118, 64], { 4: { hasImmunity: true, isolatedDeathAtMs: 1_900_000 } }),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
  });
  assert.equal(lossImmune.kind, 'effort');
  assert.equal(lossImmune.lockedCard?.totalPoolYuan, 0);
});

test('败局优先级铁律：全场 <70 突破口优先于 >115 C 位孤身脱节，每局最多 1 次表决', () => {
  const now = 2_000_000;
  const draft = evaluateMatch({
    matchId: 'm7',
    won: false,
    scored: makeScored([104, 102, 124, 102, 68], {
      2: { hasImmunity: false, isolatedDeathAtMs: 1_900_000 },
    }),
    config: defaultConfig,
    consecutiveLossesBefore: 0,
    nowMs: now,
  });
  assert.equal(draft.kind, 'atonement');
  assert.deepEqual(draft.request, {
    kind: 'unanimousVote',
    verdict: 'atonement',
    subject: { playerId: 'p5', displayName: '辅助' },
  });

  // 4/4 全票通过 → 5 元 4 包
  const approved = resolveArbitration(draft, { kind: 'unanimousApproval' }, { nowMs: now + 60_000 });
  assert.equal(approved.totalPoolYuan, 5);
  assert.equal(approved.payments.length, 1);
  assert.equal(approved.payments[0]!.packetCount, 4);

  // 铁律 4：5 分钟超时一律 0 元
  const expired = resolveArbitration(
    draft,
    { kind: 'unanimousApproval' },
    { nowMs: now + ARBITRATION_TIMEOUT_MS },
  );
  assert.equal(expired.totalPoolYuan, 0);
  assert.deepEqual(expired.payments, []);
});

test('功过相抵局：无 <70 突破口但 >115 C 位孤身脱节，全票通过后其余 4 人各 1 元安慰包', () => {
  const draft = evaluateMatch({
    matchId: 'm8',
    won: false,
    scored: makeScored([96, 102, 120, 92, 90], {
      2: { hasImmunity: false, isolatedDeathAtMs: 1_880_000 },
    }),
    config: defaultConfig,
    consecutiveLossesBefore: 1,
    nowMs: 1000,
  });
  assert.equal(draft.kind, 'offset');
  assert.equal(draft.nextConsecutiveLosses, 2);

  const approved = resolveArbitration(draft, { kind: 'unanimousApproval' }, { nowMs: 20_000 });
  assert.equal(approved.totalPoolYuan, 4);
  assert.equal(approved.payments.length, 4);
  assert.ok(approved.payments.every((p) => p.amountYuan === 1 && p.packetCount === 1 && p.eligibleRecipients[0]!.playerId === 'p3'));

  const denied = resolveArbitration(draft, { kind: 'useDefault' }, { nowMs: 20_000 });
  assert.equal(denied.totalPoolYuan, 0);
});

test('3 连跪熔断：第 3 场连败自动免单不表决，赢下 1 场后自动恢复', () => {
  const fused = evaluateMatch({
    matchId: 'm9',
    won: false,
    scored: makeScored([110, 110, 110, 110, 60]),
    config: defaultConfig,
    consecutiveLossesBefore: 2,
  });
  assert.equal(fused.kind, 'fuse');
  assert.equal(fused.request, null);
  assert.equal(fused.lockedCard?.totalPoolYuan, 0);
  assert.ok(fused.lockedCard?.summary.includes('连跪熔断生效，本局免单'));
  assert.equal(fused.nextConsecutiveLosses, 3);

  // 赢 1 局后连败清零
  const wonRound = evaluateMatch({
    matchId: 'm10',
    won: true,
    scored: makeScored([100, 100, 100, 100, 100]),
    config: defaultConfig,
    consecutiveLossesBefore: 3,
  });
  assert.equal(wonRound.nextConsecutiveLosses, 0);
});

test('当晚总账单：统计胜负、头号慈善家、实际到账最大赢家与一人多号归并', () => {
  const card1 = resolveArbitration(
    evaluateMatch({
      matchId: 'g1',
      won: true,
      scored: makeScored([78, 126, 118, 110, 68]),
      config: defaultConfig,
      consecutiveLossesBefore: 0,
      nowMs: 1000,
    }),
    { kind: 'useDefault' },
    { nowMs: 2000 },
  );
  // 第二局 p5 换小号 p5_smurf，同样归属 KOOK 用户 kook-5
  const smurfCard = {
    ...card1,
    matchId: 'g2',
    won: false,
    payments: [
      {
        payer: { playerId: 'p5_smurf', displayName: '辅助小号' },
        eligibleRecipients: PLAYERS.slice(0, 4),
        amountYuan: 5,
        packetCount: 4,
      },
    ],
    totalPoolYuan: 5,
  };

  // 未全员上报到账时，biggestWinners 必须为空
  const partialLedger = summarizeNightLedger({
    sessionId: 'night-01',
    players: PLAYERS,
    cards: [card1, smurfCard],
    receiptsFenByPlayerId: { p2: 650 },
    identityByPlayerId: { p5: 'kook-5', p5_smurf: 'kook-5' },
    displayNameByIdentity: { 'kook-5': '老五' },
  });
  assert.equal(partialLedger.wins, 1);
  assert.equal(partialLedger.losses, 1);
  assert.equal(partialLedger.totalPaidYuan, 12);
  assert.deepEqual(partialLedger.biggestWinners, []);
  assert.deepEqual(partialLedger.topPayers, [{ playerId: 'kook-5', displayName: '老五' }]);
  assert.equal(partialLedger.players.find((p) => p.playerId === 'kook-5')?.paidYuan, 10);

  // 全员上报到账后，支持并列最大赢家
  const fullLedger = summarizeNightLedger({
    sessionId: 'night-01',
    players: PLAYERS,
    cards: [card1, smurfCard],
    receiptsFenByPlayerId: { p1: 100, p2: 450, p3: 450, p4: 200, p5: 0 },
    identityByPlayerId: { p5: 'kook-5', p5_smurf: 'kook-5' },
    displayNameByIdentity: { 'kook-5': '老五' },
  });
  assert.deepEqual(
    fullLedger.biggestWinners.map((w) => w.playerId),
    ['p2', 'p3'],
  );
});
