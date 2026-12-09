import { useState, type FormEvent } from 'react';
import { AppConfigSchema, ROLES, type AppConfig, type MatchPlayerRef, type NightAmounts } from '../../shared';
import { ROLE_LABELS } from '../mock/adapter';

const FIELDS: { key: keyof NightAmounts; label: string; hint: string }[] = [
  { key: 'lightYuan', label: '微躺档', hint: '70~84 分 · 轻度付款' },
  { key: 'heavyYuan', label: '突破口档', hint: '< 70 分 · 单局封顶' },
  { key: 'atonementYuan', label: '战犯赎罪包', hint: '4 个包拼手气' },
  { key: 'consolationPerPlayerYuan', label: '安慰包 / 每人', hint: '其余 4 人各 1 包，共 4 包' },
];

interface Props {
  config: AppConfig;
  players: MatchPlayerRef[];
  openingStatus: string;
  onConfirm: (amounts: NightAmounts, userIdsByPlayerId: Record<string, string>, sendOpeningCard: boolean) => void;
}

const toDraft = (amounts: NightAmounts): Record<keyof NightAmounts, string> => ({
  lightYuan: String(amounts.lightYuan),
  heavyYuan: String(amounts.heavyYuan),
  atonementYuan: String(amounts.atonementYuan),
  consolationPerPlayerYuan: String(amounts.consolationPerPlayerYuan),
});

