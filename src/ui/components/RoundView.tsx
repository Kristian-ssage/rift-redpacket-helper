import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { resolveTeamRoles } from '../../scoring/roles';
import { championName } from '../../scoring/archetypes';
import { championLabel, ROLES, type ArbitrationDecision, type MatchSnapshot, type PlayerScore, type Role, type ScoreDimension, type ScoredMatch, type VerdictCard } from '../../shared';
import type { BillingDraft } from '../../billing';
import type { VotingState } from '../../notifier';
import { scoreBand } from '../mock/adapter';
import type { ActiveRound } from '../runtime/session';

export const SHORT_ROLE: Record<Role, string> = { TOP: '上', JUNGLE: '野', MIDDLE: '中', BOTTOM: '下', UTILITY: '辅' };

const titles = {
  peaceful: '太平局', carry: '带飞局', atonement: '战犯赎罪局', offset: '功过相抵局',
  effort: '尽力局', fuse: '连跪熔断', manual: '待确认',
} satisfies Record<VerdictCard['kind'], string>;

export function verdictHeading(card: VerdictCard, preview: boolean) {
  if (card.evidenceNotice) return card.evidenceNotice.includes('分路待确认') ? '分路待确认' : '证据不足 · 0 元免单';
  const pool = card.totalPoolYuan;
  return titles[card.kind] + ' · ' + (pool ? (preview ? '参考奖池 ¥' : '奖池 ¥') + pool : '0 元免单');
}

export function VerdictSummary({ card, preview, children }: { card: VerdictCard; preview: boolean; children?: ReactNode }) {
  return <section className={'card verdict tone-' + card.kind} aria-label="裁决与红包">
    <div className="spread">
      <h1 tabIndex={-1}>{verdictHeading(card, preview)}</h1>
      <span className={'pill ' + (card.resultKnown === false ? '' : card.won ? 'win' : 'loss')}>
        {card.resultKnown === false ? '胜负待核' : card.won ? '胜' : '负'}
      </span>
    </div>
    <p>{card.evidenceNotice?.includes('分路待确认') ? '确认双方分路后可重新试算。本局暂不发起公审或计算红包。' : card.summary}</p>
    {card.evidenceNotice && !card.evidenceNotice.includes('分路待确认') && <p className="muted">{card.evidenceNotice}</p>}
    {card.payments.length > 0 && <ul className="payment-list">
      {card.payments.map((pay) => <li key={pay.payer.playerId}>
        <strong>{pay.payer.displayName} 发</strong><b>¥{pay.amountYuan} · {pay.packetCount} 包</b>
        <span>限 {pay.eligibleRecipients.map((p) => p.displayName).join('、')} 抢</span>
      </li>)}
    </ul>}
    {children}
    {card.panelNote && <p className="fine-print">{card.panelNote}</p>}
    {card.highlights.length > 0 && <details className="highlights"><summary>本局名场面</summary>
      <ul>{card.highlights.map((h, i) => <li key={i}>{h.description}</li>)}</ul>
    </details>}
  </section>;
}

export function SimulationControls({ draft, decision, onChange }: {
  draft: BillingDraft; decision: ArbitrationDecision; onChange: (decision: ArbitrationDecision) => void;
}) {
  const request = draft.request;
  if (!request) return null;
  if (request.kind === 'exemption') return <label className="simulation">
    <span>模拟 MVP 豁免 1 人</span>
    <select value={decision.kind === 'exemptPlayer' ? decision.playerId : ''}
      onChange={(event) => onChange(event.target.value ? { kind: 'exemptPlayer', playerId: event.target.value } : { kind: 'useDefault' })}>
      <option value="">暂不豁免</option>
      {request.candidates.map((p) => <option value={p.playerId} key={p.playerId}>{p.displayName}</option>)}
    </select>
  </label>;
  return <label className="simulation"><input type="checkbox" checked={decision.kind === 'unanimousApproval'}
    onChange={(event) => onChange(event.target.checked ? { kind: 'unanimousApproval' } : { kind: 'useDefault' })} />模拟全票通过</label>;
}

