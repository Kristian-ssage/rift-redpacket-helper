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
import {
  createReadOnlyCollector,
  type ReadOnlyMatchCollector,
  type RecentMatchSummary,
} from '../lcu';
import type { OpeningClaimSession, VotingSession } from '../notifier';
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
  createRuntimeClipboard,
  createRuntimeNotifier,
  createRuntimeOpeningSession,
  createRuntimeVotingSession,
  finalizeActiveRound,
  processMatchSnapshot,
  verdictToPlainText,
  type ActiveRound,
  type LockedRoundRecord,
} from './runtime/session';
import {
  createTauriLcuClient,
  discoverNativeLcu,
  isTauriRuntime,
  startNativeKookGateway,
  startNativeLcuWatcher,
  type NativeKookGatewayHandle,
  type NativeLcuWatcherHandle,
} from './runtime/tauri-bridge';

type Tab = 'desk' | 'settings' | 'ledger';

const NAV: { id: Tab; label: string }[] = [
  { id: 'desk', label: '赛后裁判台' },
  { id: 'settings', label: '设置' },
  { id: 'ledger', label: '今晚总账单' },
];

export function App() {
  const nativeMode = isTauriRuntime();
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
  const [kookWsConnected, setKookWsConnected] = useState(false);
  const [lcuStatusText, setLcuStatusText] = useState(nativeMode ? '国服监听未开启' : '浏览器模式');
  const [lcuWatching, setLcuWatching] = useState(false);
  const [recentMatches, setRecentMatches] = useState<RecentMatchSummary[]>([]);
  const [historyPuuid, setHistoryPuuid] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [lastCollectedSnapshot, setLastCollectedSnapshot] = useState<MatchSnapshot | null>(null);

  // 单实例 Notifier，同一配置内复用以保证按 channel + matchId/sessionId 幂等防重发。
  const notifier = useMemo(() => createRuntimeNotifier(config), [config]);
  const deliveredRoundRef = useRef<Set<number>>(new Set());
  const openingSessionRef = useRef<OpeningClaimSession | null>(null);
  const votingSessionRef = useRef<VotingSession | null>(null);
  const votingRoundIndexRef = useRef<number | null>(null);
  const kookGatewayRef = useRef<NativeKookGatewayHandle | null>(null);
  const lcuWatcherRef = useRef<NativeLcuWatcherHandle | null>(null);
  const lcuCollectorRef = useRef<ReadOnlyMatchCollector | null>(null);
  const importSnapshotRef = useRef<(snapshot: MatchSnapshot, fileName: string) => void>(() => {});

  // Tauri 桌面端自动接入 KOOK 官方 WebSocket 网关，实时驱动 T05C 开盘认领与 T05B 5 分钟频道投票。
  useEffect(() => {
    const token = config.kook?.botToken;
    if (!nativeMode || !token) {
      setKookWsConnected(false);
      return;
    }
    let cancelled = false;
    void startNativeKookGateway({
      botToken: token,
      onStatus: (status) => {
        if (cancelled) return;
        setKookWsConnected(status.connected);
        if (!status.connected) {
          votingSessionRef.current?.noteDisconnected();
        }
      },
      onButtonClick: (evt) => {
        if (cancelled) return;
        // 1. 尝试交由 T05C 开盘认领会话处理并原地更新开盘卡
        const openSession = openingSessionRef.current;
        if (openSession) {
          const res = openSession.handleEvent(evt);
          if (res.accepted) {
            const persisted = openSession.getPersistentBindings();
            setConfig((prev) =>
              prev.kook
                ? { ...prev, kook: { ...prev.kook, userIdsByPlayerId: persisted } }
                : prev,
            );
            setOpeningStatus(`收到 KOOK 小号自助认领，已自动记住绑定并同步更新原卡。`);
            void openSession.syncCard();
            return;
          }
        }
        // 2. 尝试交由 T05B 5 分钟投票会话处理，锁定后立即结算并原地更新投票卡
        const voteSession = votingSessionRef.current;
        if (voteSession) {
          const res = voteSession.handleEvent(evt, Date.now());
          if (res.accepted && res.state.phase === 'locked' && res.state.decision) {
            const lockedDecision = res.state.decision;
            setRound((prev) =>
              prev && !prev.card
                ? finalizeActiveRound(prev, lockedDecision, false, Date.now())
                : prev,
            );
          }
        }
      },
    }).then((handle) => {
      if (cancelled) {
        void handle.stop();
      } else {
        kookGatewayRef.current = handle;
      }
    });

    return () => {
      cancelled = true;
      const handle = kookGatewayRef.current;
      kookGatewayRef.current = null;
      if (handle) void handle.stop();
    };
  }, [nativeMode, config.kook?.botToken]);

  // 卸载时清理 LCU 监听连接
  useEffect(() => {
    return () => {
      const handle = lcuWatcherRef.current;
      lcuWatcherRef.current = null;
      if (handle) void handle.stop();
    };
  }, []);

  // 5 分钟倒计时：同步驱动 UI 倒计时与 T05B VotingSession.tick，超时按 T04 铁律自动锁定。
  useEffect(() => {
    if (!round || round.card || round.deadlineMs === null) return;
    const deadlineMs = round.deadlineMs;
    const tick = () => {
      const now = Date.now();
      votingSessionRef.current?.tick(now);
      const left = Math.max(0, Math.ceil((deadlineMs - now) / 1000));
      setRound((prev) => {
        if (!prev || prev.card || prev.deadlineMs !== deadlineMs) return prev;
        return left > 0
          ? prev.secondsLeft === left
            ? prev
            : { ...prev, secondsLeft: left }
          : finalizeActiveRound(prev, { kind: 'useDefault' }, true, now);
      });
    };
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [round?.deadlineMs, round?.card]);

  // 卡片一经锁定即刻写入本晚记录、更新连败计数，并走 T05B 原卡更新或 T05 Notifier 推送最终卡。
  useEffect(() => {
    if (!round?.card) return;
    const { card, index, draft } = round;
    setRounds((prev) => (prev.some((item) => item.index === index) ? prev : [...prev, { index, card }]));
    setSelectedIndex(index);
    setConsecutiveLosses(draft.nextConsecutiveLosses);

    if (deliveredRoundRef.current.has(index)) return;
    deliveredRoundRef.current.add(index);

    const activeVoting =
      votingRoundIndexRef.current === index ? votingSessionRef.current : null;

    const deliver = async () => {
      if (activeVoting) {
        const settleRes = await activeVoting.settle(card);
        if (settleRes.status === 'updated' || settleRes.status === 'already_updated') {
          const clip = createRuntimeClipboard();
          if (config.copyToClipboard && clip?.available) {
            await clip.copy(verdictToPlainText(card));
          }
          setRound((prev) =>
            prev && prev.index === index
              ? { ...prev, deliveryNote: '已原地更新 KOOK 投票卡为唯一最终判决书（按钮已移除）。' }
              : prev,
          );
          return;
        }
        if (settleRes.status === 'skipped_create_unknown') {
          setRound((prev) =>
            prev && prev.index === index
              ? { ...prev, deliveryNote: '原投票卡送达未知，为防重复发卡已保留本地纯文本供手动转发。' }
              : prev,
          );
          return;
        }
        // 仅明确未发布（send_final_via_notifier）时才降级调用 T05 发送最终卡
        if (settleRes.status !== 'send_final_via_notifier') {
          setRound((prev) =>
            prev && prev.index === index
              ? { ...prev, deliveryNote: `原投票卡更新状态：${settleRes.status}，已保留本地文本保底。` }
              : prev,
          );
          return;
        }
      }

      const res = await notifier.notifyVerdict(card);
      const text =
        res.send.status === 'delivered'
          ? `已直推 KOOK 频道（msg_id=${res.send.msgId ?? 'ok'}）${res.clipboard.status === 'copied' ? '，并同步复制纯文本' : ''}。`
          : res.send.status === 'disabled'
            ? res.clipboard.status === 'copied'
              ? '未配置 KOOK，已自动复制最终卡纯文本到剪贴板。'
              : '未配置 KOOK，可在右侧直接复制最终卡纯文本。'
            : `KOOK 推送状态：${res.send.status}（${res.send.reason ?? '已触发剪贴板保底'}）。`;
      setRound((prev) => (prev && prev.index === index ? { ...prev, deliveryNote: text } : prev));
    };

    void deliver();
  }, [round?.card, round?.index, notifier, config.copyToClipboard]);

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
        openingSessionRef.current = opening;
        const res = await opening.start();
        setOpeningStatus(
          res.status === 'delivered'
            ? `KOOK 开盘认领卡已发送（msg_id=${res.state.msgId ?? 'ok'}），队友点击按钮将自动认领并原地更新。`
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

    votingSessionRef.current = null;
    votingRoundIndexRef.current = null;
    if (needsArbitration && params.lockedConfig.kook) {
      const voteSession = createRuntimeVotingSession({
        draft: params.draft,
        config: params.lockedConfig,
        players,
        nowMs: Date.now(),
      });
      if (voteSession) {
        votingSessionRef.current = voteSession;
        votingRoundIndexRef.current = index;
        if (nativeMode && !kookWsConnected) {
          voteSession.noteDisconnected();
        } else {
          void voteSession.start();
        }
      }
    }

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
    setLastCollectedSnapshot(snapshot);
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
  importSnapshotRef.current = importSnapshot;

  const toggleLcuWatcher = async () => {
    if (!nativeMode) return;
    if (lcuWatching) {
      const handle = lcuWatcherRef.current;
      lcuWatcherRef.current = null;
      lcuCollectorRef.current = null;
      if (handle) await handle.stop();
      setLcuWatching(false);
      setLcuStatusText('国服监听已停止');
      return;
    }

    setLcuStatusText('正在探测 LeagueClientUx.exe…');
    const handle = await startNativeLcuWatcher({
      onStatus: (status) => {
        setLcuWatching(status.connected);
        setLcuStatusText(status.hint);
      },
      onPhase: (gameflowPhase) => {
        const collector = lcuCollectorRef.current;
        if (!collector) return;
        void collector.handleGameflowPhase(gameflowPhase).then((res) => {
          if (gameflowPhase === 'Lobby') {
            const premade = collector.getCachedPremade();
            if (premade.length === 5) {
              setPlayers(premade);
              setLcuStatusText('大厅已缓存 5 人五排名单（纯只读）');
            }
          }
          if (!res) return;
          if (res.status === 'collected' && res.snapshot) {
            importSnapshotRef.current(res.snapshot, `LCU-${res.snapshot.matchId}`);
          } else if (res.status === 'manual_review' && res.eligibility) {
            setIntakeError(res.eligibility.message);
          }
        });
      },
    });
    lcuWatcherRef.current = handle;
    if (handle.status.connected && handle.credentials) {
      lcuCollectorRef.current = createReadOnlyCollector({
        lcu: createTauriLcuClient(handle.credentials),
      });
      setLcuWatching(true);
    } else {
      setLcuWatching(false);
    }
  };

  const ensureNativeCollector = async (): Promise<ReadOnlyMatchCollector | null> => {
    if (!nativeMode) {
      setIntakeError('读取客户端历史对局需要在 Windows 桌面端（Tauri）中运行。');
      return null;
    }
    if (lcuCollectorRef.current) return lcuCollectorRef.current;
    const discovery = await discoverNativeLcu();
    if (discovery.status !== 'ready' || !discovery.credentials) {
      setLcuStatusText(discovery.hint);
      setIntakeError(discovery.hint);
      return null;
    }
    const collector = createReadOnlyCollector({
      lcu: createTauriLcuClient(discovery.credentials),
    });
    lcuCollectorRef.current = collector;
    setLcuStatusText(`已连接国服大厅（纯只读端口 ${discovery.credentials.port}）`);
    return collector;
  };

  const loadRecentHistory = async () => {
    setHistoryLoading(true);
    setIntakeError('');
    try {
      const collector = await ensureNativeCollector();
      if (!collector) return;
      const res = await collector.listRecentMatches(10);
      setHistoryPuuid(res.ourPuuid);
      setRecentMatches(res.matches);
      if (res.matches.length === 0) {
        setIntakeError('未从客户端读到近期历史对局，请确认已在国服大厅登录。');
      }
    } catch {
      setIntakeError('读取历史对局失败，请确认国服客户端处于大厅状态。');
    } finally {
      setHistoryLoading(false);
    }
  };

  const collectHistoryMatch = async (gameId: string) => {
    if (!gameId || (round && !round.card)) return;
    setHistoryLoading(true);
    setIntakeError('');
    try {
      const collector = await ensureNativeCollector();
      if (!collector) return;
      const res = await collector.collectHistoricalMatch(gameId, {
        ourPuuid: historyPuuid ?? undefined,
        assumeFiveStack: true,
      });
      if (res.status === 'collected' && res.snapshot) {
        importSnapshot(res.snapshot, `历史-${gameId}`);
      } else if (res.eligibility) {
        setIntakeError(res.eligibility.message);
      } else {
        setIntakeError(`拉取历史对局 ${gameId} 失败（${res.reason ?? 'unknown'}）。`);
      }
    } catch {
      setIntakeError(`拉取历史对局 ${gameId} 时发生异常，请重试。`);
    } finally {
      setHistoryLoading(false);
    }
  };

  const decide = (decision: ArbitrationDecision) => {
    const now = Date.now();
    const activeVoting = votingSessionRef.current;
    if (activeVoting && activeVoting.getState().phase !== 'locked') {
      activeVoting.noteDisconnected();
      activeVoting.submitHostDecision(decision, now);
    }
    setRound((prev) => {
      if (!prev || prev.card) return prev;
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
    votingSessionRef.current = null;
    votingRoundIndexRef.current = null;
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
    const clip = createRuntimeClipboard();
    const ok = clip?.available ? await clip.copy(plainText) : false;
    setCopyNote(
      ok
        ? '已复制最终判决书纯文本到系统剪贴板。'
        : '剪贴板不可用，请直接选中下方文本框手动复制。',
    );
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
          {nativeMode && (
            <button
              type="button"
              className={`btn ${lcuWatching ? 'btn--gold' : 'btn--ghost'} btn--small`}
              onClick={toggleLcuWatcher}
              title={lcuStatusText}
            >
              {lcuWatching ? '国服只读监听中' : '开启国服只读监听'}
            </button>
          )}
          <span className={`badge ${config.kook ? 'badge--gold' : 'badge--quiet'}`}>
            {config.kook
              ? nativeMode
                ? `KOOK ${kookWsConnected ? '实时已连' : '直推就绪'}`
                : `KOOK 频道 ${config.kook.channelId}`
              : '本地剪贴板模式'}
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
            <small>{nativeMode ? 'v1.0 · Tauri 原生桌面端' : 'v1.0 · Web 预览模式'}</small>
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
          {nativeMode && lcuStatusText && tab === 'desk' && (
            <p className="notice" role="status" style={{ marginBottom: 10 }}>
              国服 LCU：{lcuStatusText}
            </p>
          )}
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
              nativeMode={nativeMode}
              recentMatches={recentMatches}
              historyLoading={historyLoading}
              lastSnapshot={lastCollectedSnapshot}
              onLoadRecentHistory={loadRecentHistory}
              onCollectHistoryMatch={collectHistoryMatch}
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
