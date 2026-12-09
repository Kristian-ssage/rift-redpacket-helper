import { useState, type FormEvent } from 'react';
import { AppConfigSchema, ROLES, type AppConfig } from '../../shared';
import { OUR_PLAYERS, ROLE_LABELS } from '../mock/adapter';

const PLACEHOLDER_CHANNEL = '0000000000000000';
const PLACEHOLDER_TOKEN = 'DEMO-ONLY-PLACEHOLDER';
const PLACEHOLDER_IDS = OUR_PLAYERS.map((_, index) => `900000000000000${index + 1}`);

const SWITCHES: { key: keyof AppConfig['features']; label: string; hint: string }[] = [
  { key: 'mvpExemption', label: 'MVP 豁免权', hint: '带飞局最高分持 1 张豁免牌' },
  { key: 'highlightImmunity', label: '高光免死金牌', hint: '五杀 / 落后抢龙保底安全区' },
  { key: 'losingStreakFuse', label: '3 连跪熔断', hint: '连输 3 局切和平发育模式' },
];

interface Props {
  config: AppConfig;
  onApply: (config: AppConfig) => void;
}

interface Draft {
  channelId: string;
  botToken: string;
  mapping: Record<string, string>;
  features: AppConfig['features'];
  copyToClipboard: boolean;
}

const toDraft = (config: AppConfig): Draft => ({
  channelId: config.kook?.channelId ?? PLACEHOLDER_CHANNEL,
  botToken: config.kook?.botToken ?? PLACEHOLDER_TOKEN,
  mapping: Object.fromEntries(OUR_PLAYERS.map((player, index): [string, string] => [
    player.playerId,
    config.kook?.userIdsByPlayerId[player.playerId] ?? PLACEHOLDER_IDS[index] ?? '',
  ])),
  features: { ...config.features },
  copyToClipboard: config.copyToClipboard,
});

