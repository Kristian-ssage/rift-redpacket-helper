import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import sample from '../shared/mock-match.json';
import type { MatchSnapshot } from '../shared';
import {
  assertReadOnlyLcuPath,
  createReadOnlyCollector,
  validateFiveStackMatch,
  type LcuReadOnlyClient,
  type RawLcuMatch,
  type RawTimeline,
  type SgpReadOnlyClient,
} from './index';
import { parseLcuCommandLine, parseLcuLockfile } from './windows-probe';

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

test('历史对局纯只读拉取：listRecentMatches 倒序返回，collectHistoricalMatch 支持手动确认五排且仍过滤大乱斗', async () => {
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
        if (reqPath === '/lol-match-history/v1/games/90008888') return classicMatch as T;
        if (reqPath === '/lol-match-history/v1/games/90009999') return aramMatch as T;
        if (reqPath.endsWith('/timeline')) return makeRawTimeline() as T;
        return null as T;
      },
    },
    wait: async () => {},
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

  // 房主手动选定历史五排时放行采集
  const withFlag = await collector.collectHistoricalMatch('90008888', {
    ourPuuid: 'puuid-1',
    assumeFiveStack: true,
  });
  assert.equal(withFlag.status, 'collected');
  assert.equal(withFlag.snapshot?.premadePlayerIds?.length, 5);

  // 即使勾选五排，大乱斗仍被严格过滤
  const aramRes = await collector.collectHistoricalMatch('90009999', {
    ourPuuid: 'puuid-1',
    assumeFiveStack: true,
  });
  assert.equal(aramRes.status, 'ignored');
  assert.equal(aramRes.eligibility?.reason, 'not_classic_sr');
});
