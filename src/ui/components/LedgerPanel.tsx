import { useState } from 'react';
import type { AppConfig, MatchPlayerRef, NightLedger } from '../../shared';
import { formatYuan } from '../mock/adapter';
import {
  buildSessionNightLedger,
  nightLedgerToPlainText,
  type LockedRoundRecord,
} from '../runtime/session';

interface Props {
  sessionId: string;
  config: AppConfig;
  players: MatchPlayerRef[];
  rounds: LockedRoundRecord[];
  receipts: Record<string, number | null>;
  onReceipt: (playerId: string, fen: number | null) => void;
  onPushLedger: (ledger: NightLedger) => Promise<string>;
}

const names = (players: { displayName: string }[]): string =>
  players.length > 0 ? players.map((player) => `@${player.displayName}`).join(' / ') : '—';

export function LedgerPanel({
  sessionId,
  config,
  players,
  rounds,
  receipts,
  onReceipt,
  onPushLedger,
}: Props) {
  const [pushNote, setPushNote] = useState('');
  const [pushing, setPushing] = useState(false);

  const ledger = buildSessionNightLedger({
    sessionId,
    players,
    rounds,
    receiptsFenByPlayerId: receipts,
    userIdsByPlayerId: config.kook?.userIdsByPlayerId,
  });
  const reportedFen = ledger.players.reduce((sum, player) => sum + (player.receivedFen ?? 0), 0);
  const plainText = nightLedgerToPlainText(ledger);

  const handlePush = async () => {
    setPushing(true);
    try {
      const resultText = await onPushLedger(ledger);
      setPushNote(resultText);
    } finally {
      setPushing(false);
    }
  };

  return (
    <section className="panel" aria-labelledby="ledger-title">
      <div className="panel__head">
        <div>
          <p className="eyebrow">CLOSING / NIGHT LEDGER</p>
          <h2 id="ledger-title">收队总账单</h2>
        </div>
        <span className="badge badge--purple">
          {config.kook ? 'KOOK 紫色收队卡 · 直推就绪' : '紫色收队卡 · 剪贴板保底'}
        </span>
      </div>

      <div className="ledgercard">
        <div className="ledgercard__head">
          <span>今晚最大赢家 & 头号慈善家</span>
        </div>
        <div className="ledgercard__stats">
          <div>
            <span>总局数</span>
            <strong className="mono">{ledger.wins + ledger.losses}</strong>
            <small className="mono">{ledger.wins}W / {ledger.losses}L</small>
          </div>
          <div>
            <span>全员应发（已锁定卡）</span>
            <strong className="mono">¥ {formatYuan(ledger.totalPaidYuan)}</strong>
            <small>红包指令合计</small>
          </div>
          <div>
            <span>已上报实际收款</span>
            <strong className="mono">¥ {formatYuan(reportedFen / 100)}</strong>
            <small>抢包到账上报合计</small>
          </div>
        </div>
        <div className="ledgercard__awards">
          <div>
            <span>🏆 今晚最大赢家</span>
            <strong>
              {ledger.biggestWinners.length > 0
                ? names(ledger.biggestWinners)
                : '需全员上报实际到账后揭晓'}
            </strong>
          </div>
          <div>
            <span>💝 头号慈善家</span>
            <strong>{ledger.topPayers.length > 0 ? names(ledger.topPayers) : '暂无应发记录'}</strong>
          </div>
        </div>
      </div>

      <div className="callout">
        应发金额来自每局唯一最终卡，支持同一 KOOK 用户的多个大号/小号自动归并。全员录入实际抢包到账后自动揭晓最大赢家。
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
          <h3 id="receipt-title">录入实际到账（可选）</h3>
          <span className="mono">RECEIPTS</span>
        </div>
        <p className="card__hint">勾选队员并填写实际抢包到账金额，总账单实时更新。</p>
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
                  <span>已上报</span>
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
                    onReceipt(
                      player.playerId,
                      Number.isFinite(yuan) && yuan >= 0 ? Math.round(yuan * 100) : 0,
                    );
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

      <section className="card" aria-labelledby="ledger-text-title">
        <div className="card__head">
          <h3 id="ledger-text-title">收队战报纯文本</h3>
          <span className="mono">PLAIN TEXT</span>
        </div>
        <textarea className="copytext mono" readOnly value={plainText} rows={7} aria-label="当晚总账单纯文本" />
      </section>

      <div className="ledger__actions">
        <button
          type="button"
          className="btn btn--gold"
          onClick={handlePush}
          disabled={pushing || rounds.length === 0}
        >
          {pushing
            ? '正在推送总账单…'
            : config.kook
              ? '一键生成并推送当晚总账单到 KOOK'
              : '生成今晚总账单并复制到剪贴板'}
        </button>
        {pushNote && <p className="notice" role="status">{pushNote}</p>}
      </div>
    </section>
  );
}
