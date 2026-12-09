import type {
  MapPosition,
  MatchPlayer,
  MatchSnapshot,
  Role,
  TeamId,
  TimelineData,
  TimelineEvent,
  TimelineFrame,
  TimelineParticipantFrame,
} from '../shared';

export interface RawLcuParticipant {
  participantId?: number;
  teamId?: number;
  puuid?: string;
  riotIdGameName?: string;
  summonerName?: string;
  championName?: string;
  championId?: number;
  teamPosition?: string;
  individualPosition?: string;
  timeline?: { lane?: string; role?: string };
  stats?: Record<string, unknown>;
  /** SGP / Riot Match-v5 把数值平铺在 participant 根级。 */
  kills?: number;
  deaths?: number;
  assists?: number;
  totalDamageDealtToChampions?: number;
  totalDamageTaken?: number;
  damageDealtToTurrets?: number;
  goldEarned?: number;
  visionScore?: number;
  timeCCingOthers?: number;
  totalHealsOnTeammates?: number;
  totalDamageShieldedOnTeammates?: number;
  leaver?: boolean;
  gameEndedInEarlySurrender?: boolean;
  challenges?: Record<string, unknown>;
}

export interface RawLcuParticipantIdentity {
  participantId?: number;
  player?: {
    puuid?: string;
    gameName?: string;
    summonerName?: string;
  };
}

export interface RawLcuMatch {
  gameId?: number | string;
  matchId?: string;
  gameEndTimestamp?: number;
  gameCreation?: number;
  gameDuration?: number;
  mapId?: number;
  gameMode?: string;
  queueId?: number;
  teams?: { teamId?: number; win?: string | boolean }[];
  participantIdentities?: RawLcuParticipantIdentity[];
  participants?: RawLcuParticipant[];
  info?: RawLcuMatch;
}

export interface RawTimelineFrame {
  timestamp?: number;
  participantFrames?: Record<string, {
    participantId?: number;
    position?: { x?: number; y?: number };
    totalGold?: number;
    xp?: number;
    alive?: boolean;
  }>;
}

export interface RawTimelineEvent {
  type?: string;
  timestamp?: number;
  victimId?: number;
  killerId?: number;
  participantId?: number;
  assistingParticipantIds?: number[];
  position?: { x?: number; y?: number };
  multiKillLength?: number;
  killType?: string;
  monsterType?: string;
  monsterSubType?: string;
  killerTeamId?: number;
  teamId?: number;
  stolen?: boolean;
  buildingType?: string;
  laneType?: string;
  winningTeam?: number;
}

export interface RawTimeline {
  frames?: RawTimelineFrame[];
  events?: RawTimelineEvent[];
  info?: { frames?: (RawTimelineFrame & { events?: RawTimelineEvent[] })[] };
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeRole(raw: RawLcuParticipant): Role | null {
  const candidates = [
    raw.teamPosition,
    raw.individualPosition,
    raw.timeline?.lane,
  ];
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const upper = item.toUpperCase();
    if (upper === 'TOP') return 'TOP';
    if (upper === 'JUNGLE') return 'JUNGLE';
    if (upper === 'MIDDLE' || upper === 'MID') return 'MIDDLE';
    if (upper === 'BOTTOM' || upper === 'BOT') {
      if (raw.timeline?.role?.toUpperCase().includes('SUPPORT')) return 'UTILITY';
      return 'BOTTOM';
    }
    if (upper === 'UTILITY' || upper === 'SUPPORT') return 'UTILITY';
  }
  return null;
}

function normalizeChallenges(raw: unknown): Record<string, number | boolean> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizePos(raw?: { x?: number; y?: number } | null): MapPosition | null {
  if (!raw || typeof raw.x !== 'number' || typeof raw.y !== 'number') return null;
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
  return { x: raw.x, y: raw.y };
}

function normalizeMonster(
  monsterType?: string,
  monsterSubType?: string,
): 'baron' | 'elderDragon' | 'dragon' | 'herald' | 'voidGrub' | 'other' {
  const type = (monsterType ?? '').toUpperCase();
  const sub = (monsterSubType ?? '').toUpperCase();
  if (type === 'BARON_NASHOR') return 'baron';
  if (sub === 'ELDER_DRAGON' || type === 'ELDER_DRAGON') return 'elderDragon';
  if (type === 'DRAGON') return 'dragon';
  if (type === 'RIFTHERALD') return 'herald';
  if (type === 'HORDE') return 'voidGrub';
  return 'other';
}

