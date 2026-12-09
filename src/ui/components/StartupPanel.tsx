import { useState, type FormEvent } from 'react';
import { AppConfigSchema, type AppConfig, type NightAmounts } from '../../shared';

const FIELDS: { key: keyof NightAmounts; label: string; hint: string }[] = [
  { key: 'lightYuan', label: '微躺档', hint: '70~84 分 · 轻度付款' },
  { key: 'heavyYuan', label: '突破口档', hint: '< 70 分 · 单局封顶' },
  { key: 'atonementYuan', label: '战犯赎罪包', hint: '4 个包拼手气' },
  { key: 'consolationPerPlayerYuan', label: '安慰包 / 每人', hint: '其余 4 人各 1 包，共 4 包' },
];

interface Props {
  config: AppConfig;
  onConfirm: (amounts: NightAmounts) => void;
}

const toDraft = (amounts: NightAmounts): Record<keyof NightAmounts, string> => ({
  lightYuan: String(amounts.lightYuan),
  heavyYuan: String(amounts.heavyYuan),
  atonementYuan: String(amounts.atonementYuan),
  consolationPerPlayerYuan: String(amounts.consolationPerPlayerYuan),
});

export function StartupPanel({ config, onConfirm }: Props) {
  const [draft, setDraft] = useState(() => toDraft(config.amounts));
  const [errors, setErrors] = useState<string[]>([]);

  const restore = () => {
    setDraft(toDraft(AppConfigSchema.parse({}).amounts));
    setErrors([]);
  };

  const confirm = (event: FormEvent) => {
    event.preventDefault();
    const candidate = {
      lightYuan: Number(draft.lightYuan),
      heavyYuan: Number(draft.heavyYuan),
      atonementYuan: Number(draft.atonementYuan),
      consolationPerPlayerYuan: Number(draft.consolationPerPlayerYuan),
    };
    const result = AppConfigSchema.safeParse({ ...config, amounts: candidate });
    if (!result.success) {
      setErrors(result.error.issues.map((issue) => `${issue.path.join('.') || 'amounts'}：${issue.message}`));
      return;
    }
    setErrors([]);
    onConfirm(result.data.amounts);
  };

  return (
    <div className="startup">
      <header className="startup__top">
        <div className="brandmark">RR</div>
        <div>
          <p className="eyebrow">RIFT REDPACKET · DESK REFEREE</p>
          <h1>峡谷红包局结算助手</h1>
          <p className="startup__sub">赛后裁判台 · T06A 交互原型 · 全部数据仅模拟</p>
        </div>
        <span className="badge badge--quiet">纯只读红线 · 无 LCU / KOOK 请求</span>
      </header>

      <div className="startup__grid">
        <form className="startup__card" onSubmit={confirm} noValidate>
          <div className="startup__cardhead">
            <div>
              <h2>确认今晚金额</h2>
              <p>每次启动先确认一次；本次使用 {draft.lightYuan} / {draft.heavyYuan} / {draft.atonementYuan} / {draft.consolationPerPlayerYuan} 元，可临时微调。</p>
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

          {errors.length > 0 && (
            <ul className="errors" role="alert">
              {errors.map((error) => <li key={error}>{error}</li>)}
            </ul>
          )}

          <div className="startup__actions">
            <button type="button" className="btn btn--ghost" onClick={restore}>恢复默认</button>
            <button type="submit" className="btn btn--gold">确认并进入裁判台 →</button>
          </div>
        </form>

        <aside className="startup__aside">
          <section className="infoblock">
            <h3>今晚流程</h3>
            <ol className="steplist">
              <li>确认今晚金额</li>
              <li>选择一局模拟赛况</li>
              <li>5 分钟仲裁 / 直接锁定</li>
              <li>最终卡与收队总账单</li>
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
            <h3>原型边界</h3>
            <p>本页与后续所有页面均为演示会话内模拟：不读取游戏进程、不连接 LCU / SGP、不调用 KOOK API，配置不写入磁盘。设置页请勿填写真实凭据。</p>
          </section>
        </aside>
      </div>

      <footer className="startup__foot">
        <span>桌面端 · 仅房主一人开启</span>
        <span>5 分钟仲裁条为赛后普通桌面窗口，非游戏内 Overlay</span>
      </footer>
    </div>
  );
}
