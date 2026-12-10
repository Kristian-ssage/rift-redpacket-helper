import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import type { RecentMatchSummary } from '../../lcu';
import type { AppConfig, ArbitrationDecision, MatchSnapshot } from '../../shared';
import { formatYuan, ROLE_LABELS, SCENARIOS, scoreBand } from '../mock/adapter';
import type { ActiveRound, LockedRoundRecord } from '../runtime/session';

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
  onLoadRecentHistory: () => void | Promise<void>;
  onCollectHistoryMatch: (gameId: string) => void | Promise<void>;
  onStartScenario: (id: string) => void;
  onImportSnapshot: (snapshot: MatchSnapshot, label: string) => void;
  onDecision: (decision: ArbitrationDecision) => void;
  onSelectRound: (index: number) => void;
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
  onLoadRecentHistory,
  onCollectHistoryMatch,
  onStartScenario,
  onImportSnapshot,
  onDecision,
  onSelectRound,
}: Props) {
  const [exemptId, setExemptId] = useState('');
  const [fileError, setFileError] = useState('');
  const [selectedHistoryId, setSelectedHistoryId] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const arbitrating = Boolean(round && !round.card && round.draft.request);
  const activeConfig = round ? round.lockedConfig : config;
  const amounts = activeConfig.amounts;
  const scored = round ? round.scored : null;
  const request = arbitrating ? round?.draft.request ?? null : null;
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
    if (exemptId) onDecision({ kind: 'exemptPlayer', playerId: exemptId });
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
      setExemptId('');
      onImportSnapshot(parsed, file.name);
    } catch {
      setFileError('无法解析该 JSON 文件，请确认是合法的对局快照。');
    }
  };

  return (
    <section className="desk" aria-labelledby="desk-title">
      <div className="desk__head">
        <div>
          <p className="eyebrow">POST-MATCH REFEREE DESK</p>
          <h2 id="desk-title">赛后裁判台</h2>
          <p className="desk__lead">导入 LCU/SGP 采集快照或演练赛况 → 真实 T03 评分 & T04 账单 → 5 分钟仲裁 → 锁定唯一最终卡。</p>
        </div>
        <div className="desk__stats">
          <div><span>已锁定局数</span><strong className="mono">{String(rounds.length).padStart(2, '0')}</strong></div>
          <div><span>当前连败</span><strong className="mono">{consecutiveLosses} / 3</strong></div>
          <div><span>今晚奖池应发</span><strong className="mono">¥ {formatYuan(totalPool)}</strong></div>
          <div><span>当前状态</span><strong>{arbitrating ? '仲裁中' : round?.card ? '已锁定' : '待赛后采集'}</strong></div>
        </div>
      </div>

      <fieldset className="scenariopicker" disabled={arbitrating}>
        <legend>载入对局 · 真实快照导入 / 快速演练</legend>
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
            导入 MatchSnapshot JSON（实算评分）
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => void onLoadRecentHistory()}
            disabled={historyLoading}
            title={nativeMode ? '纯只读拉取客户端最近 10 场历史对局' : '需在 Windows 桌面端连接国服大厅使用'}
          >
            {historyLoading ? '读取历史对局中…' : '读取客户端历史对局'}
          </button>
          {lastSnapshot && (
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => {
                const anonymized: MatchSnapshot = {
                  ...lastSnapshot,
                  players: lastSnapshot.players.map((p, i) => {
                    const roleKey = p.role ?? 'UNKNOWN';
                    const roleLabel = p.role ? ROLE_LABELS[p.role] : '未知分路';
                    return {
                      ...p,
                      playerId: `player-${p.teamId}-${roleKey.toLowerCase()}-${i + 1}`,
                      displayName: `${p.teamId === lastSnapshot.ourTeamId ? '我方' : '敌方'}${roleLabel}`,
                    };
                  }),
                };
                const blob = new Blob([JSON.stringify(anonymized, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${lastSnapshot.matchId}-anonymized.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              导出脱敏 JSON（供 T07 校准）
            </button>
          )}
          <span className="desk__importhint">
            经过 T02 五排过滤 → T03 五路对位评分与坐标脱节检测 → T04 账单状态机
          </span>
        </div>
        {recentMatches.length > 0 && (
          <div className="desk__import" style={{ marginTop: 8 }}>
            <select
              value={selectedHistoryId || recentMatches[0]?.gameId || ''}
              onChange={(e) => setSelectedHistoryId(e.target.value)}
              aria-label="选择历史对局"
              style={{ padding: '6px 10px', borderRadius: 6, minWidth: 280 }}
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
                  setExemptId('');
                  void onCollectHistoryMatch(targetId);
                }
              }}
            >
              载入该历史五排实算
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
                setExemptId('');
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
            <span className="mono">{scored ? '队内均分 100' : '暂无数据'}</span>
          </div>
          {scored ? (
            <table className="scoretable">
              <thead>
                <tr>
                  <th scope="col">分路</th>
                  <th scope="col">选手</th>
                  <th scope="col">得分</th>
                  <th scope="col">档位</th>
                  <th scope="col">判定</th>
                </tr>
              </thead>
              <tbody>
                {scored.scores.map((player) => {
                  const band = scoreBand(player.normalizedScore);
                  return (
                    <tr key={player.playerId}>
                      <td className="mono">{player.role} <small>{ROLE_LABELS[player.role]}</small></td>
                      <td>{player.displayName}</td>
                      <td className={`mono score score--${band.tone}`}>{player.normalizedScore.toFixed(1)}</td>
                      <td>{band.label}</td>
                      <td>
                        {player.hasImmunity && <span className="tag tag--gold">免死金牌</span>}
                        {player.isolatedDeathAtMs !== null && <span className="tag tag--cyan">孤身脱节</span>}
                        {!player.hasImmunity && player.isolatedDeathAtMs === null && <span className="tag tag--quiet">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p className="card__empty">导入真实对局 JSON 或选择演练赛况后，显示队内 100 分归一化记分与高光/脱节判定。</p>
          )}
        </section>

        <section className="card arbpanel" aria-labelledby="arb-title">
          <div className="card__head">
            <h3 id="arb-title">5 分钟仲裁台（房主兜底）</h3>
            <span className="mono" role="timer" aria-label={`剩余 ${round?.secondsLeft ?? 0} 秒`}>
              {arbitrating
                ? `${String(Math.floor((round?.secondsLeft ?? 0) / 60)).padStart(2, '0')}:${String((round?.secondsLeft ?? 0) % 60).padStart(2, '0')}`
                : '00:00'}
            </span>
          </div>
          {arbitrating && (
            <progress
              className="timerbar"
              max={300}
              value={round?.secondsLeft ?? 0}
              aria-label="仲裁剩余时间"
            />
          )}

          {request?.kind === 'exemption' && (
            <form className="arbform" onSubmit={submitExemption}>
              <p className="arbform__lead">
                MVP <strong>@{request.mvp.displayName}</strong> 持有 1 张豁免牌，5 分钟内可免除 1 名付款队友。
              </p>
              <fieldset className="fieldset fieldset--compact">
                <legend>指定豁免人</legend>
                {request.candidates.map((candidate) => (
                  <label className="checkline" key={candidate.playerId}>
                    <input
                      type="radio"
                      name="exempt-player"
                      value={candidate.playerId}
                      checked={exemptId === candidate.playerId}
                      onChange={() => setExemptId(candidate.playerId)}
                    />
                    <span>@{candidate.displayName}</span>
                  </label>
                ))}
              </fieldset>
              <div className="arbform__actions">
                <button type="submit" className="btn btn--gold btn--small" disabled={!exemptId}>
                  确认豁免 · 扣减奖池
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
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
                  onClick={() => onDecision({ kind: 'unanimousApproval' })}
                >
                  4/4 全票通过
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--small"
                  onClick={() => onDecision({ kind: 'useDefault' })}
                >
                  维持默认（0 元）
                </button>
              </div>
              <p className="arbform__note">每局最多 1 次表决；5 分钟未全票通过一律 0 元免单。</p>
            </div>
          )}

          {!arbitrating && round?.card && (
            <div className="arbform">
              <p className="arbform__lead">
                <strong>本局已锁定</strong>：{round.card.title}，奖池 ¥{formatYuan(round.card.totalPoolYuan)}。
              </p>
              <p className="arbform__note">{round.note || '常规局跳过仲裁，已锁定最终判决书。'}</p>
              {round.deliveryNote && <p className="notice" role="status">{round.deliveryNote}</p>}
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
                  <span className="mono">{item.card.won ? 'WIN' : 'LOSE'}</span>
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
