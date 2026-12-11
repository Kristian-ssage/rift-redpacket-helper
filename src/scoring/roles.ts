import { ROLES, type MatchPlayer, type Role } from '../shared';

export function resolveTeamRoles(
  players: MatchPlayer[], overrides?: Partial<Record<string, Role>>,
): Map<MatchPlayer, Role> {
  const resolved = new Map<MatchPlayer, Role>();
  const free = new Set<Role>(ROLES);
  const assign = (player: MatchPlayer, role: Role) => {
    resolved.set(player, role);
    free.delete(role);
  };
  const unassigned = () => players.filter((p) => !resolved.has(p));
  const authoritative = (p: MatchPlayer) =>
    p.roleSource === 'teamPosition' || p.roleSource === 'individualPosition' || p.roleSource === 'eog';
  const legacyDistorted = ROLES.some((role) =>
    players.filter((p) => p.role === role && (p.roleSource === 'legacyLane' || p.roleSource === undefined)).length >= 3);
  const explicit = players.filter((p) => overrides?.[p.playerId] !== undefined);
  if (new Set(explicit.map((p) => overrides![p.playerId])).size !== explicit.length) return resolved;

  for (const p of explicit) assign(p, overrides![p.playerId]!);
  for (const role of free) {
    const candidates = unassigned().filter((p) => p.role === role && authoritative(p));
    if (candidates.length === 1) assign(candidates[0]!, role);
  }
  for (const role of free) {
    if (legacyDistorted && role !== 'BOTTOM') continue;
    const candidates = unassigned().filter((p) => p.role === role);
    if (candidates.length === 1) assign(candidates[0]!, role);
  }

  if (free.has('JUNGLE') && unassigned().length > 1 && players.every((p) => p.stats.neutralMinionsKilled != null)) {
    const jungle = unassigned().find((p) => p.stats.neutralMinionsKilled! >= 15 &&
      players.every((other) => other === p || p.stats.neutralMinionsKilled! >= 2 * other.stats.neutralMinionsKilled!));
    if (jungle) assign(jungle, 'JUNGLE');
  }

  const remaining = unassigned();
  if (free.has('UTILITY') && remaining.length >= 2) {
    const supports = remaining.filter((p) => remaining.every((other) => {
      if (p === other) return true;
      const { minionsKilled, visionScore } = p.stats;
      return minionsKilled != null && other.stats.minionsKilled != null &&
        visionScore != null && other.stats.visionScore != null &&
        minionsKilled + 15 <= other.stats.minionsKilled * 0.65 &&
        visionScore >= other.stats.visionScore * 1.2 + 3;
    }));
    if (supports.length === 1) {
      const support = supports[0]!;
      assign(support, 'UTILITY');
      const bot = remaining.filter((p) => p !== support && (p.role === 'BOTTOM' || p.role === 'UTILITY'));
      if (free.has('BOTTOM') && bot.length === 1 && (support.role === 'BOTTOM' || support.role === 'UTILITY')) {
        assign(bot[0]!, 'BOTTOM');
      }
    }
  }
  if (free.size === 1 && unassigned().length === 1) assign(unassigned()[0]!, [...free][0]!);
  return resolved;
}
