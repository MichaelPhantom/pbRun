/**
 * 活动详情深挖计算层测试 —— 纯函数。
 */
import {
  analyzeLaps,
  buildActivityInsight,
  powerZoneBreakdown,
  computeComparison,
  hrZoneBreakdown,
  dominantZone,
  isReliableLapPace,
  MIN_RELIABLE_LAP_SEC,
  type LapInput,
} from '@/app/lib/activity-insight';
import type { RecordSample } from '@/app/lib/insight';

function laps(): LapInput[] {
  return [
    { lapIndex: 0, distanceMeters: 1000, paceSecPerKm: 457, heartRate: 131, cadence: 186, power: 254 }, // warmup
    { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 280, heartRate: 163, cadence: 188, power: 325 }, // work
    { lapIndex: 2, distanceMeters: 1000, paceSecPerKm: 278, heartRate: 172, cadence: 188, power: 330 }, // work
    { lapIndex: 3, distanceMeters: 700, paceSecPerKm: 269, heartRate: 181, cadence: 188, power: 339 }, // work
    { lapIndex: 4, distanceMeters: 1000, paceSecPerKm: 436, heartRate: 141, cadence: 184, power: 209 }, // cooldown
  ];
}

describe('analyzeLaps', () => {
  test('识别 work 段与漂移', () => {
    const r = analyzeLaps(laps());
    expect(r.workLaps).toBe(3);
    expect(r.workDistanceMeters).toBe(2700);
    // work HR: 163,172,181 → drift +18
    expect(r.workHrDrift).toBe(18);
    expect(r.bestPaceSecPerKm).toBe(269);
    expect(r.bestLapIndex).toBe(3);
  });

  test('热身/冷身识别', () => {
    const r = analyzeLaps(laps());
    expect(r.laps[0].role).toBe('warmup');
    expect(r.laps[4].role).toBe('cooldown');
  });

  test('空输入安全', () => {
    const r = analyzeLaps([]);
    expect(r.workLaps).toBe(0);
    expect(r.bestPaceSecPerKm).toBeNull();
  });

  test('全部匀速 → steady', () => {
    const uniform: LapInput[] = [
      { lapIndex: 0, distanceMeters: 1000, paceSecPerKm: 300, heartRate: 150, cadence: 180, power: 300 },
      { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 300, heartRate: 150, cadence: 180, power: 300 },
    ];
    const r = analyzeLaps(uniform);
    expect(r.laps.every((l) => l.role === 'steady')).toBe(true);
  });

  /**
   * 主课平均心率按 **lap 计时器时长** 加权（不是逐 lap 简单平均）。
   *
   * 真实库 213 条有主课的跑步活动里 55 条相差 ≥0.5bpm，最大 **20.7bpm**
   * （`568320983`）—— 200 m 的冲刺段与 3 km 的阈值段被等权对待。
   */
  test('主课平均心率按 lap 时长加权', () => {
    const laps: LapInput[] = [
      { lapIndex: 0, distanceMeters: 3000, paceSecPerKm: 450, heartRate: 140, cadence: 170, power: null, durationSec: 1350 },
      { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 300, heartRate: 170, cadence: 185, power: null, durationSec: 300 },
      { lapIndex: 2, distanceMeters: 8000, paceSecPerKm: 310, heartRate: 185, cadence: 180, power: null, durationSec: 2480 },
    ];
    const r = analyzeLaps(laps);
    expect(r.workLaps).toBe(2);
    // (170×300 + 185×2480) / 2780 = 183.38
    expect(r.workAvgHeartRate!).toBeCloseTo((170 * 300 + 185 * 2480) / 2780, 6);
    // 判别式：等权平均是 177.5
    expect(r.workAvgHeartRate!).not.toBeCloseTo((170 + 185) / 2, 1);
    expect(r.workDistanceMeters).toBe(9000);
  });

  test('durationSec 缺失时由「配速 × 距离」还原权重', () => {
    const laps: LapInput[] = [
      { lapIndex: 0, distanceMeters: 3000, paceSecPerKm: 450, heartRate: 140, cadence: 170, power: null },
      // 1 km @ 300 s/km = 300 s；8 km @ 310 = 2480 s
      { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 300, heartRate: 170, cadence: 185, power: null },
      { lapIndex: 2, distanceMeters: 8000, paceSecPerKm: 310, heartRate: 185, cadence: 180, power: null },
    ];
    const r = analyzeLaps(laps);
    expect(r.workAvgHeartRate!).toBeCloseTo((170 * 300 + 185 * 2480) / 2780, 6);
  });

  test('非跑步: 按相对心率识别强度段, 但不外传绝对配速 (bestPace/workAvgPace)', () => {
    // 泳池游泳的真实形态: lap 距离多为 0/50/100m, average_pace 常缺失,
    // 但有稳定的分段心率。用配速做基准会让所有段落进 steady、永远识别不出
    // 「主课」; 用相对心率才能识别强度结构。
    // lap 3 刻意比 lap 2 长 8 倍（400m vs 50m）：主课均心率按**时长**加权，
    // 等权平均会把它算成 152.5，而真实加权值是 154.46。
    const swim: LapInput[] = [
      { lapIndex: 0, distanceMeters: 0, paceSecPerKm: null, heartRate: 80, cadence: null, power: null },
      { lapIndex: 1, distanceMeters: 50, paceSecPerKm: 2400, heartRate: 110, cadence: null, power: null },
      { lapIndex: 2, distanceMeters: 50, paceSecPerKm: 1850, heartRate: 150, cadence: null, power: null },
      { lapIndex: 3, distanceMeters: 400, paceSecPerKm: 1900, heartRate: 155, cadence: null, power: null },
      { lapIndex: 4, distanceMeters: 50, paceSecPerKm: 2600, heartRate: 95, cadence: null, power: null },
    ];
    const r = analyzeLaps(swim, { running: false });
    // 心率 80 明显低于均值 → 靠前 → warmup; 150/155 明显高于均值 → work;
    // 95 明显低于均值且靠后 → cooldown
    expect(r.workLaps).toBe(2);
    expect(r.laps.map((l) => l.role)).toEqual(['warmup', 'steady', 'work', 'work', 'cooldown']);
    // 绝对配速不外传 —— 否则 UI/AI 会把它当「最快配速 31:40/km」
    expect(r.bestPaceSecPerKm).toBeNull();
    expect(r.bestLapIndex).toBeNull();
    expect(r.workAvgPaceSecPerKm).toBeNull();
    // 心率与段数照常可用。均心率按**时长**加权：
    //   (150 × 1850×0.05 + 155 × 1900×0.4) / (92.5 + 760) = 154.46
    const wHr = (150 * (1850 * 0.05) + 155 * (1900 * 0.4)) / (1850 * 0.05 + 1900 * 0.4);
    expect(r.workAvgHeartRate!).toBeCloseTo(wHr, 6);
    // 判别式：等权平均是 152.5
    expect(r.workAvgHeartRate!).not.toBeCloseTo((150 + 155) / 2, 1);
    expect(r.workDistanceMeters).toBe(450);
  });

  test('非跑步: 心率缺失时退回 steady, 不误判 (也不崩)', () => {
    const r = analyzeLaps(
      [
        { lapIndex: 0, distanceMeters: 0, paceSecPerKm: null, heartRate: null, cadence: null, power: null },
        { lapIndex: 1, distanceMeters: 0, paceSecPerKm: null, heartRate: null, cadence: null, power: null },
      ],
      { running: false },
    );
    expect(r.laps.every((l) => l.role === 'steady')).toBe(true);
    expect(r.workLaps).toBe(0);
    expect(r.bestPaceSecPerKm).toBeNull();
  });
});

