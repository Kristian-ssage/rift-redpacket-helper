/**
 * npm run kook:preview
 * 默认离线：只输出模拟卡 payload / 纯文本，不读真实配置、不发请求。
 * --send --input <locked.json> 才从 gitignore 的 config.local.json 读 token 实际联调。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AppConfigSchema, type NightLedger, type VerdictCard } from '../shared';
import {
  buildNightLedgerCardMessage,
  buildVerdictCardMessage,
  createNotifier,
  KOOK_CARD_MESSAGE_TYPE,
  KOOK_MESSAGE_CREATE_URL,
  nightLedgerToPlainText,
  verdictToPlainText,
  type NotifierConfig,
} from './index';
import createSystemClipboard from './clipboard';
import { kindOfLockedInput, mockVerdictCard, type LockedInput } from './preview';

const USAGE = `用法：npm run kook:preview -- [选项]
  （默认）离线输出模拟最终卡的 payload 与纯文本，不发请求、不读真实配置
  --input <path>     显式给出已锁定的 VerdictCard / NightLedger JSON 文件
  --send             实际联调：须同时给 --input；从 config.local.json 读 Bot Token
  --config <path>    联调配置路径（默认 config.local.json，已被 .gitignore 忽略）
  --copy             离线模式下显式写系统剪贴板（默认不写，仅输出）
  --no-copy          保留兼容：明确不写系统剪贴板
  --help             显示本说明
安全：演示账单永不自动发群；Token 与请求/响应原文不会打印。`;

interface Args {
  input?: string;
  send: boolean;
  config: string;
  copy: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { send: false, config: 'config.local.json', copy: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--input' || flag === '--config') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少参数`);
      if (flag === '--input') args.input = value;
      else args.config = value;
      i += 1;
    } else if (flag === '--send') args.send = true;
    else if (flag === '--copy') args.copy = true;
    else if (flag === '--no-copy') args.copy = false;
    else if (flag === '--help' || flag === '-h') args.help = true;
    else throw new Error(`未知参数 ${flag}`);
  }
  return args;
}

function asLockedInput(raw: unknown): LockedInput {
  if (!raw || typeof raw !== 'object') throw new Error('锁定 JSON 必须是对象');
  const value = raw as Record<string, unknown>;
  if (typeof value.matchId === 'string' && Array.isArray(value.payments)) return raw as VerdictCard;
  if (typeof value.sessionId === 'string' && Array.isArray(value.players)) return raw as NightLedger;
  throw new Error('锁定 JSON 既不是 VerdictCard 也不是 NightLedger');
}

function previewOf(input: LockedInput) {
  if (kindOfLockedInput(input) === 'verdict') {
    const card = input as VerdictCard;
    return { kind: 'verdict' as const, cards: buildVerdictCardMessage(card), text: verdictToPlainText(card) };
  }
  const ledger = input as NightLedger;
  return { kind: 'night-ledger' as const, cards: buildNightLedgerCardMessage(ledger), text: nightLedgerToPlainText(ledger) };
}

async function loadLocalConfig(path: string): Promise<NotifierConfig> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(resolve(path), 'utf8'));
  } catch {
    throw new Error(`无法读取联调配置 ${path}（须为 gitignore 的本地文件）`);
  }
  // 与 T06 / 设置页共用同一份 AppConfigSchema，避免重复维护 KOOK 配置契约。
  const parsed = AppConfigSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.kook) {
    throw new Error('联调配置缺少有效的 kook.botToken / kook.channelId');
  }
  const { kook, copyToClipboard } = parsed.data;
  return { kook, copyToClipboard };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.send && !args.input) throw new Error('--send 必须显式给定 --input 锁定 JSON，禁止默认发送演示账单');

  const input: LockedInput = args.input
    ? asLockedInput(JSON.parse(await readFile(resolve(args.input), 'utf8')))
    : mockVerdictCard();

  if (!args.send) {
    const { kind, cards, text } = previewOf(input);
    const content = JSON.stringify(cards);
    let clipboardStatus = 'skipped';
    if (args.copy) {
      const clipboard = createSystemClipboard();
      try {
        clipboardStatus = (clipboard.available && await clipboard.copy(text)) ? 'copied' : clipboard.available ? 'failed' : 'unavailable';
      } catch {
        clipboardStatus = 'failed';
      }
    }
    console.log(JSON.stringify({
      mode: 'offline',
      kind,
      url: KOOK_MESSAGE_CREATE_URL,
      payload: { type: KOOK_CARD_MESSAGE_TYPE, target_id: null, content },
      cards,
      clipboardStatus,
      ...(clipboardStatus === 'unavailable' || clipboardStatus === 'failed'
        ? { note: '无可用剪贴板或复制失败，请手动复制 manualCopyText' } : {}),
      manualCopyText: text,
    }, null, 2));
    return;
  }

  const config = await loadLocalConfig(args.config);
  const notifier = createNotifier(config, { clipboard: createSystemClipboard() });
  const result = kindOfLockedInput(input) === 'verdict'
    ? await notifier.notifyVerdict(input as VerdictCard)
    : await notifier.notifyNightLedger(input as NightLedger);
  console.log(JSON.stringify({
    mode: 'send',
    key: result.key,
    kind: result.kind,
    send: result.send,
    clipboard: { status: result.clipboard.status },
    ...(result.clipboard.status === 'unavailable' || result.clipboard.status === 'failed'
      ? { note: '请手动复制 manualCopyText' } : {}),
    manualCopyText: result.manualCopyText,
  }, null, 2));
  if (result.send.status !== 'delivered' && result.send.status !== 'already-delivered') process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`[kook:preview] ${error instanceof Error ? error.message : '未知错误'}`);
  console.error(USAGE);
  process.exitCode = 1;
});