function normalizeLane(laneType?: string): 'TOP' | 'MIDDLE' | 'BOTTOM' | null {
  const upper = (laneType ?? '').toUpperCase();
  if (upper.includes('TOP')) return 'TOP';
  if (upper.includes('MID')) return 'MIDDLE';
  if (upper.includes('BOT')) return 'BOTTOM';
  return null;
}

function toTeamId(value: unknown): TeamId {
  return value === 200 ? 200 : 100;
}

/** 将 LCU 或 SGP 原始时间轴 JSON 转换为共享契约 TimelineData。 */
export function normalizeTimeline(
  raw: RawTimeline,
  durationMs: number,
  winningTeamId: TeamId,
  teamByParticipantId: Map<number, TeamId>,
): TimelineData {
  const rawFrames = raw.info?.frames ?? raw.frames ?? [];
  const frames: TimelineFrame[] = [];
  const rawEvents: RawTimelineEvent[] = [...(raw.events ?? [])];

  for (const frame of rawFrames) {
    const ts = numOrNull(frame.timestamp) ?? 0;
    const participants: TimelineParticipantFrame[] = [];
    if (frame.participantFrames && typeof frame.participantFrames === 'object') {
      for (const [key, item] of Object.entries(frame.participantFrames)) {
        const participantId = numOrNull(item.participantId) ?? Number(key);
        if (!Number.isFinite(participantId)) continue;
        participants.push({
          participantId,
          position: normalizePos(item.position),
          totalGold: numOrNull(item.totalGold),
          experience: numOrNull(item.xp),
          alive: typeof item.alive === 'boolean' ? item.alive : null,
        });
      }
      participants.sort((a, b) => a.participantId - b.participantId);
    }
    frames.push({ timestampMs: ts, participants });
    if ('events' in frame && Array.isArray(frame.events)) {
      rawEvents.push(...frame.events);
    }
  }

  const events: TimelineEvent[] = [];
  let hasGameEnd = false;

  for (const event of rawEvents) {
    const ts = numOrNull(event.timestamp);
    if (ts === null) continue;
    const type = (event.type ?? '').toUpperCase();

    if (type === 'CHAMPION_KILL' && typeof event.victimId === 'number') {
      events.push({
        type: 'championKill',
        timestampMs: ts,
        victimId: event.victimId,
        killerId: typeof event.killerId === 'number' && event.killerId > 0 ? event.killerId : null,
        assistingParticipantIds: Array.isArray(event.assistingParticipantIds)
          ? event.assistingParticipantIds.filter((id): id is number => typeof id === 'number')
          : null,
        position: normalizePos(event.position),
      });
    } else if (
      (type === 'CHAMPION_SPECIAL_KILL' || type === 'MULTIKILL') &&
      typeof event.multiKillLength === 'number' &&
      event.multiKillLength >= 2
    ) {
      const pid = event.killerId ?? event.participantId;
      if (typeof pid === 'number' && pid > 0) {
        events.push({
          type: 'multiKill',
          timestampMs: ts,
          participantId: pid,
          count: event.multiKillLength,
        });
      }
    } else if (type === 'ELITE_MONSTER_KILL') {
      const killerId =
        typeof event.killerId === 'number' && event.killerId > 0 ? event.killerId : null;
      const inferredTeam =
        event.killerTeamId !== undefined
          ? toTeamId(event.killerTeamId)
          : killerId !== null
            ? (teamByParticipantId.get(killerId) ?? 100)
            : 100;
      events.push({
        type: 'epicMonsterKill',
        timestampMs: ts,
        monster: normalizeMonster(event.monsterType, event.monsterSubType),
        teamId: inferredTeam,
        killerId,
        assistingParticipantIds: Array.isArray(event.assistingParticipantIds)
          ? event.assistingParticipantIds.filter((id): id is number => typeof id === 'number')
          : null,
        stolen: typeof event.stolen === 'boolean' ? event.stolen : null,
      });
    } else if (type === 'BUILDING_KILL') {
      const buildingRaw = (event.buildingType ?? '').toUpperCase();
      const building: 'turret' | 'inhibitor' | 'nexus' =
        buildingRaw.includes('INHIBITOR')
          ? 'inhibitor'
          : buildingRaw.includes('NEXUS')
            ? 'nexus'
            : 'turret';
      events.push({
        type: 'buildingKill',
        timestampMs: ts,
        building,
        destroyedTeamId: toTeamId(event.teamId),
        lane: normalizeLane(event.laneType),
        killerId: typeof event.killerId === 'number' && event.killerId > 0 ? event.killerId : null,
      });
    } else if (type === 'GAME_END') {
      hasGameEnd = true;
      events.push({
        type: 'gameEnd',
        timestampMs: ts,
        winningTeamId: event.winningTeam !== undefined ? toTeamId(event.winningTeam) : winningTeamId,
      });
    }
  }

  if (!hasGameEnd) {
    events.push({ type: 'gameEnd', timestampMs: durationMs, winningTeamId });
  }

  frames.sort((a, b) => a.timestampMs - b.timestampMs);
  events.sort((a, b) => a.timestampMs - b.timestampMs);
  return { frames, events };
}

