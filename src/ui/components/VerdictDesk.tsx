import { memo, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { anonymizeMatchSnapshot, type RecentMatchSummary } from '../../lcu';
import type { VotingState } from '../../notifier';
import type { AppConfig, ArbitrationDecision, MatchSnapshot, PlayerScore, ScoreDimension } from '../../shared';
import { formatYuan, ROLE_LABELS, SCENARIOS, scoreBand } from '../mock/adapter';
import { currentExemptionSelection, isRoundArbitrating, type ActiveRound, type LockedRoundRecord } from '../runtime/session';

interface Props {
  config: AppConfig;
  round: ActiveRound | null;
  rounds: LockedRoundRecord[];
  selectedIndex: number | null;
  consecutiveLosses: number;
  intakeError: string;
  nativeMode: boolean;
  recentMatches: RecentMatchSummary[];
  historyLoading: boolean;
  lastSnapshot: MatchSnapshot | null;
  canHostDecide: boolean;
  votingState: VotingState | null;
  deliveryNote: string;
  canRecordReplay: boolean;
  onRecordReplay: () => void;
  onSelectReplay: () => void;
  onLoadRecentHistory: () => void | Promise<void>;
  onCollectHistoryMatch: (gameId: string) => void | Promise<void>;
  onStartScenario: (id: string) => void;
  onImportSnapshot: (snapshot: MatchSnapshot, label: string) => void;
  onDecision: (decision: ArbitrationDecision) => void;
  onSelectRound: (index: number | null) => void;
}

export function VerdictDesk({
  config,
  round,
  rounds,
  selectedIndex,
  consecutiveLosses,
  intakeError,
  nativeMode,
  recentMatches,
  historyLoading,
  lastSnapshot,
  canHostDecide,
  votingState,
  deliveryNote,
  canRecordReplay,
  onRecordReplay,
  onSelectReplay,
  onLoadRecentHistory,
  onCollectHistoryMatch,
  onStartScenario,
  onImportSnapshot,
  onDecision,
  onSelectRound,
}: Props) {
  const [exemption, setExemption] = useState<{ matchId: string; playerId: string } | null>(null);
  const [fileError, setFileError] = useState('');
  const [selectedHistoryId, setSelectedHistoryId] = useState('');
  const replay = round?.source === 'replay';
  const demonstration = round?.source === 'scenario';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const arbitrating = isRoundArbitrating(round);
  const activeConfig = round ? round.lockedConfig : config;
  const amounts = activeConfig.amounts;
  const selectedRound = rounds.find((item) => item.index === selectedIndex);
  const scored = selectedRound?.scored ?? round?.scored ?? null;
  const displayedCard = selectedRound?.card ?? round?.card ?? null;
  const request = arbitrating ? round?.draft.request ?? null : null;
  const exemptId = arbitrating ? currentExemptionSelection(round?.draft, exemption) : '';
  const totalPool = rounds.reduce((sum, item) => sum + item.card.totalPoolYuan, 0);

  const votePrompt =
    request?.kind === 'unanimousVote'
      ? request.verdict === 'atonement'
        ? amounts.atonementYuan > 0
          ? `战犯公审（默认 0 元，通过后 ${amounts.atonementYuan} 元 / 4 个包）`
          : '战犯公审（默认 0 元；当前赎罪包额度为 0 元，通过后仍无红包指令）'
        : amounts.consolationPerPlayerYuan > 0
          ? `功过相抵（默认 0 元，通过后其余 4 人各 ${amounts.consolationPerPlayerYuan} 元安慰包）`
          : '功过相抵（默认 0 元；当前安慰包额度为 0 元，通过后仍无红包指令）'
      : '';

  const submitExemption = (event: FormEvent) => {
    event.preventDefault();
    if (canHostDecide && exemptId) onDecision({ kind: 'exemptPlayer', playerId: exemptId });
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as MatchSnapshot;
      if (!parsed || typeof parsed.matchId !== 'string' || !Array.isArray(parsed.players)) {
        setFileError('JSON 结构不符合 MatchSnapshot 共享契约。');
        return;
      }
      setFileError('');
      setExemption(null);
      onImportSnapshot(parsed, file.name);
    } catch {
      setFileError('无法解析该 JSON 文件，请确认是合法的对局快照。');
    }
  };

  return (
    <section className="desk" aria-labelledby="desk-title">
      <div className="desk__head">
        <div>
          <h2 id="desk-title">赛后裁判台</h2>

        </div>
        <div className="desk__stats">
          <div><span>已锁定局数</span><strong className="mono">{String(rounds.length).padStart(2, '0')}</strong></div>
          <div><span>当前连败</span><strong className="mono">{consecutiveLosses} / 3</strong></div>
          <div><span>今晚奖池应发</span><strong className="mono">¥ {formatYuan(totalPool)}</strong></div>
          <div><span>当前状态</span><strong>{demonstration ? '演练' : arbitrating ? '仲裁中' : replay ? '离线复盘' : round?.card ? '已锁定' : '待赛后采集'}</strong></div>
        </div>
      </div>

      <fieldset className="scenariopicker" disabled={arbitrating}>
        <legend>载入复盘或选择演练</legend>
        <div className="desk__import">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
          <button
            type="button"
            className="btn btn--gold btn--small"
            onClick={() => fileInputRef.current?.click()}
          >
            导入 JSON 复盘
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => void onLoadRecentHistory()}
            disabled={!nativeMode || historyLoading}
            title={nativeMode ? '纯只读拉取客户端最近 10 场历史对局' : '需在 Windows 桌面端连接国服大厅使用'}
          >
            {historyLoading ? '读取历史对局中…' : '读取客户端历史对局'}
          </button>
          {lastSnapshot && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => {
                const anonymized = anonymizeMatchSnapshot(lastSnapshot);
                const blob = new Blob([JSON.stringify(anonymized, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${lastSnapshot.matchId}-anonymized.json`;
                a.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              导出脱敏 JSON
            </button>
          )}
          <span className="desk__importhint">历史与 JSON 默认只复盘。演练和离线复盘均不发 KOOK，不计入本晚。</span>
        </div>
        {recentMatches.length > 0 && (
          <div className="desk__import" style={{ marginTop: 8 }}>
            <select
              value={selectedHistoryId || recentMatches[0]?.gameId || ''}
              onChange={(e) => setSelectedHistoryId(e.target.value)}
              aria-label="选择历史对局"
              className="desk__history-select"
            >
              {recentMatches.map((m) => {
                const mins = Math.round(m.durationMs / 60_000);
                const tag = m.won === null ? '未知' : m.won ? '胜' : '负';
                const dt = m.gameCreationMs ? new Date(m.gameCreationMs).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
                return (
                  <option key={m.gameId} value={m.gameId}>
                    [{tag}] {m.gameMode} · {mins}分钟 · {dt} (#{m.gameId})
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              className="btn btn--gold btn--small"
              disabled={historyLoading}
              onClick={() => {
                const targetId = selectedHistoryId || recentMatches[0]?.gameId;
                if (targetId) {
                  setExemption(null);
                  void onCollectHistoryMatch(targetId);
                }
              }}
            >
              载入复盘
            </button>
          </div>
        )}
        {(fileError || intakeError) && (
          <p className="errors" role="alert" style={{ marginBottom: 10 }}>
            {fileError || intakeError}
          </p>
        )}

        <div className="scenariogrid">
          {SCENARIOS.map((item) => (
            <button
              type="button"
              className={`scenario ${round?.label === item.label ? 'is-active' : ''}`}
              key={item.id}
              onClick={() => {
                setFileError('');
                setExemption(null);
                onStartScenario(item.id);
              }}
              aria-pressed={round?.label === item.label}
            >
              <span className="scenario__flow">{item.flow}</span>
              <strong>{item.label}</strong>
              <span className="scenario__caption">{item.caption}</span>
            </button>
          ))}
        </div>
        {arbitrating && (
          <p className="scenariopicker__hint">
            本局仲裁未结束（或等待 5 分钟超时），额度与配置已锁定，结束后才能进入下一局。
          </p>
        )}
      </fieldset>

      <div className="desk__cols">
        <section className="card scoreboard" aria-labelledby="score-title">
          <div className="card__head">
            <h3 id="score-title">五路归一化记分</h3>
            <span className="mono">{scored?.algorithmVersion ? `${scored.algorithmVersion.toUpperCase()} · 均分 100` : scored ? '队内均分 100' : '暂无数据'}</span>
          </div>
          {scored ? (
            <>
              {selectedRound && (
                <div className="notice" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span>正在查看第 {selectedRound.index} 局</span>
                  {arbitrating && round && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--small"
                      onClick={() => onSelectRound(null)}
                    >
                      返回第 {round.index} 局仲裁明细
                    </button>
                  )}
                </div>
              )}
              {displayedCard?.evidenceNotice && <p className="score-evidence" role="status">{displayedCard.evidenceNotice}</p>}
              <ScoreBoard key={selectedRound?.card.matchId ?? round?.draft.matchId} players={scored.scores} />
            </>
          ) : <p className="card__empty">等待赛后采集。也可导入 JSON 或选择演练。</p>}
        </section>

        <section className="card arbpanel" aria-labelledby="arb-title">
          <div className="card__head">
            <h3 id="arb-title">{replay ? '离线复盘' : arbitrating && round?.source === 'snapshot'
              ? `第 ${round.index} 局 · 5 分钟仲裁` : '5 分钟仲裁'}</h3>
            {arbitrating && <span className="mono" role="timer" aria-label={`剩余 ${round?.secondsLeft ?? 0} 秒`}>
              {arbitrating
                ? `${String(Math.floor((round?.secondsLeft ?? 0) / 60)).padStart(2, '0')}:${String((round?.secondsLeft ?? 0) % 60).padStart(2, '0')}`
                : '00:00'}
            </span>}
          </div>
          {arbitrating && (
            <progress
              className="timerbar"
              max={300}
              value={round?.secondsLeft ?? 0}
              aria-label="仲裁剩余时间"
            />
          )}

          {arbitrating && demonstration && <p className="notice" role="status">{deliveryNote}</p>}
          {arbitrating && votingState && (
            <p className="notice" role="status">
              {votingState.phase === 'channel'
                ? `KOOK 频道投票中 · 已投 ${votingState.votes.length}/${votingState.eligiblePlayerIds.length}`
                : votingState.phase === 'fallback'
                  ? votingState.fallbackReason === 'mapping_invalid'
                    ? 'KOOK 人员映射不完整，房主可代点。'
                    : 'KOOK 投票通道不可用，房主可代点。'
                  : '正在连接或发布 KOOK 投票。'}
            </p>
          )}

          {request?.kind === 'exemption' && (
            <form className="arbform" onSubmit={submitExemption}>
              <p className="arbform__lead">
                MVP <strong>@{request.mvp.displayName}</strong> 持有 1 张豁免牌，5 分钟内可免除 1 名付款队友。
              </p>
              <fieldset className="fieldset fieldset--compact" disabled={!canHostDecide}>
                <legend>指定豁免人</legend>
                {request.candidates.map((candidate) => (
                  <label className="checkline" key={candidate.playerId}>
                    <input
                      type="radio"
                      name="exempt-player"
                      value={candidate.playerId}
                      checked={exemptId === candidate.playerId}
                      onChange={() => round && setExemption({ matchId: round.draft.matchId, playerId: candidate.playerId })}
                    />
                    <span>@{candidate.displayName}</span>
                  </label>
                ))}
              </fieldset>
              <div className="arbform__actions">
                <button type="submit" className="btn btn--gold btn--small" disabled={!canHostDecide || !exemptId}>
                  确认豁免 · 扣减奖池
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  disabled={!canHostDecide}
                  onClick={() => onDecision({ kind: 'useDefault' })}
                >
                  维持不豁免
                </button>
              </div>
              <p className="arbform__note">超时按不豁免锁定；豁免直接缩奖池，其余付款人不补差价。</p>
            </form>
          )}

          {request?.kind === 'unanimousVote' && (
            <div className="arbform">
              <p className="arbform__lead">
                针对 <strong>@{request.subject.displayName}</strong> 的{votePrompt}。
              </p>
              <div className="arbform__actions">
                <button
                  type="button"
                  className="btn btn--gold btn--small"
                  disabled={!canHostDecide}
                  onClick={() => onDecision({ kind: 'unanimousApproval' })}
                >
                  4/4 全票通过
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  disabled={!canHostDecide}
                  onClick={() => onDecision({ kind: 'useDefault' })}
                >
                  维持默认（0 元）
                </button>
              </div>
              <p className="arbform__note">每局最多 1 次表决；5 分钟未全票通过一律 0 元免单。</p>
            </div>
          )}

          {replay && round?.card && (
            <div className="arbform">
              <p className="arbform__lead">{round.label}</p>
              <p className="arbform__note">{deliveryNote}</p>
              <div className="arbform__actions">
                {selectedIndex !== 0 && <button type="button" className="btn btn--ghost btn--small" onClick={onSelectReplay}>
                  查看复盘判决
                </button>}
                {canRecordReplay && <button type="button" className="btn btn--ghost btn--small" onClick={onRecordReplay}>
                  {config.kook ? '计入本晚并允许 KOOK 推送' : '计入本晚并正式结算'}
                </button>}
              </div>
            </div>
          )}
          {!replay && !arbitrating && round?.card && (
            <div className="arbform">
              <p className="arbform__lead">
                <strong>本局已锁定</strong>：{round.card.title}，奖池 ¥{formatYuan(round.card.totalPoolYuan)}。
              </p>
              <p className="arbform__note">{round.note || '常规局跳过仲裁，已锁定最终判决书。'}</p>
              {deliveryNote && <p className="notice" role="status">{deliveryNote}</p>}
            </div>
          )}

          {!round && (
            <p className="card__empty">
              常规局与 3 连跪熔断自动锁定；豁免局与争议局在此及右下角弹出 5 分钟仲裁条（非游戏内 Overlay）。
            </p>
          )}
        </section>
      </div>

      <section className="card roundlist" aria-labelledby="rounds-title">
        <div className="card__head">
          <h3 id="rounds-title">本晚局记录</h3>
          <span className="mono">已锁定 {rounds.length} 局</span>
        </div>
        {rounds.length === 0 ? (
          <p className="card__empty">尚无已锁定最终卡。锁定后卡片与金额即刻写入本晚记录与总账单。</p>
        ) : (
          <ol className="roundlist__items">
            {rounds.map((item) => (
              <li key={item.index}>
                <button
                  type="button"
                  onClick={() => onSelectRound(item.index)}
                  aria-current={selectedIndex === item.index ? 'true' : undefined}
                  className={selectedIndex === item.index ? 'is-active' : ''}
                >
                  <span className="mono">第 {item.index} 局</span>
                  <span>{item.card.title}</span>
                  <span className="mono">{item.card.resultKnown === false ? '待核' : item.card.won ? 'WIN' : 'LOSE'}</span>
                  <span className="mono">¥ {formatYuan(item.card.totalPoolYuan)}</span>
                  <span className="tag tag--quiet">已锁定</span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </section>
  );
}

const EVIDENCE_LABELS: Record<ScoreDimension['evidence'], string> = {
  paired: '绝对表现 + 对位', absolute: '仅绝对表现', missing: '己方缺项 · 中性',
  opponentMissing: '对位缺项 · 对位项中性', differentBasis: '口径不同 · 仅绝对表现',
};

const ScoreBoard = memo(function ScoreBoard({ players }: { players: PlayerScore[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const detailId = useId();
  return (
    <ul className="score-list" aria-label="五人评分明细">
      {players.map((player, index) => {
        const band = scoreBand(player.normalizedScore);
        const open = openId === player.playerId;
        const id = `${detailId}-${index}`;
        const reason = player.reasons?.find((r) => player.normalizedScore < 85
          ? r.endsWith('扣分') : r.endsWith('加分')) ?? player.reasons?.[0];
        const identity = <>
          <span className="score-list__person">
            <strong>{player.displayName}</strong>
            <small>{player.roleKnown === false ? '分路待核' : ROLE_LABELS[player.role]}
              {player.champion && ` · ${player.champion}`}</small>
            {player.archetype && <span className="tag tag--cyan">{player.archetype}</span>}
          </span>
          <span className="score-list__reason">
            <strong>{band.label}{player.hasImmunity && ' · 免死'}{player.isolatedDeathAtMs !== null && ' · 脱节'}</strong>
            {reason && <small>{reason}</small>}
          </span>
          <span className="score-list__number">
            <strong className={`mono score score--${band.tone}`}>{player.normalizedScore.toFixed(1)}</strong>
            {player.absoluteScore !== undefined && <small>绝对 {player.absoluteScore.toFixed(1)}</small>}
          </span>
        </>;
        return <li className="score-list__item" key={player.playerId}>
          {player.dimensions?.length ? <>
            <button type="button" className="score-list__row" aria-expanded={open} aria-controls={id}
              onClick={() => setOpenId(open ? null : player.playerId)}>
              {identity}<span className="score-list__chevron" aria-hidden="true">⌄</span>
            </button>
            <div id={id} className={`score-details${open ? ' is-open' : ''}`} inert={!open}>
              <div className="score-details__clip">
                <div className="score-details__body">
                  <p className="score-details__coverage">
                    证据覆盖 {Math.round((player.evidenceCoverage ?? 0) * 100)}% · 权重 / 加扣分
                  </p>
                  <ul>{player.dimensions.map((dimension) => <ScoreMetric key={dimension.key} dimension={dimension} />)}</ul>
                </div>
              </div>
            </div>
          </> : <div className="score-list__row">{identity}</div>}
        </li>;
      })}
    </ul>
  );
});

const detailNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function ScoreMetric({ dimension }: { dimension: ScoreDimension }) {
  const { contribution, weight, unit } = dimension;
  const value = (number: number | null) => number === null
    ? '缺项'
    : `${detailNumber.format(number)} ${unit}`.trim();
  const signed = (number: number) => `${number > 0 ? '+' : ''}${number.toFixed(1)}`;
  const difference = (dimension.key === 'laneGold' || dimension.key === 'laneXp') &&
    dimension.ourValue !== null && dimension.enemyValue !== null
    ? ` · 差 ${signed(dimension.ourValue - dimension.enemyValue)}` : '';
  return <li className="score-metric">
    <div className="score-metric__head">
      <strong>{dimension.label}</strong>
      <span className="mono">{(weight * 100).toFixed(1)}% · {signed(contribution * 100)}</span>
    </div>
    <div className="score-metric__track" aria-hidden="true">
      <span style={{ transform: `scaleX(${Math.min(1, Math.abs(contribution) / weight)})` }}
        className={contribution < 0 ? 'is-negative' : 'is-positive'} />
    </div>
    <small>我方 {dimension.ourValueIsLowerBound && '≥ '}{value(dimension.ourValue)} · 对位 {dimension.enemyValueIsLowerBound && '≥ '}{value(dimension.enemyValue)}{difference} · {EVIDENCE_LABELS[dimension.evidence]}</small>
  </li>;
}
