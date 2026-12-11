import type { VerdictCard, VerdictKind } from '../../shared';
import { formatYuan, ROLE_LABELS } from '../mock/adapter';
import { scoreBoardLines } from '../../notifier';

const THEME: Record<VerdictKind, { tone: string; label: string }> = {
  peaceful: { tone: 'secondary', label: '太平 · 灰' },
  effort: { tone: 'secondary', label: '尽力 · 灰' },
  fuse: { tone: 'secondary', label: '熔断 · 灰' },
  carry: { tone: 'warning', label: '带飞 · 金橙' },
  offset: { tone: 'info', label: '相抵 · 冷青' },
  atonement: { tone: 'danger', label: '战犯 · 红' },
  manual: { tone: 'secondary', label: '手动 · 灰' },
};

interface Props {
  card: VerdictCard | null;
  deliveryNote?: string;
  previewMode?: 'replay' | 'scenario';
}

/** 设计重点：像比赛记分票的 KOOK 最终卡，付款人 → 金额 → 收款人 是唯一视觉主角。 */
export function TicketCard({ card, deliveryNote, previewMode }: Props) {
  if (!card) {
    return (
      <div className="ticket-empty" role="status">
        <p>等待本局最终判决</p>
      </div>
    );
  }

  const theme = THEME[card.kind];
  const scoreBoard = card.scoreBoard ?? [];
  const roleOf = (playerId: string) => {
    const player = scoreBoard.find((p) => p.playerId === playerId);
    return player && player.roleKnown !== false ? `${ROLE_LABELS[player.role]} · ` : '';
  };

  return (
    <article className={`ticket ticket--${theme.tone}`} aria-label={`最终判决书：${card.title}`}>
      <div className="ticket__strip" aria-hidden="true" />
      <header className="ticket__head">
        <div>
          <span className="ticket__brand">峡谷红包局 · {previewMode === 'scenario' ? '演练预览' : previewMode ? '复盘预览' : '最终判决书'}{card.algorithmVersion && ` · ${card.algorithmVersion.toUpperCase()}`}</span>
          <span className="ticket__theme">色条 {theme.label}</span>
        </div>
      </header>

      <div className="ticket__verdict">
        <h2>{card.title}</h2>
        <span className={`ticket__result ${card.won ? 'is-win' : 'is-loss'}`}>{card.resultKnown === false ? '待核' : card.won ? 'WIN' : 'LOSE'}</span>
      </div>
      <p className="ticket__summary">{card.summary}</p>
      {card.exemptedPlayer && (
        <p className="ticket__exempt">豁免牌已用 · {card.exemptedPlayer.displayName} 移出付款组，奖池直接缩水</p>
      )}

      {card.evidenceNotice && <p className="ticket__summary">{card.evidenceNotice}</p>}
      {scoreBoard.length > 0 && <section className="ticket__evidence">
        <h3>五人评分与依据</h3>
        <ul>{scoreBoardLines(scoreBoard).map((line, index) =>
          <li key={scoreBoard[index]!.playerId}>{line}</li>)}</ul>
      </section>}
      {card.highlights.length > 0 && <section className="ticket__evidence">
        <h3>名场面</h3>
        <ol>
          {card.highlights.map((item) => <li key={`${item.timestampMs}-${item.description}`}>{item.description}</li>)}
        </ol>
      </section>}

      <div className="ticket__perforation" aria-hidden="true" />

      <section className="ticket__payments" aria-label="红包指令">
        <div className="ticket__sectionhead">
          <h3>红包指令</h3>
          <span>付款人 → 金额 → 收款人</span>
        </div>
        {card.payments.length === 0 ? (
          <p className="ticket__nopay">本局 0 元免单 · 无红包指令</p>
        ) : (
          <ul className="paylist">
            {card.payments.map((payment, index) => (
              <li className="payrow" key={`${payment.payer.playerId}-${index}`}>
                <div className="payrow__payer">
                  <span className="payrow__at">@{payment.payer.displayName}</span>
                  <small>{roleOf(payment.payer.playerId)}付款</small>
                </div>
                <span className="payrow__arrow" aria-hidden="true">→</span>
                <div className="payrow__amount">
                  <strong>{formatYuan(payment.amountYuan)}</strong>
                  <small>元 / {payment.packetCount} 包拼手气</small>
                </div>
                <span className="payrow__arrow" aria-hidden="true">→</span>
                <div className="payrow__recipients">
                  {payment.eligibleRecipients.map((recipient) => (
                    <span className="payrow__at" key={recipient.playerId}>@{recipient.displayName}</span>
                  ))}
                  <small>限收款组抢</small>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="ticket__foot">
        <div className="ticket__total">
          <span>奖池合计 / POOL</span>
          <strong>¥ {formatYuan(card.totalPoolYuan)}</strong>
        </div>
        <span className="ticket__seal">{previewMode === 'scenario' ? '仅供演练' : previewMode ? '仅供复盘' : '已锁定'}</span>
      </footer>
      {deliveryNote && <p className="ticket__stub" role="status">{deliveryNote}</p>}
    </article>
  );
}
