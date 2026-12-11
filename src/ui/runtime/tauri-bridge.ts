/**
 * T06B · 前端 Tauri 原生桥接层（100% 浏览器安全，非 Tauri 环境自动降级）。
 *
 * - 将 KOOK HTTP POST 路由至 Rust `kook_post_json`（绕开 WebView CSP/CORS 且不泄露 Token）。
 * - 将系统剪贴板写入路由至 Rust `clipboard_write_text`（UTF-16LE clip.exe 保底）。
 * - 将 KOOK 官方 WebSocket `message_btn_click` 实时事件桥接给 T05B（voting.ts）与 T05C（opening.ts）。
 * - 将国服 LCU 100% 纯只读事件流与 GET 请求桥接给 T02（createReadOnlyCollector）。
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event';
import type { GameflowPhase, LcuReadOnlyClient } from '../../lcu';
import type { ClipboardAdapter, FetchLike, KookButtonClickEvent } from '../../notifier';

export interface TauriTransport {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: string, handler: (event: { payload: T }) => void): Promise<UnlistenFn>;
}

const defaultTransport: TauriTransport = {
  invoke: (cmd, args) => tauriInvoke(cmd, args),
  listen: (event, handler) => tauriListen(event, handler),
};

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ === 'object' &&
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ !== null
  );
}

interface NativeKookHttpResponse {
  ok: boolean;
  status: number;
  retryAfter: string | null;
  rateLimitReset: string | null;
  json: unknown;
}

export interface NativeKookWsStatus {
  connected: boolean;
  reason: string | null;
}

export interface NativeLcuCredentials {
  port: number;
  password: string;
}

export interface NativeLcuDiscovery {
  status: 'ready' | 'not_running' | 'permission_denied';
  credentials: NativeLcuCredentials | null;
  hint: string;
}

export interface NativeLcuStatus {
  connected: boolean;
  port: number | null;
  hint: string;
}

function extractBotToken(headers: Record<string, string>): string {
  const auth = headers.Authorization ?? headers.authorization ?? '';
  return auth.startsWith('Bot ') ? auth.slice(4).trim() : auth.trim();
}

/** 通过 Tauri 原生 Rust HTTP 转发 KOOK POST，绕开 WebView CSP/CORS。 */
export function createTauriKookFetch(
  transport: TauriTransport = defaultTransport,
  timeoutMs = 8_000,
): FetchLike {
  return async (url, init) => {
    const botToken = extractBotToken(init.headers);
    const res = await transport.invoke<NativeKookHttpResponse>('kook_post_json', {
      url,
      botToken,
      body: init.body,
      timeoutMs,
    });
    return {
      ok: res.ok,
      status: res.status,
      headers: {
        get(name: string): string | null {
          const lower = name.toLowerCase();
          if (lower === 'retry-after') return res.retryAfter;
          if (lower === 'x-rate-limit-reset') return res.rateLimitReset;
          return null;
        },
      },
      json: async () => res.json,
    };
  };
}

/** 通过 Tauri 原生剪贴板命令写入纯文本（Windows UTF-16LE clip.exe 保留中文）。 */
export function createTauriClipboard(
  transport: TauriTransport = defaultTransport,
): ClipboardAdapter {
  return {
    available: true,
    async copy(text: string): Promise<boolean> {
      try {
        return await transport.invoke<boolean>('clipboard_write_text', { text });
      } catch {
        return false;
      }
    },
  };
}

/** 通过 Tauri 原生命令向本地国服大厅发起 100% 纯只读 GET 请求。 */
export function createTauriLcuClient(
  credentials: NativeLcuCredentials,
  transport: TauriTransport = defaultTransport,
): LcuReadOnlyClient {
  return {
    getJson<T = unknown>(path: string): Promise<T> {
      return transport.invoke<T>('lcu_get_json', {
        port: credentials.port,
        password: credentials.password,
        path,
      });
    },
  };
}

export async function discoverNativeLcu(
  transport: TauriTransport = defaultTransport,
): Promise<NativeLcuDiscovery> {
  return transport.invoke<NativeLcuDiscovery>('lcu_discover');
}

export interface NativeKookGatewayHandle {
  status: NativeKookWsStatus;
  stop(): Promise<void>;
}

/** 启动 KOOK 官方 WebSocket 网关监听并订阅按钮点击与断线事件。 */
export async function startNativeKookGateway(params: {
  botToken: string;
  onButtonClick: (event: KookButtonClickEvent) => void;
  onStatus?: (status: NativeKookWsStatus) => void;
  transport?: TauriTransport;
}): Promise<NativeKookGatewayHandle> {
  const transport = params.transport ?? defaultTransport;
  const unlistenClick = await transport.listen<KookButtonClickEvent>(
    'kook-button-click',
    (event) => params.onButtonClick(event.payload),
  );
  let unlistenStatus: (() => void) | undefined;
  let status: NativeKookWsStatus;
  try {
    unlistenStatus = await transport.listen<NativeKookWsStatus>('kook-ws-status', (event) => {
      params.onStatus?.(event.payload);
    });
    status = await transport.invoke<NativeKookWsStatus>('kook_ws_start', {
      botToken: params.botToken,
    });
  } catch (error) {
    unlistenClick();
    unlistenStatus?.();
    throw error;
  }
  params.onStatus?.(status);

  return {
    status,
    async stop(): Promise<void> {
      unlistenClick();
      unlistenStatus?.();
      try {
        await transport.invoke('kook_ws_stop');
      } catch {
        // 忽略关闭期间的清理异常
      }
    },
  };
}

export interface NativeLcuWatcherHandle {
  status: NativeLcuStatus;
  credentials: NativeLcuCredentials | null;
  stop(): Promise<void>;
}

/** 启动国服 LCU 纯只读 WebSocket phase 监听（对局进行中零轮询）。 */
export async function startNativeLcuWatcher(params: {
  onCredentials?: (credentials: NativeLcuCredentials) => void;
  onPhase: (phase: GameflowPhase) => void;
  onLobbyChanged?: () => void;
  onStatus?: (status: NativeLcuStatus) => void;
  transport?: TauriTransport;
}): Promise<NativeLcuWatcherHandle> {
  const transport = params.transport ?? defaultTransport;
  const discovery = await discoverNativeLcu(transport);
  if (discovery.status !== 'ready' || !discovery.credentials) {
    const status = { connected: false, port: null, hint: discovery.hint };
    params.onStatus?.(status);
    return { status, credentials: null, async stop() {} };
  }

  params.onCredentials?.(discovery.credentials);
  const unlisten: UnlistenFn[] = [];
  let status: NativeLcuStatus;
  try {
    unlisten.push(await transport.listen<GameflowPhase>('lcu-gameflow-phase', (event) => params.onPhase(event.payload)));
    if (params.onLobbyChanged) {
      unlisten.push(await transport.listen('lcu-lobby-changed', () => params.onLobbyChanged?.()));
    }
    unlisten.push(await transport.listen<NativeLcuStatus>('lcu-status', (event) => params.onStatus?.(event.payload)));
    status = await transport.invoke<NativeLcuStatus>('lcu_watcher_start');
  } catch (error) {
    unlisten.forEach((clear) => clear());
    throw error;
  }

  return {
    status,
    credentials: discovery.credentials,
    async stop(): Promise<void> {
      unlisten.forEach((clear) => clear());
      await transport.invoke('lcu_watcher_stop').catch(() => {});
    },
  };
}

export function saveNativeAnonymizedJson(filename: string, content: string, transport: TauriTransport = defaultTransport): Promise<string> {
  return transport.invoke<string>('save_anonymized_json', { filename, content });
}
