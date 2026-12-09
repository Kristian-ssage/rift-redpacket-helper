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
): MapPosition | null {
  if (frames.length === 0) return null;
  const { prev, next } = findBracketingFrames(frames, timestampMs);
  const pPrev = prev ? findParticipantFrame(prev, participantId)?.position ?? null : null;
  const pNext = next ? findParticipantFrame(next, participantId)?.position ?? null : null;

  if (prev && next && pPrev && pNext) {
    if (next.timestampMs === prev.timestampMs) return { x: pPrev.x, y: pPrev.y };
    const ratio = (timestampMs - prev.timestampMs) / (next.timestampMs - prev.timestampMs);
    return {
      x: pPrev.x + (pNext.x - pPrev.x) * ratio,
      y: pPrev.y + (pNext.y - pPrev.y) * ratio,
    };
  }
  if (prev && pPrev && timestampMs - prev.timestampMs <= MAX_FRAME_GAP_FOR_CLAMP_MS) {
    return { x: pPrev.x, y: pPrev.y };
  }
  if (next && pNext && next.timestampMs - timestampMs <= MAX_FRAME_GAP_FOR_CLAMP_MS) {
    return { x: pNext.x, y: pNext.y };
  }
  return null;
}

export function isParticipantAliveAt(
  timeline: TimelineData,
  participantId: number,
  timestampMs: number,
): boolean {
  // 若该队友刚在 25 秒内阵亡（且无更新帧显示复活），视为未存活。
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
): number | null {
  const frames = match.timeline?.frames;
  if (!frames || frames.length === 0) return null;
  const teamIds = new Set(
    match.players.filter((player) => player.teamId === teamId).map((player) => player.participantId),
  );
  const sumFrame = (frame: TimelineFrame): number | null => {
    let total = 0;
    let count = 0;
    for (const p of frame.participants) {
      if (!teamIds.has(p.participantId)) continue;
      if (p.totalGold === null) return null;
      total += p.totalGold;
      count += 1;
    }
    return count > 0 ? total : null;
  };

  const { prev, next } = findBracketingFrames(frames, timestampMs);
  const gPrev = prev ? sumFrame(prev) : null;
  const gNext = next ? sumFrame(next) : null;
  if (prev && next && gPrev !== null && gNext !== null) {
    if (next.timestampMs === prev.timestampMs) return gPrev;
    const ratio = (timestampMs - prev.timestampMs) / (next.timestampMs - prev.timestampMs);
    return gPrev + (gNext - gPrev) * ratio;
  }
  return gPrev ?? gNext;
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
): TimelineAnalysis {
  const immuneParticipantIds = new Set<number>();
  const isolatedDeathByParticipantId = new Map<number, number>();
  const highlights: MatchHighlight[] = [];
  const timeline = match.timeline;
  if (!timeline) {
    return { immuneParticipantIds, isolatedDeathByParticipantId, highlights };
  }

  const highlightImmunity = options.highlightImmunity ?? true;
  const isolatedDistance = options.isolatedDeathDistance ?? DEFAULT_ISOLATED_DISTANCE;
  const minTs = options.isolatedDeathMinTimestampMs ?? ISOLATED_DEATH_MIN_MS;
  const consequenceWindowMs =
    options.isolatedDeathConsequenceWindowMs ?? ISOLATED_DEATH_CONSEQUENCE_WINDOW_MS;

  const ourPlayers = match.players.filter((player) => player.teamId === match.ourTeamId);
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
        event.stolen === true &&
        event.killerId !== null &&
        ourIds.has(event.killerId)
      ) {
        const ourGold = interpolateTeamGold(match, match.ourTeamId, event.timestampMs);
        const enemyGold = interpolateTeamGold(match, enemyTeamId, event.timestampMs);
        // 严格按 PRD：团队经济落后时抢下大龙/远古龙才触发免死金牌。
        if (ourGold !== null && enemyGold !== null && ourGold < enemyGold) {
          immuneParticipantIds.add(event.killerId);
          const monsterName = event.monster === 'baron' ? '大龙' : '远古龙';
          highlights.push({
            timestampMs: event.timestampMs,
            description: `${formatMatchClock(event.timestampMs)} ${nameOf(event.killerId)} 团队经济落后时抢下${monsterName}，触发高光免死金牌`,
          });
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
      event.teamId !== match.ourTeamId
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
  if (!hasExplicitOurNexus) {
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

  for (const consequence of consequences) {
    const windowStart = Math.max(minTs, consequence.timestampMs - consequenceWindowMs);
    const deathsInWindow = ourKills
      .filter(
        (death) =>
          death.timestampMs >= windowStart && death.timestampMs <= consequence.timestampMs,
      )
      .sort((a, b) => a.timestampMs - b.timestampMs);

    const firstDeath = deathsInWindow[0];
    if (!firstDeath || !firstDeath.position) continue;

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
    let anyAliveAllyNearby = false;
    let comparableAliveAllies = 0;
    for (const ally of ourPlayers) {
      if (ally.participantId === firstDeath.victimId) continue;
      if (!isParticipantAliveAt(timeline, ally.participantId, firstDeath.timestampMs)) continue;
      const allyPos = interpolateParticipantPosition(
        timeline.frames,
        ally.participantId,
        firstDeath.timestampMs,
      );
      if (!allyPos) continue;
      comparableAliveAllies += 1;
      if (distance(allyPos, firstDeath.position) <= isolatedDistance) {
        anyAliveAllyNearby = true;
        break;
      }
    }

    if (!anyAliveAllyNearby && comparableAliveAllies > 0) {
      if (!isolatedDeathByParticipantId.has(firstDeath.victimId)) {
        isolatedDeathByParticipantId.set(firstDeath.victimId, firstDeath.timestampMs);
        highlights.push({
          timestampMs: firstDeath.timestampMs,
          description: `${formatMatchClock(firstDeath.timestampMs)} ${nameOf(firstDeath.victimId)} 孤身脱节阵亡（周围 0 队友），随后 60 秒内${consequence.label}`,
        });
      }
    }
  }

  highlights.sort((a, b) => a.timestampMs - b.timestampMs);
  return { immuneParticipantIds, isolatedDeathByParticipantId, highlights };
}
