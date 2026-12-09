import type { Role } from './match';

export interface MatchPlayerRef {
  playerId: string;
  displayName: string;
}

export interface PlayerScore extends MatchPlayerRef {
  role: Role;
  /** Team-normalized performance before applying billing immunity. */
  normalizedScore: number;
  hasImmunity: boolean;
  isolatedDeathAtMs: number | null;
}

export interface MatchHighlight {
  timestampMs: number;
  description: string;
}

export interface ScoredMatch {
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
