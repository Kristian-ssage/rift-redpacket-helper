/**
 * T05 通知模块公共入口。
 * - 只消费锁定后的 VerdictCard / NightLedger（src/shared 契约），不等 T02/T03/T04。
 * - fetch / clipboard / wait 可注入：T06 用 Tauri 提供原生网络与剪贴板，前端不直接 fetch。
 * - 官方 nonce 只是回显、无服务端幂等，因此幂等完全靠本实例的 channel+match/session 归并。
 */
import type { AppConfig, NightLedger, VerdictCard } from '../shared';
import {
  buildNightLedgerCardMessage,
  buildVerdictCardMessage,
  KOOK_CARD_MESSAGE_TYPE,
  KOOK_MESSAGE_CREATE_URL,
  type KookCardMessage,
  type KookUserMap,
} from './cards';
import type { ClipboardAdapter } from './clipboard';
import { wechatReport } from './wechat';
import { nightLedgerToPlainText, verdictToPlainText } from './text';

export type KookConfig = NonNullable<AppConfig['kook']>;
export type NotifierConfig = Pick<AppConfig, 'kook' | 'copyToClipboard'>;

export interface FetchRequestInitLike {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  redirect: 'error';
  signal?: AbortSignal;
}
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}
export type FetchLike = (url: string, init: FetchRequestInitLike) => Promise<FetchResponseLike>;

export type SendStatus = 'delivered' | 'already-delivered' | 'unknown' | 'failed' | 'disabled';
export interface SendOutcome {
  status: SendStatus;
  /** 分类短码，绝不含 Token、请求/响应原文。 */
  reason?: string;
  msgId?: string;
  attempts: number;
  retried429: number;
}
export type ClipboardStatus = 'copied' | 'failed' | 'unavailable' | 'skipped';
export interface ClipboardOutcome {
  status: ClipboardStatus;
  /** 永远保留完整可手动复制文本。 */
  text: string;
}
export interface NotifyResult {
  key: string;
  kind: 'verdict' | 'night-ledger';
  send: SendOutcome;
  clipboard: ClipboardOutcome;
  manualCopyText: string;
  /** 脱敏的卡片数组，供预览与联调核对，不含 Authorization。 */
  payload: KookCardMessage;
  coalesced: boolean;
}
export interface NotifierDeps {
  fetch?: FetchLike;
  clipboard?: ClipboardAdapter;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  max429Retries?: number;
  maxBackoffSeconds?: number;
}
export interface Notifier {
  notifyVerdict(card: VerdictCard, presentation?: { copyToClipboard: boolean; wechatRound?: number; userIdsByPlayerId?: KookUserMap }): Promise<NotifyResult>;
  notifyNightLedger(ledger: NightLedger, presentation?: { copyToClipboard: boolean }): Promise<NotifyResult>;
  updateConfig?(config: NotifierConfig): void;
}

const DEFAULT_MAX_429_RETRIES = 3;
/** 小预算：退避等待超过它就直接剪贴板保底，不空等。 */
const DEFAULT_MAX_BACKOFF_SECONDS = 5;
const DEFAULT_TIMEOUT_MS = 8000;

const systemFetch: FetchLike = (url, init) =>
  globalThis.fetch(url, init as RequestInit) as unknown as Promise<FetchResponseLike>;
const systemWait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** 浏览器 / 未注入剪贴板时的安全默认值：不触碰系统，只保留可手动复制文本。 */
const unavailableClipboard: ClipboardAdapter = { available: false, copy: async () => false };

function parseSeconds(raw: string | null): number | null {
  if (raw === null) return null;
  const value = raw.trim();
  if (/^\d+(\.\d+)?$/.test(value)) {
    const seconds = Number(value);
    return Number.isFinite(seconds) ? seconds : null;
  }
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, (at - Date.now()) / 1000);
}

