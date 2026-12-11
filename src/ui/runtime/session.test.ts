import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsPanel } from '../components/SettingsPanel';
import { TicketCard } from '../components/TicketCard';
import { VerdictDesk } from '../components/VerdictDesk';
import sample from '../../shared/mock-match.json';
import { AppConfigSchema, ROLES, type MatchSnapshot, type ScoredMatch } from '../../shared';
import {
  authorizeHostDecision,
  applyRoundSettings,
  asJsonReplay,
  canSupplementLiveMatch,
  currentExemptionSelection,
  finalizeActiveRound,
  isRoundArbitrating,
  votingForGateway,
  type ActiveRound,
  type LockedRoundRecord,
  buildSessionNightLedger,
  createRuntimeVotingSession,
  hostCanDecide,
  recordableRound,
  createRuntimeNotifier,
  createRuntimeOpeningSession,
  processMatchSnapshot,
} from './session';
import { evaluateMatch, resolveArbitration, type BillingDraft } from '../../billing';
import type { FetchLike } from '../../notifier';

function liveArbitrationSnapshot(): MatchSnapshot {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  Object.assign(snapshot.players[2]!.stats, {
    kills: 0, deaths: 12, assists: 0, damageToChampions: 2000, goldEarned: 7000,
  });
  return snapshot;
}

test('端到端联调：mock-match 经过 T02 过滤 → T03 评分脱节判定 → T04 账单 → T05/T05C 通知与总账单', async () => {
  const snapshot = liveArbitrationSnapshot();
  const config = AppConfigSchema.parse({
    scoringVersion: 'v1',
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

  // 2. T02 + T03 + T04：V2 中单 0/12 明显掉队且我方输局 → 进入战犯公审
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
    rounds: [{ index: 1, card: lockedCard, scored: intake.scored }],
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

test('旧快照默认 V2，历史或 JSON 复盘产预览但不进入当晚记录、连败和推送入口', () => {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  const config = AppConfigSchema.parse({ kook: { channelId: '1234', botToken: 'test-token' } });
  const result = processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 2, mode: 'replay' });
  assert.ok(result.ok);
  assert.equal(result.scored.algorithmVersion, 'v2');
  assert.ok(result.draft.lockedCard?.title.startsWith('复盘预览'));
  assert.equal(result.draft.nextConsecutiveLosses, 2);
  assert.equal(result.draft.deadlineMs, null);
  const recorded = recordableRound({
    index: 0, label: '历史', source: 'replay', lockedConfig: config, scored: result.scored,
    draft: result.draft, card: result.draft.lockedCard, secondsLeft: 0, deadlineMs: null,
    note: '', deliveryNote: '',
  });
  assert.equal(recorded, null);
  const demo = recordableRound({
    index: 0, label: '演练', source: 'scenario', lockedConfig: config, scored: result.scored,
    draft: result.draft, card: result.draft.lockedCard, secondsLeft: 0, deadlineMs: null,
    note: '', deliveryNote: '',
  });
  assert.equal(demo, null);
  const ledger = buildSessionNightLedger({
    sessionId: 'replay-test', players: result.scored.scores,
    rounds: recorded ? [recorded] : [], receiptsFenByPlayerId: {},
  });
  assert.equal(ledger.wins + ledger.losses, 0);
  assert.equal(ledger.totalPaidYuan, 0);

  const live = processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 2, mode: 'live' });
  assert.ok(live.ok);
  assert.equal(live.draft.nextConsecutiveLosses, 3);
});

