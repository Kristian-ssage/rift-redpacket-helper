/** 系统剪贴板适配（零额外依赖）；无适配时 available=false，由通知器返回可手动复制文本。 */
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export interface ClipboardAdapter {
  readonly available: boolean;
  copy(text: string): Promise<boolean>;
}

function onPath(command: string): boolean {
  const names = process.platform === 'win32' ? [command, `${command}.exe`] : [command];
  return (process.env.PATH ?? '').split(delimiter).some((dir) =>
    names.some((name) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }),
  );
}

const CANDIDATES: Array<{ command: string; args: string[] }> =
  process.platform === 'darwin'
    ? [{ command: 'pbcopy', args: [] }]
    : process.platform === 'win32'
      ? [{ command: 'clip', args: [] }]
      : [
          { command: 'wl-copy', args: [] },
          { command: 'xclip', args: ['-selection', 'clipboard'] },
          { command: 'xsel', args: ['--clipboard', '--input'] },
        ];

export function createSystemClipboard(): ClipboardAdapter {
  const adapter = CANDIDATES.find(({ command }) => onPath(command));
  if (!adapter) return { available: false, copy: async () => false };
  return {
    available: true,
    copy: (text) =>
      new Promise<boolean>((resolve) => {
        const child = spawn(adapter.command, adapter.args, { stdio: ['pipe', 'ignore', 'ignore'] });
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          resolve(ok);
        };
        child.once('error', () => finish(false));
        child.once('close', (code) => finish(code === 0));
        child.stdin?.once('error', () => finish(false));
        // Windows clip.exe 按 UTF-16LE + BOM 读 stdin 才能保留中文；其余平台用 UTF-8。
        child.stdin?.end(
          process.platform === 'win32'
            ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
            : text,
        );
      }),
  };
}

export default createSystemClipboard;