/** 同时遵守 X-Rate-Limit-Reset（秒）与 Retry-After（秒或 HTTP 日期），取较长者。 */
function backoffSeconds(headers: FetchResponseLike['headers']): number {
  const reset = parseSeconds(headers.get('X-Rate-Limit-Reset'));
  const after = parseSeconds(headers.get('Retry-After'));
  return Math.max(0.05, reset ?? 0, after ?? 0);
}

function parseBody(body: unknown): { code: number | null; msgId: string | null } {
  if (!body || typeof body !== 'object') return { code: null, msgId: null };
  const root = body as Record<string, unknown>;
  const code = typeof root.code === 'number' && Number.isFinite(root.code) ? root.code : null;
  const data = root.data && typeof root.data === 'object'
    ? (root.data as Record<string, unknown>)
    : null;
  const rawId = data?.msg_id;
  return { code, msgId: typeof rawId === 'string' && rawId.length > 0 ? rawId : null };
}

export function createNotifier(config: NotifierConfig, deps: NotifierDeps = {}): Notifier {
  const fetchImpl = deps.fetch ?? systemFetch;
  const clipboardImpl = deps.clipboard ?? unavailableClipboard;
  const wait = deps.wait ?? systemWait;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const max429Retries = deps.max429Retries ?? DEFAULT_MAX_429_RETRIES;
  const maxBackoffSeconds = deps.maxBackoffSeconds ?? DEFAULT_MAX_BACKOFF_SECONDS;
  let currentConfig = config;
  let kook: KookConfig | undefined = config.kook;
  let userMap: KookUserMap = kook?.userIdsByPlayerId ?? {};

  /** 已送达或送达不明的 key 本实例永不自动重复 POST。 */
  const settled = new Map<string, { state: 'delivered' | 'unknown'; msgId?: string }>();
  const inflight = new Map<string, Promise<NotifyResult>>();

  async function applyClipboard(text: string, fallback: boolean, copyToClipboard: boolean): Promise<ClipboardOutcome> {
    if (!fallback && !copyToClipboard) return { status: 'skipped', text };
    if (!clipboardImpl.available) return { status: 'unavailable', text };
    try {
      return (await clipboardImpl.copy(text)) ? { status: 'copied', text } : { status: 'failed', text };
    } catch {
      return { status: 'failed', text };
    }
  }

  function buildRequest(content: string, signal: AbortSignal): FetchRequestInitLike {
    return {
      method: 'POST',
      headers: {
        Authorization: `Bot ${kook!.botToken}`,
        'Content-Type': 'application/json',
      },
      // 不发送 nonce：官方仅回显，无服务端幂等。
      body: JSON.stringify({
        type: KOOK_CARD_MESSAGE_TYPE,
        target_id: kook!.channelId,
        content,
      }),
      redirect: 'error',
      signal,
    };
  }

  /** 只对明确未发送的 HTTP 429 退避重试；其余结果一律不盲重试。 */
  async function post(content: string): Promise<SendOutcome> {
    let attempts = 0;
    let retried429 = 0;
    for (;;) {
      attempts += 1;
      // 每次尝试独立构造请求与超时，避免 429 退避后复用已过期的 signal。
      const init = buildRequest(content, AbortSignal.timeout(timeoutMs));
      let response: FetchResponseLike;
      try {
        response = await fetchImpl(KOOK_MESSAGE_CREATE_URL, init);
      } catch {
        // 超时 / 断连：送达不明，绝不重试。
        return { status: 'unknown', reason: 'network_error', attempts, retried429 };
      }
      const status = response.status;
      if (status === 429) {
        if (retried429 >= max429Retries) {
          return { status: 'failed', reason: 'rate_limit_exhausted', attempts, retried429 };
        }
        const seconds = backoffSeconds(response.headers);
        if (seconds > maxBackoffSeconds) {
          return { status: 'failed', reason: 'rate_limit_backoff_exceeds_budget', attempts, retried429 };
        }
        try {
          await wait(Math.ceil(seconds * 1000));
        } catch {
          return { status: 'failed', reason: 'rate_limit_wait_failed', attempts, retried429 };
        }
        retried429 += 1;
        continue;
      }
      if (status >= 500) return { status: 'unknown', reason: `http_${status}`, attempts, retried429 };
      // 408 请求超时：服务端可能已收到，送达不明，不重发。
      if (status === 408) return { status: 'unknown', reason: 'http_408', attempts, retried429 };
      if (status >= 400) return { status: 'failed', reason: `http_${status}`, attempts, retried429 };
      if (status < 200 || status >= 300 || !response.ok) {
        return { status: 'unknown', reason: 'unexpected_http_status', attempts, retried429 };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { status: 'unknown', reason: 'response_lost', attempts, retried429 };
      }
      const { code, msgId } = parseBody(body);
      if (code === null) return { status: 'unknown', reason: 'invalid_response', attempts, retried429 };
      if (code !== 0) {
        // 鉴权 / 权限 / 参数错误：明确未发送，直接剪贴板保底。
        return { status: 'failed', reason: `api_code_${Number.isInteger(code) ? code : 'invalid'}`, attempts, retried429 };
      }
      if (!msgId) return { status: 'unknown', reason: 'missing_msg_id', attempts, retried429 };
      return { status: 'delivered', msgId, attempts, retried429 };
    }
  }

  async function dispatch(
    kind: 'verdict' | 'night-ledger', id: string, payload: KookCardMessage, text: string,
    copyToClipboard = currentConfig.copyToClipboard,
  ): Promise<NotifyResult> {
    const key = `${kook?.channelId ?? 'no-channel'}:${kind}:${id}`;
    const finish = async (send: SendOutcome, coalesced = false): Promise<NotifyResult> => {
      const fallback = send.status === 'failed' || send.status === 'unknown';
      return {
        key,
        kind,
        send,
        clipboard: await applyClipboard(text, fallback, copyToClipboard),
        manualCopyText: text,
        payload,
        coalesced,
      };
    };

    if (!kook) return finish({ status: 'disabled', reason: 'kook_not_configured', attempts: 0, retried429: 0 });

    const previous = settled.get(key);
    if (previous?.state === 'delivered') {
      return finish({ status: 'already-delivered', msgId: previous.msgId, attempts: 0, retried429: 0 });
    }
    if (previous?.state === 'unknown') {
      return finish({ status: 'unknown', reason: 'already_unknown_no_repeat', attempts: 0, retried429: 0 });
    }
    const pending = inflight.get(key);
    if (pending) return pending.then((result) => ({ ...result, coalesced: true }));

    const task = (async () => {
      const send = await post(JSON.stringify(payload));
      if (send.status === 'delivered') settled.set(key, { state: 'delivered', msgId: send.msgId });
      else if (send.status === 'unknown') settled.set(key, { state: 'unknown' });
      return finish(send);
    })();
    inflight.set(key, task);
    try {
      return await task;
    } finally {
      inflight.delete(key);
    }
  }

  return {
    notifyVerdict(card, presentation) {
      return dispatch('verdict', card.matchId, buildVerdictCardMessage(card, presentation ? presentation.userIdsByPlayerId ?? {} : userMap),
        presentation?.wechatRound === undefined ? verdictToPlainText(card) : wechatReport(card, { round: presentation.wechatRound }),
        presentation?.copyToClipboard);
    },
    notifyNightLedger(ledger, presentation) {
      return dispatch('night-ledger', ledger.sessionId, buildNightLedgerCardMessage(ledger),
        nightLedgerToPlainText(ledger), presentation?.copyToClipboard);
    },
    updateConfig(nextConfig) {
      currentConfig = nextConfig;
      kook = nextConfig.kook;
      userMap = kook?.userIdsByPlayerId ?? {};
    },
  };
}
