import type { MatchSnapshot } from '../shared';

export const SUMMONERS_RIFT_MAP_ID = 11;
export const CLASSIC_GAME_MODE = 'CLASSIC';
export const SOLO_DUO_QUEUE_ID = 420;
export const MIN_VALID_DURATION_MS = 5 * 60 * 1000;

export type MatchFilterReason =
  | 'ok'
  | 'not_classic_sr'
  | 'remake_too_short'
  | 'not_five_stack'
  | 'teammate_afk';

export interface MatchEligibility {
  eligible: boolean;
  reason: MatchFilterReason;
  /** 队友挂机时不静默忽略，按 PRD 提示房主人工协商。 */
  requiresManualReview: boolean;
  message: string;
}

/**
 * 赛后采集过滤规则（PRD 2.3 & 6）：
 * - 召唤师峡谷经典模式（mapId=11, gameMode='CLASSIC'）
 * - 时长 >= 5 分钟（过滤重开）
 * - 大厅缓存的同队五排 5 人全部在 ourTeamId 阵营
 * - 我方无队友 AFK（若有人 AFK，跳过常规计费并提示人工协商）
 */
export function validateFiveStackMatch(match: MatchSnapshot): MatchEligibility {
  if (match.mapId !== SUMMONERS_RIFT_MAP_ID || match.gameMode !== CLASSIC_GAME_MODE) {
    return {
      eligible: false,
      reason: 'not_classic_sr',
      requiresManualReview: false,
      message: `非召唤师峡谷经典模式（mapId=${match.mapId}, mode=${match.gameMode}），静默忽略。`,
    };
  }

  if (!Number.isFinite(match.durationMs) || match.durationMs < MIN_VALID_DURATION_MS) {
    return {
      eligible: false,
      reason: 'remake_too_short',
      requiresManualReview: false,
      message: `对局时长不足 5 分钟（${Math.floor(match.durationMs / 1000)}s），判定重开静默忽略。`,
    };
  }

  if (match.queueId === SOLO_DUO_QUEUE_ID || match.premadeVerified === false) {
    return {
      eligible: false, reason: 'not_five_stack', requiresManualReview: false,
      message: '该局未通过真实五排名单校验，仅可复盘。',
    };
  }

  const ourPlayers = match.players.filter((player) => player.teamId === match.ourTeamId);
  const premade = match.premadePlayerIds;
  if (!premade || premade.length !== 5 || ourPlayers.length !== 5) {
    return {
      eligible: false,
      reason: 'not_five_stack',
      requiresManualReview: false,
      message: '未校验到完整同队五排阵容，静默忽略。',
    };
  }

  const ourIdSet = new Set(ourPlayers.map((player) => player.playerId));
  const uniquePremade = new Set(premade);
  const allInOurTeam =
    uniquePremade.size === 5 && premade.every((playerId) => ourIdSet.has(playerId));

  if (!allInOurTeam) {
    return {
      eligible: false,
      reason: 'not_five_stack',
      requiresManualReview: false,
      message: '大厅缓存的 5 名队友与本局同队名单不一致，静默忽略。',
    };
  }

  const afkPlayer = ourPlayers.find((player) => player.afk === true);
  if (afkPlayer) {
    return {
      eligible: false,
      reason: 'teammate_afk',
      requiresManualReview: true,
      message: `检测到队友 ${afkPlayer.displayName} 本局挂机/掉线（AFK），跳过常规计费，请人工协商。`,
    };
  }

  return {
    eligible: true,
    reason: 'ok',
    requiresManualReview: false,
    message: '校验通过：国服召唤师峡谷完整五排有效对局。',
  };
}

export function isDemonstrationSnapshot(match: MatchSnapshot): boolean {
  return match.demonstration === true || /^mock-/i.test(match.matchId) ||
    match.players.some((p) => /^mock-player-/i.test(p.playerId));
}
