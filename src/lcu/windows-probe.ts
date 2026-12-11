import { anonymizeMatchSnapshot } from './anonymize';

/**
 * T02 · Windows 国服 LCU 纯只读探针（仅 Node / 桌面脚本环境使用，不被浏览器打包）。
 *
 * ACE 红线声明：
 * - 仅读取大厅进程 LeagueClientUx.exe 的启动参数（WMI/CIM）或 lockfile，
 *   绝不打开任何游戏进程句柄、绝不触碰对局主进程、绝不发送非 GET 请求。
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MatchSnapshot } from '../shared';
import { assertReadOnlyLcuPath, type LcuReadOnlyClient } from './collector';

const execFileAsync = promisify(execFile);

export interface LcuCredentials {
  port: number;
  password: string;
  protocol: 'https';
}

export type ProbeDiscoveryResult =
  | { status: 'ready'; credentials: LcuCredentials }
  | { status: 'not_running'; hint: string }
  | { status: 'permission_denied'; hint: string };

/** 从 LeagueClientUx.exe 命令行参数提取 --app-port 与 --remoting-auth-token。 */
export function parseLcuCommandLine(commandLine: string): LcuCredentials | null {
  const portMatch = commandLine.match(/--app-port=(\d+)/);
  const tokenMatch = commandLine.match(/--remoting-auth-token=([\w-]+)/);
  if (!portMatch || !tokenMatch) return null;
  const port = Number(portMatch[1]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    port,
    password: tokenMatch[1]!,
    protocol: 'https',
  };
}

/** 从 LCU lockfile 内容（name:pid:port:password:protocol）提取只读连接凭据。 */
export function parseLcuLockfile(content: string): LcuCredentials | null {
  const parts = content.trim().split(':');
  if (parts.length < 5) return null;
  const port = Number(parts[2]);
  const password = parts[3];
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !password) return null;
  return { port, password, protocol: 'https' };
}

/**
 * 探测本地国服大厅进程 LeagueClientUx.exe（仅只读命令行查询，不触碰游戏对局进程）。
 * 若检测到进程存在但 CommandLine 为空，说明受 WeGame/UAC 权限拦截，提示管理员运行。
 */
export async function discoverWindowsLcu(lockfilePath?: string): Promise<ProbeDiscoveryResult> {
  if (lockfilePath) {
    try {
      const text = await readFile(lockfilePath, 'utf8');
      const parsed = parseLcuLockfile(text);
      if (parsed) return { status: 'ready', credentials: parsed };
    } catch {
      // lockfile 不存在时退回 CIM 只读进程列表查询
    }
  }

  try {
    const script =
      "Get-CimInstance Win32_Process -Filter \"Name='LeagueClientUx.exe'\" | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', script], {
      timeout: 5_000,
    });
    const trimmed = stdout.trim();
    if (!trimmed) {
      return {
        status: 'not_running',
        hint: '未检测到国服英雄联盟大厅进程 LeagueClientUx.exe，请先启动客户端。',
      };
    }
    const parsed = JSON.parse(trimmed) as
      | { ProcessId?: number; CommandLine?: string | null }
      | { ProcessId?: number; CommandLine?: string | null }[];
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    for (const row of rows) {
      if (typeof row.CommandLine === 'string' && row.CommandLine.length > 0) {
        const creds = parseLcuCommandLine(row.CommandLine);
        if (creds) return { status: 'ready', credentials: creds };
      }
    }
    return {
      status: 'permission_denied',
      hint: '检测到 LeagueClientUx.exe 但无法读取命令行（WeGame 权限拦截），请以管理员身份运行本工具。',
    };
  } catch {
    return {
      status: 'not_running',
      hint: '无法查询本地大厅进程，请确认在 Windows 下运行且英雄联盟大厅已启动。',
    };
  }
}

/** 创建 100% 纯只读（硬编码 GET）的本地 LCU HTTPS 客户端。 */
export function createLocalLcuClient(
  credentials: LcuCredentials,
  timeoutMs = 5_000,
): LcuReadOnlyClient {
  const auth = Buffer.from(`riot:${credentials.password}`).toString('base64');
  return {
    async getJson<T = unknown>(lcuPath: string): Promise<T> {
      assertReadOnlyLcuPath(lcuPath);
      return new Promise<T>((resolve, reject) => {
        const req = https.request(
          {
            hostname: '127.0.0.1',
            port: credentials.port,
            path: lcuPath,
            method: 'GET',
            rejectUnauthorized: false, // 仅限本地 127.0.0.1 LCU 自签名证书
            headers: {
              Authorization: `Basic ${auth}`,
              Accept: 'application/json',
            },
            timeout: timeoutMs,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
                reject(new Error(`LCU GET ${lcuPath} failed with HTTP ${res.statusCode ?? 0}`));
                return;
              }
              try {
                resolve(JSON.parse(body) as T);
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        req.on('timeout', () => {
          req.destroy(new Error(`LCU GET ${lcuPath} timed out`));
        });
        req.on('error', reject);
        req.end();
      });
    },
  };
}

/** 将采集到的 MatchSnapshot 脱敏落盘到本地（默认写入 .gitignore 忽略的 fixtures/private/）。 */
export async function saveAnonymizedSnapshot(
  snapshot: MatchSnapshot,
  outputDir = path.resolve(process.cwd(), 'fixtures', 'private'),
): Promise<string> {
  await mkdir(outputDir, { recursive: true });
  const safeId = snapshot.matchId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filePath = path.join(outputDir, `${safeId}.json`);
  await writeFile(filePath, `${JSON.stringify(anonymizeMatchSnapshot(snapshot), null, 2)}\n`, 'utf8');
  return filePath;
}
