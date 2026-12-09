import assert from 'node:assert/strict';
import { test } from 'node:test';
import sample from '../../shared/mock-match.json';
import { AppConfigSchema, type MatchSnapshot } from '../../shared';
import {
  buildSessionNightLedger,
  createRuntimeNotifier,
  createRuntimeOpeningSession,
  processMatchSnapshot,
} from './session';
import { resolveArbitration } from '../../billing';
import type { FetchLike } from '../../notifier';

test('端到端联调：mock-match 经过 T02 过滤 → T03 评分脱节判定 → T04 账单 → T05/T05C 通知与总账单', async () => {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  const config = AppConfigSchema.parse({
    kook: {
      botToken: 'test-bot-token',
      channelId: '123456789',
      userIdsByPlayerId: {
        'mock-player-01': '10001',
        'mock-player-02': '10002',
        'mock-player-03': '10003',
        'mock-player-04': '10004',
        'mock-player-05': '10005',
      },
    },
  });

  // 1. T05C 开盘认领卡
  const postedUrls: string[] = [];
  const mockFetch: FetchLike = async (url) => {
    postedUrls.push(url);
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ code: 0, data: { msg_id: `msg-${postedUrls.length}` } }),
    };
  };

  const ourPlayers = snapshot.players
    .filter((p) => p.teamId === snapshot.ourTeamId)
    .map((p) => ({ playerId: p.playerId, displayName: p.displayName }));

  const opening = createRuntimeOpeningSession({
    sessionId: 'night-e2e',
    config,
    players: ourPlayers,
    fetch: mockFetch,
  });
  assert.ok(opening);
  const openRes = await opening.start();
  assert.equal(openRes.status, 'delivered');

  // 2. T02 + T03 + T04：mock-match 中单 2032s 孤身脱节阵亡且我方输局 → 进入战犯公审
  const intake = processMatchSnapshot({
    snapshot,
    config,
    consecutiveLossesBefore: 0,
    nowMs: 1_000_000,
  });
  assert.equal(intake.ok, true);
  if (!intake.ok) return;
  assert.equal(intake.draft.kind, 'atonement');
  assert.equal(intake.draft.request?.kind, 'unanimousVote');

  // 3. 4/4 全票通过锁定最终卡
  const lockedCard = resolveArbitration(
    intake.draft,
    { kind: 'unanimousApproval' },
    { nowMs: 1_060_000 },
  );
  assert.equal(lockedCard.totalPoolYuan, 5);
  assert.equal(lockedCard.payments.length, 1);
  assert.equal(lockedCard.payments[0]!.payer.playerId, 'mock-player-03');

  // 4. T05 推送单局最终卡 + 紫色总账单卡
  const copied: string[] = [];
  const notifier = createRuntimeNotifier(config, {
    fetch: mockFetch,
    clipboard: {
      available: true,
      async copy(text: string) {
        copied.push(text);
        return true;
      },
    },
  });
  const verdictRes = await notifier.notifyVerdict(lockedCard);
  assert.equal(verdictRes.send.status, 'delivered');
  assert.equal(copied.length, 1);

  const ledger = buildSessionNightLedger({
    sessionId: 'night-e2e',
    players: ourPlayers,
    rounds: [{ index: 1, card: lockedCard }],
    receiptsFenByPlayerId: {
      'mock-player-01': 120,
      'mock-player-02': 180,
      'mock-player-03': 0,
      'mock-player-04': 100,
      'mock-player-05': 100,
    },
    userIdsByPlayerId: config.kook?.userIdsByPlayerId,
  });
  assert.equal(ledger.totalPaidYuan, 5);
  assert.equal(ledger.topPayers[0]?.displayName, '模拟中单');
  assert.equal(ledger.biggestWinners[0]?.displayName, '模拟打野');

  const ledgerRes = await notifier.notifyNightLedger(ledger);
  assert.equal(ledgerRes.send.status, 'delivered');
  assert.equal(postedUrls.length, 3);
});
