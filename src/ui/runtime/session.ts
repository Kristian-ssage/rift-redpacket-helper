/**
 * T06 · 桌面端真实模块接线层（纯 TypeScript，浏览器安全）。
 * 串起 T02 过滤、T03 评分与脱节判定、T04 账单状态机与总账单、T05/T05C KOOK 卡片与剪贴板保底。
 */
import type {
  AppConfig,
  ArbitrationDecision,
  MatchPlayerRef,
  MatchSnapshot,
  NightLedger,
  ScoredMatch,
  VerdictCard,
} from '../../shared';
import { validateFiveStackMatch, type MatchEligibility } from '../../lcu';
import { scoreMatch } from '../../scoring';
import {
  ARBITRATION_TIMEOUT_MS,
  evaluateMatch,
  resolveArbitration,
  summarizeNightLedger,
  type BillingDraft,
} from '../../billing';
import {
  createNotifier,
  createOpeningClaimSession,
  createVotingSession,
  nightLedgerToPlainText,
  verdictToPlainText,
  type ClipboardAdapter,
  type FetchLike,
  type Notifier,
  type OpeningClaimSession,
  type VotingSession,
} from '../../notifier';
import {
  createTauriClipboard,
  createTauriKookFetch,
  isTauriRuntime,
} from './tauri-bridge';

export interface ActiveRound {
  index: number;
  label: string;
  source: 'snapshot' | 'scenario';
  lockedConfig: AppConfig;
  scored: ScoredMatch;
  draft: BillingDraft;
  card: VerdictCard | null;
  secondsLeft: number;
  deadlineMs: number | null;
  note: string;
  deliveryNote: string;
}

export interface LockedRoundRecord {
  index: number;
  card: VerdictCard;
}

export type SnapshotIntakeResult =
  | { ok: true; draft: BillingDraft; scored: ScoredMatch; eligibility: MatchEligibility }
  | { ok: false; eligibility: MatchEligibility };

/**
 * 正式赛后入口：校验五排有效性（T02）→ 五路评分与坐标脱节检测（T03）→ 账单状态机初审（T04）。
 */
export function processMatchSnapshot(params: {
  snapshot: MatchSnapshot;
  config: AppConfig;
  consecutiveLossesBefore: number;
  nowMs?: number;
}): SnapshotIntakeResult {
  const { snapshot, config, consecutiveLossesBefore, nowMs = Date.now() } = params;
  const eligibility = validateFiveStackMatch(snapshot);
  if (!eligibility.eligible) {
    return { ok: false, eligibility };
  }

  const scored = scoreMatch(snapshot, {
    roleWeights: config.roleWeights,
    highlightImmunity: config.features.highlightImmunity,
  });

  const draft = evaluateMatch({
    matchId: snapshot.matchId,
    won: snapshot.winningTeamId === snapshot.ourTeamId,
    scored,
    config,
    consecutiveLossesBefore,
    nowMs,
  });

  return { ok: true, draft, scored, eligibility };
}

