export { scoreMatch, normalizeTeamScores, type ScoringOptions } from './engine';
export {
  DEFAULT_ROLE_WEIGHTS,
  resolveRoleWeights,
  type RoleWeightTable,
  type ScoringMetricKey,
} from './weights';
export {
  analyzeTimeline,
  formatMatchClock,
  interpolateParticipantPosition,
  interpolateTeamGold,
  isParticipantAliveAt,
  ISOLATED_DEATH_MIN_MS,
  ISOLATED_DEATH_CONSEQUENCE_WINDOW_MS,
  DEFAULT_ISOLATED_DISTANCE,
  type TimelineAnalysis,
  type TimelineAnalysisOptions,
} from './timeline';
