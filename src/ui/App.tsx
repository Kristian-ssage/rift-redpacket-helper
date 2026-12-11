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
import type { OpeningClaimSession, VotingSession, VotingState } from '../notifier';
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
  authorizeHostDecision,
  asJsonReplay,
  applyRoundSettings,
  canSupplementLiveMatch,
  isRoundArbitrating,
  votingForGateway,
  hostCanDecide,
  recordableRound,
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
  const roundCounter = useRef(1);
  const currentRoundRef = useRef<ActiveRound | null>(null);
  currentRoundRef.current = round;
  const launchedIds = useRef(new Set<string>());
  const sessionStartedAt = useRef<number | null>(null);
  const latestLockedEnd = useRef<number | null>(null);
  const latestLockedEndKnown = useRef(true);
  const [deliveryNotes, setDeliveryNotes] = useState<Record<number, string>>({});
  const [rounds, setRounds] = useState<LockedRoundRecord[]>([]);
  const [consecutiveLosses, setConsecutiveLosses] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [receipts, setReceipts] = useState<Record<string, number | null>>({});
  const [copyNote, setCopyNote] = useState('');
  const [openingStatus, setOpeningStatus] = useState('');
  const [intakeError, setIntakeError] = useState('');
  const [kookWsConnected, setKookWsConnected] = useState(false);
  const [votingState, setVotingState] = useState<VotingState | null>(null);
  const gatewayStatus = useRef<{ token?: string; state: 'connecting' | 'connected' | 'unavailable' }>({ state: 'unavailable' });
  const gatewayEpoch = useRef(0);
  const gatewayWork = useRef(Promise.resolve());
  const voteBinding = useRef<{ session: VotingSession; epoch: number } | null>(null);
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
  const lcuWatcherRef = useRef<NativeLcuWatcherHandle | null>(null);
  const lcuCollectorRef = useRef<ReadOnlyMatchCollector | null>(null);
  const importSnapshotRef = useRef<(snapshot: MatchSnapshot, fileName: string, mode?: 'live' | 'replay') => void>(() => {});

  const syncVoting = (session: VotingSession) => {
    if (session === votingSessionRef.current) setVotingState(session.getState());
  };
  const startVote = (session: VotingSession) => {
    void session.start().then(() => syncVoting(session));
  };

  // Tauri 桌面端自动接入 KOOK 官方 WebSocket 网关，实时驱动 T05C 开盘认领与 T05B 5 分钟频道投票。
  useEffect(() => {
    const token = config.kook?.botToken;
    const epoch = ++gatewayEpoch.current;
    let cancelled = false;
    let handle: NativeKookGatewayHandle | null = null;
    const isCurrent = () => !cancelled && gatewayEpoch.current === epoch;
    gatewayStatus.current = { token, state: nativeMode && token ? 'connecting' : 'unavailable' };
    setKookWsConnected(false);

    const onConnection = (connected: boolean) => {
      if (!isCurrent()) return;
      setKookWsConnected(connected);
      gatewayStatus.current = { token, state: connected ? 'connected' : 'unavailable' };
      const session = votingForGateway(voteBinding.current, epoch);
      if (session) {
        if (connected && session.getState().phase === 'idle') startVote(session);
        if (!connected) {
          session.noteDisconnected();
          syncVoting(session);
        }
      }
    };

    gatewayWork.current = gatewayWork.current.then(async () => {
      if (!isCurrent() || !nativeMode || !token) return;
      try {
        handle = await startNativeKookGateway({
          botToken: token,
          onStatus: (status) => onConnection(status.connected),
          onButtonClick: (evt) => {
            if (!isCurrent()) return;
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
            const voteSession = votingForGateway(voteBinding.current, epoch);
            if (voteSession) {
              const receivedAt = Date.now();
              const res = voteSession.handleEvent(evt, receivedAt);
              if (res.accepted || res.state.phase === 'locked') syncVoting(voteSession);
              if (res.state.phase === 'locked' && res.state.decision) {
                const lockedDecision = res.state.decision;
                setRound((prev) =>
                  prev && prev.draft.matchId === res.state.roundId && !prev.card
                    ? finalizeActiveRound(prev, lockedDecision, res.state.lockedReason === 'timeout', receivedAt)
                    : prev,
                );
              }
            }
          },
        });
      } catch {
        onConnection(false);
      }
    });

    return () => {
      cancelled = true;
      // The native stop command is shared. Wait for this instance before starting its replacement.
      gatewayWork.current = gatewayWork.current.then(() => handle?.stop()).catch(() => {});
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
    const pendingMatchId = round.draft.matchId;
    const tick = () => {
      const now = Date.now();
      const vote = votingSessionRef.current;
      const state = vote?.tick(now);
      if (vote && state?.phase === 'locked') syncVoting(vote);
      const left = Math.max(0, Math.ceil((deadlineMs - now) / 1000));
      setRound((prev) => {
        if (!prev || prev.card || prev.draft.matchId !== pendingMatchId || prev.deadlineMs !== deadlineMs) return prev;
        if (state?.roundId === prev.draft.matchId && state.decision && state.lockedReason !== 'timeout') {
          // The channel already validated this decision against the deadline when it arrived.
          return finalizeActiveRound(prev, state.decision, false, Math.min(now, deadlineMs - 1));
        }
        if (left === 0) return finalizeActiveRound(prev, { kind: 'useDefault' }, true, now);
        return prev.secondsLeft === left ? prev : { ...prev, secondsLeft: left };
      });
    };
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [round?.deadlineMs, round?.card, round?.draft.matchId]);

  // 卡片一经锁定即刻写入本晚记录、更新连败计数，并走 T05B 原卡更新或 T05 Notifier 推送最终卡。
  useEffect(() => {
    const record = recordableRound(round);
    if (!round || !record) return;
    const { card, index } = record;
    const { draft } = round;
    if (deliveredRoundRef.current.has(index)) return;
    deliveredRoundRef.current.add(index);
    latestLockedEndKnown.current = record.endedAtMs !== undefined;
    if (record.endedAtMs !== undefined) {
      latestLockedEnd.current = Math.max(latestLockedEnd.current ?? -Infinity, record.endedAtMs);
    }
    setRounds((prev) => [...prev, record]);
    setSelectedIndex(index);
    setConsecutiveLosses(draft.nextConsecutiveLosses);

    const activeVoting =
      votingRoundIndexRef.current === index ? votingSessionRef.current : null;

    const reportDelivery = (message: string) => {
      if (!deliveredRoundRef.current.has(index)) return;
      setDeliveryNotes((prev) => ({ ...prev, [index]: message }));
    };

    const deliver = async () => {
      if (activeVoting) {
        const settleRes = await activeVoting.settle(card);
        if (settleRes.status === 'updated' || settleRes.status === 'already_updated') {
          const clip = createRuntimeClipboard();
          if (config.copyToClipboard && clip?.available) {
            await clip.copy(verdictToPlainText(card));
          }
          reportDelivery('已在 KOOK 原投票卡更新最终判决。');
          return;
        }
        if (settleRes.status === 'skipped_create_unknown') {
          reportDelivery('投票卡送达状态未知，可复制本地判决。');
          return;
        }
        // 仅明确未发布（send_final_via_notifier）时才降级调用 T05 发送最终卡
        if (settleRes.status !== 'send_final_via_notifier') {
          reportDelivery(`KOOK 投票卡更新未完成（${settleRes.status}），可复制本地判决。`);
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
      reportDelivery(text);
    };

    void deliver().catch(() => reportDelivery('交付失败，可手动复制最终判决。'));
  }, [round?.card, round?.index, notifier, config.copyToClipboard]);

  const confirmStartup = async (
    amounts: NightAmounts,
    userIdsByPlayerId: Record<string, string>,
    sendOpeningCard: boolean,
  ) => {
    sessionStartedAt.current ??= Date.now();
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
    endedAtMs?: number;
    source: ActiveRound['source'];
    participants: MatchPlayerRef[];
    lockedConfig: AppConfig;
    scored: ActiveRound['scored'];
    draft: ActiveRound['draft'];
  }) => {
    const live = params.source === 'snapshot';
    const index = live ? roundCounter.current++ : 0;
    if (live) launchedIds.current.add(params.draft.matchId);
    const needsArbitration = params.draft.lockedCard === null && params.draft.request !== null;
    const base: ActiveRound = {
      index,
      label: params.label,
      endedAtMs: params.endedAtMs,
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
      deliveryNote: live ? '' :
        `${params.source === 'replay' ? '历史 / 离线复盘' : '演练'} · 不发 KOOK，不计入本晚与连败`,
    };

    votingSessionRef.current = null;
    voteBinding.current = null;
    votingRoundIndexRef.current = null;
    setVotingState(null);
    if (live && needsArbitration && params.lockedConfig.kook) {
      const voteSession = createRuntimeVotingSession({
        draft: params.draft,
        config: params.lockedConfig,
        players: params.participants,
        nowMs: Date.now(),
      });
      if (voteSession) {
        votingSessionRef.current = voteSession;
        votingRoundIndexRef.current = index;
        const gateway = gatewayStatus.current;
        const currentToken = gateway.token === params.lockedConfig.kook?.botToken;
        voteBinding.current = { session: voteSession, epoch: gatewayEpoch.current + (currentToken ? 0 : 1) };
        if (!nativeMode || (currentToken && gateway.state === 'unavailable')) voteSession.noteDisconnected();
        else if (currentToken && gateway.state === 'connected') startVote(voteSession);
        syncVoting(voteSession);
      }
    }

    currentRoundRef.current = base;
    setCopyNote('');
    setRound(base);
    if (!live) setSelectedIndex(0);
    else if (!base.card) setSelectedIndex(null);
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
    const lossesBefore = scenario.id === 'fuse' ? 2 : 0;
    const draft = evaluateMatch({
      matchId: `${sessionId}-scenario-${scenario.id}`,
      won: scenario.won,
      scored,
      config: lockedConfig,
      consecutiveLossesBefore: lossesBefore,
      nowMs: Date.now(),
    });
    launchRoundFromDraft({
      label: scenario.label,
      source: 'scenario',
      participants: scored.scores,
      lockedConfig,
      scored,
      draft,
    });
  };

  const supplementContext = () => {
    const current = currentRoundRef.current;
    const currentLockedEnd = current?.source === 'snapshot' && current.card ? current.endedAtMs : undefined;
    const latest = Math.max(latestLockedEnd.current ?? -Infinity, currentLockedEnd ?? -Infinity);
    return {
      startedAtMs: sessionStartedAt.current,
      latestLockedEndMs: Number.isFinite(latest) ? latest : null,
      latestLockedEndKnown: current?.source === 'snapshot' && current.card
        ? currentLockedEnd !== undefined : latestLockedEndKnown.current,
      nowMs: Date.now(),
      matchIds: launchedIds.current,
    };
  };

  const importSnapshot = (snapshot: MatchSnapshot, fileName: string, mode: 'live' | 'replay' = 'replay') => {
    const current = currentRoundRef.current;
    if (current && !current.card && !(mode === 'live' && current.source === 'scenario')) return;
    if (mode === 'live' && launchedIds.current.has(snapshot.matchId)) {
      setIntakeError('该对局已计入本晚。');
      return;
    }
    const lockedConfig = config;
    const result = processMatchSnapshot({
      snapshot,
      config: lockedConfig,
      consecutiveLossesBefore: current?.source === 'snapshot' && current.card
        ? current.draft.nextConsecutiveLosses : consecutiveLosses,
      mode,
      supplementSession: snapshot.origin === 'lcu-history' && mode === 'live' ? supplementContext() : undefined,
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
    if (mode === 'live' && ourRefs.length === 5) setPlayers(ourRefs);
    launchRoundFromDraft({
      label: fileName,
      endedAtMs: snapshot.endedAtKnown !== false && Number.isFinite(Date.parse(snapshot.endedAt)) ? Date.parse(snapshot.endedAt) : undefined,
      source: mode === 'live' ? 'snapshot' : 'replay',
      participants: ourRefs,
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
            importSnapshotRef.current(res.snapshot, `实时结算 · ${res.snapshot.matchId}`, 'live');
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
      });
      if (res.snapshot && (res.status === 'collected' || res.eligibility?.reason === 'not_five_stack')) {
        importSnapshotRef.current(res.snapshot, `历史 #${gameId}`);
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
    const current = currentRoundRef.current;
    if (!current || current.card || !authorizeHostDecision(activeVoting, current.draft, decision, now)) return;
    if (activeVoting) syncVoting(activeVoting);
    setRound((prev) => {
      if (!prev || prev.card || prev.draft.matchId !== current.draft.matchId) return prev;
      return finalizeActiveRound(prev, decision, false, now);
    });
  };

  const resetSession = () => {
    setRound(null);
    currentRoundRef.current = null;
    roundCounter.current = 1;
    sessionStartedAt.current = Date.now();
    latestLockedEnd.current = null;
    latestLockedEndKnown.current = true;
    launchedIds.current.clear();
    setVotingState(null);
    setDeliveryNotes({});
    setRounds([]);
    setConsecutiveLosses(0);
    setSelectedIndex(null);
    setReceipts({});
    setCopyNote('');
    setIntakeError('');
    deliveredRoundRef.current.clear();
    votingSessionRef.current = null;
    voteBinding.current = null;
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

  const previewMode = selectedIndex === 0 && round && round.source !== 'snapshot' ? round.source : undefined;
  const previewing = previewMode !== undefined;
  const selectedCard: VerdictCard | null = previewing ? round?.card ?? null :
    rounds.find((item) => item.index === selectedIndex)?.card ?? null;
  const canHostDecide = hostCanDecide(votingSessionRef.current);
  const arbitrating = isRoundArbitrating(round);
  const plainText = selectedCard ? verdictToPlainText(selectedCard, { mode: previewMode }) : '';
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
          <button type="button" className="btn btn--ghost btn--small" onClick={resetSession} disabled={arbitrating}>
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
              canHostDecide={canHostDecide}
              votingState={votingState}
              deliveryNote={round ? deliveryNotes[round.index] ?? round.deliveryNote : ''}
              canRecordReplay={Boolean(round?.source === 'replay' && lastCollectedSnapshot &&
                canSupplementLiveMatch(lastCollectedSnapshot, supplementContext()))}
              onRecordReplay={() => {
                if (currentRoundRef.current?.source === 'replay' && lastCollectedSnapshot) {
                  importSnapshot(lastCollectedSnapshot, round?.label ?? '补录对局', 'live');
                }
              }}
              onSelectReplay={() => setSelectedIndex(0)}
              lastSnapshot={lastCollectedSnapshot}
              onLoadRecentHistory={loadRecentHistory}
              onCollectHistoryMatch={collectHistoryMatch}
              onStartScenario={startScenario}
              onImportSnapshot={(snapshot, label) => importSnapshot(asJsonReplay(snapshot), label)}
              onDecision={decide}
              onSelectRound={setSelectedIndex}
            />
          )}
          {tab === 'settings' && (
            <SettingsPanel config={config} players={players} locked={arbitrating}
              onApply={(next) => applyRoundSettings(currentRoundRef.current, next, setConfig)} />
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
              <h2>{previewMode === 'scenario' ? '演练判决' : previewing ? '复盘判决' : '唯一最终判决书'}</h2>
            </div>
            <span className={`badge ${config.kook ? 'badge--gold' : 'badge--quiet'}`}>
              {previewMode === 'scenario' ? '仅供演练' : previewing ? '仅供复盘' : config.kook ? '自动直推' : '剪贴板模式'}
            </span>
          </div>
          <TicketCard
            card={selectedCard}
            previewMode={previewMode}
            deliveryNote={previewing ? round?.deliveryNote :
              selectedIndex === null ? '' : deliveryNotes[selectedIndex] ?? '正在交付…'}
          />

          <section className="inspector__section">
            <div className="card__head">
              <h3>剪贴板纯文本</h3>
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
              disabled={!canHostDecide}
            >
              维持默认
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}