test('桌面代点守卫覆盖启动、频道在线和真实断线，频道进度来自本局玩家', async () => {
  const snapshot = liveArbitrationSnapshot();
  const players = snapshot.players.filter((p) => p.teamId === snapshot.ourTeamId);
  const config = AppConfigSchema.parse({
    scoringVersion: 'v1',
    kook: { botToken: 'test-token', channelId: '12345',
      userIdsByPlayerId: Object.fromEntries(players.map((p, i) => [p.playerId, String(1000 + i)])) },
  });
  const nowMs = 100_000;
  const result = processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 0, nowMs });
  assert.ok(result.ok);
  const vote = createRuntimeVotingSession({
    draft: result.draft, config, players, nowMs,
    fetch: async () => ({ ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ code: 0, data: { msg_id: 'online' } }) }),
  });
  assert.ok(vote);
  const approve = { kind: 'unanimousApproval' } as const;
  assert.equal(hostCanDecide(vote), false);
  assert.equal(authorizeHostDecision(vote, result.draft, approve, nowMs + 1), false);
  assert.equal((await vote.start()).status, 'published');
  assert.equal(vote.getState().eligiblePlayerIds.length, 4);
  const value = vote.getState().expectedButtonValues[0]!;
  assert.equal(vote.handleEvent({ s: 0, d: { extra: { type: 'message_btn_click', body: {
    msg_id: 'online', user_id: '1000', value, target_id: '12345',
  } } } }, nowMs + 2).accepted, true);
  assert.equal(vote.getState().votes.length, 1);
  const onlineDesk = renderToStaticMarkup(createElement(VerdictDesk, {
    config, round: {
      index: 1, label: '实时结算', source: 'snapshot', lockedConfig: config, scored: result.scored,
      draft: result.draft, card: null, secondsLeft: 290, deadlineMs: result.draft.deadlineMs,
      note: '', deliveryNote: '',
    },
    rounds: [], selectedIndex: null, consecutiveLosses: 0, intakeError: '', nativeMode: true,
    recentMatches: [], historyLoading: false, lastSnapshot: snapshot, canHostDecide: hostCanDecide(vote),
    votingState: vote.getState(), deliveryNote: '', canRecordReplay: false,
    onRecordReplay() {}, onSelectReplay() {}, onLoadRecentHistory() {}, onCollectHistoryMatch() {},
    onStartScenario() {}, onImportSnapshot() {}, onDecision() {}, onSelectRound() {},
  }));
  assert.match(onlineDesk, /KOOK 频道投票中 · 已投 1\/4/);
  assert.match(onlineDesk, /<button[^>]*disabled=""[^>]*>4\/4 全票通过<\/button>/);

  assert.equal(authorizeHostDecision(vote, result.draft, approve, nowMs + 3), false);
  assert.equal(vote.getState().phase, 'channel');
  const binding = { session: vote, epoch: 4 };
  votingForGateway(binding, 3)?.noteDisconnected();
  assert.equal(vote.getState().phase, 'channel');
  votingForGateway(binding, 4)?.noteDisconnected();
  assert.equal(hostCanDecide(vote), true);
  assert.equal(authorizeHostDecision(vote, result.draft, approve, nowMs + 4), true);
  assert.equal(vote.getState().phase, 'locked');
  assert.equal(hostCanDecide(null), true);
});

test('裁判台渲染 V2 白盒展开入口与真实分路，复盘预览显示本地投递状态', () => {
  const config = AppConfigSchema.parse({});
  const snapshot = structuredClone(sample) as MatchSnapshot;
  const result = processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 0, mode: 'replay' });
  assert.ok(result.ok);
  const round = {
    index: 0, label: '历史', source: 'replay' as const, lockedConfig: config, scored: result.scored,
    draft: result.draft, card: result.draft.lockedCard, secondsLeft: 0, deadlineMs: null,
    note: '', deliveryNote: '历史 / 离线复盘 · 不发 KOOK，不计入本晚与连败',
  };
  const desk = renderToStaticMarkup(createElement(VerdictDesk, {
    config, round, rounds: [], selectedIndex: 0, consecutiveLosses: 0, intakeError: '',
    nativeMode: false, historyLoading: false, recentMatches: [], lastSnapshot: snapshot,
    canHostDecide: true, votingState: null, deliveryNote: round.deliveryNote,
    canRecordReplay: true, onRecordReplay() {}, onSelectReplay() {}, onLoadRecentHistory() {},
    onCollectHistoryMatch() {}, onStartScenario() {}, onImportSnapshot() {}, onDecision() {}, onSelectRound() {},
  }));
  assert.equal((desk.match(/aria-expanded="false"/g) ?? []).length, 5);
  assert.match(desk, /开团硬辅/);
  assert.match(desk, /对位缺项|己方缺项/);
  assert.match(desk, /计入本晚并正式结算/);
  assert.match(desk, /导出脱敏 JSON/);
  assert.match(desk, /已锁定 0 局/);
  const ticket = renderToStaticMarkup(createElement(TicketCard, {
    card: round.card, previewMode: 'replay', deliveryNote: round.deliveryNote,
  }));
  assert.match(ticket, /辅助 · 模拟辅助（Leona）/);
  assert.match(ticket, /不发 KOOK，不计入本晚与连败/);
  assert.doesNotMatch(ticket, /推送仅模拟/);
});