export function StartupPanel({ config, players, openingStatus, onConfirm }: Props) {
  const [draft, setDraft] = useState(() => toDraft(config.amounts));
  const [bindings, setBindings] = useState<Record<string, string>>(() => ({
    ...(config.kook?.userIdsByPlayerId ?? {}),
  }));
  const [errors, setErrors] = useState<string[]>([]);

  const restore = () => {
    setDraft(toDraft(AppConfigSchema.parse({}).amounts));
    setErrors([]);
  };

  const validateAndSubmit = (sendOpeningCard: boolean) => {
    const candidate = {
      lightYuan: Number(draft.lightYuan),
      heavyYuan: Number(draft.heavyYuan),
      atonementYuan: Number(draft.atonementYuan),
      consolationPerPlayerYuan: Number(draft.consolationPerPlayerYuan),
    };
    const sanitizedBindings: Record<string, string> = {};
    for (const [playerId, rawId] of Object.entries(bindings)) {
      const trimmed = rawId.trim();
      if (!trimmed) continue;
      if (!/^\d+$/.test(trimmed)) {
        setErrors([`账号 ${playerId} 的 KOOK 用户 ID 必须为纯数字（留空表示待认领）`]);
        return;
      }
      sanitizedBindings[playerId] = trimmed;
    }

    const result = AppConfigSchema.safeParse({
      ...config,
      amounts: candidate,
      kook: config.kook ? { ...config.kook, userIdsByPlayerId: sanitizedBindings } : undefined,
    });
    if (!result.success) {
      setErrors(result.error.issues.map((issue) => `${issue.path.join('.') || 'amounts'}：${issue.message}`));
      return;
    }
    setErrors([]);
    onConfirm(result.data.amounts, sanitizedBindings, sendOpeningCard);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    validateAndSubmit(false);
  };

  const boundCount = players.filter((p) => /^\d+$/.test((bindings[p.playerId] ?? '').trim())).length;

  return (
    <div className="startup">
      <header className="startup__top">
        <div className="brandmark">RR</div>
        <div>
          <p className="eyebrow">RIFT REDPACKET · DESK REFEREE</p>
          <h1>峡谷红包局结算助手</h1>
          <p className="startup__sub">赛后裁判台 · 已接入五路评分、账单状态机与 KOOK 开盘/判决通知</p>
        </div>
        <span className="badge badge--quiet">
          {config.kook ? 'KOOK 通道已配置' : '本地模式 · 未配置 KOOK Token'}
        </span>
      </header>

      <div className="startup__grid">
        <form className="startup__card" onSubmit={handleSubmit} noValidate>
          <div className="startup__cardhead">
            <div>
              <h2>确认今晚金额 & 5 人账号绑定核对</h2>
              <p>每次启动先确认额度（{draft.lightYuan} / {draft.heavyYuan} / {draft.atonementYuan} / {draft.consolationPerPlayerYuan} 元），老号自动带出，换小号可在 KOOK 开盘卡自助认领或在此兜底修改。</p>
            </div>
          </div>

          <div className="amountgrid">
            {FIELDS.map((field) => (
              <label className="amountfield" key={field.key}>
                <span className="amountfield__label">{field.label}</span>
                <span className="amountfield__input">
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    value={draft[field.key]}
                    onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
                    aria-label={`${field.label}金额（元）`}
                  />
                  <em>元</em>
                </span>
                <span className="amountfield__hint">{field.hint}</span>
              </label>
            ))}
          </div>

          <div className="startup__defaultline">
            <span>默认档位（微躺 / 突破口 / 赎罪 / 安慰，元），点「恢复默认」可还原</span>
            <span className="mono">2 / 5 / 5 / 1</span>
          </div>

          <fieldset className="fieldset fieldset--compact" style={{ marginTop: 16 }}>
            <legend>5 人账号绑定核对（已绑 {boundCount}/5 · 留空则发卡待自助认领）</legend>
            <div className="mapping">
              {players.map((player, index) => (
                <label className="field field--row" key={player.playerId}>
                  <span className="mapping__who">
                    <em className="mono">{ROLES[index] ?? 'TOP'}</em>
                    {player.displayName}
                    <small>{ROLE_LABELS[ROLES[index] ?? 'TOP']}</small>
                  </span>
                  <span className="mapping__arrow" aria-hidden="true">↔</span>
                  <input
                    className="mono"
                    value={bindings[player.playerId] ?? ''}
                    onChange={(event) =>
                      setBindings({ ...bindings, [player.playerId]: event.target.value })
                    }
                    placeholder="待 KOOK 自助认领（可填数字 ID 兜底）"
                    aria-label={`${player.displayName} 的 KOOK 用户 ID`}
                  />
                </label>
              ))}
            </div>
          </fieldset>

          {errors.length > 0 && (
            <ul className="errors" role="alert">
              {errors.map((error) => <li key={error}>{error}</li>)}
            </ul>
          )}
          {openingStatus && <p className="notice" role="status">{openingStatus}</p>}

          <div className="startup__actions">
            <button type="button" className="btn btn--ghost" onClick={restore}>恢复默认</button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => validateAndSubmit(true)}
              disabled={!config.kook}
              title={config.kook ? '发送交互式 KOOK 开盘公告 & 小号认领卡' : '请先进入设置页配置 KOOK Bot Token 与频道 ID'}
            >
              开盘发群并进入
            </button>
            <button type="submit" className="btn btn--gold">确认并进入裁判台 →</button>
          </div>
        </form>

        <aside className="startup__aside">
          <section className="infoblock">
            <h3>今晚流程</h3>
            <ol className="steplist">
              <li>确认今晚金额与 5 人账号归属（可选一键发 KOOK 开盘认领卡）</li>
              <li>赛后自动采集或导入对局 JSON，实时五路评分与孤身脱节判定</li>
              <li>5 分钟 KOOK 投票 / 桌面兜底仲裁或常规局直接锁定</li>
              <li>唯一最终卡推送 KOOK + 散场一键总账单</li>
            </ol>
          </section>
          <section className="infoblock">
            <h3>四条防扯皮死规则</h3>
            <ul className="rulelist">
              <li>固定整数档位，统一拼手气</li>
              <li>缺收款 / 付款任一侧即归零</li>
              <li>豁免直接缩奖池，其余人不补差价</li>
              <li>表决场景 5 分钟超时一律 0 元</li>
            </ul>
          </section>
          <section className="infoblock infoblock--note">
            <h3>ACE 安全红线</h3>
            <p>100% 纯只读连大厅进程，严禁触碰对局进程或内存；5 分钟迷你仲裁悬浮条仅在赛后以普通桌面窗展示，非游戏内 Overlay。</p>
          </section>
        </aside>
      </div>

      <footer className="startup__foot">
        <span>桌面端 · 仅房主一人开启</span>
        <span>支持一人多号（puuid → KOOK user_id）自动记忆与总账单合并</span>
      </footer>
    </div>
  );
}
