import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppConfigSchema,
  type AppConfig,
  type ArbitrationDecision,
  type MatchPlayerRef,
  type MatchSnapshot,
  type NightAmounts,
  type NightLedger,
  type VerdictCard,
} from '../shared';
import { evaluateMatch } from '../billing';
import { StartupPanel } from './components/StartupPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { VerdictDesk } from './components/VerdictDesk';
import { LedgerPanel } from './components/LedgerPanel';
import { TicketCard } from './components/TicketCard';
import {
  buildScoredMatch,
  effectiveScenario,
  findScenario,
  formatYuan,
  OUR_PLAYERS,
} from './mock/adapter';
import {
  ARBITRATION_TIMEOUT_MS,
  createRuntimeNotifier,
  createRuntimeOpeningSession,
  finalizeActiveRound,
  processMatchSnapshot,
  verdictToPlainText,
  type ActiveRound,
  type LockedRoundRecord,
} from './runtime/session';

type Tab = 'desk' | 'settings' | 'ledger';

const NAV: { id: Tab; label: string }[] = [
  { id: 'desk', label: '赛后裁判台' },
  { id: 'settings', label: '设置' },
  { id: 'ledger', label: '今晚总账单' },
];

export function App() {
  const [sessionId] = useState(() => `night-${new Date().toISOString().slice(0, 10)}`);
  const [config, setConfig] = useState<AppConfig>(() => AppConfigSchema.parse({}));
  const [players, setPlayers] = useState<MatchPlayerRef[]>(() => OUR_PLAYERS);
  const [phase, setPhase] = useState<'startup' | 'app'>('startup');
  const [tab, setTab] = useState<Tab>('desk');
  const [round, setRound] = useState<ActiveRound | null>(null);
  const [roundCounter, setRoundCounter] = useState(1);
  const [rounds, setRounds] = useState<LockedRoundRecord[]>([]);
  const [consecutiveLosses, setConsecutiveLosses] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [receipts, setReceipts] = useState<Record<string, number | null>>({});
  const [copyNote, setCopyNote] = useState('');
  const [openingStatus, setOpeningStatus] = useState('');
  const [intakeError, setIntakeError] = useState('');

  // 单实例 Notifier，同一配置内复用以保证按 channel + matchId/sessionId 幂等防重发。
  const notifier = useMemo(() => createRuntimeNotifier(config), [config]);
  const deliveredRoundRef = useRef<Set<number>>(new Set());

  // 5 分钟倒计时：仅作用于尚未锁定的仲裁局，超时按 T04 铁律自动锁定。
  useEffect(() => {
    if (!round || round.card || round.deadlineMs === null) return;
    const deadlineMs = round.deadlineMs;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setRound((prev) => {
        if (!prev || prev.card || prev.deadlineMs !== deadlineMs) return prev;
        return left > 0
          ? prev.secondsLeft === left
            ? prev
            : { ...prev, secondsLeft: left }
          : finalizeActiveRound(prev, { kind: 'useDefault' }, true, Date.now());
      });
    };
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [round?.deadlineMs, round?.card]);

  // 卡片一经锁定即刻写入本晚记录，更新连败计数，并调用 T05 Notifier 推送 KOOK / 剪贴板保底。
  useEffect(() => {
    if (!round?.card) return;
    const { card, index, draft } = round;
    setRounds((prev) => (prev.some((item) => item.index === index) ? prev : [...prev, { index, card }]));
    setSelectedIndex(index);
    setConsecutiveLosses(draft.nextConsecutiveLosses);

    if (deliveredRoundRef.current.has(index)) return;
    deliveredRoundRef.current.add(index);

    void notifier.notifyVerdict(card).then((res) => {
      const text =
        res.send.status === 'delivered'
          ? `已直推 KOOK 频道（msg_id=${res.send.msgId ?? 'ok'}）${res.clipboard.status === 'copied' ? '，并同步复制纯文本' : ''}。`
          : res.send.status === 'disabled'
            ? res.clipboard.status === 'copied'
              ? '未配置 KOOK，已自动复制最终卡纯文本到剪贴板。'
              : '未配置 KOOK，可在右侧直接复制最终卡纯文本。'
            : `KOOK 推送状态：${res.send.status}（${res.send.reason ?? '已触发剪贴板保底'}）。`;
      setRound((prev) => (prev && prev.index === index ? { ...prev, deliveryNote: text } : prev));
    });
  }, [round?.card, round?.index, notifier]);

  const confirmStartup = async (
    amounts: NightAmounts,
    userIdsByPlayerId: Record<string, string>,
    sendOpeningCard: boolean,
  ) => {
    const nextConfig: AppConfig = {
      ...config,
      amounts,
      kook: config.kook ? { ...config.kook, userIdsByPlayerId } : undefined,
    };
    setConfig(nextConfig);

    if (sendOpeningCard && nextConfig.kook) {
      const opening = createRuntimeOpeningSession({
        sessionId,
        config: nextConfig,
        players,
      });
      if (opening) {
        const res = await opening.start();
        setOpeningStatus(
          res.status === 'delivered'
            ? `KOOK 开盘认领卡已发送（msg_id=${res.state.msgId ?? 'ok'}）。`
            : `KOOK 开盘卡发送未完成（${res.status}: ${res.reason ?? '请检查频道与 Token'}），已进入裁判台。`,
        );
      }
    } else {
      setOpeningStatus('');
    }
    setPhase('app');
    setTab('desk');
  };

  const launchRoundFromDraft = (params: {
    label: string;
    source: 'snapshot' | 'scenario';
    lockedConfig: AppConfig;
    scored: ActiveRound['scored'];
    draft: ActiveRound['draft'];
  }) => {
    const index = roundCounter;
    setRoundCounter(index + 1);
    const needsArbitration = params.draft.lockedCard === null && params.draft.request !== null;
    const base: ActiveRound = {
      index,
      label: params.label,
      source: params.source,
      lockedConfig: params.lockedConfig,
      scored: params.scored,
      draft: params.draft,
      card: params.draft.lockedCard,
      secondsLeft: needsArbitration ? Math.ceil(ARBITRATION_TIMEOUT_MS / 1000) : 0,
      deadlineMs: params.draft.deadlineMs,
      note:
        params.draft.lockedCard && params.draft.kind === 'carry' && !params.lockedConfig.features.mvpExemption
          ? 'MVP 豁免权已关闭，跳过仲裁，直接按固定档位锁定。'
          : '',
      deliveryNote: '',
    };
    setRound(base);
  };

  const startScenario = (id: string) => {
    if (round && !round.card) {
      if (round.deadlineMs !== null && Date.now() >= round.deadlineMs) {
        setRound(finalizeActiveRound(round, { kind: 'useDefault' }, true, Date.now()));
      }
      return;
    }
    setIntakeError('');
    const lockedConfig = config;
    const rawScenario = findScenario(id);
    const scenario = effectiveScenario(rawScenario, lockedConfig.features);
    const scored = buildScoredMatch(scenario, lockedConfig.features);
    const lossesBefore = scenario.id === 'fuse' ? 2 : consecutiveLosses;
    const draft = evaluateMatch({
      matchId: `${sessionId}-round-${String(roundCounter).padStart(3, '0')}`,
      won: scenario.won,
      scored,
      config: lockedConfig,
      consecutiveLossesBefore: lossesBefore,
      nowMs: Date.now(),
    });
    launchRoundFromDraft({
      label: scenario.label,
      source: 'scenario',
      lockedConfig,
      scored,
      draft,
    });
  };

  const importSnapshot = (snapshot: MatchSnapshot, fileName: string) => {
    if (round && !round.card) return;
    const lockedConfig = config;
    const result = processMatchSnapshot({
      snapshot,
      config: lockedConfig,
      consecutiveLossesBefore: consecutiveLosses,
      nowMs: Date.now(),
    });
    if (!result.ok) {
      setIntakeError(result.eligibility.message);
      return;
    }
    setIntakeError('');
    const ourRefs = snapshot.players
      .filter((p) => p.teamId === snapshot.ourTeamId)
      .map((p) => ({ playerId: p.playerId, displayName: p.displayName }));
    if (ourRefs.length === 5) setPlayers(ourRefs);
    launchRoundFromDraft({
      label: `快照 · ${fileName}`,
      source: 'snapshot',
      lockedConfig,
      scored: result.scored,
      draft: result.draft,
    });
  };

  const decide = (decision: ArbitrationDecision) => {
    setRound((prev) => {
      if (!prev || prev.card) return prev;
      const now = Date.now();
      if (prev.deadlineMs !== null && now >= prev.deadlineMs) {
        return finalizeActiveRound(prev, { kind: 'useDefault' }, true, now);
      }
      return finalizeActiveRound(prev, decision, false, now);
    });
  };

  const resetSession = () => {
    setRound(null);
    setRoundCounter(1);
    setRounds([]);
    setConsecutiveLosses(0);
    setSelectedIndex(null);
    setReceipts({});
    setCopyNote('');
    setIntakeError('');
    deliveredRoundRef.current.clear();
    setTab('desk');
  };

  const pushNightLedger = async (ledger: NightLedger): Promise<string> => {
    const res = await notifier.notifyNightLedger(ledger);
    if (res.send.status === 'delivered') {
      return `已推送紫色收队总账单到 KOOK（msg_id=${res.send.msgId ?? 'ok'}）${res.clipboard.status === 'copied' ? '，并同步复制纯文本' : ''}。`;
    }
    if (res.clipboard.status === 'copied') {
      return res.send.status === 'disabled'
        ? '未配置 KOOK，已复制收队总账单纯文本到系统剪贴板。'
        : `KOOK 推送未送达（${res.send.status}），已自动回退写入系统剪贴板。`;
    }
    return `推送状态：${res.send.status}，请直接复制上方收队战报纯文本。`;
  };

  const selectedCard: VerdictCard | null =
    rounds.find((item) => item.index === selectedIndex)?.card ?? null;
  const arbitrating = Boolean(round && !round.card && round.draft.request);
  const plainText = selectedCard ? verdictToPlainText(selectedCard) : '';
  const reportedYuan =
    Object.values(receipts).reduce<number>((sum, fen) => sum + (fen ?? 0), 0) / 100;
  const dueYuan = rounds.reduce((sum, item) => sum + item.card.totalPoolYuan, 0);

  const copyText = async () => {
    if (!plainText) return;
    try {
      await navigator.clipboard.writeText(plainText);
      setCopyNote('已复制最终判决书纯文本到系统剪贴板。');
    } catch {
      setCopyNote('剪贴板不可用，请直接选中下方文本框手动复制。');
    }
  };

  if (phase === 'startup') {
    return (
      <StartupPanel
        config={config}
        players={players}
        openingStatus={openingStatus}
        onConfirm={confirmStartup}
      />
    );
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar__left">
          <div className="brandmark brandmark--small">RR</div>
          <span className="topbar__path">
            峡谷红包局 <em>/</em> {NAV.find((item) => item.id === tab)?.label}
          </span>
        </div>
        <div className="topbar__right">
          <span className={`badge ${config.kook ? 'badge--gold' : 'badge--quiet'}`}>
            {config.kook ? `KOOK 频道 ${config.kook.channelId}` : '本地剪贴板模式'}
          </span>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => setPhase('startup')}
            disabled={arbitrating}
            title={arbitrating ? '本局仲裁中，额度与配置已锁定' : undefined}
          >
            回到启动定额
          </button>
          <button type="button" className="btn btn--ghost btn--small" onClick={resetSession}>
            重置本晚
          </button>
        </div>
      </header>

      <div className="shell__body">
        <aside className="rail" aria-label="会话导航">
          <div className="rail__brand">
            <span className="eyebrow">DESK REFEREE</span>
            <strong>赛后裁判台</strong>
            <small>v1.0 · 全模块接线</small>
          </div>

          <nav className="rail__nav" aria-label="页面导航">
            {NAV.map((item) => (
              <button
                type="button"
                key={item.id}
                className={tab === item.id ? 'is-active' : ''}
                aria-current={tab === item.id ? 'page' : undefined}
                onClick={() => setTab(item.id)}
                disabled={arbitrating && item.id === 'settings'}
                title={arbitrating && item.id === 'settings' ? '本局仲裁中，设置已锁定' : undefined}
              >
                {item.label}
              </button>
            ))}
          </nav>
          {arbitrating && (
            <p className="rail__hint" role="status">
              本局仲裁中，额度与配置已锁定；结束或 5 分钟超时后才能修改。
            </p>
          )}

          <section className="rail__block">
            <h3>今晚金额</h3>
            <p className="rail__amounts mono">
              {config.amounts.lightYuan} / {config.amounts.heavyYuan} / {config.amounts.atonementYuan} / {config.amounts.consolationPerPlayerYuan}
            </p>
            <small>微躺 / 突破口 / 赎罪 / 安慰（元）</small>
          </section>

          <section className="rail__block">
            <h3>开关</h3>
            <ul className="rail__switches">
              <li><span>MVP 豁免权</span><b className="mono">{config.features.mvpExemption ? 'ON' : 'OFF'}</b></li>
              <li><span>高光免死金牌</span><b className="mono">{config.features.highlightImmunity ? 'ON' : 'OFF'}</b></li>
              <li><span>3 连跪熔断</span><b className="mono">{config.features.losingStreakFuse ? 'ON' : 'OFF'}</b></li>
              <li><span>剪贴板保底</span><b className="mono">{config.copyToClipboard ? 'ON' : 'OFF'}</b></li>
            </ul>
          </section>

          <section className="rail__block rail__steps">
            <h3>本局位置</h3>
            <ol>
              <li className="is-done">确认今晚金额</li>
              <li className={round ? 'is-active' : ''}>采集与五路评分</li>
              <li className={arbitrating ? 'is-active' : ''}>5 分钟仲裁</li>
              <li className={selectedCard ? 'is-active' : ''}>锁定唯一最终卡</li>
              <li className={tab === 'ledger' ? 'is-active' : ''}>收队总账单</li>
            </ol>
          </section>

          <p className="rail__redline">
            国服 ACE 红线：100% 纯只读大厅接口、零游戏内 Overlay、零内存读取与写入。
          </p>
        </aside>

        <main className="workspace" id="main-content">
          {openingStatus && tab === 'desk' && (
            <p className="notice" role="status" style={{ marginBottom: 14 }}>
              {openingStatus}
            </p>
          )}
          {tab === 'desk' && (
            <VerdictDesk
              config={config}
              round={round}
              rounds={rounds}
              selectedIndex={selectedIndex}
              consecutiveLosses={consecutiveLosses}
              intakeError={intakeError}
              onStartScenario={startScenario}
              onImportSnapshot={importSnapshot}
              onDecision={decide}
              onSelectRound={setSelectedIndex}
            />
          )}
          {tab === 'settings' && (
            <SettingsPanel config={config} players={players} onApply={setConfig} />
          )}
          {tab === 'ledger' && (
            <LedgerPanel
              sessionId={sessionId}
              config={config}
              players={players}
              rounds={rounds}
              receipts={receipts}
              onReceipt={(playerId, fen) => setReceipts((prev) => ({ ...prev, [playerId]: fen }))}
              onPushLedger={pushNightLedger}
            />
          )}
        </main>

        <aside className="inspector" aria-label="KOOK 最终卡预览">
          <div className="inspector__head">
            <div>
              <p className="eyebrow">KOOK / FINAL VERDICT</p>
              <h2>唯一最终判决书</h2>
            </div>
            <span className={`badge ${config.kook ? 'badge--gold' : 'badge--quiet'}`}>
              {config.kook ? '自动直推' : '剪贴板模式'}
            </span>
          </div>
          <p className="inspector__lead">
            每局仅锁定并推送一张最终判决书；下方为已锁定卡预览与转微信纯文本。
          </p>

          <TicketCard card={selectedCard} />

          <section className="inspector__section">
            <div className="card__head">
              <h3>剪贴板纯文本</h3>
              <span className="mono">FALLBACK</span>
            </div>
            <textarea
              className="copytext mono"
              readOnly
              value={plainText}
              aria-label="最终卡纯文本"
              placeholder="锁定最终卡后生成纯文本"
              rows={8}
            />
            <div className="inspector__actions">
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={copyText}
                disabled={!selectedCard}
              >
                复制文本
              </button>
              <span className="inspector__hint">
                {config.copyToClipboard ? '锁单自动保底复制' : '自动复制已关闭，可手动复制'}
              </span>
            </div>
            {copyNote && <p className="notice" role="status">{copyNote}</p>}
          </section>

          <section className="inspector__section inspector__summary">
            <div className="card__head">
              <h3>本晚流水摘要</h3>
              <span className="mono">{rounds.length} ROUNDS</span>
            </div>
            <div className="summarygrid">
              <div>
                <span>应发（已锁定卡）</span>
                <strong className="mono">¥ {formatYuan(dueYuan)}</strong>
              </div>
              <div>
                <span>已上报实际收款</span>
                <strong className="mono">¥ {formatYuan(reportedYuan)}</strong>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => setTab('ledger')}
            >
              查看收队总账单 →
            </button>
          </section>
        </aside>
      </div>

      {/* 赛后桌面角落 5 分钟迷你仲裁悬浮条（普通 DOM 浮层，非游戏内 Overlay） */}
      {arbitrating && round && tab !== 'desk' && (
        <aside className="arb-corner" aria-label="赛后 5 分钟迷你仲裁悬浮条">
          <div className="arb-corner__head">
            <strong>5 分钟仲裁进行中</strong>
            <span className="mono">
              {String(Math.floor(round.secondsLeft / 60)).padStart(2, '0')}:
              {String(round.secondsLeft % 60).padStart(2, '0')}
            </span>
          </div>
          <p className="arb-corner__text">
            {round.draft.request?.kind === 'exemption'
              ? `带飞局 · MVP @${round.draft.request.mvp.displayName} 可豁免 1 人`
              : `争议局 · 针对 @${round.draft.request?.subject.displayName ?? ''} 的 4/4 全票表决`}
          </p>
          <div className="arb-corner__actions">
            <button type="button" className="btn btn--gold btn--small" onClick={() => setTab('desk')}>
              回到裁判台处理
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => decide({ kind: 'useDefault' })}
            >
              维持默认
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
