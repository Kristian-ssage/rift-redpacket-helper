import { useEffect, useRef, useState } from 'react';
import { createRuntimeClipboard } from '../runtime/session';

/** A receipt can change while the clipboard permission prompt is visible. */
export function CopyText({ text, label, deadlineMs, className = 'btn secondary small' }: {
  text: string; label: string; deadlineMs?: number; className?: string;
}) {
  const [result, setResult] = useState<{ text: string; ok: boolean }>();
  const seq = useRef(0);
  useEffect(() => {
    setResult(undefined);
    return () => { seq.current++; };
  }, [text]);
  useEffect(() => {
    if (!result?.ok) return;
    const timer = window.setTimeout(() => setResult(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [result]);

  const status = result?.text === text ? result : undefined;
  return <>
    <button type="button" className={className} onClick={async () => {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return;
      const id = ++seq.current;
      let ok = false;
      try { ok = Boolean(await createRuntimeClipboard()?.copy(text)); } catch { /* manual fallback below */ }
      if (id === seq.current) setResult({ text, ok });
    }}><span aria-live="polite">{status?.ok ? '✓ 已复制' : label}</span></button>
    {status && !status.ok && <div className="copy-fallback">
      <p className="fine-print" role="status">无法写入剪贴板，点下方文字全选后手动复制。</p>
      <textarea readOnly rows={6} aria-label={label + ' · 手动复制'} value={text}
        onFocus={event => event.currentTarget.select()} />
    </div>}
  </>;
}
