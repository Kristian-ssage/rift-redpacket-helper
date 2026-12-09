/**
 * T07 · 国服五排字段核对与前 10 场五路权重校准工具。
 *
 * 用法：
 *   npx tsx scripts/calibrate/calibrate.ts [json文件或目录]
 * 默认读取 fixtures/private/*.json；若目录为空则使用 src/shared/mock-match.json 演练。
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROLES, type AppConfig, type MatchSnapshot, type Role } from '../../src/shared';
import { DEFAULT_ROLE_WEIGHTS, resolveRoleWeights, scoreMatch } from '../../src/scoring';

const MAX_SR_COORD = 15_500;

export interface MatchAuditReport {
  matchId: string;
  ok: boolean;
  ourRolesComplete: boolean;
  enemyRolesComplete: boolean;
  challengesCoverage: number;
  timelineFrameCount: number;
  outOfBoundsCoords: number;
  warnings: string[];
}

export interface RoleCalibrationStat {
  role: Role;
  matches: number;
  meanScore: number;
  driftFrom100: number;
  minScore: number;
  maxScore: number;
}

export interface CalibrationReport {
  matchCount: number;
  audits: MatchAuditReport[];
  roleStats: RoleCalibrationStat[];
  /** 针对偏离均值 > 3 分的分路给出温和权重缩放建议（可直接写入 AppConfig.roleWeights）。 */
  suggestedRoleWeights: NonNullable<AppConfig['roleWeights']>;
}

export function auditMatchFixture(match: MatchSnapshot): MatchAuditReport {
  const warnings: string[] = [];
  const ourTeam = match.players.filter((p) => p.teamId === match.ourTeamId);
  const enemyTeam = match.players.filter((p) => p.teamId !== match.ourTeamId);

  const ourRolesComplete = new Set(ourTeam.map((p) => p.role).filter(Boolean)).size === 5;
  const enemyRolesComplete = new Set(enemyTeam.map((p) => p.role).filter(Boolean)).size === 5;
  if (!ourRolesComplete) warnings.push('我方 teamPosition 分路不完整（不足 5 路）');
  if (!enemyRolesComplete) warnings.push('敌方 teamPosition 分路不完整（不足 5 路）');

  const withChallenges = match.players.filter(
    (p) => p.stats.challenges !== null && Object.keys(p.stats.challenges).length > 0,
  ).length;
  const challengesCoverage = match.players.length > 0 ? withChallenges / match.players.length : 0;
  if (challengesCoverage < 1) {
    warnings.push(`challenges 覆盖率 ${(challengesCoverage * 100).toFixed(0)}%，建议检查 SGP 降级字段`);
  }

  let timelineFrameCount = 0;
  let outOfBoundsCoords = 0;
  if (!match.timeline) {
    warnings.push('时间轴为空（timeline=null），无法验证孤身脱节坐标精度');
  } else {
    timelineFrameCount = match.timeline.frames.length;
    for (const frame of match.timeline.frames) {
      for (const p of frame.participants) {
        if (!p.position) continue;
        if (
          p.position.x < 0 ||
          p.position.y < 0 ||
          p.position.x > MAX_SR_COORD ||
          p.position.y > MAX_SR_COORD
        ) {
          outOfBoundsCoords += 1;
        }
      }
    }
    if (outOfBoundsCoords > 0) {
      warnings.push(`发现 ${outOfBoundsCoords} 个超出召唤师峡谷范围的坐标点`);
    }
  }

  return {
    matchId: match.matchId,
    ok: warnings.length === 0,
    ourRolesComplete,
    enemyRolesComplete,
    challengesCoverage,
    timelineFrameCount,
    outOfBoundsCoords,
    warnings,
  };
}

