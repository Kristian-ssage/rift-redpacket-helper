import type {
  MatchPlayerRef,
  NightLedger,
  NightLedgerPlayer,
  VerdictCard,
} from '../shared';

export interface SummarizeNightLedgerInput {
  sessionId: string;
  /** 本晚固定成员（或基础名单），确保未发包成员也出现在总账单中。 */
  players: MatchPlayerRef[];
  cards: VerdictCard[];
  /** 可选的实际抢包到账（单位：分），键为 playerId（或合并后的 canonicalId）。 */
  receiptsFenByPlayerId?: Record<string, number | null>;
  /**
   * 可选的一人多号归并映射：playerId（puuid）→ 统一身份（如 KOOK user_id），
   * 用于把换小号后的应发与到账自动合并到同一位队友名下。
   */
  identityByPlayerId?: Record<string, string>;
  /** 可选的统一身份展示名，未提供时沿用首个出现账号的 displayName。 */
  displayNameByIdentity?: Record<string, string>;
}

/**
 * 汇总当晚所有已锁定判决书，生成收队总账单 NightLedger。
 * - 支持一人多号归并（同一 KOOK 成员的大号/小号合并计入同一行）。
 * - 只有全员均已上报实际到账且最大值 > 0 时才评选 biggestWinners（支持并列）；
 *   未上报或部分缺失时 biggestWinners 为空数组，绝不虚构最大赢家。
 */
export function summarizeNightLedger(input: SummarizeNightLedgerInput): NightLedger {
  const {
    sessionId,
    players,
    cards,
    receiptsFenByPlayerId = {},
    identityByPlayerId = {},
    displayNameByIdentity = {},
  } = input;

  const canonicalKey = (playerId: string): string => identityByPlayerId[playerId] ?? playerId;

  const memberOrder: string[] = [];
  const memberByKey = new Map<string, NightLedgerPlayer>();

  const ensureMember = (ref: MatchPlayerRef): NightLedgerPlayer => {
    const key = canonicalKey(ref.playerId);
    const existing = memberByKey.get(key);
    if (existing) return existing;
    const entry: NightLedgerPlayer = {
      playerId: key,
      displayName: displayNameByIdentity[key] ?? ref.displayName,
      paidYuan: 0,
      receivedFen: null,
    };
    memberByKey.set(key, entry);
    memberOrder.push(key);
    return entry;
  };

  for (const player of players) {
    ensureMember(player);
  }

  let wins = 0;
  let losses = 0;
  let totalPaidYuan = 0;

  for (const card of cards) {
    if (card.resultKnown !== false) {
      if (card.won) wins += 1;
      else losses += 1;
    }
    totalPaidYuan += card.totalPoolYuan;
    for (const payment of card.payments) {
      const member = ensureMember(payment.payer);
      member.paidYuan += payment.amountYuan;
      for (const recipient of payment.eligibleRecipients) {
        ensureMember(recipient);
      }
    }
  }

  // 汇总实际到账（支持按原 playerId 或归并后的 key 上报）
  for (const [rawId, fen] of Object.entries(receiptsFenByPlayerId)) {
    if (fen === null || fen === undefined) continue;
    const key = canonicalKey(rawId);
    const member = memberByKey.get(key);
    if (!member) continue;
    const normalizedFen = Math.max(0, Math.round(fen));
    member.receivedFen = (member.receivedFen ?? 0) + normalizedFen;
  }

  const ledgerPlayers = memberOrder.map((key) => memberByKey.get(key)!);

  const allReceiptsKnown =
    ledgerPlayers.length > 0 && ledgerPlayers.every((player) => player.receivedFen !== null);
  const maxReceivedFen = allReceiptsKnown
    ? Math.max(0, ...ledgerPlayers.map((player) => player.receivedFen ?? 0))
    : 0;

  const biggestWinners: MatchPlayerRef[] =
    allReceiptsKnown && maxReceivedFen > 0
      ? ledgerPlayers
          .filter((player) => player.receivedFen === maxReceivedFen)
          .map(({ playerId, displayName }) => ({ playerId, displayName }))
      : [];

  const maxPaidYuan = Math.max(0, ...ledgerPlayers.map((player) => player.paidYuan));
  const topPayers: MatchPlayerRef[] =
    maxPaidYuan > 0
      ? ledgerPlayers
          .filter((player) => player.paidYuan === maxPaidYuan)
          .map(({ playerId, displayName }) => ({ playerId, displayName }))
      : [];

  return {
    sessionId,
    wins,
    losses,
    totalPaidYuan,
    players: ledgerPlayers,
    biggestWinners,
    topPayers,
  };
}