export function SettingsPanel({ config, onApply }: Props) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(config));
  const [showToken, setShowToken] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  const fillPlaceholders = () => {
    setDraft((current) => ({
      ...current,
      channelId: PLACEHOLDER_CHANNEL,
      botToken: PLACEHOLDER_TOKEN,
      mapping: Object.fromEntries(OUR_PLAYERS.map((player, index): [string, string] => [player.playerId, PLACEHOLDER_IDS[index] ?? ''])),
    }));
    setErrors([]);
    setNotice('已填入演示占位值，仅存在于当前会话内存。');
  };

  const apply = (event: FormEvent) => {
    event.preventDefault();
    const candidate = {
      ...config,
      features: draft.features,
      copyToClipboard: draft.copyToClipboard,
      kook: {
        botToken: draft.botToken,
        channelId: draft.channelId,
        userIdsByPlayerId: draft.mapping,
      },
    };
    const result = AppConfigSchema.safeParse(candidate);
    if (!result.success) {
      setNotice('');
      setErrors(result.error.issues.map((issue) => `${issue.path.join('.') || 'config'}：${issue.message}`));
      return;
    }
    setErrors([]);
    setNotice('已通过 AppConfigSchema 校验并应用到当前演示会话（不写入磁盘、不发起请求）。');
    onApply(result.data);
  };

  return (
    <section className="panel" aria-labelledby="settings-title">
      <div className="panel__head">
        <div>
          <p className="eyebrow">CONFIG / DEMO SESSION</p>
          <h2 id="settings-title">设置 · 仅当前演示会话</h2>
        </div>
        <span className="badge badge--warn">占位数据 · 勿填真实凭据</span>
      </div>

      <div className="callout callout--warn" role="note">
        <strong>仅模拟，不落盘、不外发。</strong> KOOK 频道、Token 与 5 人 ID 映射全部使用占位值，改动只保存在当前页面内存；本原型不调用 KOOK API，也不会持久化任何凭据。请勿粘贴真实 Bot Token 或队友真实 KOOK ID。
      </div>

      <form className="settings" onSubmit={apply} noValidate>
        <div className="settings__grid">
          <fieldset className="fieldset">
            <legend>KOOK 通道（占位）</legend>
            <label className="field">
              <span>Channel ID</span>
              <input
                className="mono"
                value={draft.channelId}
                onChange={(event) => setDraft({ ...draft, channelId: event.target.value })}
                aria-label="KOOK 频道 ID（占位）"
                placeholder="纯数字占位"
              />
            </label>
            <label className="field">
              <span>Bot Token（掩码 · 占位）</span>
              <input
                className="mono"
                type={showToken ? 'text' : 'password'}
                value={draft.botToken}
                onChange={(event) => setDraft({ ...draft, botToken: event.target.value })}
                aria-label="KOOK Bot Token（掩码占位）"
                placeholder="DEMO-ONLY-PLACEHOLDER"
              />
            </label>
            <label className="checkline">
              <input type="checkbox" checked={showToken} onChange={(event) => setShowToken(event.target.checked)} />
              <span>显示占位 Token 明文</span>
            </label>
            <div className="maskpreview">
              <span>掩码展示</span>
              <code>{draft.botToken ? `${draft.botToken.slice(0, 2)}•••••••••••• (模拟)` : '未填写'}</code>
            </div>
            <button type="button" className="btn btn--ghost btn--small" onClick={fillPlaceholders}>填入演示占位值</button>
          </fieldset>

          <fieldset className="fieldset">
            <legend>游戏 ID ↔ KOOK 用户 ID（占位）</legend>
            <div className="mapping">
              {OUR_PLAYERS.map((player, index) => (
                <label className="field field--row" key={player.playerId}>
                  <span className="mapping__who">
                    <em className="mono">{ROLES[index] ?? 'TOP'}</em>
                    {player.displayName}
                    <small>{ROLE_LABELS[ROLES[index] ?? 'TOP']}</small>
                  </span>
                  <span className="mapping__arrow" aria-hidden="true">↔</span>
                  <input
                    className="mono"
                    value={draft.mapping[player.playerId] ?? ''}
                    onChange={(event) => setDraft({
                      ...draft,
                      mapping: { ...draft.mapping, [player.playerId]: event.target.value },
                    })}
                    aria-label={`${player.displayName} 的 KOOK 用户 ID（占位）`}
                    placeholder="纯数字占位"
                  />
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <fieldset className="fieldset">
          <legend>功能开关</legend>
          <div className="switches">
            {SWITCHES.map((item) => (
              <label className="switch" key={item.key}>
                <input
                  type="checkbox"
                  checked={draft.features[item.key]}
                  onChange={(event) => setDraft({
                    ...draft,
                    features: { ...draft.features, [item.key]: event.target.checked },
                  })}
                />
                <span className="switch__body">
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
                <span className="switch__state mono">{draft.features[item.key] ? 'ON' : 'OFF'}</span>
              </label>
            ))}
            <label className="switch">
              <input
                type="checkbox"
                checked={draft.copyToClipboard}
                onChange={(event) => setDraft({ ...draft, copyToClipboard: event.target.checked })}
              />
              <span className="switch__body">
                <strong>剪贴板纯文本保底</strong>
                <small>复制最终卡纯文本供手动转微信群</small>
              </span>
              <span className="switch__state mono">{draft.copyToClipboard ? 'ON' : 'OFF'}</span>
            </label>
          </div>
        </fieldset>

        {errors.length > 0 && (
          <ul className="errors" role="alert">
            {errors.map((error) => <li key={error}>{error}</li>)}
          </ul>
        )}
        {notice && <p className="notice" role="status">{notice}</p>}

        <div className="settings__actions">
          <button type="submit" className="btn btn--gold">应用（仅本会话）</button>
          <button type="button" className="btn btn--ghost" onClick={() => { setDraft(toDraft(config)); setErrors([]); setNotice('已还原为上次应用的配置。'); }}>还原</button>
        </div>
      </form>
    </section>
  );
}