/** 检测国服 LCU 详情是否缺失关键字段（如 teamPosition 或 challenges），以决定是否降级拉取 SGP。 */
export function needsSgpFallback(raw: RawLcuMatch): boolean {
  const source = raw.info ?? raw;
  const participants = source.participants ?? [];
  if (participants.length < 10) return true;
  const missingRole = participants.some((p) => normalizeRole(p) === null);
  const missingChallenges = participants.every((p) => {
    const ch = p.challenges ?? (p.stats?.challenges as Record<string, unknown> | undefined);
    return !ch || Object.keys(ch).length === 0;
  });
  return missingRole || missingChallenges;
}

/** 将 LCU 或 SGP 原始对局详情 + 可选时间轴转换为共享契约 MatchSnapshot。 */
export function normalizeMatchSnapshot(params: {
  rawMatch: RawLcuMatch;
  rawTimeline: RawTimeline | null;
  premadePlayerIds: string[] | null;
  ourPuuid?: string;
}): MatchSnapshot {
  const source = params.rawMatch.info ?? params.rawMatch;
  const identityById = new Map<number, { puuid?: string; displayName?: string }>();
  for (const item of source.participantIdentities ?? []) {
    if (typeof item.participantId === 'number') {
      identityById.set(item.participantId, {
        puuid: item.player?.puuid,
        displayName: item.player?.gameName || item.player?.summonerName,
      });
    }
  }

  const rawParticipants = source.participants ?? [];
  // 先统计两队总击杀，用于补齐 killParticipation
  const teamKills: Record<TeamId, number> = { 100: 0, 200: 0 };
  for (const p of rawParticipants) {
    const tid = toTeamId(p.teamId);
    const stats = p.stats ?? {};
    const kills = numOrNull(p.kills ?? stats.kills) ?? 0;
    teamKills[tid] += kills;
  }

  const teamByParticipantId = new Map<number, TeamId>();
  const players: MatchPlayer[] = rawParticipants.map((p, index) => {
    const participantId = numOrNull(p.participantId) ?? index + 1;
    const teamId = toTeamId(p.teamId);
    teamByParticipantId.set(participantId, teamId);
    const identity = identityById.get(participantId);
    const stats = p.stats ?? {};

    const playerId = p.puuid || identity?.puuid || `participant-${participantId}`;
    const displayName =
      p.riotIdGameName || p.summonerName || identity?.displayName || `玩家${participantId}`;

    const kills = numOrNull(p.kills ?? stats.kills) ?? 0;
    const deaths = numOrNull(p.deaths ?? stats.deaths) ?? 0;
    const assists = numOrNull(p.assists ?? stats.assists) ?? 0;
    const challenges = normalizeChallenges(p.challenges ?? stats.challenges);
    const rawKp =
      typeof challenges?.killParticipation === 'number'
        ? challenges.killParticipation
        : teamKills[teamId] > 0
          ? (kills + assists) / teamKills[teamId]
          : null;

    const epicFromChallenges =
      (typeof challenges?.baronTakedowns === 'number' ? challenges.baronTakedowns : 0) +
      (typeof challenges?.dragonTakedowns === 'number' ? challenges.dragonTakedowns : 0) +
      (typeof challenges?.riftHeraldTakedowns === 'number' ? challenges.riftHeraldTakedowns : 0) +
      (typeof challenges?.voidMonsterKill === 'number' ? challenges.voidMonsterKill : 0);

    const hasEpicChallenge =
      challenges !== null &&
      ('baronTakedowns' in challenges ||
        'dragonTakedowns' in challenges ||
        'riftHeraldTakedowns' in challenges ||
        'voidMonsterKill' in challenges);

    const afkFlag =
      typeof p.leaver === 'boolean'
        ? p.leaver
        : typeof stats.leaver === 'boolean'
          ? stats.leaver
          : false;

    return {
      playerId,
      displayName,
      participantId,
      teamId,
      role: normalizeRole(p),
      champion: p.championName || (p.championId ? `Champion#${p.championId}` : 'Unknown'),
      afk: afkFlag,
      stats: {
        kills,
        deaths,
        assists,
        damageToChampions: numOrNull(
          p.totalDamageDealtToChampions ?? stats.totalDamageDealtToChampions,
        ),
        damageTaken: numOrNull(p.totalDamageTaken ?? stats.totalDamageTaken),
        turretDamage: numOrNull(p.damageDealtToTurrets ?? stats.damageDealtToTurrets),
        goldEarned: numOrNull(p.goldEarned ?? stats.goldEarned),
        visionScore: numOrNull(p.visionScore ?? stats.visionScore),
        crowdControlSeconds: numOrNull(p.timeCCingOthers ?? stats.timeCCingOthers),
        allyHealing: numOrNull(p.totalHealsOnTeammates ?? stats.totalHealsOnTeammates),
        allyShielding: numOrNull(
          p.totalDamageShieldedOnTeammates ?? stats.totalDamageShieldedOnTeammates,
        ),
        killParticipation: rawKp !== null ? Math.min(1, Math.max(0, rawKp)) : null,
        epicMonsterParticipation: hasEpicChallenge ? epicFromChallenges : null,
        challenges,
      },
    };
  });

  const rawDuration = numOrNull(source.gameDuration) ?? 0;
  // LCU gameDuration 通常为秒（< 100_000），若为毫秒则直接使用
  const durationMs = rawDuration > 100_000 ? rawDuration : rawDuration * 1000;

  const winningTeamEntry = (source.teams ?? []).find(
    (team) => team.win === 'Win' || team.win === true,
  );
  const winningTeamId: TeamId = winningTeamEntry ? toTeamId(winningTeamEntry.teamId) : 100;

  // 推断我方阵营：优先用大厅缓存的 premadePlayerIds 或当前玩家 puuid
  const premadeSet = new Set(params.premadePlayerIds ?? []);
  const ourMember =
    players.find((p) => params.ourPuuid && p.playerId === params.ourPuuid) ??
    players.find((p) => premadeSet.has(p.playerId));
  const ourTeamId: TeamId = ourMember?.teamId ?? 100;

  const endedAtMs =
    numOrNull(source.gameEndTimestamp) ??
    ((numOrNull(source.gameCreation) ?? Date.now()) + durationMs);

  const matchId = String(source.matchId ?? source.gameId ?? `match-${endedAtMs}`);
  const timeline = params.rawTimeline
    ? normalizeTimeline(params.rawTimeline, durationMs, winningTeamId, teamByParticipantId)
    : null;

  return {
    matchId,
    endedAt: new Date(endedAtMs).toISOString(),
    durationMs,
    mapId: numOrNull(source.mapId) ?? 0,
    gameMode: typeof source.gameMode === 'string' ? source.gameMode : 'UNKNOWN',
    queueId: numOrNull(source.queueId),
    ourTeamId,
    winningTeamId,
    premadePlayerIds: params.premadePlayerIds ? [...params.premadePlayerIds] : null,
    players,
    timeline,
  };
}
