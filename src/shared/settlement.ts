import type { Role } from './match';

export interface MatchPlayerRef {
  playerId: string;
  displayName: string;
}

export type ScoringVersion = 'v1' | 'v2';

export interface ScoreDimension {
  key: string;
  label: string;
  weight: number;
  absolute: number | null;
  laneAdvantage: number | null;
  contribution: number;
  ourValue: number | null;
  /** Personal baseline expressed in display units, only when a conversion exists. */
  referenceValue?: number | null;
  ourValueIsLowerBound?: boolean;
  enemyValue: number | null;
  enemyValueIsLowerBound?: boolean;
  unit: string;
  evidence: 'paired' | 'absolute' | 'missing' | 'opponentMissing' | 'differentBasis' | 'structural';
}

/** Single host-approved correction per player, outside team normalization. */
export interface PlayAdjustment {
  delta: number;
  reason: string;
}

export interface PlayerScore extends MatchPlayerRef {
  review?: PlayAdjustment;
  role: Role;
  /** Team-normalized performance before applying billing immunity. */
  normalizedScore: number;
  hasImmunity: boolean;
  isolatedDeathAtMs: number | null;
  champion?: string;
  archetype?: string;
  absoluteScore?: number;
  laneAdvantage?: number;
  evidenceCoverage?: number;
  dimensions?: ScoreDimension[];
  /** Actual V2 transfer coefficients for this match. Absent on legacy and scripted cards. */
  projection?: {
    pointsPerUnit: number;
    pairWeight: number;
    calibrationPoints: number;
    teamPoints: number;
  };
  reasons?: string[];
  roleKnown?: boolean;
}

export interface MatchHighlight {
  timestampMs: number;
  description: string;
}

export interface ScoredMatch {
  algorithmVersion?: ScoringVersion;
  resultKnown?: boolean;
  structuralOmissions?: string[];
  billingEligibility?: { eligible: boolean; roleConflict: boolean; reasons: string[] };
  scores: PlayerScore[];
  highlights: MatchHighlight[];
}

export type VerdictKind =
  | 'peaceful'
  | 'carry'
  | 'offset'
  | 'atonement'
  | 'effort'
  | 'fuse'
  | 'manual';

export interface RedPacketInstruction {
  payer: MatchPlayerRef;
  eligibleRecipients: MatchPlayerRef[];
  amountYuan: number;
  packetCount: number;
}

export interface VerdictCard {
  algorithmVersion?: ScoringVersion;
  resultKnown?: boolean;
  scoreBoard?: PlayerScore[];
  evidenceNotice?: string;
  panelNote?: string;
  matchId: string;
  kind: VerdictKind;
  won: boolean;
  title: string;
  summary: string;
  highlights: MatchHighlight[];
  exemptedPlayer: MatchPlayerRef | null;
  payments: RedPacketInstruction[];
  totalPoolYuan: number;
}

export type ArbitrationRequest =
  | { kind: 'exemption'; mvp: MatchPlayerRef; candidates: MatchPlayerRef[] }
  | { kind: 'unanimousVote'; verdict: 'offset' | 'atonement'; subject: MatchPlayerRef };

export type ArbitrationDecision =
  | { kind: 'exemptPlayer'; playerId: string }
  | { kind: 'unanimousApproval' }
  | { kind: 'useDefault' };

export interface NightLedgerPlayer extends MatchPlayerRef {
  paidYuan: number;
  /** Actual claims, if reported. Eligibility alone is not a receipt. */
  receivedFen: number | null;
}

export interface NightLedger {
  sessionId: string;
  wins: number;
  losses: number;
  totalPaidYuan: number;
  players: NightLedgerPlayer[];
  /** Ties may have multiple leaders. Empty when actual receipts are unavailable. */
  biggestWinners: MatchPlayerRef[];
  topPayers: MatchPlayerRef[];
}