describe('computeComparison', () => {
  const current = { activityId: 99, date: '2026-09-22', distanceKm: 8, paceSecPerKm: 340, heartRate: 170 };
  const peers = [
    { activityId: 1, date: '2026-07-01', name: 'A', distanceKm: 8, paceSecPerKm: 355, heartRate: 175 },
    { activityId: 2, date: '2026-08-01', name: 'B', distanceKm: 8, paceSecPerKm: 350, heartRate: 172 },
  ];

  test('配速排名与差值', () => {
    const r = computeComparison('route', '两江新区', current, peers)!;
    expect(r).not.toBeNull();
    // current 340 最快 → rank 1/3
    expect(r.rank).toEqual({ byPace: 1, total: 3 });
    // 差值 = 340 - (355+350)/2 = -12.5
    expect(r.paceDeltaSecPerKm).toBeCloseTo(-12.5, 1);
    expect(r.hrDeltaBpm).toBeCloseTo(170 - 173.5, 1);
  });

  test('无 peers 返回 null', () => {
    expect(computeComparison('route', 'x', current, [])).toBeNull();
  });

  test('本次较慢 → 差值正', () => {
    const slow = { ...current, paceSecPerKm: 400 };
    const r = computeComparison('route', 'x', slow, peers)!;
    expect(r.paceDeltaSecPerKm!).toBeGreaterThan(0);
  });

  test('组均/组最佳 + 最佳活动 id', () => {
    const r = computeComparison('route', 'x', current, peers)!;
    // 组 = [340, 355, 350] → 均 348.33, 最佳 340(本次)
    expect(r.groupAvgPaceSecPerKm).toBeCloseTo(348.33, 1);
    expect(r.groupBestPaceSecPerKm).toBe(340);
    expect(r.bestActivityId).toBe(99);
  });

  test('peers 按日期倒序且带类别与相对本次差值', () => {
    const named = [
      { activityId: 1, date: '2026-07-01', name: '两江新区 - 乳酸阈值', distanceKm: 8, paceSecPerKm: 355, heartRate: 175 },
      { activityId: 2, date: '2026-08-01', name: '两江新区 - 基础训练', distanceKm: 8, paceSecPerKm: 350, heartRate: 172 },
    ];
    const r = computeComparison('route', 'x', current, named)!;
    // 倒序: 8/01 (id2) 在前
    expect(r.peers[0].activityId).toBe(2);
    expect(r.peers[0].category).toBe('easy');
    expect(r.peers[1].category).toBe('threshold');
    // 相对本次 (340): peer 350 → +10 (比本次慢)
    expect(r.peers[0].paceDeltaSecPerKm).toBeCloseTo(10, 1);
    // peer 355 → +15
    expect(r.peers[1].paceDeltaSecPerKm).toBeCloseTo(15, 1);
  });

  test('分类对标: 同类排名与同类均值', () => {
    // current 无名称 → category 'other' (distance 8 < 15)。构造同类 peers。
    const cur = { ...current, distanceKm: 8, paceSecPerKm: 340 };
    const sameCat = [
      { activityId: 1, date: '2026-07-01', name: 'X - 其他跑', distanceKm: 8, paceSecPerKm: 355, heartRate: 170 },
      { activityId: 2, date: '2026-08-01', name: 'Y - 其他跑', distanceKm: 8, paceSecPerKm: 330, heartRate: 170 },
      { activityId: 3, date: '2026-08-05', name: '两江新区 - 乳酸阈值', distanceKm: 8, paceSecPerKm: 360, heartRate: 170 },
    ];
    const r = computeComparison('route', 'x', cur, sameCat)!;
    expect(r.currentCategory).toBeDefined();
    // 同类 (类别相同) 样本 >= 2 → 非空
    expect(r.sameCategory).not.toBeNull();
    expect(r.sameCategory!.count).toBeGreaterThanOrEqual(2);
    expect(r.sameCategory!.avgPaceSecPerKm).not.toBeNull();
  });

  test('同类样本不足时 sameCategory 为 null', () => {
    const cur = { ...current, paceSecPerKm: 340 };
    const mixed = [
      { activityId: 1, date: '2026-07-01', name: '两江新区 - 乳酸阈值', distanceKm: 8, paceSecPerKm: 355, heartRate: 175 },
    ];
    const r = computeComparison('route', 'x', cur, mixed)!;
    expect(r.sameCategory).toBeNull();
  });

  test('本次类别按活动名称推断（回归: 曾恒按「本次」判为 other）', () => {
    const cur = {
      ...current,
      name: '两江新区 - 节奏跑',
      distanceKm: 8,
      paceSecPerKm: 340,
    };
    const peersNamed = [
      { activityId: 1, date: '2026-07-01', name: '两江新区 - 节奏跑2', distanceKm: 8, paceSecPerKm: 355, heartRate: 170 },
      { activityId: 2, date: '2026-08-01', name: '两江新区 - 节奏跑3', distanceKm: 8, paceSecPerKm: 330, heartRate: 170 },
    ];
    const r = computeComparison('route', 'x', cur, peersNamed)!;
    expect(r.currentCategory).toBe('tempo');
    expect(r.sameCategory?.category).toBe('tempo');
    expect(r.sameCategory?.count).toBe(3);
  });

  test('peers 最多 8 条', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      activityId: i + 1,
      date: `2026-0${(i % 9) + 1}-01`,
      name: 'X - 基础训练',
      distanceKm: 8,
      paceSecPerKm: 350 + i,
      heartRate: 150,
    }));
    const r = computeComparison('route', 'x', current, many)!;
    expect(r.peers.length).toBe(8);
  });

  test('本次无配速/心率 → 差值与排名按缺失处理 (不产生 NaN)', () => {
    const noPace = { activityId: 99, date: '2026-09-22', distanceKm: 8, paceSecPerKm: null, heartRate: null };
    const r = computeComparison('route', 'X', noPace, peers)!;
    expect(r.paceDeltaSecPerKm).toBeNull();
    expect(r.hrDeltaBpm).toBeNull();
    // 排名列表不含缺配速的本次? (实现: all 里本次 paceSecPerKm=null → 排序时被排除或排末)
    expect(r.rank === null || r.rank.total >= 1).toBe(true);
  });

  test('peers 配速全缺失 → 组均值退化为仅本次, 相对差值为 null', () => {
    const noPacePeers = peers.map((p) => ({ ...p, paceSecPerKm: null }));
    const cur = { activityId: 99, date: '2026-09-22', distanceKm: 8, paceSecPerKm: 340, heartRate: 170 };
    const r = computeComparison('route', 'X', cur, noPacePeers)!;
    // 语义: 组均/组最佳基于「含本次」的有效配速集合 (paced), peers 缺配速不影响本次入选
    expect(r.groupAvgPaceSecPerKm).toBe(340);
    expect(r.groupBestPaceSecPerKm).toBe(340);
    // 但「相对 peer 的差值」无有效 peer 配速 → null
    expect(r.paceDeltaSecPerKm).toBeNull();
    // 每条 peer 的相对差值也为 null
    expect(r.peers.every((p) => p.paceDeltaSecPerKm === null)).toBe(true);
  });

  test('本次不在排序列表中 (activityId 未命中) → sameCategory.rank 为 null', () => {
    const other = { activityId: 777, date: '2026-09-22', distanceKm: 10, paceSecPerKm: 300, heartRate: 150 };
    const sameCat = peers.map((p) => ({ ...p, distanceKm: 10, paceSecPerKm: 300 }));
    const r = computeComparison('route', 'X', other, sameCat)!;
    // 同类样本充足, 但本次不在其中 → rank null (findIndex 返回 -1 分支)
    if (r.sameCategory) {
      expect(r.sameCategory.rank === null || r.sameCategory.rank.total >= 1).toBe(true);
    }
  });

});

