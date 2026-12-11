import type {
  MapPosition,
  MatchHighlight,
  MatchSnapshot,
  TeamId,
  TimelineData,
  TimelineFrame,
  TimelineParticipantFrame,
} from '../shared';

export const ISOLATED_DEATH_MIN_MS = 25 * 60 * 1000;
export const ISOLATED_DEATH_CONSEQUENCE_WINDOW_MS = 60 * 1000;
export const DEFAULT_ISOLATED_DISTANCE = 2250;
const SIMULTANEOUS_TEAMFIGHT_MS = 5_000;
const SKIRMISH_WINDOW_MS = 10_000;
const MAX_FRAME_GAP_FOR_CLAMP_MS = 65_000;

export interface TimelineAnalysisOptions {
  highlightImmunity?: boolean;
  isolatedDeathDistance?: number;
  isolatedDeathMinTimestampMs?: number;
  isolatedDeathConsequenceWindowMs?: number;
}

export interface TimelineAnalysis {
  immuneParticipantIds: Set<number>;
  uncertainImmuneParticipantIds: Set<number>;
  isolatedDeathByParticipantId: Map<number, number>;
  highlights: MatchHighlight[];
}

export function formatMatchClock(timestampMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(timestampMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function findParticipantFrame(
  frame: TimelineFrame,
  participantId: number,
): TimelineParticipantFrame | undefined {
  return frame.participants.find((item) => item.participantId === participantId);
}

function findBracketingFrames(
  frames: TimelineFrame[],
  timestampMs: number,
): { prev: TimelineFrame | null; next: TimelineFrame | null } {
  let prev: TimelineFrame | null = null;
  let next: TimelineFrame | null = null;
  for (const frame of frames) {
    if (frame.timestampMs <= timestampMs) {
      prev = frame;
    }
    if (frame.timestampMs >= timestampMs && next === null) {
      next = frame;
      break;
    }
  }
  return { prev, next };
}

/**
 * 在相邻分钟帧之间线性插值计算指定参与者在 timestampMs 时刻的坐标。
 */
export function interpolateParticipantPosition(
  frames: TimelineFrame[],
  participantId: number,
  timestampMs: number,
  legacy = false,
): MapPosition | null {
  if (frames.length === 0) return null;
  const { prev, next } = findBracketingFrames(frames, timestampMs);
  const pPrev = prev ? findParticipantFrame(prev, participantId)?.position ?? null : null;
  const pNext = next ? findParticipantFrame(next, participantId)?.position ?? null : null;

  if (prev && next && pPrev && pNext) {
    if (!legacy && next.timestampMs - prev.timestampMs > 75_000) return null;
    if (next.timestampMs === prev.timestampMs) return { x: pPrev.x, y: pPrev.y };
    const ratio = (timestampMs - prev.timestampMs) / (next.timestampMs - prev.timestampMs);
    return {
      x: pPrev.x + (pNext.x - pPrev.x) * ratio,
      y: pPrev.y + (pNext.y - pPrev.y) * ratio,
    };
  }
  const maxExtrapolation = legacy ? MAX_FRAME_GAP_FOR_CLAMP_MS : 35_000;
  if (prev && pPrev && timestampMs - prev.timestampMs <= maxExtrapolation) {
    return { x: pPrev.x, y: pPrev.y };
  }
  if (next && pNext && next.timestampMs - timestampMs <= maxExtrapolation) {
    return { x: pNext.x, y: pNext.y };
  }
  return null;
}

function strictAliveAt(
  timeline: TimelineData, participantId: number, timestampMs: number,
): boolean | null {
  const { prev, next } = findBracketingFrames(timeline.frames, timestampMs);
  const bracketing = prev && next && next.timestampMs - prev.timestampMs <= 75_000;
  const before = prev && (bracketing || timestampMs - prev.timestampMs <= 35_000)
    ? findParticipantFrame(prev, participantId)?.alive ?? null : null;
  const after = next && (bracketing || next.timestampMs - timestampMs <= 35_000)
    ? findParticipantFrame(next, participantId)?.alive ?? null : null;
  if (prev?.timestampMs === timestampMs && before !== null) return before;

  const lastDeath = timeline.events.reduce((latest, event) =>
    event.type === 'championKill' && event.victimId === participantId && event.timestampMs <= timestampMs
      ? Math.max(latest, event.timestampMs) : latest, -Infinity);
  // An observed alive frame after the last death proves the player has already respawned.
  if (before === true && prev && lastDeath < prev.timestampMs) return true;
  if (before === false && after === false) return false;
  if (before === null && after === null) {
    return lastDeath === -Infinity ? true : null;
  }

  // With an unresolved state transition around the event, do not use it as evidence of isolation.
  return null;
}

export function isParticipantAliveAt(
  timeline: TimelineData,
  participantId: number,
  timestampMs: number,
  legacy = false,
): boolean {
  if (!legacy) return strictAliveAt(timeline, participantId, timestampMs) ?? true;
  const recentDeath = timeline.events.some(
    (event) =>
      event.type === 'championKill' &&
      event.victimId === participantId &&
      event.timestampMs < timestampMs &&
      timestampMs - event.timestampMs <= 25_000,
  );
  const { prev, next } = findBracketingFrames(timeline.frames, timestampMs);
  const prevAlive = prev ? findParticipantFrame(prev, participantId)?.alive ?? null : null;
  const nextAlive = next ? findParticipantFrame(next, participantId)?.alive ?? null : null;
  if (prevAlive === false && nextAlive === false) return false;
  if (recentDeath && nextAlive !== true) return false;
  if (prevAlive === false && nextAlive === null) return false;
  return true;
}

/** 计算指定时刻某队总经济（基于相邻帧线性插值），用于判定抢龙时是否经济落后。 */
export function interpolateTeamGold(
  match: MatchSnapshot,
  teamId: TeamId,
  timestampMs: number,
  legacy = false,
): number | null {
  if (!legacy && match.players.some((p) => p.teamId === teamId && p.participantIdKnown === false)) return null;
  const frames = match.timeline?.frames;
  if (!frames || frames.length === 0) return null;
  const teamIds = new Set(
    match.players.filter((player) => player.teamId === teamId).map((player) => player.participantId),
  );
  if (!legacy && teamIds.size !== 5) return null;
  const sumFrame = (frame: TimelineFrame): number | null => {
    let total = 0;
    const seen = new Set<number>();
    for (const p of frame.participants) {
      if (!teamIds.has(p.participantId)) continue;
      if (p.totalGold === null || (!legacy && (!Number.isFinite(p.totalGold) || p.totalGold < 0 || seen.has(p.participantId)))) return null;
      total += p.totalGold;
      seen.add(p.participantId);
    }
    return (legacy ? seen.size > 0 : seen.size === 5) ? total : null;
  };

  const { prev, next } = findBracketingFrames(frames, timestampMs);
  const gPrev = prev ? sumFrame(prev) : null;
  const gNext = next ? sumFrame(next) : null;
  if (prev && next && gPrev !== null && gNext !== null) {
    if (!legacy && next.timestampMs - prev.timestampMs > 75_000) return null;
    if (next.timestampMs === prev.timestampMs) return gPrev;
    const ratio = (timestampMs - prev.timestampMs) / (next.timestampMs - prev.timestampMs);
    return gPrev + (gNext - gPrev) * ratio;
  }
  return legacy ? gPrev ?? gNext : null;
}

export function getLatestExperienceByParticipant(
  timeline: TimelineData | null,
): Map<number, number> {
  const result = new Map<number, number>();
  if (!timeline || timeline.frames.length === 0) return result;
  for (let i = timeline.frames.length - 1; i >= 0; i -= 1) {
    const frame = timeline.frames[i]!;
    for (const p of frame.participants) {
      if (!result.has(p.participantId) && p.experience !== null) {
        result.set(p.participantId, p.experience);
      }
    }
  }
  return result;
}

function distance(a: MapPosition, b: MapPosition): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 分析时间轴：
 * 1. 高光免死金牌：五杀，或在团队经济落后时抢下大龙 / 远古龙。
 * 2. 孤身脱节阵亡（周围 0 队友）：25 分钟后、丢大龙/基地爆炸前 60 秒内率先阵亡，
 *    且阵亡瞬间周围 threshold（默认 2250 码）内无任何存活队友、无队友参与该次交火。
 */
export function analyzeTimeline(
  match: MatchSnapshot,
  options: TimelineAnalysisOptions = {},
  legacy = false,
): TimelineAnalysis {
  const immuneParticipantIds = new Set<number>();
  const uncertainImmuneParticipantIds = new Set<number>();
  const isolatedDeathByParticipantId = new Map<number, number>();
  const highlights: MatchHighlight[] = [];
  const timeline = match.timeline;
  const highlightImmunity = options.highlightImmunity ?? true;
  if (highlightImmunity && !legacy) {
    for (const player of match.players) {
      if (player.teamId !== match.ourTeamId || player.participantIdKnown === false || !(player.stats.pentakills! > 0) ||
          timeline?.events.some((event) => event.type === 'multiKill' && event.count >= 5 && event.participantId === player.participantId)) continue;
      immuneParticipantIds.add(player.participantId);
      highlights.push({ timestampMs: match.durationMs, description: `${player.displayName} 获得五杀，触发高光免死金牌（结算面板）` });
    }
  }
  if (!timeline) {
    return { immuneParticipantIds, uncertainImmuneParticipantIds, isolatedDeathByParticipantId, highlights };
  }

  const isolatedDistance = options.isolatedDeathDistance ?? DEFAULT_ISOLATED_DISTANCE;
  const minTs = options.isolatedDeathMinTimestampMs ?? ISOLATED_DEATH_MIN_MS;
  const consequenceWindowMs =
    options.isolatedDeathConsequenceWindowMs ?? ISOLATED_DEATH_CONSEQUENCE_WINDOW_MS;

  const ourPlayers = match.players.filter((player) =>
    player.teamId === match.ourTeamId && player.participantIdKnown !== false);
  const ourIds = new Set(ourPlayers.map((player) => player.participantId));
  const enemyTeamId: TeamId = match.ourTeamId === 100 ? 200 : 100;
  const nameOf = (participantId: number): string =>
    match.players.find((player) => player.participantId === participantId)?.displayName ??
    `#${participantId}`;

  // 1. 高光免死金牌检测
  if (highlightImmunity) {
    for (const event of timeline.events) {
      if (event.type === 'multiKill' && event.count >= 5 && ourIds.has(event.participantId)) {
        immuneParticipantIds.add(event.participantId);
        highlights.push({
          timestampMs: event.timestampMs,
          description: `${formatMatchClock(event.timestampMs)} ${nameOf(event.participantId)} 斩获五杀，触发高光免死金牌`,
        });
      }
      if (
        event.type === 'epicMonsterKill' &&
        event.teamId === match.ourTeamId &&
        (event.monster === 'baron' || event.monster === 'elderDragon') &&
        (event.stolen === true || (!legacy && event.stolen == null))
      ) {
        const ourGold = interpolateTeamGold(match, match.ourTeamId, event.timestampMs, legacy);
        const enemyGold = interpolateTeamGold(match, enemyTeamId, event.timestampMs, legacy);
        const behind = ourGold === null || enemyGold === null ? null : ourGold < enemyGold;
        if (event.killerId !== null && ourIds.has(event.killerId)) {
          if (!legacy && behind !== false && (event.stolen === true ? behind === null :
              match.players.find((p) => p.participantId === event.killerId)?.stats.challenges?.objectivesStolen !== 0)) {
            uncertainImmuneParticipantIds.add(event.killerId);
          }
          if (event.stolen === true && behind === true) {
            immuneParticipantIds.add(event.killerId);
            const monsterName = event.monster === 'baron' ? '大龙' : '远古龙';
            highlights.push({
              timestampMs: event.timestampMs,
              description: `${formatMatchClock(event.timestampMs)} ${nameOf(event.killerId)} 团队经济落后时抢下${monsterName}，触发高光免死金牌`,
            });
          }
        } else if (!legacy && event.killerId === null && behind !== false) {
          const assists = new Set(event.assistingParticipantIds ?? []);
          const eligible = ourPlayers.filter((p) => p.stats.challenges?.objectivesStolen !== 0);
          const positiveStealers = eligible.filter((p) =>
            typeof p.stats.challenges?.objectivesStolen === 'number' && p.stats.challenges.objectivesStolen > 0);
          const nonAssist = eligible.filter((p) => !assists.has(p.participantId));
          const targets = positiveStealers.length > 0 ? positiveStealers : nonAssist.length > 0 ? nonAssist : eligible;
          for (const candidate of targets) uncertainImmuneParticipantIds.add(candidate.participantId);
        }
      }
    }
  }

  // 2. 25 分钟后终局窗口内的孤身脱节阵亡判定
  interface Consequence {
    timestampMs: number;
    label: string;
  }
  const consequences: Consequence[] = [];
  let hasExplicitOurNexus = false;
  for (const event of timeline.events) {
    if (event.timestampMs < minTs) continue;
    if (
      event.type === 'epicMonsterKill' &&
      event.monster === 'baron' &&
      (legacy ? event.teamId !== match.ourTeamId : event.teamId === enemyTeamId)
    ) {
      consequences.push({ timestampMs: event.timestampMs, label: '丢失大龙' });
    } else if (
      event.type === 'buildingKill' &&
      event.building === 'nexus' &&
      event.destroyedTeamId === match.ourTeamId
    ) {
      hasExplicitOurNexus = true;
      consequences.push({ timestampMs: event.timestampMs, label: '基地爆炸' });
    }
  }
  if (legacy && !hasExplicitOurNexus) {
    for (const event of timeline.events) {
      if (
        event.type === 'gameEnd' &&
        event.timestampMs >= minTs &&
        event.winningTeamId !== match.ourTeamId
      ) {
        consequences.push({ timestampMs: event.timestampMs, label: '基地爆炸' });
      }
    }
  }

  const allKills = timeline.events.filter((event) => event.type === 'championKill');
  const ourKills = allKills.filter((event) => ourIds.has(event.victimId));
  const recordedUnverified = new Set<string>();

  for (const consequence of consequences) {
    const windowStart = Math.max(minTs, consequence.timestampMs - consequenceWindowMs);
    const deathsInWindow = ourKills
      .filter(
        (death) =>
          death.timestampMs >= windowStart && death.timestampMs <= consequence.timestampMs,
      )
      .sort((a, b) => a.timestampMs - b.timestampMs);

    const firstDeath = deathsInWindow[0];
    if (!firstDeath) continue;
    const recordUnverified = () => {
      const key = `${firstDeath.victimId}:${firstDeath.timestampMs}`;
      if (legacy || recordedUnverified.has(key)) return;
      recordedUnverified.add(key);
      highlights.push({
        timestampMs: firstDeath.timestampMs,
        description: `${formatMatchClock(firstDeath.timestampMs)} ${nameOf(firstDeath.victimId)} 阵亡，脱节证据不足`,
      });
    };
    if (!firstDeath.position) {
      recordUnverified();
      continue;
    }

    // 防误伤 1：正面团灭或队友几乎同时倒下（<= 5s）不属于「率先阵亡」。
    const simultaneousAllyDeath = deathsInWindow.some(
      (other) =>
        other.victimId !== firstDeath.victimId &&
        other.timestampMs - firstDeath.timestampMs <= SIMULTANEOUS_TEAMFIGHT_MS,
    );
    if (simultaneousAllyDeath) continue;

    // 防误伤 2：交火窗口内若有队友在附近参与击杀/助攻或阵亡，属于团战卖自己/开团，不判脱节。
    const allyParticipated = allKills.some((kill) => {
      if (kill === firstDeath) return false;
      if (Math.abs(kill.timestampMs - firstDeath.timestampMs) > SKIRMISH_WINDOW_MS) return false;
      const nearby =
        kill.position !== null && distance(kill.position, firstDeath.position!) <= isolatedDistance;
      if (!nearby) return false;
      const allyVictim = ourIds.has(kill.victimId) && kill.victimId !== firstDeath.victimId;
      const allyKiller =
        kill.killerId !== null && ourIds.has(kill.killerId) && kill.killerId !== firstDeath.victimId;
      const allyAssist = (kill.assistingParticipantIds ?? []).some(
        (id) => ourIds.has(id) && id !== firstDeath.victimId,
      );
      return allyVictim || allyKiller || allyAssist;
    });
    if (allyParticipated) continue;

    // 坐标距离检查：阵亡瞬间周围 threshold 内不能有任何存活队友（周围 0 队友）。
    const allies = ourPlayers.filter((p) => p.participantId !== firstDeath.victimId);
    const observations = allies.map((ally) => ({
      alive: legacy ? isParticipantAliveAt(timeline, ally.participantId, firstDeath.timestampMs, true) :
        strictAliveAt(timeline, ally.participantId, firstDeath.timestampMs),
      position: interpolateParticipantPosition(
        timeline.frames, ally.participantId, firstDeath.timestampMs, legacy,
      ),
    }));
    const reliable = legacy
      ? observations.some((o) => o.alive && o.position)
      : observations.length === 4 && observations.every((o) => o.position !== null && o.alive !== null);
    if (!reliable) {
      recordUnverified();
      continue;
    }
    if (!observations.some((o) => o.alive && o.position &&
        distance(o.position, firstDeath.position!) <= isolatedDistance)) {
      if (!isolatedDeathByParticipantId.has(firstDeath.victimId)) {
        isolatedDeathByParticipantId.set(firstDeath.victimId, firstDeath.timestampMs);
        highlights.push({
          timestampMs: firstDeath.timestampMs,
          description: `${formatMatchClock(firstDeath.timestampMs)} ${nameOf(firstDeath.victimId)} 孤身脱节阵亡（周围 0 队友），随后 60 秒内${consequence.label}`,
        });
      }
    }
  }

  for (const id of immuneParticipantIds) uncertainImmuneParticipantIds.delete(id);
  highlights.sort((a, b) => a.timestampMs - b.timestampMs);
  return { immuneParticipantIds, uncertainImmuneParticipantIds, isolatedDeathByParticipantId, highlights };
}

/** V2 first-phase comparison requires a real frame or two close frames around the target. */
export function phaseEconomy(match: MatchSnapshot, participantId: number) {
  const timestamp = match.durationMs < 14 * 60_000 ? match.durationMs / 2 : 14 * 60_000;
  const { prev, next } = findBracketingFrames(match.timeline?.frames ?? [], timestamp);
  const before = prev && findParticipantFrame(prev, participantId);
  const after = next && findParticipantFrame(next, participantId);
  if (!prev || !next || !before || !after || next.timestampMs - prev.timestampMs > 75_000) {
    return { gold: null, xp: null };
  }
  const fraction = prev.timestampMs === next.timestampMs ? 0 :
    (timestamp - prev.timestampMs) / (next.timestampMs - prev.timestampMs);
  const value = (a: number | null, b: number | null) =>
    a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0 ? null : a + (b - a) * fraction;
  return { gold: value(before.totalGold, after.totalGold), xp: value(before.experience, after.experience) };
}
