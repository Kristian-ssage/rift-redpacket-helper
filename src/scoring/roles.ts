import { ROLES, type MatchPlayer, type Role } from '../shared';

export function resolveTeamRoles(players: MatchPlayer[]): Map<MatchPlayer, Role> {
  const resolved = new Map<MatchPlayer, Role>();
  const free = new Set<Role>(ROLES);
  const assign = (player: MatchPlayer, role: Role) => {
    resolved.set(player, role);
    free.delete(role);
  };
  for (const role of ROLES) {
    const candidates = players.filter((p) => p.role === role);
    if (candidates.length === 1) assign(candidates[0]!, role);
  }
  const unassigned = () => players.filter((p) => !resolved.has(p));
  if (free.has('JUNGLE') && unassigned().length > 1) {
    const candidates = players.filter((p) => p.stats.neutralMinionsKilled != null);
    const jungle = candidates.find((p) => p.stats.neutralMinionsKilled! >= 15 &&
      candidates.every((other) => other === p ||
        p.stats.neutralMinionsKilled! >= 2 * other.stats.neutralMinionsKilled!));
    if (candidates.length === players.length && jungle && !resolved.has(jungle)) {
      assign(jungle, 'JUNGLE');
    }
  }

  const botPair = unassigned().filter((p) => p.role === 'BOTTOM' || p.role === 'UTILITY');
  const remaining = unassigned();
  const candidates = botPair.length === 2 ? botPair : remaining.length === 2 ? remaining : [];
  if (free.has('BOTTOM') && free.has('UTILITY') && candidates.length === 2) {
    const support = candidates.find((p) => {
      const other = candidates.find((o) => o !== p)!;
      const { minionsKilled, visionScore } = p.stats;
      return minionsKilled != null && other.stats.minionsKilled != null &&
        visionScore != null && other.stats.visionScore != null &&
        minionsKilled + 15 <= other.stats.minionsKilled * 0.65 &&
        visionScore >= other.stats.visionScore * 1.2 + 3;
    });
    if (support) {
      assign(support, 'UTILITY');
      assign(candidates.find((p) => p !== support)!, 'BOTTOM');
    }
  }
  if (free.size === 1 && unassigned().length === 1) assign(unassigned()[0]!, [...free][0]!);
  return resolved;
}