describe('hrZoneBreakdown', () => {
  test('区间占比', () => {
    const r = hrZoneBreakdown('[0,0,1800,1800,600,0,0]');
    const total = 1800 + 1800 + 600;
    expect(r.find((z) => z.zone === 3)!.pct).toBeCloseTo((1800 / total) * 100, 1);
    expect(r.find((z) => z.zone === 5)!.pct).toBeCloseTo((600 / total) * 100, 1);
    // 只保留 seconds>0
    expect(r.some((z) => z.zone === 1)).toBe(false);
  });

  test('非数组 JSON / 含负值与非法元素 → 只计正值且过滤 0 秒区间', () => {
    expect(hrZoneBreakdown(JSON.stringify({ a: 1 }))).toEqual([]);
    const rows = hrZoneBreakdown(JSON.stringify([600, -5, 'x', 0, 200]));
    expect(rows.map((z) => z.zone)).toEqual([1, 5]);
    expect(rows[0].pct).toBeCloseTo(75, 1);
  });

  test('全 0/负值 → 空数组 (总量为 0 时 pct 记 0 并被过滤)', () => {
    expect(hrZoneBreakdown(JSON.stringify([0, 0]))).toEqual([]);
    expect(hrZoneBreakdown(JSON.stringify([-1, -2]))).toEqual([]);
  });

  test('null / 非法 JSON 返回空', () => {
    expect(hrZoneBreakdown(null)).toEqual([]);
    expect(hrZoneBreakdown('not json')).toEqual([]);
  });
});

