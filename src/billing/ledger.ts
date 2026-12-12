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

/** 应发减去已登记到账。允许先分享缺项战报，超额或填齐后仍有差额则必须核对。 */
export function reconcileReceipts(ledger: Pick<NightLedger, 'totalPaidYuan' | 'players'>) {
  const paidFen = ledger.totalPaidYuan * 100;
  let receivedFen = 0;
  let reported = 0;
  let invalid = !Number.isSafeInteger(paidFen) || paidFen < 0;
  for (const { receivedFen: amount } of ledger.players) {
    if (amount === null) continue;
    reported++;
    receivedFen += amount;
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(receivedFen)) invalid = true;
  }
  const missing = ledger.players.length - reported;
  const complete = reported > 0 && missing === 0;
  const differenceFen = paidFen - receivedFen;
  const blocked = invalid || differenceFen < 0 || (complete && differenceFen !== 0);
  return { paidFen, receivedFen, reported, missing, complete, differenceFen, invalid, blocked };
}

/**
 * 汇总当晚所有已锁定判决书，生成收队总账单 NightLedger。
 * - 支持一人多号归并（同一 KOOK 成员的大号/小号合并计入同一行）。
 * - 只有全员均已上报实际到账、合计与累计应发一致且最大值 > 0 时才评选 biggestWinners（支持并列）；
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

  const canonicalKey = (playerId: string): string => Object.hasOwn(identityByPlayerId, playerId) ? identityByPlayerId[playerId]! : playerId;

  const memberOrder: string[] = [];
  const memberByKey = new Map<string, NightLedgerPlayer>();

  const ensureMember = (ref: MatchPlayerRef): NightLedgerPlayer => {
    const key = canonicalKey(ref.playerId);
    const existing = memberByKey.get(key);
    if (existing) return existing;
    const entry: NightLedgerPlayer = {
      playerId: key,
      displayName: Object.hasOwn(displayNameByIdentity, key) ? displayNameByIdentity[key]! : ref.displayName,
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
  const invalidMembers = new Set<string>();
  for (const [rawId, fen] of Object.entries(receiptsFenByPlayerId)) {
    if (fen === null || fen === undefined) continue;
    const key = canonicalKey(rawId);
    const member = memberByKey.get(key);
    if (!member || invalidMembers.has(key)) continue;
    const sum = (member.receivedFen ?? 0) + fen;
    if (!Number.isSafeInteger(fen) || fen < 0 || !Number.isSafeInteger(sum)) {
      // 归并中任一笔无效，该队友整行待补，避免把残缺合计当成真实到账。
      invalidMembers.add(key);
      member.receivedFen = null;
      continue;
    }
    member.receivedFen = sum;
  }

  const ledgerPlayers = memberOrder.map((key) => memberByKey.get(key)!);

  const { complete, blocked } = reconcileReceipts({ totalPaidYuan, players: ledgerPlayers });
  const maxReceivedFen = complete && !blocked
    ? Math.max(0, ...ledgerPlayers.map((player) => player.receivedFen ?? 0))
    : 0;

  const biggestWinners: MatchPlayerRef[] =
    maxReceivedFen > 0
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
