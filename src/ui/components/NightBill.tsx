import { useEffect, useId, useState } from 'react';
import { reconcileReceipts } from '../../billing/ledger';
import type { NightLedger } from '../../shared';

export function parseReceiptDraft(text: string): number | null | undefined {
  if (!/^(?:\d+(?:\.\d{1,2})?)?$/.test(text)) return undefined;
  if (text === '') return null;
  const [yuan, fractional = ''] = text.split('.');
  const fen = Number(yuan) * 100 + Number(fractional.padEnd(2, '0'));
  return Number.isSafeInteger(fen) ? fen : undefined;
}

function yuanText(fen: number) {
  const digits = String(fen).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

function receiptSummary(check: ReturnType<typeof reconcileReceipts>, hasInvalidDraft: boolean) {
  if (hasInvalidDraft || check.invalid) return '请核对到账金额，修正后再分享。';
  const { reported, missing, receivedFen, differenceFen, blocked } = check;
  const difference = differenceFen < 0 ? '超出应发' : '还差';
  const total = '已填 ¥' + yuanText(receivedFen);
  if (blocked) return total + '，' + difference + ' ¥' + yuanText(Math.abs(differenceFen)) + '。请核对后再分享。';
  if (!missing) return total + '，与累计应发一致。';
  const progress = reported ? total + '，还有 ' + missing + ' 人未填' : '到账尚未填写';
  return progress + '，应发与已填相差 ¥' + yuanText(differenceFen) + '。战报会标明到账未填齐。';
}

type ReceiptDrafts = Record<string, { text: string; committed: number | null }>;

export function receiptDraftState(players: NightLedger['players'], drafts: ReceiptDrafts) {
  const rows = players.map((player) => {
    const draft = drafts[player.playerId];
    const text = draft && draft.committed === player.receivedFen ? draft.text :
      player.receivedFen === null ? '' : yuanText(player.receivedFen).replace(/\.?0{1,2}$/, '');
    return { player, text, valid: parseReceiptDraft(text) !== undefined };
  });
  return { rows, hasInvalidDraft: rows.some((row) => !row.valid) };
}

export function NightBill({ ledger, count, connected, locked, reviewing, reportText, onBack, onReceipt, onShare, onReset }: {
  reviewing?: boolean;
  ledger: NightLedger; count: number; connected: boolean; locked: boolean; reportText?: string; onBack: () => void;
  onReceipt: (id: string, fen: number | null) => void; onShare: () => Promise<string>; onReset: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState<{ text: string; report?: string }>();
  const [drafts, setDrafts] = useState<ReceiptDrafts>({});
  const formId = useId();
  useEffect(() => {
    setDrafts((previous) => {
      const valid = ledger.players.flatMap(({ playerId, receivedFen }) => {
        const draft = previous[playerId];
        return draft?.committed === receivedFen ? [[playerId, draft] as const] : [];
      });
      return valid.length === Object.keys(previous).length ? previous : Object.fromEntries(valid);
    });
  }, [ledger.players]);
  const { rows, hasInvalidDraft } = receiptDraftState(ledger.players, drafts);
  const check = reconcileReceipts(ledger);
  const needsReview = check.blocked || hasInvalidDraft;
  const canShare = !locked && !needsReview;
  const winner = reviewing ? '待确认评分' : locked ? '待仲裁结束' : needsReview ? '待核对到账' : !check.complete ? '待全员填到账' :
    ledger.biggestWinners.map((p) => p.displayName).join('、') || '暂无';
  return <div className="page-stack"><h1>今晚账单</h1>
    {locked && <div className="banner amber" role="status">{reviewing ? '复核' : '仲裁'}进行中。请等本局锁定后再分享总账单或新开一晚。</div>}
    {count ? <>
      <section className="card" aria-label="收队总览">
        <div className="ledger-stats">
          <div><small>总局数</small><b>{count}</b></div>
          <div><small>胜 / 负</small><b>{ledger.wins} / {ledger.losses}</b></div>
          <div><small>累计应发</small><b className="money">¥{ledger.totalPaidYuan}</b></div>
        </div>
        <div className="leaders">
          <p>头号慈善家 <strong>{ledger.topPayers.map((p) => p.displayName).join('、') || '暂无'}</strong></p>
          <p>今晚最大赢家 <strong>{winner}</strong></p>
        </div>
      </section>
      <section className="card"><h2>红包流水 <small>到账已填 {check.reported}/{rows.length} 人</small></h2>
        <p className="fine-print">按微信红包记录填每人今晚实收总额。没抢到填 0，未确认留空。填齐且总额一致后，实收最高者获胜。</p>
        <table className="ledger-table"><thead><tr><th scope="col">队友</th><th scope="col">应发</th><th scope="col">实际到账（元）</th></tr></thead>
          <tbody>{rows.map(({ player: p, text, valid }, index) => {
            const errorId = formId + '-receipt-' + index;
            return <tr key={p.playerId}><th scope="row">{p.displayName}</th><td>¥{p.paidYuan}</td>
              <td><input aria-label={p.displayName + '实际到账（元）'} type="text" inputMode="decimal"
                aria-invalid={!valid} aria-describedby={!valid ? errorId : undefined}
                disabled={sharing} placeholder="未上报" value={text} onChange={(event) => {
                  const next = event.currentTarget.value;
                  const fen = parseReceiptDraft(next);
                  setNotice(undefined);
                  // 非法草稿只留在输入框，切换页面后也不会拿上一次金额发战报。
                  setDrafts((previous) => ({
                    ...previous, [p.playerId]: { text: next, committed: fen ?? null },
                  }));
                  onReceipt(p.playerId, fen ?? null);
                }} />
                {!valid && <small className="receipt-error" id={errorId}>请输入非负金额，最多两位小数</small>}
              </td></tr>;
          })}</tbody>
        </table>
        <div className="banner receipt-summary" data-error={needsReview} role="status">
          {receiptSummary(check, hasInvalidDraft)}
        </div>
        <div className="actions"><button className="btn primary" disabled={sharing || !canShare} onClick={async () => {
          if (sharing || !canShare) return;
          setSharing(true);
          setNotice(undefined);
          try { setNotice({ text: await onShare(), report: reportText }); }
          catch { setNotice({ text: '分享未确认，请核对群消息或手动复制。', report: reportText }); }
          finally { setSharing(false); }
        }}>{sharing ? '正在处理…' : connected ? '推送收队总账单到 KOOK' : '复制收队战报发微信'}</button>
          <span role="status" className="fine-print">{canShare && notice?.report === reportText && notice?.text}</span></div>
        {canShare && reportText && <details className="receipt-preview">
          <summary>预览战报 · 手动复制到微信</summary>
          <textarea aria-label="微信收队战报" readOnly rows={7} value={reportText}
            onFocus={(event) => event.currentTarget.select()} />
        </details>}
      </section>
    </> : <section className="card empty"><h2>今晚还没有正式结算</h2>
      <p>五排打完后，已锁定的红包会汇总到这里。</p>
      <button className="btn primary" onClick={onBack}>回到当前对局</button>
    </section>}
    <footer className="reset-section">
      {confirming ? <div className="card confirm" role="group" aria-label="确认新开一晚">
        <p>新开一晚会清空当前正式账单、到账记录和连败计数。</p>
        <div className="actions"><button className="btn secondary" onClick={() => setConfirming(false)}>取消</button>
          <button className="btn danger" disabled={locked || sharing} onClick={() => { setConfirming(false); onReset(); }}>确认新开一晚</button></div>
      </div> : <button className="btn quiet" disabled={locked || sharing} onClick={() => setConfirming(true)}>新开一晚</button>}
    </footer>
  </div>;
}