export function calibrateRoleWeights(
  matches: MatchSnapshot[],
  currentWeights?: AppConfig['roleWeights'],
): CalibrationReport {
  const audits = matches.map(auditMatchFixture);
  const scoresByRole = new Map<Role, number[]>(ROLES.map((role) => [role, []]));

  for (const match of matches) {
    const scored = scoreMatch(match, { roleWeights: currentWeights });
    for (const item of scored.scores) {
      scoresByRole.get(item.role)?.push(item.normalizedScore);
    }
  }

  const baseWeights = resolveRoleWeights(currentWeights ?? (DEFAULT_ROLE_WEIGHTS as AppConfig['roleWeights']));
  const suggestedRoleWeights = {} as NonNullable<AppConfig['roleWeights']>;
  const roleStats: RoleCalibrationStat[] = ROLES.map((role) => {
    const list = scoresByRole.get(role) ?? [];
    const meanScore =
      list.length > 0 ? Math.round((list.reduce((s, v) => s + v, 0) / list.length) * 10) / 10 : 100;
    const driftFrom100 = Math.round((meanScore - 100) * 10) / 10;

    // 当某分路样本 >= 3 且持续偏离 100 分超过 3 分时，温和回调该路核心指标权重（单次最多 ±15%）
    const factor =
      list.length >= 3 && Math.abs(driftFrom100) > 3
        ? Math.max(0.85, Math.min(1.15, 1 - driftFrom100 / 100))
        : 1;
    const tuned: Record<string, number> = {};
    for (const [metric, weight] of Object.entries(baseWeights[role])) {
      tuned[metric] = Math.round(weight * factor * 1000) / 1000;
    }
    suggestedRoleWeights[role] = tuned;

    return {
      role,
      matches: list.length,
      meanScore,
      driftFrom100,
      minScore: list.length > 0 ? Math.min(...list) : 100,
      maxScore: list.length > 0 ? Math.max(...list) : 100,
    };
  });

  return {
    matchCount: matches.length,
    audits,
    roleStats,
    suggestedRoleWeights,
  };
}

async function loadMatchesFromTarget(targetPath: string): Promise<MatchSnapshot[]> {
  if (targetPath.endsWith('.json')) {
    const raw = await readFile(targetPath, 'utf8');
    return [JSON.parse(raw) as MatchSnapshot];
  }
  const files = (await readdir(targetPath)).filter((name) => name.endsWith('.json')).sort();
  const matches: MatchSnapshot[] = [];
  for (const file of files) {
    const raw = await readFile(path.join(targetPath, file), 'utf8');
    matches.push(JSON.parse(raw) as MatchSnapshot);
  }
  return matches;
}

async function main(): Promise<void> {
  const arg = process.argv[2];
  let matches: MatchSnapshot[] = [];
  let sourceLabel = '';

  if (arg) {
    const resolved = path.resolve(process.cwd(), arg);
    matches = await loadMatchesFromTarget(resolved);
    sourceLabel = resolved;
  } else {
    const privateDir = path.resolve(process.cwd(), 'fixtures', 'private');
    try {
      matches = await loadMatchesFromTarget(privateDir);
      sourceLabel = privateDir;
    } catch {
      matches = [];
    }
    if (matches.length === 0) {
      const mockPath = path.resolve(process.cwd(), 'src', 'shared', 'mock-match.json');
      matches = await loadMatchesFromTarget(mockPath);
      sourceLabel = `${mockPath}（默认演练样本）`;
    }
  }

  const report = calibrateRoleWeights(matches);
  console.log(`=== 峡谷红包局 · 五路权重校准与字段核对（共 ${report.matchCount} 场）===`);
  console.log(`数据源: ${sourceLabel}\n`);

  for (const audit of report.audits) {
    console.log(
      `- [${audit.ok ? 'PASS' : 'WARN'}] ${audit.matchId} | 分路完整=${audit.ourRolesComplete && audit.enemyRolesComplete} | challenges=${(audit.challengesCoverage * 100).toFixed(0)}% | 时间轴帧=${audit.timelineFrameCount}`,
    );
    for (const warning of audit.warnings) {
      console.log(`    ! ${warning}`);
    }
  }

  console.log('\n五路均分统计：');
  for (const stat of report.roleStats) {
    const sign = stat.driftFrom100 >= 0 ? '+' : '';
    console.log(
      `  ${stat.role.padEnd(7)} | 场次=${stat.matches} | 均分=${stat.meanScore.toFixed(1)} (${sign}${stat.driftFrom100.toFixed(1)}) | 区间=[${stat.minScore.toFixed(1)}, ${stat.maxScore.toFixed(1)}]`,
    );
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