/** 构造浏览器/Tauri 通用剪贴板适配器。 */
export function createBrowserClipboard(): ClipboardAdapter | undefined {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return undefined;
  return {
    available: true,
    async copy(text: string): Promise<boolean> {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** 构造浏览器/Tauri 通用 fetch 适配器。 */
export function createBrowserFetch(): FetchLike {
  return async (url, init) => {
    const res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      redirect: init.redirect,
      signal: init.signal,
    });
    return {
      ok: res.ok,
      status: res.status,
      headers: { get: (name: string) => res.headers.get(name) },
      json: () => res.json(),
    };
  };
}

/** 自动按运行环境选择网络通道：Tauri 桌面端走 Rust 原生 HTTP 代理，纯浏览器走 fetch。 */
export function createRuntimeFetch(): FetchLike {
  return isTauriRuntime() ? createTauriKookFetch() : createBrowserFetch();
}

/** 自动按运行环境选择剪贴板通道：Tauri 桌面端走 Rust 原生 clip.exe/pbcopy，纯浏览器走 navigator.clipboard。 */
export function createRuntimeClipboard(): ClipboardAdapter | undefined {
  return isTauriRuntime() ? createTauriClipboard() : createBrowserClipboard();
}

export function createRuntimeNotifier(
  config: AppConfig,
  deps?: { fetch?: FetchLike; clipboard?: ClipboardAdapter },
): Notifier {
  return createNotifier(config, {
    fetch: deps?.fetch ?? createRuntimeFetch(),
    clipboard: deps?.clipboard ?? createRuntimeClipboard(),
  });
}

export function createRuntimeOpeningSession(params: {
  sessionId: string;
  config: AppConfig;
  players: MatchPlayerRef[];
  fetch?: FetchLike;
}): OpeningClaimSession | null {
  if (!params.config.kook) return null;
  return createOpeningClaimSession(
    {
      sessionId: params.sessionId,
      channelId: params.config.kook.channelId,
      botToken: params.config.kook.botToken,
      amounts: params.config.amounts,
      players: params.players,
      initialBindings: params.config.kook.userIdsByPlayerId,
    },
    { fetch: params.fetch ?? createRuntimeFetch() },
  );
}

export function createRuntimeVotingSession(params: {
  draft: BillingDraft;
  config: AppConfig;
  players: MatchPlayerRef[];
  nowMs: number;
  fetch?: FetchLike;
}): VotingSession | null {
  if (!params.config.kook || !params.draft.request) return null;
  return createVotingSession(
    {
      request: params.draft.request,
      userIdsByPlayerId: params.config.kook.userIdsByPlayerId,
      players: params.players,
      channelId: params.config.kook.channelId,
      nowMs: params.nowMs,
      roundId: params.draft.matchId,
      botToken: params.config.kook.botToken,
    },
    { fetch: params.fetch ?? createRuntimeFetch() },
  );
}

export function finalizeActiveRound(
  prev: ActiveRound,
  decision: ArbitrationDecision,
  timedOut: boolean,
  nowMs = Date.now(),
): ActiveRound {
  if (prev.card) return prev;
  const card = resolveArbitration(prev.draft, decision, { nowMs, timedOut });
  const note = timedOut
    ? prev.draft.request?.kind === 'exemption'
      ? '5 分钟超时：未指定豁免人，按不豁免锁定。'
      : '5 分钟超时：未获 4/4 全票，按 0 元免单锁定。'
    : decision.kind === 'exemptPlayer'
      ? 'MVP 豁免牌已使用，奖池直接扣减，其余付款人不补差价。'
      : decision.kind === 'unanimousApproval'
        ? '4/4 全票通过，按通过方案锁定。'
        : '按默认规则锁定（每局最多 1 次表决）。';
  return { ...prev, card, deadlineMs: null, secondsLeft: 0, note };
}

export function buildSessionNightLedger(params: {
  sessionId: string;
  players: MatchPlayerRef[];
  rounds: LockedRoundRecord[];
  receiptsFenByPlayerId: Record<string, number | null>;
  userIdsByPlayerId?: Record<string, string>;
}): NightLedger {
  const { sessionId, players, rounds, receiptsFenByPlayerId, userIdsByPlayerId } = params;
  // 若配置了有效数字 KOOK ID，同一 KOOK 用户下的大号/小号自动归并，否则按原 playerId 汇总
  const identityByPlayerId: Record<string, string> = {};
  const displayNameByIdentity: Record<string, string> = {};
  if (userIdsByPlayerId) {
    for (const player of players) {
      const kookId = userIdsByPlayerId[player.playerId];
      if (kookId && /^\d+$/.test(kookId)) {
        identityByPlayerId[player.playerId] = kookId;
        if (!displayNameByIdentity[kookId]) {
          displayNameByIdentity[kookId] = player.displayName;
        }
      }
    }
  }
  return summarizeNightLedger({
    sessionId,
    players,
    cards: rounds.map((r) => r.card),
    receiptsFenByPlayerId,
    identityByPlayerId,
    displayNameByIdentity,
  });
}

export { ARBITRATION_TIMEOUT_MS, verdictToPlainText, nightLedgerToPlainText };