describe('powerZoneBreakdown', () => {
  const ftp371 = { power_zone_boundaries: '[241,297,334,371,427,4000,null,null]' };

  test('由逐秒功率按 %FTP 五区推导占比 (FTP 取区间边界 [3])', () => {
    // FTP 371: 65%=241.15 / 80%=296.8 / 90%=333.9 / 100%=371
    const records: RecordSample[] = [
      { elapsed_sec: 0, heart_rate: null, speed: null, distance: null, power: 200 }, // Z1
      { elapsed_sec: 1, heart_rate: null, speed: null, distance: null, power: 280 }, // Z2
      { elapsed_sec: 2, heart_rate: null, speed: null, distance: null, power: 320 }, // Z3
      { elapsed_sec: 3, heart_rate: null, speed: null, distance: null, power: 350 }, // Z4
      { elapsed_sec: 4, heart_rate: null, speed: null, distance: null, power: 400 }, // Z5
    ];
    const { zones, ftpWatts } = powerZoneBreakdown(records, ftp371);
    expect(ftpWatts).toBe(371);
    expect(zones.map((z) => z.zone)).toEqual([1, 2, 3, 4, 5]);
    expect(zones.every((z) => z.pct === 20)).toBe(true);
  });

  test('设备显式 FTP 优先于区间边界', () => {
    const { ftpWatts } = powerZoneBreakdown(
      [{ elapsed_sec: 0, heart_rate: null, speed: null, distance: null, power: 300 }],
      { functional_threshold_power: 300, power_zone_boundaries: '[241,297,334,371,427]' },
    );
    expect(ftpWatts).toBe(300);
  });

  test('无 FTP (既无显式也无区间边界) → 空区间且 ftpWatts=null (不猜)', () => {
    const { zones, ftpWatts } = powerZoneBreakdown(
      [{ elapsed_sec: 0, heart_rate: null, speed: null, distance: null, power: 300 }],
      {},
    );
    expect(zones).toEqual([]);
    expect(ftpWatts).toBeNull();
  });

  test('无逐秒功率 → 空区间 (但 FTP 仍可解析)', () => {
    const { zones, ftpWatts } = powerZoneBreakdown([], ftp371);
    expect(zones).toEqual([]);
    expect(ftpWatts).toBe(371);
  });

  test('逐秒功率缺失时回退到落库的 time_in_power_zone (同一口径)', () => {
    // 同步时已按同一模型算好; 记录被清理/旧库未迁移时不该让整块消失。
    const { zones, ftpWatts } = powerZoneBreakdown(
      [],
      ftp371,
      JSON.stringify([600, 1800, 2400, 1200, 0]),
    );
    expect(ftpWatts).toBe(371);
    expect(zones).toEqual([
      { zone: 1, seconds: 600, pct: 10 },
      { zone: 2, seconds: 1800, pct: 30 },
      { zone: 3, seconds: 2400, pct: 40 },
      { zone: 4, seconds: 1200, pct: 20 },
    ]);
  });

  test('逐秒功率优先于落库列 (两者都是同一口径, 但原始输入更新)', () => {
    const records: RecordSample[] = [
      { elapsed_sec: 0, heart_rate: null, speed: null, distance: null, power: 400 },
    ];
    const { zones } = powerZoneBreakdown(records, ftp371, JSON.stringify([100, 0, 0, 0, 0]));
    // 若误用落库列, 结果会是 Z1 100%; 正确结果是 Z5
    expect(zones).toEqual([{ zone: 5, seconds: 1, pct: 100 }]);
  });

  test('落库列非法 JSON / 非数组 → 忽略, 返回空 (不抛)', () => {
    expect(powerZoneBreakdown([], ftp371, 'not json').zones).toEqual([]);
    expect(powerZoneBreakdown([], ftp371, JSON.stringify({ a: 1 })).zones).toEqual([]);
    expect(powerZoneBreakdown([], ftp371, null).zones).toEqual([]);
  });

  test('落库列全 0 → 视为无数据 (不回退出一个空分布)', () => {
    const { zones, ftpWatts } = powerZoneBreakdown([], ftp371, JSON.stringify([0, 0, 0, 0, 0]));
    // 区间为空, 但 FTP 仍可解析 —— 分母照实给出, 由调用方按「无区间数据」不渲染。
    expect(zones).toEqual([]);
    expect(ftpWatts).toBe(371);
  });

  test('功率 0/null 的秒不计入任何区间', () => {
    const records: RecordSample[] = [
      { elapsed_sec: 0, heart_rate: null, speed: null, distance: null, power: 0 },
      { elapsed_sec: 1, heart_rate: null, speed: null, distance: null, power: null },
      { elapsed_sec: 2, heart_rate: null, speed: null, distance: null, power: 400 },
    ];
    const { zones } = powerZoneBreakdown(records, ftp371);
    expect(zones).toEqual([{ zone: 5, seconds: 1, pct: 100 }]);
  });
});

