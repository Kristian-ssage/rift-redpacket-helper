import { useEffect, useId, useState } from 'react';
import type { NightLedger } from '../../shared';

export function parseReceiptDraft(text: string): number | null | undefined {
  if (!/^(?:\d+(?:\.\d{1,2})?)?$/.test(text)) return undefined;
  if (text === '') return null;
  const [yuan, fractional = ''] = text.split('.');
  const fen = Number(yuan) * 100 + Number(fractional.padEnd(2, '0'));
  return Number.isSafeInteger(fen) ? fen : undefined;
}

type ReceiptDrafts = Record<string, { text: string; committed: number | null }>;

export function receiptDraftState(players: NightLedger['players'], drafts: ReceiptDrafts) {
  const rows = players.map((player) => {
    const draft = drafts[player.playerId];
    const text = draft && draft.committed === player.receivedFen ? draft.text :
      player.receivedFen === null ? '' : String(player.receivedFen / 100);
    return { player, text, valid: parseReceiptDraft(text) !== undefined };
  });
  return { rows, hasInvalidDraft: rows.some((row) => !row.valid) };
}

export function NightBill({ ledger, count, connected, locked, onBack, onReceipt, onShare, onReset }: {
  ledger: NightLedger; count: number; connected: boolean; locked: boolean; onBack: () => void;
  onReceipt: (id: string, fen: number | null) => void; onShare: () => Promise<string>; onReset: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState('');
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
  return <div className="page-stack"><h1>今晚账单</h1>
    {count ? <>
      <section className="card" aria-label="收队总览">
        <div className="ledger-stats">
          <div><small>总局数</small><b>{count}</b></div>
          <div><small>胜 / 负</small><b>{ledger.wins} / {ledger.losses}</b></div>
          <div><small>累计应发</small><b className="money">¥{ledger.totalPaidYuan}</b></div>
        </div>
        <div className="leaders">
          <p>头号慈善家 <strong>{ledger.topPayers.map((p) => p.displayName).join('、') || '暂无'}</strong></p>
          <p>今晚最大赢家 <strong>{ledger.biggestWinners.map((p) => p.displayName).join('、') ||
            (ledger.players.some((p) => p.receivedFen === null) ? '待全员填到账' : '暂无')}</strong></p>
        </div>
      </section>
      <section className="card"><h2>红包流水</h2>
        <table className="ledger-table"><thead><tr><th scope="col">队友</th><th scope="col">应发</th><th scope="col">实际到账（元）</th></tr></thead>
          <tbody>{rows.map(({ player: p, text, valid }, index) => {
            const errorId = formId + '-receipt-' + index;
            return <tr key={p.playerId}><th scope="row">{p.displayName}</th><td>¥{p.paidYuan}</td>
              <td><input aria-label={p.displayName + '实际到账（元）'} type="text" inputMode="decimal"
                aria-invalid={!valid} aria-describedby={!valid ? errorId : undefined}
                placeholder="未上报" value={text} onChange={(event) => {
                  const next = event.currentTarget.value;
                  const fen = parseReceiptDraft(next);
                  setDrafts((previous) => ({
                    ...previous, [p.playerId]: { text: next, committed: fen === undefined ? p.receivedFen : fen },
                  }));
                  if (fen !== undefined) onReceipt(p.playerId, fen);
                }} />
                {!valid && <small className="receipt-error" id={errorId}>请输入非负金额，最多两位小数</small>}
              </td></tr>;
          })}</tbody>
        </table>
        <div className="actions"><button className="btn primary" disabled={sharing || hasInvalidDraft} onClick={async () => {
          if (sharing || hasInvalidDraft) return;
          setSharing(true);
          try { setNotice(await onShare()); } catch { setNotice('收队账单发送失败，请重试。'); }
          finally { setSharing(false); }
        }}>{sharing ? '正在处理…' : connected ? '推送收队总账单到 KOOK' : '复制收队总账单发群'}</button>
          <span role="status" className="fine-print">{notice}</span></div>
      </section>
    </> : <section className="card empty"><h2>今晚还没有正式结算</h2>
      <p>五排打完后，已锁定的红包会汇总到这里。</p>
      <button className="btn primary" onClick={onBack}>回到当前对局</button>
    </section>}
    <footer className="reset-section">
      {confirming ? <div className="card confirm" role="group" aria-label="确认新开一晚">
        <p>新开一晚会清空当前正式账单、到账记录和连败计数。</p>
        <div className="actions"><button className="btn secondary" onClick={() => setConfirming(false)}>取消</button>
          <button className="btn danger" disabled={locked} onClick={() => { setConfirming(false); onReset(); }}>确认新开一晚</button></div>
      </div> : <button className="btn quiet" disabled={locked} onClick={() => setConfirming(true)}>新开一晚</button>}
    </footer>
  </div>;
}