test('胜负证据未知时冻结金额与连败，收队账单不臆计胜负', () => {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  snapshot.winningTeamKnown = false;
  const result = processMatchSnapshot({
    snapshot, config: AppConfigSchema.parse({}), consecutiveLossesBefore: 2,
  });
  assert.ok(result.ok);
  assert.equal(result.draft.nextConsecutiveLosses, 2);
  const card = result.draft.lockedCard!;
  assert.equal(card.resultKnown, false);
  assert.equal(card.totalPoolYuan, 0);
  const ledger = buildSessionNightLedger({
    sessionId: 'unknown', players: result.scored.scores, rounds: [{ index: 1, card, scored: result.scored }], receiptsFenByPlayerId: {},
  });
  assert.equal(ledger.wins + ledger.losses, 0);
});

test('已知五排只采到四名队友时允许 0 元离线估分，实时入口仍要求完整名单', () => {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  snapshot.players.splice(0, 1);
  const input = { snapshot, config: AppConfigSchema.parse({}), consecutiveLossesBefore: 2 };
  const offline = processMatchSnapshot({ ...input, mode: 'replay' });
  assert.ok(offline.ok);
  assert.equal(offline.scored.scores.length, 4);
  assert.equal(offline.draft.lockedCard?.totalPoolYuan, 0);
  assert.ok(offline.draft.lockedCard?.evidenceNotice);
  assert.equal(offline.draft.nextConsecutiveLosses, 2);
  assert.equal(processMatchSnapshot({ ...input, mode: 'live' }).ok, false);
});

test('P0-7 V1 配置只改变复盘，live 与省略 mode 都使用有证据门禁的 V2', () => {
  const snapshot = structuredClone(sample) as MatchSnapshot;
  snapshot.players[0]!.participantIdKnown = false;
  const config = AppConfigSchema.parse({ scoringVersion: 'v1' });
  const params = { snapshot, config, consecutiveLossesBefore: 0 };
  for (const result of [processMatchSnapshot(params), processMatchSnapshot({ ...params, mode: 'live' })]) {
    assert.ok(result.ok);
    assert.equal(result.scored.algorithmVersion, 'v2');
    assert.equal(result.draft.lockedCard?.totalPoolYuan, 0);
    assert.match(result.draft.lockedCard?.evidenceNotice ?? '', /时间轴身份无法核实/);
  }
  const replay = processMatchSnapshot({ ...params, mode: 'replay' });
  assert.ok(replay.ok);
  assert.equal(replay.scored.algorithmVersion, 'v1');
});