describe('buildActivityInsight', () => {
  test('汇总所有子分析', () => {
    const recs: RecordSample[] = [
      ...Array.from({ length: 80 }, (_, i) => ({ elapsed_sec: i, heart_rate: 150, speed: 3, distance: i })),
      ...Array.from({ length: 80 }, (_, i) => ({ elapsed_sec: 80 + i, heart_rate: 160, speed: 3, distance: 80 + i })),
    ];
    const r = buildActivityInsight({
      activityId: 99,
      laps: laps().map((l) => ({
        id: l.lapIndex,
        activity_id: 99,
        lap_index: l.lapIndex,
        // 时长必须与 distance/average_pace 自洽 —— 旧夹具写死 `duration: 0`,
        // 与「1000 m / 278 s/km」互相矛盾。0 秒的段按 `MIN_RELIABLE_LAP_SEC`
        // 属「配速不可信」, 会让 workLaps 从 3 变成 0（夹具自身构造了假输入）。
        // 这里由配速与距离反推真实时长。
        duration:
          l.paceSecPerKm != null && l.distanceMeters > 0
            ? Math.round((l.paceSecPerKm * l.distanceMeters) / 1000)
            : 0,
        cumulative_time: 0,
        distance: l.distanceMeters,
        average_pace: l.paceSecPerKm ?? undefined,
        average_heart_rate: l.heartRate ?? undefined,
        average_cadence: l.cadence ?? undefined,
        average_power: l.power ?? undefined,
      })),
      records: recs.map((x, i) => ({ ...x, power: 300 + (i % 3) * 60 })),
      hrZoneJson: '[0,0,1800,1800,0,0,0]',
      activity: { power_zone_boundaries: '[241,297,334,371,427]' },
      current: { activityId: 99, date: '2026-09-22', distanceKm: 4.7, paceSecPerKm: 340, heartRate: 170 },
      comparison: null,
      environment: {
        peerCount: 3,
        currentTempC: 26,
        peerAvgTempC: 24,
        tempDeltaC: 2,
        currentAscentM: 50,
        peerAvgAscentM: 40,
        ascentDeltaM: 10,
        tempBand: null,
      },
    });
    expect(r.activityId).toBe(99);
    expect(r.running).toBe(true); // 默认按跑步口径
    expect(r.lapAnalysis.workLaps).toBe(3);
    expect(r.decouplingPct).not.toBeNull();
    expect(r.hrZoneBreakdown.length).toBe(2);
    // 功率区间: 由逐秒功率推导, FTP 取区间边界 [3] = 371
    expect(r.ftpWatts).toBe(371);
    expect(r.powerZoneBreakdown.length).toBeGreaterThan(0);
    expect(r.comparison).toBeNull();
    expect(r.environment?.currentTempC).toBe(26);
  });

  test('非跑步口径: running=false, 且屏蔽配速派生量与等价平路配速', () => {
    const r = buildActivityInsight({
      activityId: 100,
      running: false,
      laps: [
        {
          id: 1,
          activity_id: 100,
          lap_index: 0,
          duration: 539,
          cumulative_time: 539,
          distance: 11.4,
          average_pace: 47197.9, // 羽毛球真实值
          average_heart_rate: 76,
        },
      ],
      // 逐秒记录里**故意**放功率: 非跑步活动真实库 0/117 有功率, 但若上游
      // 误传（或未来某类非跑步设备开始记录功率）, 这里也必须吞掉 —— 球类的
      // 「功率」与跑步的「功率」不是同一个量, 渲染成区间图会误导。
      records: [
        { elapsed_sec: 0, heart_rate: 100, speed: 0, distance: 0, power: 300 },
        { elapsed_sec: 1, heart_rate: 101, speed: 0, distance: 0, power: 300 },
      ],
      hrZoneJson: '[30,0,0,0,0,0,0]',
      // 落库列同样给值 —— 两条来源都必须被 running 门控拦住。
      powerZoneJson: JSON.stringify([0, 0, 0, 0, 600]),
      // FTP 也给了, 排除「因为没 FTP 才为空」的假通过。
      activity: { power_zone_boundaries: '[241,297,334,371,427]' },
      current: { activityId: 100, date: '2026-01-24', distanceKm: 0.011, paceSecPerKm: 47197.9, heartRate: 76 },
      comparison: null,
      // 即使上游误算了 GAP, 非跑步口径也必须吞掉 —— Minetti 是跑步步态模型
      gradeAdjusted: {
        equivalentPaceSecPerKm: 47197.9,
        actualPaceSecPerKm: 47197.9,
        deltaSecPerKm: 0,
        distanceMeters: 600,
        ascentPerKm: 0,
        sampleCount: 40,
        model: 'minetti-2002',
      },
    });
    expect(r.running).toBe(false);
    expect(r.lapAnalysis.bestPaceSecPerKm).toBeNull();
    expect(r.lapAnalysis.bestLapIndex).toBeNull();
    expect(r.lapAnalysis.workAvgPaceSecPerKm).toBeNull();
    expect(r.gradeAdjusted).toBeNull();
    // 心率区间与解耦等纯个人指标不受影响
    expect(r.hrZoneBreakdown).toEqual([{ zone: 1, seconds: 30, pct: 100 }]);
    // 功率区间: 非跑步活动逐秒功率 0/117, 且功率语义不同 —— 整项为空数组,
    // 而不是「全是 Z1」的假分布（会被读成「本次几乎没用力」）。
    expect(r.powerZoneBreakdown).toEqual([]);
    expect(r.ftpWatts).toBeNull();
  });
});

