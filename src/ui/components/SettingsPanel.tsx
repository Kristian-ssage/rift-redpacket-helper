import { useState, type FormEvent } from 'react';
import { AppConfigSchema, type AppConfig, type MatchPlayerRef } from '../../shared';

const SWITCHES: { key: keyof AppConfig['features']; label: string; hint: string }[] = [
  { key: 'mvpExemption', label: 'MVP 豁免权', hint: '带飞局最高分持 1 张豁免牌' },
  { key: 'highlightImmunity', label: '高光免死金牌', hint: '五杀 / 落后抢龙保底安全区' },
  { key: 'losingStreakFuse', label: '3 连跪熔断', hint: '连输 3 局切和平发育模式' },
];

interface Props {
  config: AppConfig;
  players: MatchPlayerRef[];
  locked?: boolean;
  onApply: (config: AppConfig) => boolean | void;
}

interface Draft {
  enableKook: boolean;
  channelId: string;
  botToken: string;
  mapping: Record<string, string>;
  features: AppConfig['features'];
  copyToClipboard: boolean;
  scoringVersion: NonNullable<AppConfig['scoringVersion']>;
}

const toDraft = (config: AppConfig, players: MatchPlayerRef[]): Draft => ({
  enableKook: Boolean(config.kook),
  channelId: config.kook?.channelId ?? '',
  botToken: config.kook?.botToken ?? '',
  mapping: Object.fromEntries(
    players.map((player): [string, string] => [
      player.playerId,
      config.kook?.userIdsByPlayerId[player.playerId] ?? '',
    ]),
  ),
  features: { ...config.features },
  copyToClipboard: config.copyToClipboard,
  scoringVersion: config.scoringVersion ?? 'v2',
});

