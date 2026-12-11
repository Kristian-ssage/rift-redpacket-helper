import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import sample from '../shared/mock-match.json';
import type { MatchSnapshot } from '../shared';
import { scoreMatch } from '../scoring';
import {
  assertReadOnlyLcuPath,
  anonymizeMatchSnapshot,
  normalizeMatchSnapshot,
  createReadOnlyCollector,
  validateFiveStackMatch,
  type LcuReadOnlyClient,
  type RawLcuMatch,
  type RawTimeline,
  type RawTimelineFrame,
  type SgpReadOnlyClient,
} from './index';
import { parseLcuCommandLine, parseLcuLockfile, saveAnonymizedSnapshot } from './windows-probe';

function cloneSample(): MatchSnapshot {
  return structuredClone(sample) as MatchSnapshot;
}

function makeRawMatch(opts: { includeChallenges?: boolean; includeRoles?: boolean; afkPlayer1?: boolean } = {}): RawLcuMatch {
  const { includeChallenges = true, includeRoles = true, afkPlayer1 = false } = opts;
  const roles = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  return {
    gameId: 90001234,
    gameCreation: 1_760_000_000_000,
    gameDuration: 1920,
    mapId: 11,
    gameMode: 'CLASSIC',
    queueId: 440,
    teams: [
      { teamId: 100, win: 'Win' },
      { teamId: 200, win: 'Fail' },
    ],
    participants: Array.from({ length: 10 }, (_, idx) => ({
      participantId: idx + 1,
      teamId: idx < 5 ? 100 : 200,
      puuid: `puuid-${idx + 1}`,
      riotIdGameName: `玩家${idx + 1}`,
      championName: 'Ahri',
      teamPosition: includeRoles ? roles[idx % 5] : '',
      kills: 4,
      deaths: 3,
      assists: 8,
      totalDamageDealtToChampions: 20000,
      totalDamageTaken: 18000,
      damageDealtToTurrets: 3000,
      goldEarned: 13000,
      visionScore: 30,
      timeCCingOthers: 25,
      totalHealsOnTeammates: 0,
      totalDamageShieldedOnTeammates: 500,
      leaver: idx === 0 && afkPlayer1,
      challenges: includeChallenges ? { teamDamagePercentage: 0.2, baronTakedowns: 1 } : undefined,
    })),
  };
}

function makeRawTimeline(): RawTimeline {
  return {
    info: {
      frames: [
        {
          timestamp: 0,
          participantFrames: {
            '1': { participantId: 1, position: { x: 500, y: 500 }, totalGold: 500, xp: 0 },
          },
          events: [],
        },
        {
          timestamp: 1_920_000,
          participantFrames: {
            '1': { participantId: 1, position: { x: 7000, y: 7000 }, totalGold: 13000, xp: 15000 },
          },
          events: [{ type: 'GAME_END', timestamp: 1_920_000, winningTeam: 100 }],
        },
      ],
    },
  };
}

test('五排过滤规则：放行经典五排，过滤大乱斗/重开/非五排，AFK 标记人工协商', () => {
  assert.equal(validateFiveStackMatch(cloneSample()).eligible, true);

  const aram = cloneSample();
  aram.mapId = 12;
  aram.gameMode = 'ARAM';
  assert.equal(validateFiveStackMatch(aram).reason, 'not_classic_sr');

  const remake = cloneSample();
  remake.durationMs = 240_000;
  assert.equal(validateFiveStackMatch(remake).reason, 'remake_too_short');

  const fourStack = cloneSample();
  fourStack.premadePlayerIds = fourStack.premadePlayerIds!.slice(0, 4);
  assert.equal(validateFiveStackMatch(fourStack).reason, 'not_five_stack');

  const afk = cloneSample();
  afk.players[0]!.afk = true;
  const afkRes = validateFiveStackMatch(afk);
  assert.equal(afkRes.eligible, false);
  assert.equal(afkRes.reason, 'teammate_afk');
  assert.equal(afkRes.requiresManualReview, true);
});