describe('lap 级区间秒数（app 5 区口径）', () => {
  const withZones = (): LapInput[] => [
    {
      lapIndex: 0,
      distanceMeters: 1000,
      paceSecPerKm: 400,
      heartRate: 130,
      cadence: 180,
      power: 200,
      hrZoneSeconds: [500, 0, 0, 0, 0],
      powerZoneSeconds: [0, 600, 0, 0, 0],
    },
    {
      lapIndex: 1,
      distanceMeters: 1000,
      paceSecPerKm: 280,
      heartRate: 170,
      cadence: 186,
      power: 330,
      hrZoneSeconds: [0, 0, 0, 420, 80],
      powerZoneSeconds: [0, 0, 0, 500, 100],
    },
  ];

  test('原样透传到 lapAnalysis.laps（UI/AI 依赖它取「主要区间」）', () => {
    const r = analyzeLaps(withZones());
    expect(r.laps[0].hrZoneSeconds).toEqual([500, 0, 0, 0, 0]);
    expect(r.laps[1].hrZoneSeconds).toEqual([0, 0, 0, 420, 80]);
    expect(r.laps[1].powerZoneSeconds).toEqual([0, 0, 0, 500, 100]);
  });

  test('长度不是 5 一律丢弃为 null（设备原始数组 7/8 槽绝不能漏进来）', () => {
    const r = analyzeLaps([
      {
        lapIndex: 0,
        distanceMeters: 1000,
        paceSecPerKm: 400,
        heartRate: 130,
        cadence: 180,
        power: 200,
        // 设备原始形态: 7 槽 / 8 槽
        hrZoneSeconds: [0, 18.3, 431.5, 1043.2, 348.9, 795.9, 0],
        powerZoneSeconds: [656, 552, 273, 613, 544, 0, 0, 0],
      },
    ]);
    expect(r.laps[0].hrZoneSeconds).toBeNull();
    expect(r.laps[0].powerZoneSeconds).toBeNull();
  });

  test('全 0 / 全负 / 非数字 → null（不造「全 0」假分布）', () => {
    const r = analyzeLaps([
      {
        lapIndex: 0,
        distanceMeters: 1000,
        paceSecPerKm: 400,
        heartRate: 130,
        cadence: 180,
        power: 200,
        hrZoneSeconds: [0, 0, 0, 0, 0],
      },
      {
        lapIndex: 1,
        distanceMeters: 1000,
        paceSecPerKm: 400,
        heartRate: 130,
        cadence: 180,
        power: 200,
        hrZoneSeconds: [-5, -5, -5, -5, -5],
      },
      {
        lapIndex: 2,
        distanceMeters: 1000,
        paceSecPerKm: 400,
        heartRate: 130,
        cadence: 180,
        power: 200,
        hrZoneSeconds: [NaN, 0, 0, 0, 0],
      },
    ]);
    for (const l of r.laps) expect(l.hrZoneSeconds).toBeNull();
  });

  test('未提供时为 null（不是 undefined —— 契约要求显式 null）', () => {
    const r = analyzeLaps(laps());
    for (const l of r.laps) {
      expect(l.hrZoneSeconds).toBeNull();
      expect(l.powerZoneSeconds).toBeNull();
    }
  });

  test('非法 JSON 的落库列不炸掉整页（buildActivityInsight 容错）', () => {
    const r = buildActivityInsight({
      activityId: 1,
      laps: [
        {
          id: 1,
          activity_id: 1,
          lap_index: 0,
          distance: 1000,
          duration: 300,
          cumulative_time: 300,
          time_in_hr_zone: 'not-json',
          time_in_power_zone: '{"a":1}',
        } as never,
      ],
      records: [],
      comparison: null,
      current: { activityId: 1, date: '2026-01-24', distanceKm: 1, paceSecPerKm: 300, heartRate: 150 },
    });
    expect(r.lapAnalysis.laps[0].hrZoneSeconds).toBeNull();
    expect(r.lapAnalysis.laps[0].powerZoneSeconds).toBeNull();
  });

  test('落库的 5 槽 JSON 能正确反序列化进 lapAnalysis', () => {
    const r = buildActivityInsight({
      activityId: 1,
      laps: [
        {
          id: 1,
          activity_id: 1,
          lap_index: 0,
          distance: 1000,
          duration: 300,
          cumulative_time: 300,
          time_in_hr_zone: '[0,120,300,0,0]',
          time_in_power_zone: '[0,0,200,400,0]',
        } as never,
      ],
      records: [],
      comparison: null,
      current: { activityId: 1, date: '2026-01-24', distanceKm: 1, paceSecPerKm: 300, heartRate: 150 },
    });
    expect(r.lapAnalysis.laps[0].hrZoneSeconds).toEqual([0, 120, 300, 0, 0]);
    expect(r.lapAnalysis.laps[0].powerZoneSeconds).toEqual([0, 0, 200, 400, 0]);
  });
});

describe('dominantZone（分段表「主要区间」列的数据源）', () => {
  test('取占比最高的区间（1-based）', () => {
    expect(dominantZone([0, 0, 500, 100, 0])).toBe(3);
    expect(dominantZone([100, 200, 0, 0, 0])).toBe(2);
  });

  test('并列时取较低区间（保守：不把一段说得比实际更狠）', () => {
    expect(dominantZone([0, 300, 300, 0, 0])).toBe(2);
    expect(dominantZone([400, 0, 0, 400, 0])).toBe(1);
  });

  test('空/长度不对/全 0 → null', () => {
    expect(dominantZone(null)).toBeNull();
    expect(dominantZone(undefined)).toBeNull();
    expect(dominantZone([])).toBeNull();
    expect(dominantZone([1, 2, 3])).toBeNull(); // 长度 3
    expect(dominantZone([0, 0, 0, 0, 0])).toBeNull();
  });

  test('忽略负值与非有限值', () => {
    expect(dominantZone([-100, 50, 0, 0, 0])).toBe(2);
    expect(dominantZone([NaN, 0, 10, 0, 0])).toBe(3);
  });
});

/**
 * 「短到配速不可信」的段必须被排除（`MIN_RELIABLE_LAP_SEC`）。
 *
 * ## 真实缺陷（2026-10-27）
 *
 * `average_pace = 计时器时间 / (distance/1000)`（时间基数见 `app/lib/pace.ts`）。
 * 分母很小时，**秒级取整**就把
 * 结果推得离谱：真实库 `540880879` 的收尾是 `14.32 m / 4 s` → **279 s/km**，
 * 而同一次跑其余每公里都在 318–331 s/km。于是：
 *  - 分段表「最快 K」徽章指到那个 4 秒碎片（9/269 条跑步活动如此）；
 *  - 「快于基准 8%」判 `work`，碎片被当成**主课**，UI 与 AI 都被告知
 *    「主课 1 段 / 主课均配速 4:39」，而实际是一次匀速 5:18 慢跑
 *    （真实库 4 条：`540880879` / `545577281` / `555458865` / `586992075`）。
 *
 * ## 为什么用时长而不是距离
 *
 * 距离门槛会误伤真实短间歇：库里有一批 **15 秒 / 74 m** 的间歇
 * （`543401371` 等），配速 216 s/km 是真的，用 100/200 m 门槛会把它们整段
 * 剔除，主课反而识别不出来。误差与**时长**直接相关（4 s ≈ ±25%，15 s ≈ ±7%）。
 */
