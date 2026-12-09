import { useEffect, useState } from 'react';
import { AppConfigSchema, type AppConfig, type ArbitrationDecision, type NightAmounts, type VerdictCard } from '../shared';
import { StartupPanel } from './components/StartupPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { VerdictDesk } from './components/VerdictDesk';
import { LedgerPanel } from './components/LedgerPanel';
import { TicketCard } from './components/TicketCard';
import {
  buildArbitrationRequest,
  buildVerdictCard,
  cardToPlainText,
  effectiveScenario,
  findScenario,
  formatYuan,
  type DemoRound,
  type LockedRound,
} from './mock/adapter';

type Tab = 'desk' | 'settings' | 'ledger';

const NAV: { id: Tab; label: string }[] = [
  { id: 'desk', label: '赛后裁判台' },
  { id: 'settings', label: '设置' },
  { id: 'ledger', label: '今晚总账单' },
];

function finalizeRound(prev: DemoRound, decision: ArbitrationDecision, timeout: boolean): DemoRound {
  if (prev.card) return prev;
  const config = prev.lockedConfig;
  const card = buildVerdictCard(prev.scenario, {
    decision,
    amounts: config.amounts,
    features: config.features,
    matchId: `demo-round-${String(prev.index).padStart(3, '0')}`,
    timeout,
  });
  const note = timeout
    ? prev.request?.kind === 'exemption'
      ? '5 分钟超时：未指定豁免人，按不豁免锁定。'
      : '5 分钟超时：未获 4/4 全票，按 0 元免单锁定。'
    : decision.kind === 'exemptPlayer'
      ? 'MVP 豁免牌已使用，奖池直接扣减，其余付款人不补差价。'
      : decision.kind === 'unanimousApproval'
        ? '4/4 全票通过，按通过方案锁定。'
        : '维持默认方案并锁定（每局最多 1 次表决）。';
  return { ...prev, card, deadline: null, note };
}