test('LCU 字段不全时自动降级到 SGP，时间轴延迟重试 3 次后成功，对局中零请求', async () => {
  const visited: string[] = [];
  let timelineAttempts = 0;

  const lcu: LcuReadOnlyClient = {
    async getJson<T>(lcuPath: string): Promise<T> {
      visited.push(lcuPath);
      if (lcuPath === '/lol-lobby/v2/lobby') {
        return {
          members: [1, 2, 3, 4, 5].map((i) => ({ puuid: `puuid-${i}`, gameName: `玩家${i}` })),
        } as T;
      }
      if (lcuPath === '/lol-summoner/v1/current-summoner') {
        return { puuid: 'puuid-1' } as T;
      }
      if (lcuPath === '/lol-end-of-game/v1/eog-stats-block') {
        return { gameId: 90001234 } as T;
      }
      if (lcuPath === '/lol-match-history/v1/games/90001234') {
        // 故意缺失 challenges 触发 SGP 降级
        return makeRawMatch({ includeChallenges: false }) as T;
      }
      if (lcuPath === '/lol-match-history/v1/games/90001234/timeline') {
        timelineAttempts += 1;
        if (timelineAttempts < 3) throw new Error('timeline delayed');
        return makeRawTimeline() as T;
      }
      throw new Error(`unexpected path ${lcuPath}`);
    },
  };

  let sgpDetailCalled = false;
  const sgp: SgpReadOnlyClient = {
    async getMatchDetail() {
      sgpDetailCalled = true;
      return makeRawMatch({ includeChallenges: true });
    },
    async getMatchTimeline() {
      return null;
    },
  };

  let savedMatchId = '';
  const collector = createReadOnlyCollector({
    lcu,
    sgp,
    timelineMaxRetries: 3,
    retryDelayMs: 0,
    onSnapshotSaved: (snap) => {
      savedMatchId = snap.matchId;
    },
  });

  // 1. 大厅缓存五排
  await collector.handleGameflowPhase('Lobby');
  assert.equal(collector.getCachedPremade().length, 5);

  // 2. 对局进行中严禁发起任何请求
  const beforeInGame = visited.length;
  assert.equal(await collector.handleGameflowPhase('InProgress'), null);
  assert.equal(visited.length, beforeInGame);

  // 3. 赛后 EndOfGame 自动拉取 + SGP 补齐 + 时间轴第 3 次重试成功
  const result = await collector.handleGameflowPhase('EndOfGame');
  assert.equal(result?.status, 'collected');
  assert.equal(result?.source, 'sgp');
  assert.equal(sgpDetailCalled, true);
  assert.equal(timelineAttempts, 3);
  assert.equal(result?.timelineDegraded, false);
  assert.equal(savedMatchId, '90001234');
  assert.ok(result?.snapshot?.timeline);
});

test('时间轴 3 次均失败时优雅降级为 timeline=null，不阻塞结算', async () => {
  const lcu: LcuReadOnlyClient = {
    async getJson<T>(lcuPath: string): Promise<T> {
      if (lcuPath === '/lol-lobby/v2/lobby') {
        return {
          members: [1, 2, 3, 4, 5].map((i) => ({ puuid: `puuid-${i}`, gameName: `玩家${i}` })),
        } as T;
      }
      if (lcuPath === '/lol-match-history/v1/games/90001234') {
        return makeRawMatch() as T;
      }
      throw new Error('timeline missing');
    },
  };
  const collector = createReadOnlyCollector({ lcu, timelineMaxRetries: 3, retryDelayMs: 0 });
  await collector.captureLobbyPremade();
  const res = await collector.collectMatchById('90001234', 'puuid-1');
  assert.equal(res.status, 'collected');
  assert.equal(res.timelineDegraded, true);
  assert.equal(res.snapshot?.timeline, null);
});

