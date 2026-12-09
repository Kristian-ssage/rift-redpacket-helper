export const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as const;
export type Role = (typeof ROLES)[number];
export type TeamId = 100 | 200;

export interface PlayerStats {
  kills: number;
  deaths: number;
  assists: number;
  damageToChampions: number | null;
  damageTaken: number | null;
  turretDamage: number | null;
  goldEarned: number | null;
  visionScore: number | null;
  crowdControlSeconds: number | null;
  allyHealing: number | null;
  allyShielding: number | null;
  /** Fraction in [0, 1]. */
  killParticipation: number | null;
  epicMonsterParticipation: number | null;
  challenges: Record<string, number | boolean> | null;
}

export interface MatchPlayer {
  /** Stable anonymized identity used by the lobby, match, and local KOOK mapping. */
  playerId: string;
  displayName: string;
  participantId: number;
  teamId: TeamId;
  role: Role | null;
  champion: string;
  afk: boolean | null;
  stats: PlayerStats;
}

export interface MapPosition {
  x: number;
  y: number;
}

export interface TimelineParticipantFrame {
  participantId: number;
  position: MapPosition | null;
  totalGold: number | null;
  experience: number | null;
  alive: boolean | null;
}

export interface TimelineFrame {
  timestampMs: number;
  participants: TimelineParticipantFrame[];
}

export type TimelineEvent =
  | {
      type: 'championKill';
      timestampMs: number;
      victimId: number;
      killerId: number | null;
      assistingParticipantIds: number[] | null;
      position: MapPosition | null;
    }
  | {
      type: 'multiKill';
      timestampMs: number;
      participantId: number;
      count: number;
    }
  | {
      type: 'epicMonsterKill';
      timestampMs: number;
      monster: 'baron' | 'elderDragon' | 'dragon' | 'herald' | 'voidGrub' | 'other';
      teamId: TeamId;
      killerId: number | null;
      assistingParticipantIds: number[] | null;
      stolen: boolean | null;
    }
  | {
      type: 'buildingKill';
      timestampMs: number;
      building: 'turret' | 'inhibitor' | 'nexus';
      destroyedTeamId: TeamId;
      lane: 'TOP' | 'MIDDLE' | 'BOTTOM' | null;
      killerId: number | null;
    }
  | {
      type: 'gameEnd';
      timestampMs: number;
      winningTeamId: TeamId;
    };

/** One match-relative clock in milliseconds. Arrays are sorted by timestamp. */
export interface TimelineData {
  frames: TimelineFrame[];
  events: TimelineEvent[];
}

export interface MatchSnapshot {
  matchId: string;
  endedAt: string;
  durationMs: number;
  mapId: number;
  gameMode: string;
  queueId: number | null;
  ourTeamId: TeamId;
  winningTeamId: TeamId;
  /** Captured in the lobby before the match. Null means party membership is unknown. */
  premadePlayerIds: string[] | null;
  players: MatchPlayer[];
  /** Null if unavailable after the collector's retries. */
  timeline: TimelineData | null;
}