export function App() {
  const [config, setConfig] = useState<AppConfig>(() => AppConfigSchema.parse({}));
  const [phase, setPhase] = useState<'startup' | 'app'>('startup');
  const [tab, setTab] = useState<Tab>('desk');
  const [round, setRound] = useState<DemoRound | null>(null);
  const [roundCounter, setRoundCounter] = useState(1);
  const [rounds, setRounds] = useState<LockedRound[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [receipts, setReceipts] = useState<Record<string, number | null>>({});
  const [copyNote, setCopyNote] = useState('');

  // 5 分钟倒计时：只作用于尚未锁定的仲裁局，超时按共享规则自动出卡；本局额度与配置已在开局时锁定。
  useEffect(() => {
    if (!round || round.card || round.deadline === null) return;
    const deadline = round.deadline;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRound((prev) => {
        if (!prev || prev.card || prev.deadline !== deadline) return prev;
        return left > 0
          ? prev.secondsLeft === left ? prev : { ...prev, secondsLeft: left }
          : finalizeRound(prev, { kind: 'useDefault' }, true);
      });
    };
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [round?.deadline, round?.card]);

  // 卡片一经锁定即刻写入本晚记录，金额与卡片同源，无二次改账。
  useEffect(() => {
    if (!round?.card) return;
    const { card, index } = round;
    setRounds((prev) => prev.some((item) => item.index === index) ? prev : [...prev, { index, card }]);
    setSelectedIndex(index);
  }, [round?.card, round?.index]);

  const confirmAmounts = (amounts: NightAmounts) => {
    setConfig((prev) => ({ ...prev, amounts }));
    setPhase('app');
    setTab('desk');
  };

  const startScenario = (id: string) => {
    if (round && !round.card) {
      if (round.deadline !== null && Date.now() >= round.deadline) {
        setRound(finalizeRound(round, { kind: 'useDefault' }, true));
      }
      return;
    }
    const lockedConfig = config;
    const scenario = findScenario(id);
    const request = buildArbitrationRequest(effectiveScenario(scenario, lockedConfig.features));
    const needsArbitration = request !== null && (request.kind === 'unanimousVote' || lockedConfig.features.mvpExemption);
    const index = roundCounter;
    setRoundCounter(index + 1);
    const base: DemoRound = {
      index,
      scenario,
      lockedConfig,
      request: needsArbitration ? request : null,
      card: null,
      secondsLeft: needsArbitration ? 300 : 0,
      deadline: needsArbitration ? Date.now() + 300_000 : null,
      note: request && !needsArbitration ? 'MVP 豁免权已关闭，跳过仲裁，按默认账单锁定。' : '',
    };
    setRound(needsArbitration ? base : finalizeRound(base, { kind: 'useDefault' }, false));
  };

  const decide = (decision: ArbitrationDecision) => {
    setRound((prev) => {
      if (!prev || prev.card) return prev;
      // 倒计时归零后的任何点击都按超时锁定，不再改动本局账单。
      if (prev.deadline !== null && Date.now() >= prev.deadline) {
        return finalizeRound(prev, { kind: 'useDefault' }, true);
      }
      return finalizeRound(prev, decision, false);
    });
  };

  const resetDemo = () => {
    setRound(null);
    setRoundCounter(1);
    setRounds([]);
    setSelectedIndex(null);
    setReceipts({});
    setCopyNote('');
    setTab('desk');
  };

  const selectedCard: VerdictCard | null = rounds.find((item) => item.index === selectedIndex)?.card ?? null;
  const arbitrating = Boolean(round && !round.card);
  const plainText = selectedCard ? cardToPlainText(selectedCard) : '';
  const reportedYuan = Object.values(receipts).reduce<number>((sum, fen) => sum + (fen ?? 0), 0) / 100;
  const dueYuan = rounds.reduce((sum, item) => sum + item.card.totalPoolYuan, 0);

  const copyText = async () => {
    if (!plainText) return;
    try {
      await navigator.clipboard.writeText(plainText);
      setCopyNote('已复制最终卡纯文本到系统剪贴板（仅剪贴板，无网络请求）。');
    } catch {
      setCopyNote('剪贴板不可用，请直接选中下方文本框手动复制。');
    }
  };

  if (phase === 'startup') {
    return <StartupPanel config={config} onConfirm={confirmAmounts} />;
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar__left">
          <div className="brandmark brandmark--small">RR</div>
          <span className="topbar__path">峡谷红包局 <em>/</em> {NAV.find((item) => item.id === tab)?.label}</span>
        </div>
        <div className="topbar__right">
          <span className="badge badge--quiet">演示会话 · 无 LCU / KOOK 请求</span>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => setPhase('startup')}
            disabled={arbitrating}
            title={arbitrating ? '本局仲裁中，额度与配置已锁定' : undefined}
          >回到启动定额</button>
          <button type="button" className="btn btn--ghost btn--small" onClick={resetDemo}>重置演示</button>
        </div>
      </header>

      <div className="shell__body">
        <aside className="rail" aria-label="会话导航">
          <div className="rail__brand">
            <span className="eyebrow">DESK REFEREE</span>
            <strong>赛后裁判台</strong>
            <small>T06A · 交互原型</small>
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
          {arbitrating && <p className="rail__hint" role="status">本局仲裁中，额度与配置已锁定；结束或超时后才能修改。</p>}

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
              <li className={round ? 'is-active' : ''}>选择模拟赛况</li>
              <li className={round && !round.card && round.request ? 'is-active' : ''}>5 分钟仲裁</li>
              <li className={selectedCard ? 'is-active' : ''}>锁定最终卡</li>
              <li className={tab === 'ledger' ? 'is-active' : ''}>收队总账单</li>
            </ol>
          </section>

          <p className="rail__redline">国服 ACE 红线：纯只读、零游戏内 Overlay、零写入操作；本原型不接触任何真实进程。</p>
        </aside>

        <main className="workspace" id="main-content">
          {tab === 'desk' && (
            <VerdictDesk
              config={config}
              round={round}
              rounds={rounds}
              selectedIndex={selectedIndex}
              onStart={startScenario}
              onDecision={decide}
              onSelectRound={setSelectedIndex}
            />
          )}
          {tab === 'settings' && <SettingsPanel config={config} onApply={setConfig} />}
          {tab === 'ledger' && (
            <LedgerPanel
              rounds={rounds}
              receipts={receipts}
              onReceipt={(playerId, fen) => setReceipts((prev) => ({ ...prev, [playerId]: fen }))}
            />
          )}
        </main>

        <aside className="inspector" aria-label="KOOK 最终卡模拟预览">
          <div className="inspector__head">
            <div>
              <p className="eyebrow">KOOK / CARD PREVIEW</p>
              <h2>最终卡 · 仅模拟</h2>
            </div>
            <span className="badge badge--gold">未发送请求</span>
          </div>
          <p className="inspector__lead">每局只向频道出现一张最终判决书；下方是本会话已锁定卡的记分票样式预览。</p>

          <TicketCard card={selectedCard} />

          <section className="inspector__section">
            <div className="card__head">
              <h3>剪贴板纯文本</h3>
              <span className="mono">FALLBACK</span>
            </div>
            <textarea className="copytext mono" readOnly value={plainText} aria-label="最终卡纯文本" placeholder="锁定最终卡后生成纯文本" rows={8} />
            <div className="inspector__actions">
              <button type="button" className="btn btn--ghost btn--small" onClick={copyText} disabled={!selectedCard || !config.copyToClipboard}>
                复制文本
              </button>
              <span className="inspector__hint">{config.copyToClipboard ? '仅写系统剪贴板' : '剪贴板保底已在设置中关闭'}</span>
            </div>
            {copyNote && <p className="notice" role="status">{copyNote}</p>}
          </section>

          <section className="inspector__section inspector__summary">
            <div className="card__head">
              <h3>本晚流水摘要</h3>
              <span className="mono">{rounds.length} ROUNDS</span>
            </div>
            <div className="summarygrid">
              <div><span>应发（已锁定卡）</span><strong className="mono">¥ {formatYuan(dueYuan)}</strong></div>
              <div><span>已上报实际收款</span><strong className="mono">¥ {formatYuan(reportedYuan)}</strong></div>
            </div>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setTab('ledger')}>查看收队总账单 →</button>
          </section>
        </aside>
      </div>
    </div>
  );
}
