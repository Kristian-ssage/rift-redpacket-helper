/**
 * T02 · 国服 LCU / SGP 100% 纯只读赛后采集器（浏览器安全，可注入底层 GET 客户端）。
 *
 * ACE 反作弊红线保障：
 * - 仅允许白名单只读路径发起 GET 请求，禁止任何写入操作。
 * - 严禁对局进行中（InProgress）轮询任何接口。
 * - 仅在进入 Lobby 时缓存 5 人 PUUID，在进入 EndOfGame 时低频触发详情 + 时间轴拉取（最多重试 3 次）。
 */
import type { MatchPlayerRef, MatchSnapshot } from '../shared';
import { validateFiveStackMatch, SOLO_DUO_QUEUE_ID, type MatchEligibility } from './filter';
import {
  needsSgpFallback,
  normalizeMatchSnapshot,
  mergeMatchDetails,
  type RawLcuMatch,
  type RawTimeline,
} from './normalize';

export type GameflowPhase =
  | 'None'
  | 'Lobby'
  | 'Matchmaking'
  | 'ReadyCheck'
  | 'ChampSelect'
  | 'GameStart'
  | 'InProgress'
  | 'WaitingForStats'
  | 'PreEndOfGame'
  | 'EndOfGame'
  | 'Reconnect'
  | string;

const ALLOWED_LCU_GET_PREFIXES = [
  '/lol-gameflow/v1/gameflow-phase',
  '/lol-lobby/v2/lobby',
  '/lol-summoner/v1/current-summoner',
  '/lol-end-of-game/v1/eog-stats-block',
  '/lol-match-history/v1/games/',
  '/lol-match-history/v1/products/lol/',
  '/entitlements/v1/token',
] as const;

export function assertReadOnlyLcuPath(path: string): void {
  const allowed = ALLOWED_LCU_GET_PREFIXES.some((prefix) => path.startsWith(prefix));
  if (!allowed) {
    throw new Error(`拒绝访问非白名单只读 LCU 路径: ${path}`);
  }
}

export interface LcuReadOnlyClient {
  /** 强制仅允许 GET 只读请求。 */
  getJson<T = unknown>(path: string): Promise<T>;
}

export interface SgpReadOnlyClient {
  getMatchDetail(gameId: string): Promise<RawLcuMatch | null>;
  getMatchTimeline(gameId: string): Promise<RawTimeline | null>;
}

export interface CollectorOptions {
  lcu: LcuReadOnlyClient;
  sgp?: SgpReadOnlyClient;
  /** 时间轴延迟重试次数（PRD 要求最多 3 次）。 */
  timelineMaxRetries?: number;
  /** 重试退避间隔（ms，PRD 默认 2000ms）。 */
  retryDelayMs?: number;
  wait?: (ms: number) => Promise<void>;
  /** 可注入时钟，供测试与历史补录时间校验。 */
  now?: () => number;
  /** 脱敏落盘钩子（供桌面端或探针脚本落盘至 fixtures/private/）。 */
  onSnapshotSaved?: (snapshot: MatchSnapshot) => Promise<void> | void;
}

export interface CollectResult {
  status: 'collected' | 'ignored' | 'manual_review' | 'error';
  eligibility?: MatchEligibility;
  snapshot?: MatchSnapshot;
  source?: 'lcu' | 'sgp';
  timelineDegraded?: boolean;
  reason?: string;
}

interface RawLobby {
  members?: {
    puuid?: string;
    summonerName?: string;
    gameName?: string;
  }[];
}

interface RawEogBlock {
  gameId?: number | string;
}

interface RawHistoryEntry {
  gameId?: number | string;
  gameCreation?: number;
  gameDuration?: number;
  gameMode?: string;
  mapId?: number;
  queueId?: number;
  participants?: { stats?: { win?: boolean } }[];
}

const defaultWait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface RecentMatchSummary {
  gameId: string;
  gameCreationMs: number;
  durationMs: number;
  gameMode: string;
  mapId: number;
  queueId: number;
  won: boolean | null;
}

export interface RecentMatchListResult {
  ourPuuid: string | null;
  matches: RecentMatchSummary[];
}

export interface CollectHistoricalOptions {
  ourPuuid?: string;
}

export interface ReadOnlyMatchCollector {
  /** 仅在 Lobby 阶段读取一次 5 人名单并缓存 PUUID。 */
  captureLobbyPremade(): Promise<MatchPlayerRef[]>;
  getCachedPremade(): MatchPlayerRef[];
  /** 监听 gameflow-phase：对局中零请求；仅 Lobby 缓存五排、EndOfGame 采集战绩。 */
  handleGameflowPhase(phase: GameflowPhase): Promise<CollectResult | null>;
  /** 根据 gameId 手动执行一次只读采集（含 LCU→SGP 降级与时间轴 3 次重试）。 */
  collectMatchById(gameId: string, ourPuuid?: string): Promise<CollectResult>;
  /** 纯只读拉取当前召唤师最近 N 场历史对局摘要（默认 10，上限 20）。 */
  listRecentMatches(limit?: number): Promise<RecentMatchListResult>;
  /** 拉取指定历史对局并按规则校验（以已缓存大厅名单核验五排）。 */
  collectHistoricalMatch(gameId: string, options?: CollectHistoricalOptions): Promise<CollectResult>;
}

