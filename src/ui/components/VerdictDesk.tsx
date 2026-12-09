import { useState, type FormEvent } from 'react';
import type { AppConfig, ArbitrationDecision } from '../../shared';
import {
  buildScoredMatch,
  effectiveScenario,
  formatYuan,
  ROLE_LABELS,
  SCENARIOS,
  scoreBand,
  type DemoRound,
  type LockedRound,
} from '../mock/adapter';

interface Props {
  config: AppConfig;
  round: DemoRound | null;
  rounds: LockedRound[];
  selectedIndex: number | null;
  onStart: (id: string) => void;
  onDecision: (decision: ArbitrationDecision) => void;
  onSelectRound: (index: number) => void;
}

export function VerdictDesk({ config, round, rounds, selectedIndex, onStart, onDecision, onSelectRound }: Props) {
  const [exemptId, setExemptId] = useState('');
  const arbitrating = Boolean(round && !round.card && round.request);
  // 仲裁中的本局一律使用开局时冻结的额度与开关，设置页与启动定额的改动不影响本局。
  const activeConfig = round ? round.lockedConfig : config;
  const amounts = activeConfig.amounts;
  const scenario = round ? effectiveScenario(round.scenario, activeConfig.features) : null;
  const scored = scenario ? buildScoredMatch(scenario, activeConfig.features) : null;
  const request = arbitrating ? round?.request : null;
  const totalPool = rounds.reduce((sum, item) => sum + item.card.totalPoolYuan, 0);
  const votePrompt = request?.kind === 'unanimousVote'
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

  return (
    <section className="desk" aria-labelledby="desk-title">
      <div className="desk__head">
        <div>
          <p className="eyebrow">POST-MATCH REFEREE DESK</p>
          <h2 id="desk-title">赛后裁判台</h2>
          <p className="desk__lead">选择一局模拟赛况 → 5 分钟仲裁或跳过 → 锁定唯一最终卡。</p>
        </div>
        <div className="desk__stats">
          <div><span>已锁定局数</span><strong className="mono">{String(rounds.length).padStart(2, '0')}</strong></div>
          <div><span>今晚奖池应发</span><strong className="mono">¥ {formatYuan(totalPool)}</strong></div>
          <div><span>当前状态</span><strong>{arbitrating ? '仲裁中' : round?.card ? '已锁定' : '待选赛况'}</strong></div>
        </div>
      </div>

      <fieldset className="scenariopicker" disabled={arbitrating}>
        <legend>模拟赛况 · 选一局开始</legend>
        <div className="scenariogrid">
          {SCENARIOS.map((item) => (
            <button
              type="button"
              className={`scenario ${round?.scenario.id === item.id ? 'is-active' : ''}`}
              key={item.id}
              onClick={() => { setExemptId(''); onStart(item.id); }}
              aria-pressed={round?.scenario.id === item.id}
            >
              <span className="scenario__flow">{item.flow}</span>
              <strong>{item.label}</strong>
              <span className="scenario__caption">{item.caption}</span>
            </button>
          ))}
        </div>
        {arbitrating && <p className="scenariopicker__hint">本局仲裁未结束（或等待 5 分钟超时），额度与配置已锁定，结束后才能选择下一局。</p>}
      </fieldset>

      <div className="desk__cols">
        <section className="card scoreboard" aria-labelledby="score-title">
          <div className="card__head">
            <h3 id="score-title">五路归一化记分</h3>
            <span className="mono">{scenario ? '队内均分 100' : '暂无数据'}</span>
          </div>
          {scored ? (
            <table className="scoretable">
              <thead>
                <tr><th scope="col">分路</th><th scope="col">选手</th><th scope="col">得分</th><th scope="col">档位</th><th scope="col">判定</th></tr>
              </thead>
              <tbody>
                {scored.scores.map((player) => {
                  const band = scoreBand(player.normalizedScore);
                  return (
                    <tr key={player.playerId}>
                      <td className="mono">{player.role} <small>{ROLE_LABELS[player.role]}</small></td>
                      <td>{player.displayName}</td>
                      <td className={`mono score score--${band.tone}`}>{player.normalizedScore.toFixed(0)}</td>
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
            <p className="card__empty">选择一局赛况后，这里显示队内 100 分归一化记分与档位判定（演示数据 · 等宽数字）。</p>
          )}
        </section>

        <section className="card arbpanel" aria-labelledby="arb-title">
          <div className="card__head">
            <h3 id="arb-title">5 分钟仲裁台</h3>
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
              <p className="arbform__lead">MVP <strong>@{request.mvp.displayName}</strong> 持有 1 张豁免牌，5 分钟内可免除 1 名付款队友。</p>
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
                <button type="submit" className="btn btn--gold btn--small" disabled={!exemptId}>确认豁免 · 扣减奖池</button>
                <button type="button" className="btn btn--ghost btn--small" onClick={() => onDecision({ kind: 'useDefault' })}>维持不豁免</button>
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
                <button type="button" className="btn btn--gold btn--small" onClick={() => onDecision({ kind: 'unanimousApproval' })}>4/4 全票通过</button>
                <button type="button" className="btn btn--ghost btn--small" onClick={() => onDecision({ kind: 'useDefault' })}>维持默认</button>
              </div>
              <p className="arbform__note">每局最多 1 次表决；5 分钟未全票通过一律 0 元免单。</p>
            </div>
          )}

          {!arbitrating && round?.card && (
            <div className="arbform">
              <p className="arbform__lead"><strong>本局已锁定</strong>：{round.card.title}，奖池 ¥{formatYuan(round.card.totalPoolYuan)}。</p>
              <p className="arbform__note">{round.note || '常规局跳过仲裁，直接锁定并模拟推送最终判决书。'}</p>
              <p className="arbform__note">一次局只锁定一张最终卡；局记录与卡片金额同源，可继续选择下一局。</p>
            </div>
          )}

          {!round && <p className="card__empty">常规局直接锁定；豁免局与争议局在此弹出 5 分钟仲裁条（赛后普通桌面窗口，非游戏内 Overlay）。</p>}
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
