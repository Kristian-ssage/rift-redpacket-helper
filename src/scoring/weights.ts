import type { AppConfig, Role } from '../shared';

export type ScoringMetricKey =
  | 'goldDiff'
  | 'xpDiff'
  | 'turretDamage'
  | 'damageTakenShare'
  | 'epicMonsterParticipation'
  | 'killParticipation'
  | 'damagePerGold'
  | 'damageToChampions'
  | 'damageShare'
  | 'survival'
  | 'visionScore'
  | 'crowdControlSeconds'
  | 'allySupport'
  | 'kda';

export type RoleWeightTable = Record<Role, Partial<Record<ScoringMetricKey, number>>>;

/**
 * PRD 4.1 五路默认权重模板（支持 T07 前 10 场校准微调覆盖）。
 * - 上单：对位经济/经验、推塔、承伤，低参团单带不吃亏
 * - 打野：史诗野怪控制、参团、视野与控制，弱化纯伤害
 * - 中单：对位压制、参团支援、伤害经济转化
 * - ADC：伤害占比、伤害经济比、存活与推塔
 * - 辅助：视野、控制、参团、治疗护盾，剥离输出权重
 */
export const DEFAULT_ROLE_WEIGHTS: RoleWeightTable = {
  TOP: {
    goldDiff: 0.25,
    xpDiff: 0.15,
    turretDamage: 0.22,
    damageTakenShare: 0.2,
    kda: 0.18,
  },
  JUNGLE: {
    epicMonsterParticipation: 0.32,
    killParticipation: 0.28,
    visionScore: 0.14,
    crowdControlSeconds: 0.12,
    kda: 0.14,
  },
  MIDDLE: {
    goldDiff: 0.2,
    killParticipation: 0.26,
    damagePerGold: 0.22,
    damageToChampions: 0.16,
    kda: 0.16,
  },
  BOTTOM: {
    damageShare: 0.3,
    damagePerGold: 0.24,
    survival: 0.18,
    turretDamage: 0.14,
    kda: 0.14,
  },
  UTILITY: {
    visionScore: 0.3,
    crowdControlSeconds: 0.24,
    killParticipation: 0.24,
    allySupport: 0.14,
    survival: 0.08,
  },
};

export function resolveRoleWeights(
  custom?: AppConfig['roleWeights'],
): Record<Role, Record<string, number>> {
  const result = {} as Record<Role, Record<string, number>>;
  for (const role of Object.keys(DEFAULT_ROLE_WEIGHTS) as Role[]) {
    const base = { ...(DEFAULT_ROLE_WEIGHTS[role] as Record<string, number>) };
    const override = custom?.[role];
    if (override) {
      for (const [metric, weight] of Object.entries(override)) {
        if (typeof weight === 'number' && Number.isFinite(weight) && weight >= 0) {
          base[metric] = weight;
        }
      }
    }
    result[role] = base;
  }
  return result;
}