export function SettingsPanel({ config, players, locked = false, onApply }: Props) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(config, players));
  const [showToken, setShowToken] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  const apply = (event: FormEvent) => {
    event.preventDefault();
    if (locked) return;
    let kook: AppConfig['kook'];
    if (draft.enableKook) {
      const mergedMapping: Record<string, string> = {
        ...(config.kook?.userIdsByPlayerId ?? {}),
      };
      for (const player of players) {
        const val = (draft.mapping[player.playerId] ?? '').trim();
        if (val) mergedMapping[player.playerId] = val;
        else delete mergedMapping[player.playerId];
      }
      kook = {
        botToken: draft.botToken.trim(),
        channelId: draft.channelId.trim(),
        userIdsByPlayerId: mergedMapping,
      };
    }

    const candidate = {
      ...config,
      features: draft.features,
      scoringVersion: draft.scoringVersion,
      copyToClipboard: draft.copyToClipboard,
      kook,
    };
    const result = AppConfigSchema.safeParse(candidate);
    if (!result.success) {
      setNotice('');
      setErrors(result.error.issues.map((issue) => `${issue.path.join('.') || 'config'}：${issue.message}`));
      return;
    }
    if (onApply(result.data) === false) {
      setNotice('仲裁进行中，配置已锁定');
      return;
    }
    setErrors([]);
    setNotice(
      draft.enableKook
        ? '已通过 AppConfigSchema 校验并生效（KOOK 推送已开启，历史小号映射已保留）。'
        : '已通过 AppConfigSchema 校验并生效（当前仅剪贴板保底，不向 KOOK 发起请求）。',
    );
  };

  return (
    <section className="panel" aria-labelledby="settings-title">
      <div className="panel__head">
        <div>
          <p className="eyebrow">CONFIG / KOOK & RULES</p>
          <h2 id="settings-title">设置 · KOOK 通道与规则开关</h2>
        </div>
        <span className={`badge ${draft.enableKook ? 'badge--gold' : 'badge--quiet'}`}>
          {draft.enableKook ? 'KOOK 直推启用' : '仅本地剪贴板保底'}
        </span>
      </div>

      <div className="callout" role="note">
        <strong>安全提示：</strong>Bot Token 仅保存在当前运行内存（严禁提交到 Git 仓库）；<code>Channel ID</code> 必须是<strong>文字频道 ID</strong>（非服务器 Guild ID）。修改本局 5 人映射时会自动保留历史大号/小号记录。
      </div>

      {locked && <p className="notice" role="status">仲裁进行中，配置已锁定</p>}
      <form className="settings" onSubmit={apply} noValidate>
        <div className="settings__grid">
          <fieldset className="fieldset">
            <legend>KOOK Bot 通道</legend>
            <label className="checkline">
              <input
                type="checkbox"
                checked={draft.enableKook}
                onChange={(event) => setDraft({ ...draft, enableKook: event.target.checked })}
              />
              <span>启用 KOOK 官方 Bot API 自动推送（关闭时仅使用剪贴板保底）</span>
            </label>
            <label className="field">
              <span>文字频道 Channel ID</span>
              <input
                className="mono"
                disabled={!draft.enableKook}
                value={draft.channelId}
                onChange={(event) => setDraft({ ...draft, channelId: event.target.value })}
                aria-label="KOOK 频道 ID"
                placeholder="纯数字文字频道 ID"
              />
            </label>
            <label className="field">
              <span>Bot Token（掩码保护）</span>
              <input
                className="mono"
                disabled={!draft.enableKook}
                type={showToken ? 'text' : 'password'}
                value={draft.botToken}
                onChange={(event) => setDraft({ ...draft, botToken: event.target.value })}
                aria-label="KOOK Bot Token"
                placeholder="1/xxxxx..."
              />
            </label>
            <label className="checkline">
              <input
                type="checkbox"
                disabled={!draft.enableKook}
                checked={showToken}
                onChange={(event) => setShowToken(event.target.checked)}
              />
              <span>临时显示 Token 明文</span>
            </label>
            <div className="maskpreview">
              <span>掩码预览</span>
              <code>{draft.botToken ? `${draft.botToken.slice(0, 2)}••••••••••••` : '未填写'}</code>
            </div>
          </fieldset>

          <fieldset className="fieldset">
            <legend>游戏账号 ↔ KOOK 用户 ID（房主兜底修改）</legend>
            <div className="mapping">
              {players.map((player) => (
                <label className="field field--row" key={player.playerId}>
                  <span className="mapping__who">
                    {player.displayName}
                  </span>
                  <span className="mapping__arrow" aria-hidden="true">↔</span>
                  <input
                    className="mono"
                    disabled={!draft.enableKook}
                    value={draft.mapping[player.playerId] ?? ''}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        mapping: { ...draft.mapping, [player.playerId]: event.target.value },
                      })
                    }
                    aria-label={`${player.displayName} 的 KOOK 用户 ID`}
                    placeholder="纯数字 KOOK ID"
                  />
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <fieldset className="fieldset">
          <legend>结算规则</legend>
          <label className="field">
            <span>离线复盘与校准预览版本（正式实时与补录固定使用 V2）</span>
            <select className="desk__history-select" value={draft.scoringVersion}
              onChange={(event) => setDraft({ ...draft, scoringVersion: event.target.value === 'v1' ? 'v1' : 'v2' })}>
              <option value="v2">V2 · 公平评分与证据门禁</option>
              <option value="v1">V1 · 仅用于回放</option>
            </select>
          </label>
          <div className="switches">
            {SWITCHES.map((item) => (
              <label className="switch" key={item.key}>
                <input
                  type="checkbox"
                  checked={draft.features[item.key]}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      features: { ...draft.features, [item.key]: event.target.checked },
                    })
                  }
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
                <small>出卡时同步复制纯文本供转微信群，KOOK 失败时自动回退</small>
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
          <button type="submit" className="btn btn--gold" disabled={locked}>保存并应用配置</button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setDraft(toDraft(config, players));
              setErrors([]);
              setNotice('已还原为上次应用的配置。');
            }}
          >
            还原
          </button>
        </div>
      </form>
    </section>
  );
}