export function formatArbitrationClock(seconds: number): string {
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

export function ArbitrationCard({ round, allowHost, vote, onDecide }: {
  round: ActiveRound; allowHost: boolean; vote: VotingState | null; onDecide: (decision: ArbitrationDecision) => void;
}) {
  const request = round.draft.request;
  const [candidate, setCandidate] = useState('');
  if (!request) return null;
  const isExemption = request.kind === 'exemption';
  const time = formatArbitrationClock(round.secondsLeft);
  return <section className="card arbitration" aria-label={'第 ' + round.index + ' 局仲裁'}>
    <div className="spread">
      <span className="pill amber">第 {round.index} 局仲裁中</span><b className="clock">{time}</b>
    </div>
    <div className="count-track" aria-hidden="true"><div style={{ transform: 'scaleX(' + round.secondsLeft / 300 + ')' }} /></div>
    <h1 tabIndex={-1}>{isExemption ? request.mvp.displayName + ' 要免谁的红包？' :
      request.subject.displayName + (request.verdict === 'atonement' ? ' 需要发赎罪包吗？' : ' 可以收安慰包吗？')}</h1>
    <p role="status">{vote?.phase === 'channel'
      ? '群里正在投票 · 已投 ' + vote.votes.length + '/' + (isExemption ? 1 : 4)
      : allowHost ? '请根据队友意见代点。' : '正在连接群投票…'}</p>
    {isExemption && <label className="simulation"><span>选择豁免的队友</span>
      <select disabled={!allowHost} value={candidate} onChange={(event) => setCandidate(event.target.value)}>
        <option value="">请选择</option>{request.candidates.map((p) => <option key={p.playerId} value={p.playerId}>{p.displayName}</option>)}
      </select>
    </label>}
    <div className="actions">
      <button className="btn primary" disabled={!allowHost || (isExemption && !candidate)}
        onClick={() => onDecide(isExemption ? { kind: 'exemptPlayer', playerId: candidate } : { kind: 'unanimousApproval' })}>
        {isExemption ? '确认豁免' : '4 人全票通过'}</button>
      <button className="btn secondary" disabled={!allowHost} onClick={() => onDecide({ kind: 'useDefault' })}>
        {isExemption ? '维持原奖池' : '本局免单'}</button>
    </div>
  </section>;
}

const evidenceLabels: Record<ScoreDimension['evidence'], string> = {
  paired: '双方结算数据', absolute: '个人结算数据', missing: '己方缺项',
  opponentMissing: '对位缺项', differentBasis: '个人数据 · 对位口径不同', structural: '本场数据源未提供',
};
function metricValue(value: number | null, lowerBound?: boolean) {
  return value === null ? '未提供' : (lowerBound ? '至少 ' : '') + Number(value.toFixed(1));
}

export function ScoreBoard({ scored, snapshot, overrides, onOverride, previousScores }: {
  scored: ScoredMatch; snapshot?: MatchSnapshot; overrides?: Partial<Record<string, Role>>;
  onOverride?: (value: Partial<Record<string, Role>>) => void;
  previousScores?: PlayerScore[];
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const labelId = useId();
  const canEdit = Boolean(snapshot && onOverride);
  const scores = [...scored.scores].sort((a, b) => position(a) - position(b));
  function position(score: PlayerScore) { return score.roleKnown === false ? ROLES.length : ROLES.indexOf(score.role); }

  return <section className="card scores" aria-label="五人公平评分">
    <div className="spread">
      <h2>五人公平评分</h2>
      {canEdit && <button className="btn small secondary" aria-controls={labelId} aria-expanded={editing}
        onClick={() => setEditing(!editing)}>{editing ? '收起分路校正' : '校正分路试算'}</button>}
    </div>
    {scored.billingEligibility?.roleConflict && <p className="banner amber role-warning" role="status">分路待确认 · 可核对两队位置后重算红包</p>}
    {editing && snapshot && onOverride && <div className="role-editor" id={labelId}>
      {[snapshot.ourTeamId, 300 - snapshot.ourTeamId].map((team) => {
        const players = snapshot.players.filter((p) => p.teamId === team);
        const resolved = resolveTeamRoles(players);
        return <fieldset key={team}><legend>{team === snapshot.ourTeamId ? '我方分路' : '对方分路'}</legend>
          {players.map((p) => <label key={p.playerId}>
            <span>{p.displayName} · {championLabel(championName(p.champion))}</span>
            <select value={overrides?.[p.playerId] ?? ''} onChange={(event) => {
              const next = { ...overrides };
              if (event.target.value) next[p.playerId] = event.target.value as Role;
              else delete next[p.playerId];
              onOverride(next);
            }}>
              <option value="">{resolved.has(p) ? '默认 · ' + SHORT_ROLE[resolved.get(p)!] : '待确认'}</option>
              {ROLES.map((role) => <option value={role} key={role}>{SHORT_ROLE[role]}</option>)}
            </select>
          </label>)}
        </fieldset>;
      })}
      <button className="btn small secondary" onClick={() => onOverride({})}>还原默认</button>
    </div>}
    <div className="score-list">
      {scores.map((player, i) => {
        const band = scoreBand(player.normalizedScore);
        const previous = previousScores?.find((score) => score.playerId === player.playerId);
        const expanded = open === player.playerId;
        const detailId = labelId + '-player-' + i;
        return <div className={'score-row score-' + (player.roleKnown === false ? 'safe' : band.tone)} key={player.playerId}>
          <button className="score-toggle" type="button" aria-expanded={expanded} aria-controls={detailId}
            onClick={() => setOpen(expanded ? null : player.playerId)}>
            <span className="position">{player.roleKnown === false ? '待' : SHORT_ROLE[player.role]}</span>
            <span className="player-copy">
              <span className="player-heading"><strong>{player.displayName}</strong>
                {player.champion && <span>{championLabel(player.champion)}</span>}{player.archetype && <span className="specialty">{player.archetype}</span>}</span>
              <span className="reason">{player.reasons?.slice(0, 2).join(' · ') || '查看本局表现'}</span>
            </span>
            <span className="score-readout">
              <b>{player.normalizedScore.toFixed(1)}</b>
              {previous && <span>旧版 {previous.normalizedScore.toFixed(1)}</span>}
              <span>{player.roleKnown === false ? '分路待确认' : player.hasImmunity ? '高光免死' : band.label}</span>
              <span className="score-track"><i style={{ '--score': Math.min(1, Math.max(0, player.normalizedScore / 155)) } as CSSProperties} /></span>
            </span>
            <span className="chevron" aria-hidden="true">⌄</span>
          </button>
          <div className={'score-detail ' + (expanded ? 'expanded' : '')} id={detailId} aria-hidden={!expanded} inert={!expanded}>
            <div>
              {player.dimensions?.length ? <dl className="metrics">
                {player.dimensions.map((dimension) => <div key={dimension.key}>
                  <dt><strong>{dimension.label}</strong><span>{(dimension.weight * 100).toFixed(1)}% 权重</span></dt>
                  <dd><span>我方 {metricValue(dimension.ourValue, dimension.ourValueIsLowerBound)} / 对位 {metricValue(dimension.enemyValue, dimension.enemyValueIsLowerBound)} {dimension.unit}</span>
                    <span>{evidenceLabels[dimension.evidence]} · {dimension.contribution > 0 ? '+' : ''}{(dimension.contribution * 100).toFixed(1)} 表现贡献</span></dd>
                </div>)}
              </dl> : <p className="muted">当前仅提供分数和简评。</p>}
            </div>
          </div>
        </div>;
      })}
    </div>
  </section>;
}