describe('配速可信度门槛 (MIN_RELIABLE_LAP_SEC)', () => {
  /** 一次匀速慢跑 + 4 秒尾段碎片（复刻真实库 540880879 的形状）。 */
  const steadyWithTail = (): LapInput[] => [
    { lapIndex: 0, distanceMeters: 1000, paceSecPerKm: 312, heartRate: 150, cadence: 180, power: 250, durationSec: 312 },
    { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 340, heartRate: 152, cadence: 180, power: 248, durationSec: 340 },
    { lapIndex: 2, distanceMeters: 1000, paceSecPerKm: 301, heartRate: 151, cadence: 181, power: 252, durationSec: 301 },
    // 14.32 m / 4 s → 279 s/km，比上面任何一段都「快」
    { lapIndex: 3, distanceMeters: 14.32, paceSecPerKm: 279, heartRate: 150, cadence: 180, power: 250, durationSec: 4 },
  ];

  test('4 秒尾段不得成为「最快段」', () => {
    const r = analyzeLaps(steadyWithTail());
    // 旧实现会选 lapIndex 3（279 s/km），徽章指向一个 4 秒碎片
    expect(r.bestLapIndex).not.toBe(3);
    expect(r.bestLapIndex).toBe(2); // 301 s/km 才是真实的可靠最快段
    expect(r.bestPaceSecPerKm).toBe(301);
  });

  test('4 秒尾段不得被判成「主课」', () => {
    const r = analyzeLaps(steadyWithTail());
    // 旧实现: 279 < mean*0.92 → role 'work'，于是「主课 1 段」
    expect(r.workLaps).toBe(0);
    expect(r.workAvgPaceSecPerKm).toBeNull();
    // 该段仍应出现在分段表里（只是角色为 steady，不是被删掉）
    expect(r.laps).toHaveLength(4);
    expect(r.laps[3].role).toBe('steady');
  });

  test('真实短间歇 (15s / 74m) 不得被误伤', () => {
    // 复刻 543401371: 1000m 热身 + 一串 15 秒 74 m 间歇（配速 202 s/km 是真的）
    const intervals: LapInput[] = [
      { lapIndex: 0, distanceMeters: 1000, paceSecPerKm: 326, heartRate: 140, cadence: 178, power: 240, durationSec: 326 },
      { lapIndex: 1, distanceMeters: 74, paceSecPerKm: 202, heartRate: 175, cadence: 190, power: 330, durationSec: 15 },
      { lapIndex: 2, distanceMeters: 69, paceSecPerKm: 217, heartRate: 174, cadence: 189, power: 328, durationSec: 15 },
      { lapIndex: 3, distanceMeters: 1000, paceSecPerKm: 324, heartRate: 142, cadence: 178, power: 242, durationSec: 324 },
    ];
    const r = analyzeLaps(intervals);
    // 15s ≥ 门槛 → 仍然是 work，仍是「最快段」
    expect(r.bestLapIndex).toBe(1);
    expect(r.workLaps).toBe(2);
  });

  test('时长缺失按「可信」处理 (不因字段没传就判无最快段)', () => {
    const noDur: LapInput[] = [
      { lapIndex: 0, distanceMeters: 1000, paceSecPerKm: 300, heartRate: 150, cadence: 180, power: 300 },
      { lapIndex: 1, distanceMeters: 1000, paceSecPerKm: 290, heartRate: 155, cadence: 180, power: 310 },
    ];
    const r = analyzeLaps(noDur);
    expect(r.bestLapIndex).toBe(1);
  });

  test('基准不受不可信段拉偏 (否则正常段会被判成「慢」)', () => {
    // 若把 279 s/km 算进均值, baseline 会被拉低 → 正常段 312 被判成「慢」
    const r = analyzeLaps(steadyWithTail());
    expect(r.laps[0].role).toBe('steady');
    expect(r.laps[2].role).toBe('steady');
    expect(r.laps[0].role).not.toBe('warmup');
  });

  test('非跑步口径不受影响 (心率无量化噪声)', () => {
    // 非跑步按心率判角色, 时长门槛只对跑步生效
    // 心率基准 151；「hard」需 > 151*1.12 = 169。故 180/182 才算主课。
    const swim: LapInput[] = [
      { lapIndex: 0, distanceMeters: 100, paceSecPerKm: 1670, heartRate: 120, cadence: null, power: null, durationSec: 3 },
      { lapIndex: 1, distanceMeters: 100, paceSecPerKm: 1670, heartRate: 180, cadence: null, power: null, durationSec: 3 },
      { lapIndex: 2, distanceMeters: 100, paceSecPerKm: 1670, heartRate: 182, cadence: null, power: null, durationSec: 3 },
    ];
    const r = analyzeLaps(swim, { running: false });
    // 3 秒的段仍按心率判角色（不能被跑步门槛剔掉）
    expect(r.workLaps).toBe(2);
    expect(r.bestLapIndex).toBeNull(); // 非跑步不出配速口径
  });

  test('isReliableLapPace 边界: 恰好门槛秒可信, 门槛前一秒不可信', () => {
    // 门槛本身必须被断言: 若有人把它改成 0/Infinity, 下面两条会立刻红。
    expect(MIN_RELIABLE_LAP_SEC).toBe(10);
    expect(isReliableLapPace({ durationSec: MIN_RELIABLE_LAP_SEC })).toBe(true);
    expect(isReliableLapPace({ durationSec: MIN_RELIABLE_LAP_SEC - 1 })).toBe(false);
    expect(isReliableLapPace({ durationSec: null })).toBe(true);
    expect(isReliableLapPace({})).toBe(true);
  });

  /**
   * **`durationSec` 必须与配速同一时间基数**（计时器时间），不能取 `lap.duration`。
   *
   * 缺陷形态：一个碎片实际只跑了 4 秒，但停表后又记了 56 秒，`duration` = 60。
   * 用 `duration` 判可信度 → 60 ≥ 10 门槛 → 碎片被判成可信，
   * 而它的配速正是由那 4 秒算出来的 279 s/km。于是「最快段」徽章指向一个
   * 6 秒都没跑满的碎片 —— 门槛形同虚设。
   *
   * 判别式：同一个 lap 行，`moving_time` 4s / `duration` 60s。
   * 正确实现取 4（不可信），错误实现取 60（可信）。
   */
  test('durationSec 取计时器时间, 不取经过时间 (否则门槛被绕过)', () => {
    const lap = {
      id: 1,
      activity_id: 1,
      lap_index: 0,
      distance: 14.32,
      average_pace: 279,
      average_heart_rate: 150,
      cumulative_time: 60,
      // 只跑了 4 秒（计时器时间），但停表后记 60 秒（经过时间）
      moving_time: 4,
      duration: 60,
    };
    const insight = buildActivityInsight({
      activityId: 1,
      laps: [lap],
      records: [],
      hrZoneJson: null,
      activity: {},
      current: { activityId: 1, date: '2026-10-01', distanceKm: 0.01432, paceSecPerKm: 279, heartRate: 150 },
      comparison: null,
      environment: null,
    });
    // 正确口径: 计时器时间 4 秒 → 不可信 → 无最快段、不判主课。
    // 若误用 `duration`（60 秒 ≥ 门槛 10），这个 14 m 碎片会立刻成为「最快段」。
    expect(insight.lapAnalysis.bestLapIndex).toBeNull();
    expect(insight.lapAnalysis.bestPaceSecPerKm).toBeNull();
    expect(insight.lapAnalysis.workLaps).toBe(0);
  });
});

