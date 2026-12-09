import { useState } from 'react';
import {
  buildNightLedger,
  formatYuan,
  type LockedRound,
} from '../mock/adapter';

interface Props {
  rounds: LockedRound[];
  receipts: Record<string, number | null>;
  onReceipt: (playerId: string, fen: number | null) => void;
}

const names = (players: { displayName: string }[]): string =>
  players.length > 0 ? players.map((player) => `@${player.displayName}`).join(' / ') : '—';

export function LedgerPanel({ rounds, receipts, onReceipt }: Props) {
  const [pushNote, setPushNote] = useState('');
  const ledger = buildNightLedger(rounds, receipts);
  const reportedFen = ledger.players.reduce((sum, player) => sum + (player.receivedFen ?? 0), 0);

  return (
    <section className="panel" aria-labelledby="ledger-title">
      <div className="panel__head">
        <div>
          <p className="eyebrow">CLOSING / NIGHT LEDGER</p>
          <h2 id="ledger-title">收队总账单</h2>
        </div>
        <span className="badge badge--purple">KOOK 紫色主题卡 · 仅模拟</span>
      </div>

      <div className="ledgercard">
        <div className="ledgercard__head">
          <span>今晚最大赢家 & 头号慈善家</span>
        </div>
        <div className="ledgercard__stats">
          <div><span>总局数</span><strong className="mono">{ledger.wins + ledger.losses}</strong><small className="mono">{ledger.wins}W / {ledger.losses}L</small></div>
          <div><span>全员应发（已锁定卡）</span><strong className="mono">¥ {formatYuan(ledger.totalPaidYuan)}</strong><small>红包指令合计</small></div>
          <div><span>已上报实际收款</span><strong className="mono">¥ {formatYuan(reportedFen / 100)}</strong><small>抢包到账上报合计</small></div>
        </div>
        <div className="ledgercard__awards">
          <div><span>🏆 今晚最大赢家</span><strong>{ledger.biggestWinners.length > 0 ? names(ledger.biggestWinners) : '暂无实际到账，无法判定'}</strong></div>
          <div><span>💝 头号慈善家</span><strong>{ledger.topPayers.length > 0 ? names(ledger.topPayers) : '暂无应发记录'}</strong></div>
        </div>
      </div>

      <div className="callout">
        应发金额来自每局最终卡。实际收款按照下方上报的金额展示，有到账记录后可查看赢家。
      </div>

      <section className="card" aria-labelledby="due-title">
        <div className="card__head">
          <h3 id="due-title">五人流水对照</h3>
          <span className="mono">DUE / CLAIMED</span>
        </div>
        <table className="ledgertable">
          <thead>
            <tr>
              <th scope="col">选手</th>
              <th scope="col">累计应发</th>
              <th scope="col">实际收款（上报）</th>
            </tr>
          </thead>
          <tbody>
            {ledger.players.map((player) => {
              const claimed = player.receivedFen === null ? null : player.receivedFen / 100;
              return (
                <tr key={player.playerId}>
                  <td>@{player.displayName}</td>
                  <td className="mono">{formatYuan(player.paidYuan)}</td>
                  <td className="mono">{claimed === null ? '未上报' : formatYuan(claimed)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="card" aria-labelledby="receipt-title">
        <div className="card__head">
          <h3 id="receipt-title">模拟上报实际到账</h3>
          <span className="mono">DEMO ONLY</span>
        </div>
        <p className="card__hint">勾选队员并填写模拟到账金额，总账单会随填写更新。</p>
        <div className="receipts">
          {ledger.players.map((player) => {
            const reported = player.receivedFen !== null;
            return (
              <div className="receiptrow" key={player.playerId}>
                <span className="receiptrow__name">@{player.displayName}</span>
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={reported}
                    onChange={(event) => onReceipt(player.playerId, event.target.checked ? 0 : null)}
                  />
                  <span>上报到账</span>
                </label>
                <input
                  className="mono"
                  type="number"
                  min={0}
                  step={0.01}
                  inputMode="decimal"
                  disabled={!reported}
                  value={reported ? String((player.receivedFen ?? 0) / 100) : ''}
                  onChange={(event) => {
                    const yuan = Number(event.target.value);
                    onReceipt(player.playerId, Number.isFinite(yuan) && yuan >= 0 ? Math.round(yuan * 100) : 0);
                  }}
                  aria-label={`${player.displayName} 实际到账金额（元）`}
                  placeholder="0.00"
                />
                <span>元</span>
              </div>
            );
          })}
        </div>
      </section>

      <div className="ledger__actions">
        <button type="button" className="btn btn--ghost" onClick={() => setPushNote('已模拟生成紫色收队战报卡；未调用 KOOK API，未发送任何请求。')}>
          生成今晚总账单（模拟）
        </button>
        {pushNote && <p className="notice" role="status">{pushNote}</p>}
      </div>
    </section>
  );
}