export function createReadOnlyCollector(options: CollectorOptions): ReadOnlyMatchCollector {
  const {
    lcu,
    sgp,
    timelineMaxRetries = 3,
    retryDelayMs = 2_000,
    wait = defaultWait,
    now = Date.now,
    onSnapshotSaved,
  } = options;

  let cachedPremade: MatchPlayerRef[] = [];
  let premadeCapturedAt: number | undefined;
  let lastCollectedGameId: string | null = null;

  async function safeGet<T>(path: string): Promise<T> {
    assertReadOnlyLcuPath(path);
    return lcu.getJson<T>(path);
  }

  async function fetchTimelineWithRetries(gameId: string): Promise<RawTimeline | null> {
    const attempts = Math.max(1, timelineMaxRetries);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const lcuTimeline = await safeGet<RawTimeline | null>(
          `/lol-match-history/v1/games/${encodeURIComponent(gameId)}/timeline`,
        );
        if (lcuTimeline && ((lcuTimeline.frames?.length ?? 0) > 0 || (lcuTimeline.info?.frames?.length ?? 0) > 0)) {
          return lcuTimeline;
        }
      } catch {
        // 本次 LCU 时间轴不可用，尝试 SGP 或退避重试
      }

      if (sgp) {
        try {
          const sgpTimeline = await sgp.getMatchTimeline(gameId);
          if (sgpTimeline && ((sgpTimeline.frames?.length ?? 0) > 0 || (sgpTimeline.info?.frames?.length ?? 0) > 0)) {
            return sgpTimeline;
          }
        } catch {
          // 继续退避重试
        }
      }

      if (attempt < attempts && retryDelayMs > 0) {
        await wait(retryDelayMs);
      }
    }
    return null;
  }

  async function collectMatchInternal(
    gameId: string,
    opts: CollectHistoricalOptions,
    origin: 'live-lobby' | 'lcu-history',
  ): Promise<CollectResult> {
    const cachedIds = cachedPremade.map((p) => p.playerId);
    const capturedAt = premadeCapturedAt;
    let rawMatch: RawLcuMatch | null = null;
    let source: 'lcu' | 'sgp' = 'lcu';

    try {
      rawMatch = await safeGet<RawLcuMatch>(
        `/lol-match-history/v1/games/${encodeURIComponent(gameId)}`,
      );
    } catch {
      rawMatch = null;
    }

    if ((!rawMatch || needsSgpFallback(rawMatch)) && sgp) {
      try {
        const sgpMatch = await sgp.getMatchDetail(gameId);
        if (sgpMatch) {
          rawMatch = rawMatch ? mergeMatchDetails(rawMatch, sgpMatch) : sgpMatch;
          source = 'sgp';
        }
      } catch {
        // 保留已有 LCU 详情作为兜底
      }
    }

    if (!rawMatch) {
      return { status: 'error', reason: 'match_detail_unavailable' };
    }

    const rawTimeline = await fetchTimelineWithRetries(gameId);
    const normalized = normalizeMatchSnapshot({
      rawMatch,
      rawTimeline,
      premadePlayerIds: origin === 'lcu-history' && opts.ourPuuid ? null : cachedIds,
      ourPuuid: opts.ourPuuid,
    });
    // Use the client game ID for both live and history, including any SGP fallback for this game.
    const withLobby: MatchSnapshot = { ...normalized, matchId: gameId, origin, premadePlayerIds: cachedIds };
    const ourTeamIds = new Set(withLobby.players.filter((p) => p.teamId === withLobby.ourTeamId).map((p) => p.playerId));
    const endedAtMs = Date.parse(normalized.endedAt);
    const matchStartedAtMs = endedAtMs - normalized.durationMs;
    const lobbyCapturedBeforeStart = origin === 'live-lobby' || (
      normalized.endedAtKnown !== false &&
      Number.isFinite(endedAtMs) &&
      Number.isFinite(matchStartedAtMs) &&
      capturedAt !== undefined &&
      capturedAt <= matchStartedAtMs + 60_000 &&
      capturedAt < endedAtMs
    );
    const verified = normalized.ourTeamKnown === true && capturedAt !== undefined && lobbyCapturedBeforeStart &&
      withLobby.queueId !== SOLO_DUO_QUEUE_ID && withLobby.players.filter((p) => p.teamId === withLobby.ourTeamId).length === 5 &&
      ourTeamIds.size === 5 && cachedIds.length === 5 && new Set(cachedIds).size === 5 &&
      cachedIds.every((id) => ourTeamIds.has(id));
    const snapshot: MatchSnapshot = {
      ...withLobby, premadePlayerIds: verified ? cachedIds : null,
      premadeVerified: verified, premadeVerifiedAt: verified ? capturedAt : undefined,
    };

    const eligibility = validateFiveStackMatch(snapshot);
    if (!eligibility.eligible) {
      return {
        status: eligibility.requiresManualReview ? 'manual_review' : 'ignored',
        eligibility,
        snapshot,
        source,
        timelineDegraded: snapshot.timeline === null,
      };
    }

    if (onSnapshotSaved) {
      await onSnapshotSaved(snapshot);
    }

    return {
      status: 'collected',
      eligibility,
      snapshot,
      source,
      timelineDegraded: snapshot.timeline === null,
    };
  }

  const collector: ReadOnlyMatchCollector = {
    async captureLobbyPremade(): Promise<MatchPlayerRef[]> {
      const lobby = await safeGet<RawLobby>('/lol-lobby/v2/lobby');
      const members = (lobby?.members ?? [])
        .filter((m) => typeof m.puuid === 'string' && m.puuid.length > 0)
        .map((m) => ({
          playerId: m.puuid!,
          displayName: m.gameName || m.summonerName || m.puuid!.slice(0, 8),
        }));
      cachedPremade = members;
      premadeCapturedAt = now();
      return [...cachedPremade];
    },

    getCachedPremade(): MatchPlayerRef[] {
      return [...cachedPremade];
    },

    async collectMatchById(gameId: string, ourPuuid?: string): Promise<CollectResult> {
      return collectMatchInternal(gameId, { ourPuuid }, 'live-lobby');
    },

    async collectHistoricalMatch(
      gameId: string,
      opts: CollectHistoricalOptions = {},
    ): Promise<CollectResult> {
      return collectMatchInternal(gameId, opts, 'lcu-history');
    },

    async listRecentMatches(limit = 10): Promise<RecentMatchListResult> {
      const clamped = Math.max(1, Math.min(20, Math.floor(limit)));
      const current = await safeGet<{ puuid?: string }>('/lol-summoner/v1/current-summoner');
      const ourPuuid = typeof current?.puuid === 'string' && current.puuid.length > 0 ? current.puuid : null;
      if (!ourPuuid) {
        return { ourPuuid: null, matches: [] };
      }
      const rawHistory = await safeGet<{
        games?:
          | { games?: RawHistoryEntry[] }
          | RawHistoryEntry[];
      }>(
        `/lol-match-history/v1/products/lol/${encodeURIComponent(ourPuuid)}/matches?begIndex=0&endIndex=${clamped}`,
      );
      const entries: RawHistoryEntry[] = Array.isArray(rawHistory?.games)
        ? rawHistory.games
        : Array.isArray(rawHistory?.games?.games)
          ? rawHistory.games.games
          : [];

      const matches: RecentMatchSummary[] = entries
        .filter((g) => g && g.gameId !== undefined && g.gameId !== null)
        .map((g) => {
          const durationSec = typeof g.gameDuration === 'number' ? g.gameDuration : 0;
          const durationMs = durationSec > 100_000 ? durationSec : durationSec * 1000;
          const firstParticipant = Array.isArray(g.participants) ? g.participants[0] : undefined;
          const won = typeof firstParticipant?.stats?.win === 'boolean' ? firstParticipant.stats.win : null;
          return {
            gameId: String(g.gameId),
            gameCreationMs: typeof g.gameCreation === 'number' ? g.gameCreation : 0,
            durationMs,
            gameMode: typeof g.gameMode === 'string' ? g.gameMode : 'UNKNOWN',
            mapId: typeof g.mapId === 'number' ? g.mapId : 0,
            queueId: typeof g.queueId === 'number' ? g.queueId : 0,
            won,
          };
        })
        .sort((a, b) => b.gameCreationMs - a.gameCreationMs)
        .slice(0, clamped);

      return { ourPuuid, matches };
    },

    async handleGameflowPhase(phase: GameflowPhase): Promise<CollectResult | null> {
      // ACE 红线：对局进行中严禁发起任何 LCU/SGP/LiveClientData 请求
      if (phase === 'InProgress' || phase === 'GameStart' || phase === 'Reconnect') {
        return null;
      }
      if (phase === 'Lobby') {
        await collector.captureLobbyPremade();
        return null;
      }
      if (phase !== 'EndOfGame') {
        return null;
      }

      let gameId: string | null = null;
      let ourPuuid: string | undefined;

      try {
        const current = await safeGet<{ puuid?: string }>('/lol-summoner/v1/current-summoner');
        if (typeof current?.puuid === 'string') ourPuuid = current.puuid;
      } catch {
        // 可继续从 cachedPremade 推断我方阵营
      }

      try {
        const eog = await safeGet<RawEogBlock>('/lol-end-of-game/v1/eog-stats-block');
        if (eog?.gameId !== undefined && eog.gameId !== null) {
          gameId = String(eog.gameId);
        }
      } catch {
        gameId = null;
      }

      if (!gameId) {
        return { status: 'error', reason: 'eog_game_id_missing' };
      }
      if (gameId === lastCollectedGameId) {
        return { status: 'ignored', reason: 'duplicate_game_id' };
      }

      const result = await collector.collectMatchById(gameId, ourPuuid);
      if (result.status === 'collected' || result.status === 'manual_review') {
        lastCollectedGameId = gameId;
      }
      return result;
    },
  };

  return collector;
}
