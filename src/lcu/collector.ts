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
  enrichFromEndOfGame,
  needsSgpFallback,
  normalizeMatchSnapshot,
  normalizeTimelineFrames,
  rawTimelineEvents,
  rawTimelineFrames,
  mergeMatchDetails,
  type RawEogBlock,
  type RawLcuMatch,
  type RawLcuParticipant,
  type RawLcuParticipantIdentity,
  type RawTimeline,
  type RawTimelineEvent,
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
  '/lol-match-history/v1/game-timelines/',
  '/lol-match-history/v1/products/lol/',
  '/entitlements/v1/token',
] as const;

export function assertReadOnlyLcuPath(path: string): void {
  const allowed = !/(?:\.\.|%2e|%2f|%5c|\\|:\/\/)/i.test(path) &&
    ALLOWED_LCU_GET_PREFIXES.some((prefix) => prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix);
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
  nativeLive?: boolean;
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

interface RawHistoryEntry {
  gameId?: number | string;
  gameCreation?: number;
  gameDuration?: number;
  gameMode?: string;
  mapId?: number;
  queueId?: number;
  participants?: RawLcuParticipant[];
  participantIdentities?: RawLcuParticipantIdentity[];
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
  /** 赛前读取并缓存大厅名单。 */
  captureLobbyPremade(): Promise<MatchPlayerRef[]>;
  getCachedPremade(): MatchPlayerRef[];
  isInGame(): boolean;
  /** 监听 gameflow-phase：对局中零请求；赛前缓存五排、EndOfGame 采集战绩。 */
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
    nativeLive = false,
    timelineMaxRetries = 3,
    retryDelayMs = 2_000,
    wait = defaultWait,
    now = Date.now,
    onSnapshotSaved,
  } = options;

  let cachedPremade: MatchPlayerRef[] = [];
  let premadeCapturedAt: number | undefined;
  let lastCollectedGameId: string | null = null;

  let gameflowPhase: GameflowPhase = 'None';
  let phaseSequence = 0;
  let restricted = new AbortController();
  let lobbyRead: Promise<MatchPlayerRef[]> | null = null;
  let lobbyReadSequence = -1;
  const isInGame = () => ['InProgress', 'GameStart', 'Reconnect'].includes(gameflowPhase);
  const guard = (signal: AbortSignal) => {
    if (signal.aborted || isInGame()) throw new Error('对局进行中，战绩将在结束后读取。');
  };

  async function whileAllowed<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
    guard(signal);
    let abort: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new Error('对局进行中，战绩将在结束后读取。'));
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const value = await Promise.race([request(), stopped]);
      guard(signal);
      return value;
    } finally {
      if (abort) signal.removeEventListener('abort', abort);
    }
  }

  function safeGet<T>(path: string, signal = restricted.signal): Promise<T> {
    assertReadOnlyLcuPath(path);
    return whileAllowed(signal, () => lcu.getJson<T>(path));
  }

  async function fetchTimelineWithRetries(gameId: string, signal: AbortSignal): Promise<RawTimeline | null> {
    const attempts = Math.max(1, Math.min(3, Math.floor(timelineMaxRetries) || 1));
    const id = encodeURIComponent(gameId);
    const partial: { latest: RawTimeline | null } = { latest: null };
    const observedEvents = new Map<string, RawTimelineEvent>();
    const inspect = (value: RawTimeline | null) => {
      if (!value) return false;
      if (normalizeTimelineFrames(value).length > 0) return true;
      const events = rawTimelineEvents(value);
      if (events.length || rawTimelineFrames(value).some((frame) =>
        (typeof frame?.timestamp === 'number' && Number.isFinite(frame.timestamp) && frame.timestamp >= 0) ||
        (frame?.participantFrames && Object.keys(frame.participantFrames).length > 0))) {
        partial.latest = value;
        for (const event of events) observedEvents.set(JSON.stringify(event), event);
      }
      return false;
    };
    const mergeObserved = (value: RawTimeline): RawTimeline => {
      if (observedEvents.size === 0) return value;
      const existing = new Set([
        ...rawTimelineEvents(value).map((event) => JSON.stringify(event)),
        ...(value.events ?? []).map((event) => JSON.stringify(event)),
      ]);
      const extra: RawTimelineEvent[] = [];
      for (const [key, event] of observedEvents) {
        if (!existing.has(key)) {
          existing.add(key);
          extra.push(event);
        }
      }
      return extra.length ? { ...value, events: [...(value.events ?? []), ...extra] } : value;
    };
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      for (const path of [`/lol-match-history/v1/game-timelines/${id}`, `/lol-match-history/v1/games/${id}/timeline`]) {
        guard(signal);
        try {
          const timeline = await safeGet<RawTimeline | null>(path, signal);
          if (inspect(timeline)) return mergeObserved(timeline!);
        } catch {
          guard(signal);
        }
      }
      if (sgp) {
        guard(signal);
        try {
          const timeline = await whileAllowed(signal, () => sgp.getMatchTimeline(gameId));
          if (inspect(timeline)) return mergeObserved(timeline!);
        } catch {
          guard(signal);
        }
      }
      if (attempt < attempts && retryDelayMs > 0) {
        await whileAllowed(signal, () => wait(retryDelayMs));
      }
    }
    return partial.latest && { ...partial.latest, events: [...observedEvents.values()] };
  }

  function captureBatch(origin: 'live-lobby' | 'lcu-history', fromEndOfGame = false) {
    return {
      origin, fromEndOfGame, cachedIds: cachedPremade.map((p) => p.playerId),
      capturedAt: premadeCapturedAt, signal: restricted.signal,
    };
  }

  async function collectMatchInternal(
    gameId: string,
    opts: CollectHistoricalOptions,
    batch: ReturnType<typeof captureBatch> & { eog?: RawEogBlock },
  ): Promise<CollectResult> {
    const { origin, fromEndOfGame, cachedIds, capturedAt, signal, eog } = batch;
    guard(signal);
    let rawMatch: RawLcuMatch | null = null;
    let source: 'lcu' | 'sgp' = 'lcu';

    try {
      rawMatch = await safeGet<RawLcuMatch>(
        `/lol-match-history/v1/games/${encodeURIComponent(gameId)}`, signal,
      );
    } catch {
      guard(signal);
      rawMatch = null;
    }

    if ((!rawMatch || needsSgpFallback(rawMatch)) && sgp) {
      try {
        const sgpMatch = await whileAllowed(signal, () => sgp.getMatchDetail(gameId));
        if (sgpMatch) {
          rawMatch = rawMatch ? mergeMatchDetails(rawMatch, sgpMatch) : sgpMatch;
          source = 'sgp';
        }
      } catch {
        guard(signal);
      }
    }

    if (!rawMatch) {
      return { status: 'error', reason: 'match_detail_unavailable' };
    }

    if (eog) rawMatch = enrichFromEndOfGame(rawMatch, eog, gameId);
    const rawTimeline = await fetchTimelineWithRetries(gameId, signal);
    guard(signal);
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
    const lobbyCapturedBeforeStart = (origin === 'live-lobby' && !nativeLive) || (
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
      ...(nativeLive && verified && origin === 'live-lobby' && fromEndOfGame && eog
        ? { panelOnlyTrusted: true } : {}),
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
    isInGame,
    async captureLobbyPremade(): Promise<MatchPlayerRef[]> {
      const sequence = phaseSequence;
      if (lobbyRead && lobbyReadSequence === sequence) return lobbyRead;
      const request = (async () => {
        const lobby = await safeGet<RawLobby>('/lol-lobby/v2/lobby');
        if (!Array.isArray(lobby?.members)) throw new Error('大厅未返回有效的组队名单。');
        const members = lobby.members
          .filter((m) => typeof m?.puuid === 'string' && m.puuid.length > 0)
          .map((m) => ({
            playerId: m.puuid!,
            displayName: m.gameName || m.summonerName || m.puuid!.slice(0, 8),
          }));
        if (sequence === phaseSequence) {
          cachedPremade = members;
          premadeCapturedAt = members.length === 5 ? now() : undefined;
        }
        return [...cachedPremade];
      })();
      lobbyReadSequence = sequence;
      lobbyRead = request;
      try { return await request; }
      finally { if (lobbyRead === request) lobbyRead = null; }
    },

    getCachedPremade(): MatchPlayerRef[] {
      return [...cachedPremade];
    },

    async collectMatchById(gameId: string, ourPuuid?: string): Promise<CollectResult> {
      return collectMatchInternal(gameId, { ourPuuid }, captureBatch('live-lobby'));
    },

    async collectHistoricalMatch(
      gameId: string,
      opts: CollectHistoricalOptions = {},
    ): Promise<CollectResult> {
      return collectMatchInternal(gameId, opts, captureBatch('lcu-history'));
    },

    async listRecentMatches(limit = 10): Promise<RecentMatchListResult> {
      const signal = restricted.signal;
      const clamped = Math.max(1, Math.min(20, Math.floor(limit)));
      const current = await safeGet<{ puuid?: string }>('/lol-summoner/v1/current-summoner', signal);
      const ourPuuid = typeof current?.puuid === 'string' && current.puuid.length > 0 ? current.puuid : null;
      if (!ourPuuid) {
        return { ourPuuid: null, matches: [] };
      }
      const rawHistory = await safeGet<{
        games?:
          | { games?: RawHistoryEntry[] }
          | RawHistoryEntry[];
      }>(
        `/lol-match-history/v1/products/lol/${encodeURIComponent(ourPuuid)}/matches?begIndex=0&endIndex=${clamped}`, signal,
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
          const identities = g.participantIdentities ?? [];
          const identityIds = new Set(identities.filter((row) => row.player?.puuid === ourPuuid)
            .map((row) => row.participantId).filter((id) => id !== undefined && Number.isInteger(id) && id > 0));
          const identityConflict = identityIds.size > 1 || identities.some((row) =>
            row.participantId !== undefined && identityIds.has(row.participantId) &&
            typeof row.player?.puuid === 'string' && row.player.puuid.length > 0 && row.player.puuid !== ourPuuid) ||
            (identityIds.size === 1 && g.participants?.some((row) => row.puuid && row.participantId !== undefined &&
              (row.puuid === ourPuuid) !== identityIds.has(row.participantId)));
          const matched = identityConflict ? [] : g.participants?.filter((row) => row.puuid === ourPuuid ||
            (!row.puuid && row.participantId !== undefined && identityIds.has(row.participantId)));
          const win = matched?.length === 1 ? matched[0]?.stats?.win ?? matched[0]?.win : undefined;
          const won = typeof win === 'boolean' ? win : null;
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
      const previous = gameflowPhase;
      gameflowPhase = phase;
      if (phase !== previous) phaseSequence++;
      if (isInGame()) {
        restricted.abort();
        return null;
      }
      if (restricted.signal.aborted) restricted = new AbortController();
      const signal = restricted.signal;
      if (phase === 'Lobby' || (['Matchmaking', 'ReadyCheck', 'ChampSelect'].includes(phase) && phase !== previous)) {
        if (phase === 'Lobby' && previous !== 'Lobby') {
          cachedPremade = [];
          premadeCapturedAt = undefined;
        }
        try {
          await collector.captureLobbyPremade();
        } catch {
          if (!signal.aborted && phase === 'Lobby' && gameflowPhase === 'Lobby' && previous !== 'Lobby') {
            cachedPremade = [];
          }
        }
        return null;
      }
      if (phase === 'None') {
        cachedPremade = [];
        premadeCapturedAt = undefined;
      }
      if (phase !== 'EndOfGame' || previous === 'EndOfGame') return null;

      const batch = captureBatch('live-lobby', true);
      let gameId: string | null = null;
      let ourPuuid: string | undefined;
      let eog: RawEogBlock | undefined;

      try {
        const current = await safeGet<{ puuid?: string }>('/lol-summoner/v1/current-summoner', signal);
        if (typeof current?.puuid === 'string') ourPuuid = current.puuid;
      } catch {
        // 可继续从 cachedPremade 推断我方阵营
      }

      try {
        eog = await safeGet<RawEogBlock>('/lol-end-of-game/v1/eog-stats-block', signal);
        if (eog?.gameId !== undefined && eog.gameId !== null) {
          gameId = String(eog.gameId);
        }
      } catch {
        gameId = null;
      }

      if (signal.aborted) return null;
      if (!gameId) {
        return { status: 'error', reason: 'eog_game_id_missing' };
      }
      if (gameId === lastCollectedGameId) {
        return { status: 'ignored', reason: 'duplicate_game_id' };
      }

      const result = await collectMatchInternal(gameId, { ourPuuid }, { ...batch, eog });
      if (result.status === 'collected' || result.status === 'manual_review') {
        lastCollectedGameId = gameId;
      }
      return result;
    },
  };

  return collector;
}