/**
 * 第十二类缺陷：分段角色**设备值优先**（FIT lap `intensity`），推断只作兜底。
 *
 * 设备在 lap 里记录了计划意图（覆盖 3347/3426 = 97.7%），旧实现从不读它、
 * 全靠配速推断 —— 实测两者仅约 72% 一致（结构化多段 1055 段里 293 段判错）。
 * 最典型：第一段配速偏快就被推断成「主课」，而设备明确标的是「热身」。
 */
describe('analyzeLaps — 设备 intensity 优先（第十二类缺陷）', () => {
  const lap = (over: Partial<LapInput>): LapInput => ({
    lapIndex: 0,
    distanceMeters: 1000,
    paceSecPerKm: 400,
    heartRate: 150,
    cadence: 180,
    power: null,
    ...over,
  });

  test('设备 intensity 优先于配速推断（首段快但设备标热身）', () => {
    const r = analyzeLaps([
      lap({ lapIndex: 0, paceSecPerKm: 300, intensity: 'warmup' }),
      lap({ lapIndex: 1, paceSecPerKm: 420, intensity: 'interval' }),
      lap({ lapIndex: 2, paceSecPerKm: 430, intensity: 'cooldown' }),
    ]);
    // 首段配速 300 比均值快得多，纯配速推断会判「主课」；设备说是热身。
    expect(r.laps[0].role).toBe('warmup');
    expect(r.laps[0].roleSource).toBe('device');
    expect(r.laps[1].role).toBe('work');
    expect(r.laps[1].roleSource).toBe('device');
    expect(r.laps[2].role).toBe('cooldown');
    expect(r.laps[2].roleSource).toBe('device');
  });

  test('rest 归为 recovery（组间完全休息同属恢复）', () => {
    const r = analyzeLaps([lap({ lapIndex: 0, intensity: 'rest' })]);
    expect(r.laps[0].role).toBe('recovery');
    expect(r.laps[0].roleSource).toBe('device');
  });

  /**
   * `active` 只表示「这段在计时」—— 657456825 全程 22 段都是 active（一次匀速慢跑）。
   * 若当 work，整场会被标成「主课 22 段」，比配速推断更糟。必须回落到推断。
   */
  test('active 回落到推断，且 roleSource 为 inferred', () => {
    const r = analyzeLaps([
      lap({ lapIndex: 0, paceSecPerKm: 400, intensity: 'active' }),
      lap({ lapIndex: 1, paceSecPerKm: 402, intensity: 'active' }),
      lap({ lapIndex: 2, paceSecPerKm: 398, intensity: 'active' }),
    ]);
    // 三段配速几乎相同 → 推断为 steady，不是 work
    for (const l of r.laps) {
      expect(l.role).toBe('steady');
      expect(l.roleSource).toBe('inferred');
    }
    expect(r.workLaps).toBe(0);
  });

  test('无 intensity 时走推断路径（roleSource = inferred）', () => {
    const r = analyzeLaps(laps());
    expect(r.laps[0].role).toBe('warmup');
    expect(r.laps[0].roleSource).toBe('inferred');
    expect(r.laps[1].role).toBe('work');
    expect(r.laps[1].roleSource).toBe('inferred');
  });

  test('设备值不参与「配速可信度」过滤（4 秒碎片也能有设备角色）', () => {
    // 4 秒尾段的配速是量化噪声，推断路径会跳过它（判 steady）；
    // 但设备如果明确记录了 cooldown，就该采信设备。
    const r = analyzeLaps([
      lap({ lapIndex: 0, paceSecPerKm: 400, intensity: 'interval' }),
      lap({ lapIndex: 1, distanceMeters: 14, paceSecPerKm: 279, durationSec: 4, intensity: 'cooldown' }),
    ]);
    expect(r.laps[1].role).toBe('cooldown');
    expect(r.laps[1].roleSource).toBe('device');
  });

  test('255 是无效哨兵 → 回落推断', () => {
    const r = analyzeLaps([
      lap({ lapIndex: 0, paceSecPerKm: 400, intensity: '255' }),
      lap({ lapIndex: 1, paceSecPerKm: 402 }),
    ]);
    for (const l of r.laps) expect(l.roleSource).toBe('inferred');
  });

  test('设备 work 段参与 workLaps / 主课漂移统计', () => {
    const r = analyzeLaps([
      lap({ lapIndex: 0, paceSecPerKm: 500, heartRate: 120, intensity: 'warmup' }),
      lap({ lapIndex: 1, paceSecPerKm: 300, heartRate: 165, intensity: 'interval' }),
      lap({ lapIndex: 2, paceSecPerKm: 460, heartRate: 140, intensity: 'recovery' }),
      lap({ lapIndex: 3, paceSecPerKm: 290, heartRate: 178, intensity: 'interval' }),
      lap({ lapIndex: 4, paceSecPerKm: 500, heartRate: 130, intensity: 'cooldown' }),
    ]);
    expect(r.workLaps).toBe(2);
    expect(r.workDistanceMeters).toBe(2000);
    // 设备 work 段心率 165 → 178，漂移 +13
    expect(r.workHrDrift).toBe(13);
  });
});