test('P0-8 昨晚胜局、单排、模拟脱敏及导入伪造来源均留在复盘，两连败保持且无投票/推送入口', () => {
  const start = Date.parse('2026-12-11T12:00:00Z');
  const session = {
    startedAtMs: start, latestLockedEndMs: start + 30 * 60_000, nowMs: start + 75 * 60_000,
    matchIds: new Set(['already-saved']),
  };
  const real = liveArbitrationSnapshot();
  real.matchId = 'lcu-real';
  real.premadePlayerIds = real.premadePlayerIds!.map((id) => id.replace('mock-player-', 'test-roster-'));
  for (const p of real.players) p.playerId = p.playerId.replace('mock-player-', 'test-roster-');
  Object.assign(real, {
    origin: 'lcu-history', queueId: 440, premadeVerified: true, premadeVerifiedAt: start + 1000,
    ourTeamKnown: true, winningTeamKnown: true, endedAtKnown: true,
    endedAt: new Date(start + 35 * 60_000).toISOString(),
  });
  assert.equal(canSupplementLiveMatch(real, session), true);
  // 赛后 10 分钟才组建的五排大厅不得把上一局 3+2 补录为本晚正式局
  const postMatchLobby = { ...real, endedAt: new Date(start - 4 * 60_000).toISOString(), premadeVerifiedAt: start + 6 * 60_000 };
  assert.equal(canSupplementLiveMatch(postMatchLobby, { ...session, latestLockedEndMs: null }), false);
  const config = AppConfigSchema.parse({ kook: { botToken: 'test-token', channelId: '12345' } });
  const live = processMatchSnapshot({ snapshot: real, config, consecutiveLossesBefore: 2,
    mode: 'live', supplementSession: session });
  assert.ok(live.ok);
  assert.equal(live.draft.nextConsecutiveLosses, 3);

  const excluded: MatchSnapshot[] = [
    { ...real, endedAt: new Date(start - 24 * 60 * 60_000).toISOString(), winningTeamId: real.ourTeamId },
    { ...real, queueId: 420, premadeVerified: false, premadePlayerIds: null },
    { ...real, matchId: 'mock-match-anonymized', anonymized: true },
    asJsonReplay(real),
    { ...real, matchId: 'already-saved' },
    { ...real, endedAt: new Date(start + 29 * 60_000).toISOString() },
    { ...real, endedAtKnown: false },
    { ...real, winningTeamKnown: false },
    { ...real, premadeVerifiedAt: start - 24 * 60 * 60_000 },
  ];
  let sends = 0;
  const fetch: FetchLike = async () => {
    sends++;
    throw new Error('replay transport must stay unused');
  };
  for (const snapshot of excluded) {
    assert.equal(canSupplementLiveMatch(snapshot, session), false);
    assert.equal(processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 2,
      mode: 'live', supplementSession: session }).ok, false);
    const offline = processMatchSnapshot({ snapshot, config, consecutiveLossesBefore: 2, mode: 'replay' });
    assert.ok(offline.ok);
    assert.equal(offline.draft.nextConsecutiveLosses, 2);
    assert.equal(createRuntimeVotingSession({
      draft: offline.draft, config, players: offline.scored.scores, nowMs: session.nowMs, fetch,
    }), null);
    assert.equal(recordableRound(toActiveRound(offline.draft, 0, 'replay')), null);
  }
  assert.equal(sends, 0);
  assert.equal(canSupplementLiveMatch(real, { ...session, latestLockedEndKnown: false }), false);
});

function toActiveRound(draft: BillingDraft, index: number, source: ActiveRound['source'] = 'snapshot'): ActiveRound {
  return {
    index, label: draft.matchId, source, lockedConfig: AppConfigSchema.parse(draft.config),
    scored: draft.scored, draft, card: draft.lockedCard, deadlineMs: draft.deadlineMs, secondsLeft: 270,
    note: '', deliveryNote: '',
  };
}

test('P0-9 设置页已打开时收到仲裁仍封锁提交和 App 应用回调', () => {
  const previous = AppConfigSchema.parse({ kook: { botToken: 'old-test-token', channelId: '12345' } });
  const next = AppConfigSchema.parse({ kook: { botToken: 'new-test-token', channelId: '88888' } });
  const result = processMatchSnapshot({ snapshot: liveArbitrationSnapshot(), config: previous, consecutiveLossesBefore: 0 });
  assert.ok(result.ok);
  const round = toActiveRound(result.draft, 2);
  assert.equal(isRoundArbitrating(round), true);
  let applied = previous;
  const apply = (config: typeof previous) => { applied = AppConfigSchema.parse(config); };
  const html = renderToStaticMarkup(createElement(SettingsPanel, {
    config: previous, players: result.scored.scores, locked: true,
    onApply: (nextConfig) => applyRoundSettings(round, nextConfig, (config) => { applied = AppConfigSchema.parse(config); }),
  }));
  assert.match(html, /仲裁进行中，配置已锁定/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>保存并应用配置<\/button>/);
  assert.equal(applyRoundSettings(round, next, (config) => apply(AppConfigSchema.parse(config))), false);
  assert.equal(applied.kook?.channelId, '12345');
  assert.equal(applyRoundSettings(null, next, (config) => apply(AppConfigSchema.parse(config))), true);
  assert.equal(applied.kook?.channelId, '88888');
});