test('Windows LCU 命令行与 lockfile 解析 + 非白名单路径拒绝', () => {
  const fromCmd = parseLcuCommandLine(
    '"C:\\Riot\\LeagueClientUx.exe" "--remoting-auth-token=abc_123-XYZ" "--app-port=54321"',
  );
  assert.deepEqual(fromCmd, { port: 54321, password: 'abc_123-XYZ', protocol: 'https' });

  const fromLock = parseLcuLockfile('LeagueClient:12345:54321:tok999:https');
  assert.deepEqual(fromLock, { port: 54321, password: 'tok999', protocol: 'https' });

  assert.throws(() => assertReadOnlyLcuPath('/lol-matchmaking/v1/ready-check/accept'));
});

test('ACE 安全红线静态自检：src/lcu 源码不含任何高危内存/对局进程/写入接口', async () => {
  const lcuDir = path.resolve(process.cwd(), 'src', 'lcu');
  const entries = (await readdir(lcuDir)).filter(
    (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
  );
  const forbidden = [
    'OpenProcess',
    'ReadProcessMemory',
    'WriteProcessMemory',
    'League of Legends.exe',
    'liveclientdata',
    ':2999',
    "method: 'POST'",
    "method: 'PUT'",
    "method: 'DELETE'",
    "method: 'PATCH'",
  ];

  for (const file of entries) {
    const content = await readFile(path.join(lcuDir, file), 'utf8');
    for (const token of forbidden) {
      assert.equal(
        content.includes(token),
        false,
        `ACE 红线违规：${file} 不得包含 ${token}`,
      );
    }
  }
});

test('历史对局纯只读拉取：listRecentMatches 倒序返回，collectHistoricalMatch 仅认可缓存大厅名单且仍过滤大乱斗', async () => {
  const aramMatch = { ...makeRawMatch(), gameId: 90009999, gameMode: 'ARAM', mapId: 12 };
  const classicMatch = { ...makeRawMatch(), gameId: 90008888 };

  const collector = createReadOnlyCollector({
    lcu: {
      async getJson<T = unknown>(reqPath: string): Promise<T> {
        if (reqPath === '/lol-summoner/v1/current-summoner') {
          return { puuid: 'puuid-1' } as T;
        }
        if (reqPath.startsWith('/lol-match-history/v1/products/lol/puuid-1/matches')) {
          return {
            games: {
              games: [
                {
                  gameId: 90009999,
                  gameCreation: 1_700_000_000_000,
                  gameDuration: 1200,
                  gameMode: 'ARAM',
                  mapId: 12,
                  queueId: 450,
                  participants: [{ stats: { win: false } }],
                },
                {
                  gameId: 90008888,
                  gameCreation: 1_700_005_000_000,
                  gameDuration: 1920,
                  gameMode: 'CLASSIC',
                  mapId: 11,
                  queueId: 430,
                  participants: [{ stats: { win: true } }],
                },
              ],
            },
          } as T;
        }
        if (reqPath === '/lol-lobby/v2/lobby') {
          return { members: Array.from({ length: 5 }, (_, i) => ({ puuid: `puuid-${i + 1}` })) } as T;
        }
        if (reqPath === '/lol-match-history/v1/games/90008888') return classicMatch as T;
        if (reqPath === '/lol-match-history/v1/games/90009999') return aramMatch as T;
        if (reqPath.endsWith('/timeline')) return makeRawTimeline() as T;
        return null as T;
      },
    },
    wait: async () => {},
    now: () => 1_760_000_000_000 - 30_000,
  });

  const list = await collector.listRecentMatches(10);
  assert.equal(list.ourPuuid, 'puuid-1');
  assert.equal(list.matches.length, 2);
  assert.equal(list.matches[0]?.gameId, '90008888');
  assert.equal(list.matches[0]?.won, true);
  assert.equal(list.matches[0]?.durationMs, 1_920_000);

  // 未缓存大厅时，默认按非五排拦截
  const withoutFlag = await collector.collectHistoricalMatch('90008888', { ourPuuid: 'puuid-1' });
  assert.equal(withoutFlag.status, 'ignored');

  assert.equal(withoutFlag.snapshot?.premadePlayerIds, null);
  assert.equal(withoutFlag.snapshot?.premadeVerified, false);

  await collector.captureLobbyPremade();
  const withFlag = await collector.collectHistoricalMatch('90008888', {
    ourPuuid: 'puuid-1',
  });
  assert.equal(withFlag.status, 'collected');
  assert.equal(withFlag.snapshot?.premadePlayerIds?.length, 5);
  assert.equal(withFlag.snapshot?.origin, 'lcu-history');
  assert.equal(withFlag.snapshot?.premadeVerified, true);

  // 大厅名单一致仍需核验模式。
  const aramRes = await collector.collectHistoricalMatch('90009999', {
    ourPuuid: 'puuid-1',
  });
  assert.equal(aramRes.status, 'ignored');
  assert.equal(aramRes.eligibility?.reason, 'not_classic_sr');
});

test('V2 国服详情兼容 v4 stats 与 v5 根级别名，0 与未观察值严格区分', () => {
  const raw = makeRawMatch({ includeChallenges: false });
  const first = raw.participants![0]!;
  first.stats = {
    damageSelfMitigated: 0, wardsPlaced: 0, totalMinionsKilled: 178,
    visionWardsBoughtInGame: 3, totalTimeSpentDead: 66, turretKills: 0,
  };
  first.totalHealsOnTeammates = undefined;
  first.damageDealtToObjectives = 0;
  first.wardsKilled = 0;
  first.neutralMinionsKilled = 0;
  first.champLevel = 14;
  const snap = normalizeMatchSnapshot({
    rawMatch: raw, rawTimeline: null, premadePlayerIds: null, ourPuuid: first.puuid,
  });
  const stats = snap.players[0]!.stats;
  assert.deepEqual([
    stats.damageSelfMitigated, stats.damageDealtToObjectives, stats.wardsPlaced, stats.wardsKilled,
    stats.controlWardsBought, stats.minionsKilled, stats.neutralMinionsKilled, stats.champLevel,
    stats.timeDeadSeconds, stats.turretKills, stats.allyHealing, stats.allyShielding, stats.epicMonsterParticipation,
  ], [0, 0, 0, 0, 3, 178, 0, 14, 66, 0, null, 500, null]);
  assert.equal(snap.players[1]!.stats.damageSelfMitigated, null);
  assert.equal(snap.winningTeamKnown, true);
  assert.equal(snap.ourTeamKnown, true);
});

test('V2 缺 challenges 从时间轴补齐加权史诗参与、统计机会与巢虫单波封顶', () => {
  const raw = makeRawMatch({ includeChallenges: false });
  const events: NonNullable<RawTimeline['events']> = [
    ...['HORDE', 'HORDE', 'HORDE', 'DRAGON', 'RIFTHERALD', 'BARON_NASHOR', 'DRAGON']
      .map((monsterType, i) => ({
        type: 'ELITE_MONSTER_KILL', timestamp: 300_000 + i * 5000, killerId: i < 5 ? 2 : 7,
        monsterType, monsterSubType: i === 6 ? 'ELDER_DRAGON' : undefined,
        assistingParticipantIds: i === 5 ? [6, 7] : [],
      })),
  ];
  const match = normalizeMatchSnapshot({
    rawMatch: raw, rawTimeline: { events: [...events, events[0]!] },
    premadePlayerIds: null, ourPuuid: 'puuid-1',
  });
  const ourJungle = match.players[1]!.stats;
  const enemyJungle = match.players[6]!.stats;
  assert.ok(Math.abs(ourJungle.epicMonsterParticipation! - 3.3) < 1e-9);
  assert.equal(enemyJungle.epicMonsterParticipation, 4);
  assert.ok(Math.abs(ourJungle.epicMonsterOpportunities! - 7.3) < 1e-9);
  assert.equal(ourJungle.epicMonsterSource, 'timeline');
  assert.equal(ourJungle.epicMonsterOpportunityCount, 5);
  assert.equal(match.players[0]!.stats.epicMonsterParticipation, 0);
});

test('桌面与 Windows 探针共用脱敏，JSON 往返校验通过且无额外原始 ID', async () => {
  const match = cloneSample();
  const privateId = 'real-puuid-for-test';
  const original = match.players[0]!;
  match.premadePlayerIds![0] = privateId;
  original.playerId = privateId;
  original.displayName = 'Private Summoner';
  original.stats.challenges = {
    teamDamagePercentage: .17, accountId: 90123456789,
    puuid: privateId, summonerId: 987654321, soloKills: 'not-a-number',
  } as unknown as typeof original.stats.challenges;
  Object.assign(original, { puuid: privateId });
  Object.assign(match, { raw: { puuid: privateId } });
  const browserOutput = JSON.stringify(anonymizeMatchSnapshot(match));
  assert.ok(!browserOutput.includes(privateId));
  assert.ok(!browserOutput.includes(original.displayName));
  assert.doesNotMatch(browserOutput, /accountId|summonerId|90123456789|987654321|not-a-number/);
  assert.deepEqual(JSON.parse(browserOutput).players[0].stats.challenges, { teamDamagePercentage: .17 });
  assert.equal(validateFiveStackMatch(JSON.parse(browserOutput)).eligible, true);
  const dir = await mkdtemp(path.join(tmpdir(), 'rift-export-'));
  try {
    const file = await saveAnonymizedSnapshot(match, dir);
    const exported = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(exported, JSON.parse(browserOutput));
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('SGP 补齐角色与 challenges 时保留 LCU 独有扩展字段', async () => {
  const raw = makeRawMatch({ includeChallenges: false });
  raw.participants![1]!.stats = { wardsKilled: 7, totalMinionsKilled: 19 };
  const collector = createReadOnlyCollector({
    lcu: { getJson: async <T,>(url: string) => (url.endsWith('/timeline') ? null : raw) as T },
    sgp: { getMatchDetail: async () => ({ ...makeRawMatch(), matchId: 'REGION_90001234' }), getMatchTimeline: async () => null },
    timelineMaxRetries: 1,
  });
  const res = await collector.collectHistoricalMatch('90001234', { ourPuuid: 'puuid-1' });
  assert.equal(res.snapshot?.matchId, '90001234');
  assert.equal(res.snapshot?.players[1]?.stats.wardsKilled, 7);
  assert.equal(res.snapshot?.players[1]?.stats.minionsKilled, 19);
  assert.equal(res.snapshot?.players[1]?.stats.challenges?.baronTakedowns, 1);
});

test('未报告阵营的史诗与基地事件不会伪造为蓝方', () => {
  const result = normalizeMatchSnapshot({
    rawMatch: makeRawMatch(), rawTimeline: { events: [
      { type: 'BUILDING_KILL', buildingType: 'NEXUS', timestamp: 1_700_000 },
      { type: 'ELITE_MONSTER_KILL', monsterType: 'BARON_NASHOR', timestamp: 1_700_000 },
    ] }, premadePlayerIds: null,
  });
  assert.equal(result.ourTeamKnown, false);
  assert.deepEqual(result.timeline?.events.map((e) => e.type), ['gameEnd']);
});

test('P0-3 详情仅有 baronTakedowns:0 时仍采纳时间轴打野的四条小龙', () => {
  const raw = makeRawMatch({ includeChallenges: false });
  raw.participants![1]!.challenges = { baronTakedowns: 0 };
  const events: NonNullable<RawTimeline['events']> = Array.from({ length: 4 }, (_, i) => ({
    type: 'ELITE_MONSTER_KILL', timestamp: 300_000 + i * 310_000, monsterType: 'DRAGON',
    killerTeamId: 100, killerId: 2, assistingParticipantIds: [],
  }));
  const result = normalizeMatchSnapshot({ rawMatch: raw, rawTimeline: { events }, premadePlayerIds: null, ourPuuid: 'puuid-1' });
  const stats = result.players[1]!.stats;
  assert.equal(stats.epicMonsterParticipation, 4.8);
  assert.equal(stats.epicMonsterOpportunityCount, 4);
  assert.equal(stats.epicMonsterSource, 'timeline');
  assert.equal(stats.challenges?.baronTakedowns, 0);
  events.push({ type: 'ELITE_MONSTER_KILL', timestamp: 1_600_000, monsterType: 'BARON_NASHOR',
    killerTeamId: 200, killerId: 7 });
  const partial = normalizeMatchSnapshot({ rawMatch: raw, rawTimeline: { events }, premadePlayerIds: null });
  assert.equal(partial.players[1]!.stats.epicMonsterParticipation, 4.8);
  assert.equal(partial.players[1]!.stats.epicMonsterParticipationComplete, false);
});

test('P0-3 时间轴 K/D 与详情互证后回填辅助 1 击杀，助攻须有明确名单', () => {
  const raw = makeRawMatch();
  for (const p of raw.participants!) Object.assign(p, { kills: 0, deaths: 0, assists: 0 });
  raw.participants![4]!.kills = undefined;
  raw.participants![4]!.assists = undefined;
  raw.participants![0]!.kills = 1;
  raw.participants![1]!.assists = 1;
  raw.participants![5]!.deaths = 1;
  raw.participants![6]!.deaths = 1;
  const events: NonNullable<RawTimeline['events']> = [
    { type: 'CHAMPION_KILL', timestamp: 400_000, killerId: 5, victimId: 6, assistingParticipantIds: [2] },
    { type: 'CHAMPION_KILL', timestamp: 500_000, killerId: 1, victimId: 7, assistingParticipantIds: [5] },
  ];
  const normalize = () => normalizeMatchSnapshot({ rawMatch: raw, rawTimeline: { events }, premadePlayerIds: null });
  const complete = normalize();
  assert.equal(complete.players[4]!.stats.kills, 1);
  assert.equal(complete.players[4]!.stats.assists, 1);
  assert.equal(complete.players[4]!.stats.killParticipation, 1);
  assert.equal(complete.players[4]!.stats.missingKda, undefined);
  // 明确空数组 [] 代表单杀 0 助攻，不应阻断同队助攻回填
  events[1]!.assistingParticipantIds = [];
  const soloKill = normalize().players[4]!.stats;
  assert.equal(soloKill.kills, 1);
  assert.equal(soloKill.assists, 0);
  assert.equal(soloKill.missingKda, undefined);
  // 缺失助攻数组（undefined）时，才保留 assists 未知
  events[1]!.assistingParticipantIds = undefined;
  const partial = normalize().players[4]!.stats;
  assert.equal(partial.kills, 1);
  assert.deepEqual(partial.missingKda, ['assists']);
  raw.participants![0]!.kills = 2;
  assert.deepEqual(normalize().players[4]!.stats.missingKda, ['kills', 'assists']);
});

test('P0-5 26:00 近处队友同帧血量 1200 已存活，缺血量也不能用复活时间判死', () => {
  const raw = makeRawMatch();
  const timestamp = 1_560_000;
  const participantFrames: NonNullable<RawTimelineFrame['participantFrames']> = Object.fromEntries(raw.participants!.map((p, index) => [String(p.participantId), {
    participantId: p.participantId,
    position: index === 0 ? { x: 5010, y: 5000 } : { x: 9000, y: 9000 },
    championStats: index === 0 ? { health: 1200 } : { currentHealth: 800 },
  }]));
  const events: NonNullable<RawTimeline['events']> = [
    { type: 'CHAMPION_KILL', timestamp: 1_516_000, killerId: 6, victimId: 1,
      position: { x: 5000, y: 5000 }, assistingParticipantIds: [] },
    { type: 'CHAMPION_KILL', timestamp, killerId: 7, victimId: 2,
      position: { x: 5000, y: 5000 }, assistingParticipantIds: [] },
    { type: 'ELITE_MONSTER_KILL', timestamp: 1_615_000, monsterType: 'BARON_NASHOR',
      killerTeamId: 200, killerId: 7, assistingParticipantIds: [] },
  ];
  const snapshot = () => normalizeMatchSnapshot({
    rawMatch: raw, rawTimeline: { frames: [{ timestamp, participantFrames }], events },
    premadePlayerIds: null, ourPuuid: 'puuid-1',
  });
  const withHealth = snapshot();
  assert.equal(withHealth.timeline?.frames[0]?.participants[0]?.alive, true);
  assert.equal(scoreMatch(withHealth).scores.find((p) => p.role === 'JUNGLE')?.isolatedDeathAtMs, null);
  participantFrames['1']!.championStats = undefined;
  const withoutHealth = scoreMatch(snapshot());
  assert.equal(withoutHealth.scores.find((p) => p.role === 'JUNGLE')?.isolatedDeathAtMs, null);
  assert.ok(withoutHealth.highlights.some((h) => h.description.includes('脱节证据不足')));
  participantFrames['1']!.championStats = { currentHealth: 0 };
  assert.equal(snapshot().timeline?.frames[0]?.participants[0]?.alive, false);
});

test('P0-6 缺 participantId 用唯一 PUUID 反查，乱序五杀归上单，身份不明不关联时间轴', () => {
  const raw = makeRawMatch();
  raw.participantIdentities = raw.participants!.map((p) => ({ participantId: p.participantId, player: { puuid: p.puuid } }));
  raw.participants![0]!.participantId = undefined;
  raw.participants![2]!.participantId = undefined;
  Object.assign(raw.participants![2]!, { kills: 0, deaths: 12, assists: 0, totalDamageDealtToChampions: 2500 });
  [raw.participants![0], raw.participants![2]] = [raw.participants![2]!, raw.participants![0]!];
  const normalized = () => normalizeMatchSnapshot({
    rawMatch: raw, rawTimeline: { events: [{ type: 'CHAMPION_SPECIAL_KILL', timestamp: 1_300_000,
      killerId: 1, multiKillLength: 5 }] },
    ourPuuid: 'puuid-1', premadePlayerIds: null,
  });
  const known = normalized();
  assert.equal(known.players.find((p) => p.role === 'TOP' && p.teamId === 100)?.participantId, 1);
  const knownScores = scoreMatch(known).scores;
  assert.equal(knownScores.find((p) => p.role === 'TOP')?.hasImmunity, true);
  assert.equal(knownScores.find((p) => p.role === 'MIDDLE')?.hasImmunity, false);
  raw.participantIdentities = raw.participantIdentities.filter((p) => p.player?.puuid !== 'puuid-1');
  const unverified = normalized();
  assert.equal(unverified.players.find((p) => p.playerId === 'puuid-1')?.participantIdKnown, false);
  const blocked = scoreMatch(unverified);
  assert.equal(blocked.scores.some((p) => p.hasImmunity), false);
  assert.match(blocked.billingEligibility?.reasons.join('') ?? '', /时间轴身份无法核实/);
});

test('P0-8 即使单排历史五人恰巧与大厅一致也不标记为已验五排', async () => {
  const raw = { ...makeRawMatch(), queueId: 420 };
  const collector = createReadOnlyCollector({
    lcu: { getJson: async <T,>(url: string) => (url.includes('/lobby/')
      ? { members: Array.from({ length: 5 }, (_, i) => ({ puuid: `puuid-${i + 1}` })) }
      : url.endsWith('/timeline') ? null : raw) as T },
    timelineMaxRetries: 1,
  });
  await collector.captureLobbyPremade();
  const result = await collector.collectHistoricalMatch('90001234', { ourPuuid: 'puuid-1' });
  assert.equal(result.eligibility?.reason, 'not_five_stack');
  assert.equal(result.snapshot?.premadeVerified, false);
  assert.equal(result.snapshot?.premadePlayerIds, null);
});

test('P2 归一化只截断显示名，完整玩家 ID 仍用于名单和投递匹配', () => {
  const raw = makeRawMatch();
  raw.participants![0]!.riotIdGameName = '甲'.repeat(1600);
  const result = normalizeMatchSnapshot({ rawMatch: raw, rawTimeline: null, premadePlayerIds: null, ourPuuid: 'puuid-1' });
  assert.equal(result.players[0]!.displayName, '甲'.repeat(31) + '…');
  assert.equal(result.players[0]!.playerId, 'puuid-1');
});

test('R2 回归：反向史诗不覆盖四条小龙、冲突显式 ID 判未知、赛后大厅不验五排、脱敏保留演练标记', async () => {
  // 1) P0-3 反向覆盖：详情含 4 条小龙、时间轴仅剩 1 条敌方龙时，不把打野四条小龙覆写为 0
  const rawEpic = makeRawMatch({ includeChallenges: false });
  rawEpic.participants![1]!.challenges = { dragonTakedowns: 4 };
  const partialTimeline: RawTimeline = {
    events: [
      { type: 'ELITE_MONSTER_KILL', timestamp: 600_000, monsterType: 'DRAGON', killerId: 7, killerTeamId: 200, assistingParticipantIds: [] },
    ],
  };
  const epicSnap = normalizeMatchSnapshot({ rawMatch: rawEpic, rawTimeline: partialTimeline, premadePlayerIds: null, ourPuuid: 'puuid-1' });
  assert.equal(epicSnap.players[1]!.stats.epicMonsterParticipation, 4.8);
  assert.equal(epicSnap.players[1]!.stats.epicMonsterParticipationComplete, false);

  // 2) P0-6 显式 participantId 与 participantIdentities 自相矛盾时，不将五杀错误授予 0/12 中单
  const rawConflict = makeRawMatch();
  rawConflict.participantIdentities = rawConflict.participants!.map((p, i) => ({
    participantId: i + 1, player: { puuid: p.puuid },
  }));
  // 交换上单与中单的显式 participantId，使其与身份表矛盾
  rawConflict.participants![0]!.participantId = 3;
  rawConflict.participants![2]!.participantId = 1;
  const conflictSnap = normalizeMatchSnapshot({
    rawMatch: rawConflict,
    rawTimeline: { events: [{ type: 'CHAMPION_SPECIAL_KILL', timestamp: 1_500_000, killerId: 1, multiKillLength: 5 }] },
    premadePlayerIds: null,
    ourPuuid: 'puuid-1',
  });
  assert.equal(conflictSnap.players[0]!.participantIdKnown, false);
  assert.equal(conflictSnap.players[2]!.participantIdKnown, false);
  const conflictScored = scoreMatch(conflictSnap);
  assert.equal(conflictScored.scores.some((p) => p.hasImmunity), false);
  assert.equal(conflictScored.billingEligibility?.eligible, false);

  // 3) P0-8 赛后 10 分钟才组队的大厅不得把上一局 3+2 标为已验五排
  const rawPost = { ...makeRawMatch(), gameId: 90007777, gameCreation: 1_760_000_000_000, gameDuration: 1800 };
  const postCollector = createReadOnlyCollector({
    lcu: {
      getJson: async <T,>(url: string) => (url.includes('/lobby/')
        ? { members: Array.from({ length: 5 }, (_, i) => ({ puuid: `puuid-${i + 1}` })) }
        : url.endsWith('/timeline') ? null : rawPost) as T,
    },
    timelineMaxRetries: 1,
    now: () => 1_760_000_000_000 + 1_800_000 + 600_000,
  });
  await postCollector.captureLobbyPremade();
  const postRes = await postCollector.collectHistoricalMatch('90007777', { ourPuuid: 'puuid-1' });
  assert.equal(postRes.snapshot?.premadeVerified, false);
  assert.equal(postRes.status, 'ignored');

  // 4) P1-3 数字局号 + mock-player 经脱敏导出后保留 demonstration 标记
  const demoSnap = cloneSample();
  demoSnap.matchId = '987654321';
  const exportedDemo = anonymizeMatchSnapshot(demoSnap);
  assert.equal(exportedDemo.demonstration, true);
});
