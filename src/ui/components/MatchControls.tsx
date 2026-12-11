import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { MatchSnapshot } from '../../shared';
import { createMatchExport, saveMatchExport } from '../runtime/match-files';
import { createRuntimeClipboard } from '../runtime/session';

export function DropArea({ className, onFiles, children }: {
  className?: string; onFiles: (files: File[]) => void; children: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  function files(event: DragEvent) { return event.dataTransfer.types.includes('Files'); }
  return <div className={[className, dragging ? 'is-dragging' : ''].filter(Boolean).join(' ')}
    onDragEnter={(event) => {
      if (!files(event)) return;
      event.preventDefault();
      depth.current++;
      setDragging(true);
    }} onDragLeave={(event) => {
      if (!files(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    }} onDragOver={(event) => {
      if (!files(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }} onDrop={(event) => {
      if (!files(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth.current = 0;
      setDragging(false);
      onFiles(Array.from(event.dataTransfer.files));
    }}>{children}</div>;
}

export function MatchDrawer({ open, onClose, children }: {
  open: boolean; onClose: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current?.close();
  }, [open]);

  return <dialog ref={dialog} className="drawer" aria-labelledby="drawer-heading"
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="drawer-inner">
      <header className="spread"><h2 id="drawer-heading">往局与历史战绩</h2>
        <button className="btn icon quiet" aria-label="关闭往局" onClick={onClose}>×</button>
      </header>
      {children}
    </div>
  </dialog>;
}

export function RoundActions({ text, snapshot, desktop }: { text: string; snapshot?: MatchSnapshot; desktop: boolean }) {
  const [showText, setShowText] = useState(false);
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'download' | 'failed'>('idle');
  const [toast, setToast] = useState<{ message: string; path?: string; content?: string } | null>(null);
  const [manualCopy, setManualCopy] = useState('');
  const [toastCopy, setToastCopy] = useState('');
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (hold.current) clearTimeout(hold.current); }, []);
  async function copyReport() {
    if (await createRuntimeClipboard()?.copy(text)) {
      setCopied(true);
      if (hold.current) clearTimeout(hold.current);
      hold.current = setTimeout(() => setCopied(false), 1800);
    } else {
      setShowText(true);
      setToast({ message: '剪贴板暂不可用，可手动复制已展开的战报。' });
    }
  }
  async function save() {
    if (!snapshot || status === 'saving') return;
    const data = createMatchExport(snapshot);
    setToast(null);
    setManualCopy('');
    setToastCopy('');
    setStatus('saving');
    try {
      const { path } = await saveMatchExport(data, desktop);
      setStatus(path ? 'saved' : 'download');
      setToast(path ? { message: '已保存到 ' + path, path } :
        { message: '已请求浏览器下载，可在下载列表查看。', content: data.content });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setStatus('failed');
      setToast({ message: '保存失败 · ' + reason, content: data.content });
    }
  }

  return <section className="round-actions" aria-label="战报操作">
    <div className="actions">
      <button className="btn primary" onClick={() => void copyReport()}>{copied ? '✓ 已复制' : '复制战报发群'}</button>
      {snapshot && <button className="btn secondary" onClick={() => void save()} disabled={status === 'saving'}>
        {status === 'saving' ? '保存中…' : status === 'saved' ? '✓ 已保存' : status === 'download' ? '✓ 已请求下载' : status === 'failed' ? '重试导出脱敏战绩' : '导出脱敏战绩'}
      </button>}
      <button className="btn quiet" aria-expanded={showText} onClick={() => setShowText(!showText)}>纯文本</button>
    </div>
    {showText && <textarea readOnly aria-label="战报纯文本" rows={8} value={text} onFocus={(event) => event.currentTarget.select()} />}
    {toast && <aside className="toast" aria-label="战绩导出状态">
      <div className="spread"><p role="status">{toast.message}</p>
        <button className="btn quiet icon" aria-label="关闭提示" onClick={() => setToast(null)}>×</button></div>
      {(toast.path || toast.content) && <button className="btn secondary small" onClick={async () => {
        const value = toast.path ?? toast.content!;
        if (await createRuntimeClipboard()?.copy(value)) setToastCopy('✓ 已复制');
        else { setManualCopy(value); setToastCopy('请手动复制'); }
      }}>{toastCopy || (toast.path ? '复制路径' : '复制脱敏 JSON')}</button>}
      {manualCopy && <textarea aria-label="手动复制内容" rows={4} readOnly value={manualCopy}
        onFocus={(event) => event.currentTarget.select()} />}
    </aside>}
  </section>;
}