function victoryDraft(matchId: string, payer: string) {
  const config = AppConfigSchema.parse({});
  const scored: ScoredMatch = {
    scores: ROLES.map((role, i) => ({
      role, playerId: role, displayName: `${matchId}-${role}`,
      normalizedScore: i === 1 ? 130 : role === payer ? 70 : 100,
      hasImmunity: false, isolatedDeathAtMs: null,
    })),
    highlights: [],
  };
  return evaluateMatch({ matchId, won: true, scored, config, consecutiveLossesBefore: 0, nowMs: 1000 });
}

test('P0-10 两场无 KOOK 带飞局只接受本局候选，拒绝上一局选择且锁定文案与付款一致', () => {
  const first = victoryDraft('first', 'TOP');
  const second = victoryDraft('second', 'UTILITY');
  const stale = { kind: 'exemptPlayer', playerId: 'TOP' } as const;
  const selection = { matchId: 'first', playerId: 'TOP' };
  assert.equal(currentExemptionSelection(first, selection), 'TOP');
  assert.equal(currentExemptionSelection(second, selection), '');
  assert.equal(currentExemptionSelection(second, { ...selection, matchId: 'second' }), '');
  assert.equal(authorizeHostDecision(null, first, stale, 1100), true);
  assert.equal(authorizeHostDecision(null, second, stale, 1100), false);
  const unchanged = finalizeActiveRound(toActiveRound(second, 2), stale, false, 1100);
  assert.equal(unchanged.card?.exemptedPlayer, null);
  assert.equal(unchanged.card?.payments[0]?.payer.playerId, 'UTILITY');
  assert.doesNotMatch(unchanged.note, /豁免牌已使用/);
  const valid = { kind: 'exemptPlayer', playerId: 'UTILITY' } as const;
  assert.equal(authorizeHostDecision(null, second, valid, 1100), true);
  const waived = finalizeActiveRound(toActiveRound(second, 2), valid, false, 1100);
  assert.equal(waived.card?.exemptedPlayer?.playerId, 'UTILITY');
  assert.match(waived.note, /豁免牌已使用/);
  assert.equal(waived.card?.totalPoolYuan, 0);
});

test('P1-5 点开历史账单时两侧同看首局，当前仲裁仍标注为第 2 局', () => {
  const older = victoryDraft('older', 'TOP');
  const first = finalizeActiveRound(toActiveRound(older, 1), { kind: 'useDefault' }, false, 1100);
  const record: LockedRoundRecord = recordableRound(first)!;
  const current = toActiveRound(victoryDraft('current', 'UTILITY'), 2);
  const desk = renderToStaticMarkup(createElement(VerdictDesk, {
    config: current.lockedConfig, round: current, rounds: [record], selectedIndex: 1, consecutiveLosses: 0,
    intakeError: '', nativeMode: true, recentMatches: [], historyLoading: false, lastSnapshot: null,
    canHostDecide: true, votingState: null, deliveryNote: '', canRecordReplay: false,
    onRecordReplay() {}, onSelectReplay() {}, onLoadRecentHistory() {}, onCollectHistoryMatch() {},
    onStartScenario() {}, onImportSnapshot() {}, onDecision() {}, onSelectRound() {},
  }));
  assert.match(desk, /正在查看第 1 局/);
  assert.match(desk, /返回第 2 局仲裁明细/);
  assert.match(desk, /older-TOP/);
  assert.doesNotMatch(desk, /current-TOP/);
  assert.match(desk, /第 2 局 · 5 分钟仲裁/);
  const backToCurrent = renderToStaticMarkup(createElement(VerdictDesk, {
    config: current.lockedConfig, round: current, rounds: [record], selectedIndex: null, consecutiveLosses: 0,
    intakeError: '', nativeMode: true, recentMatches: [], historyLoading: false, lastSnapshot: null,
    canHostDecide: true, votingState: null, deliveryNote: '', canRecordReplay: false,
    onRecordReplay() {}, onSelectReplay() {}, onLoadRecentHistory() {}, onCollectHistoryMatch() {},
    onStartScenario() {}, onImportSnapshot() {}, onDecision() {}, onSelectRound() {},
  }));
  assert.match(backToCurrent, /current-TOP/);
  assert.doesNotMatch(backToCurrent, /正在查看第 1 局/);
  const ticket = renderToStaticMarkup(createElement(TicketCard, { card: record.card }));
  assert.match(ticket, /older-TOP/);
  assert.doesNotMatch(ticket, /current-TOP/);
});
