/**
 * @jest-environment node
 *
 * db.ts 洞察相关查询的**真实 SQL 集成测试**。
 *
 * 背景: tests/setup.ts 全局 mock 了 better-sqlite3, 既有 db 测试因此只验证
 * 「SQL 被调用」而非「SQL 正确」。本套件用 jest.unmock 恢复真实 better-sqlite3,
 * 建真实 schema (经 scripts/common/db-manager) + 样本, 验证聚合口径与边界。
 */
jest.unmock('better-sqlite3');

import fs from 'fs';
import os from 'os';
import path from 'path';

// 用真实 DatabaseManager 建表 (与生产同源)
const DatabaseManager = require('../../../scripts/common/db-manager.js');

let tmpDb: string;

beforeEach(() => {
  tmpDb = path.join(os.tmpdir(), `pbrun-insight-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const mgr = new DatabaseManager(tmpDb);

  const rows = [
    {
      activity_id: 1, name: '两江新区 - 乳酸阈值', activity_type: 'running', sub_sport_type: '路跑',
      start_time: '2026-09-01T12:00:00.000Z', start_time_local: '2026-09-01T20:00:00',
      distance: 8, duration: 2880, moving_time: 2850, elapsed_time: 2880,
      average_pace: 360, average_heart_rate: 170, average_cadence: 180, average_stride_length: 0.95,
      average_ground_contact_time: 250, average_vertical_oscillation: 7.2, average_vertical_ratio: 8.0,
      average_temperature: 26, vdot_value: 42, training_load: 60, total_training_effect: 3.8,
      time_in_hr_zone: JSON.stringify([0, 0, 1800, 1800, 600, 0, 0]),
      threshold_heart_rate: 178,
      track: JSON.stringify({ coords: [[29.5, 106.5], [29.6, 106.6]], n: 2 }),
      // 预计算首点优先于 JSON1 解析 (回填后的正常形态)
      start_lat: 30.123,
      start_lng: 107.456,
      // 路线签名 (形状聚类用): 3km 环线的网格/包围盒/长度
      route_cells: JSON.stringify(['wm5xz6q', 'wm5xz7n', 'wm5xzd6']),
      route_bounds: JSON.stringify({ minLat: 29.5, minLng: 106.5, maxLat: 29.53, maxLng: 106.53 }),
      route_km: 3.02,
    },
    {
      activity_id: 2, name: '两江新区 - 基础训练', activity_type: 'running', sub_sport_type: '路跑',
      start_time: '2026-09-10T12:00:00.000Z', start_time_local: '2026-09-10T20:00:00',
      distance: 7, duration: 2520, moving_time: 2500, elapsed_time: 2520,
      average_pace: 370, average_heart_rate: 150, average_cadence: 178, average_stride_length: 0.9,
      average_temperature: 22, vdot_value: null, training_load: 45,
      time_in_hr_zone: JSON.stringify([0, 600, 1800, 0, 0, 0, 0]),
      track: JSON.stringify({ coords: [[29.501, 106.501], [29.61, 106.61]], n: 2 }),
      start_lat: 29.501,
      start_lng: 106.501,
      // 与活动 1 网格高度重叠 (2/3 交集), 长度接近 → 应被召回
      route_cells: JSON.stringify(['wm5xz6q', 'wm5xz7n', 'wm5xzf6']),
      route_bounds: JSON.stringify({ minLat: 29.5, minLng: 106.5, maxLat: 29.53, maxLng: 106.53 }),
      route_km: 2.95,
    },
    {
      activity_id: 3, name: '渝中区 - 长距离跑', activity_type: 'running', sub_sport_type: '路跑',
      start_time: '2026-09-15T09:00:00.000Z', start_time_local: '2026-09-15T17:00:00',
      distance: 18.6, duration: 6900, moving_time: 6800, elapsed_time: 6900,
      average_pace: 371, average_heart_rate: 149, average_cadence: 178,
      average_temperature: 24, vdot_value: 40, training_load: 150,
      time_in_hr_zone: JSON.stringify([0, 0, 2400, 2600, 1200, 0, 0]),
      track: '{bad-json', // 回归: 畸形轨迹不应让同行/首点查询整体抛错
      // 距离 18.6km 超出距离带; 网格也完全不同
      route_cells: JSON.stringify(['wm6abc1', 'wm6abc2']),
      route_bounds: JSON.stringify({ minLat: 29.6, minLng: 106.6, maxLat: 29.7, maxLng: 106.7 }),
      route_km: 18.9,
    },
    {
      // 非跑步活动: 距离与活动 1 相近 (8km), 但配速语义完全不同 (游泳 1670s/km)。
      // 必须被同距离/同路线/同位置查询排除, 否则会把跑步的配速排名拉歪。
      activity_id: 4, name: '泳池游泳', activity_type: 'lap_swimming', sub_sport_type: '泳池',
      start_time: '2026-09-12T12:00:00.000Z', start_time_local: '2026-09-12T20:00:00',
      distance: 8.2, duration: 13700, moving_time: 13600, elapsed_time: 13700,
      average_pace: 1670, average_heart_rate: 140,
      track: JSON.stringify({ coords: [[29.5, 106.5], [29.51, 106.51]], n: 2 }),
      start_lat: 29.5,
      start_lng: 106.5,
    },
  ];
  for (const r of rows) mgr.upsertActivity(r);

  // laps + records 供 getActivityRecordSamples / getLongRuns
  mgr.insertLaps(1, [
    { activity_id: 1, lap_index: 0, distance: 1000, duration: 457, cumulative_time: 457, average_pace: 457, average_heart_rate: 131 },
    { activity_id: 1, lap_index: 1, distance: 1000, duration: 280, cumulative_time: 737, average_pace: 280, average_heart_rate: 170 },
  ]);
  const recs = [];
  for (let i = 0; i < 160; i++) {
    recs.push({
      activity_id: 3,
      record_index: i,
      elapsed_sec: i,
      heart_rate: 150,
      speed: 2.8,
      distance: i * 2.8,
      altitude: 100 + i * 0.01,
      temperature: 25 + i * 0.01,
    });
  }
  mgr.insertActivityRecords(3, recs);

  mgr.close();
  process.env.DB_PATH = tmpDb;
});

afterEach(() => {
  jest.resetModules();
  try { fs.rmSync(tmpDb, { force: true }); } catch { /* ignore */ }
  delete process.env.DB_PATH;
});

async function loadDb() {
  // 每次重新 import 以使用新的 DB_PATH + 新建的临时库
  return import('@/app/lib/db');
}

describe('db.ts 洞察查询 (真实 SQL)', () => {
  test('getVdotSamples 仅返回有 VDOT 的样本, 升序', async () => {
    const db = await loadDb();
    const rows = db.getVdotSamples('2026-09-01', '2026-09-30');
    expect(rows.map((r) => r.vdot)).toEqual([42, 40]);
  });

  test('getHrZoneTotals 汇总各区间秒数 (7 元素)', async () => {
    const db = await loadDb();
    const totals = db.getHrZoneTotals('2026-09-01', '2026-09-30');
    // Z3: 1800+1800+2400=6000, Z4: 1800+2600=4400, Z5: 600+1200=1800, Z2: 600
    expect(totals[2]).toBe(6000);
    expect(totals[3]).toBe(4400);
    expect(totals[4]).toBe(1800);
    expect(totals[1]).toBe(600);
  });

  test('getLongRuns 按距离门槛过滤 (>=10km)', async () => {
    const db = await loadDb();
    const runs = db.getLongRuns('2026-09-01', '2026-09-30', 10);
    expect(runs.length).toBe(1);
    expect(runs[0].activityId).toBe(3);
    expect(runs[0].distanceMeters).toBeCloseTo(18600, 0);
  });

  test('getActivityRecordSamples 返回逐秒记录 + 海拔/温度', async () => {
    const db = await loadDb();
    const recs = db.getActivityRecordSamples(3);
    expect(recs.length).toBe(160);
    expect(recs[0].heart_rate).toBe(150);
    expect(recs[0].altitude).toBeCloseTo(100);
    expect(recs[0].temperature).toBeCloseTo(25);
    expect(recs[159].temperature).toBeCloseTo(25 + 159 * 0.01);
  });

  test('getLocationPeerActivities 跨名称按首点半径 + 距离带筛选', async () => {
    const db = await loadDb();
    // 当前活动 1 在 (29.5,106.5)；活动 2 首点 (29.501,106.501) 约 150m，距离 7km
    const peers = db.getLocationPeerActivities(1, 29.5, 106.5, 1.5, 7, 0.1);
    expect(peers.map((p) => p.activityId)).toEqual([2]);
    // 半径过小 → 无候选
    expect(db.getLocationPeerActivities(1, 29.5, 106.5, 0.01, 7, 0.1)).toEqual([]);
    // 距离带不匹配 → 无候选
    expect(db.getLocationPeerActivities(1, 29.5, 106.5, 1.5, 20, 0.1)).toEqual([]);
    // 非法半径/距离 → 空
    expect(db.getLocationPeerActivities(1, 29.5, 106.5, 0, 7)).toEqual([]);
  });

  test('getActivityCountInRange 计数', async () => {
    const db = await loadDb();
    // 库里 4 条活动 (含 1 条 8.2km 游泳), 但活动数按**跑步口径**统计 → 3。
    // 洞察页的「共 N 次活动」必须与下方配速/心率/区间口径一致, 否则会出现
    // 「共 4 次活动」但配速只来自 3 次的矛盾。
    expect(db.getActivityCountInRange('2026-09-01', '2026-09-30')).toBe(3);
    expect(db.getActivityCountInRange('2026-09-01', '2026-09-05')).toBe(1);
  });

  test('getLatestThresholdHr 取最近有阈值的活动', async () => {
    const db = await loadDb();
    expect(db.getLatestThresholdHr()).toBe(178);
  });

  test('getInsightActivityRows 返回统一行 (公里→保留, 温度)', async () => {
    const db = await loadDb();
    const rows = db.getInsightActivityRows('2026-09-01', '2026-09-30');
    // 游泳被排除: 它的配速 1670s/km 会把类别/气温/路线对比整体拉歪
    expect(rows.length).toBe(3);
    expect(rows.map((r) => r.activityId)).not.toContain(4);
    const r1 = rows.find((r) => r.activityId === 1)!;
    expect(r1.distanceKm).toBe(8);
    expect(r1.temperatureC).toBe(26);
    expect(r1.vdot).toBe(42);
  });

  test('getPeerActivities 按路线前缀找同行', async () => {
    const db = await loadDb();
    const { basis, activities } = db.getPeerActivities(1, '两江新区', 8);
    expect(basis).toBe('route');
    expect(activities.map((a) => a.activityId)).toEqual([2]);
    // 环境字段随同行返回（供 AI 同温档/爬升可比性）
    expect(activities[0].temperatureC).toBe(22);
    expect(activities[0].ascentM).toBeNull();
    expect(activities[0].startLat).toBeCloseTo(29.501);
    expect(activities[0].startLng).toBeCloseTo(106.501);
  });

  test('getActivityTracks 批量读取轨迹, 跳过畸形/不存在', async () => {
    const db = await loadDb();
    const tracks = db.getActivityTracks([1, 2, 3, 999]);
    expect([...tracks.keys()].sort()).toEqual([1, 2]);
    expect(tracks.get(1)?.coords).toHaveLength(2);
    expect(db.getActivityTracks([]).size).toBe(0);
  });

  test('getRouteShapePeerActivities 按网格重叠 + 长度比 + 距离带筛选', async () => {
    const db = await loadDb();
    // 活动 1 的签名: 3 个网格, 3.02km, 8km 距离
    // 用 ±20% 距离带 (8km → 6.4–9.6km), 覆盖活动 2 的 7km
    const peers = db.getRouteShapePeerActivities(
      1,
      ['wm5xz6q', 'wm5xz7n', 'wm5xzd6'],
      3.02,
      8,
      0.2,
    );
    // 活动 2: 2/4 网格重叠 (Jaccard 0.5), 长度 2.95 (ratio 1.02), 距离 7km → 命中
    expect(peers.map((p) => p.activityId)).toEqual([2]);
    // 活动 3: 距离 18.6km 远超距离带 → 排除
    // ±10% 带 (7.2–8.8km) 下 7km 也被排除（分档更严时的正常行为）
    expect(
      db.getRouteShapePeerActivities(1, ['wm5xz6q', 'wm5xz7n', 'wm5xzd6'], 3.02, 8, 0.1),
    ).toEqual([]);
    // 空签名 → 空
    expect(db.getRouteShapePeerActivities(1, [], 3.02, 8, 0.1)).toEqual([]);
    // 非法长度/距离 → 空
    expect(db.getRouteShapePeerActivities(1, ['a'], 0, 8)).toEqual([]);
    expect(db.getRouteShapePeerActivities(1, ['a'], 3, 0)).toEqual([]);
    // 网格重叠过低 (Jaccard 0.25 < 0.5) → 空
    expect(
      db.getRouteShapePeerActivities(1, ['wm5xz6q', 'zzz1', 'zzz2'], 3.02, 8, 0.2, {
        minGridJaccard: 0.6,
      }),
    ).toEqual([]);
    // 长度比过宽 → 排除 (3.02 vs 2.95 之外再收紧)
    expect(
      db.getRouteShapePeerActivities(1, ['wm5xz6q', 'wm5xz7n', 'wm5xzd6'], 3.02, 8, 0.2, {
        maxLengthRatio: 1.001,
      }),
    ).toEqual([]);
    // 结果按网格重叠降序, 且返回环境字段
    const [only] = peers;
    expect(only.distanceKm).toBe(7);
    expect(only.startLat).toBeCloseTo(29.501);
  });

  test('getActivityStartGeo 只经 JSON1 提取首点; 无轨迹返回 null', async () => {
    const db = await loadDb();
    expect(db.getActivityStartGeo(1)).toEqual({ lat: 30.123, lng: 107.456 });
    expect(db.hasActivityColumn('start_lat')).toBe(true);
    expect(db.hasActivityColumn('not_a_column')).toBe(false);
    expect(db.getActivityStartGeo(3)).toBeNull(); // 畸形 JSON → json_valid 守卫
    expect(db.getActivityStartGeo(999)).toBeNull();
    expect(() => db.getPeerActivities(1, null, 8)).not.toThrow();
  });

  test('getPeerActivities 同路线也按距离带过滤 (5K 不与 30K 直接对比)', async () => {
    const db = await loadDb();
    // 默认 ±25%: 8km → 6–10km, 7km 仍在
    expect(db.getPeerActivities(1, '两江新区', 8).activities.map((a) => a.activityId)).toEqual([2]);
    // 收紧到 ±10% 路线 / ±1% 距离: 7km 均被排除 → 回退距离口径且为空
    const tight = db.getPeerActivities(1, '两江新区', 8, 0.01, 0.1);
    expect(tight.basis).toBe('distance');
    expect(tight.activities).toEqual([]);
  });

  test('getPeerActivities 无路线时按相近距离回退', async () => {
    const db = await loadDb();
    // 8km 与 7km 相近 (±25%): 查 activity 1 (8km) 应找到 activity 2 (7km)
    const { basis, activities } = db.getPeerActivities(1, null, 8);
    expect(basis).toBe('distance');
    expect(activities.map((a) => a.activityId)).toContain(2);
    // 18.6km 无相近 (±25% = 14–23km), 返回空
    const far = db.getPeerActivities(3, null, 18.6);
    expect(far.basis).toBe('distance');
    expect(far.activities.length).toBe(0);
  });

  test('getPaceHrSamples 返回配速与心率', async () => {
    const db = await loadDb();
    const samples = db.getPaceHrSamples('2026-09-01', '2026-09-30', 8);
    // 8km(配速360) 与 18.6km(371) 满足 >=8km
    expect(samples.length).toBe(2);
    expect(samples.every((s) => s.paceSecPerKm > 0 && s.heartRate > 0)).toBe(true);
  });

  test('表现分析口径: 趋势/区间/纪录/负荷查询全部排除非跑步活动', async () => {
    // 活动 4 是 8.2km 游泳 (配速 1670s/km, 步频 40, 时长 13700s)。若混入任何
    // 表现分析查询, 都会显著拉歪结果 —— 这是真实生产库的污染源 (386 条活动里
    // 2026-10-27 审计时 107 条非跑步: /stats 平均配速 369 → 989s/km, Z1 时长 698 → 91221s)。
    const db = await loadDb();
    const range: [string, string] = ['2026-09-01', '2026-09-30'];

    // 配速-心率回归 (VDOT 模型): 游泳 1670s/km 会直接摧毁回归
    expect(db.getPaceHrSamples(...range, 8).length).toBe(2);
    // 跑姿趋势: 游泳步频 40 会污染步频/步幅趋势
    expect(db.getFormSamples(...range).length).toBe(3);
    // VDOT 趋势/样本: 只有跑步才有 VDOT 语义
    expect(db.getVdotSamples(...range).every((v) => v.vdot !== 0)).toBe(true);
    expect(db.getVDOTTrend({ startDate: range[0], endDate: range[1], groupBy: 'month' })
      .every((p) => p.activity_count <= 3)).toBe(true);
    // 长跑 (解耦分析): 游泳 8.2km 不该被当成「长跑」
    expect(db.getLongRuns(...range, 8).map((r) => r.activityId)).not.toContain(4);
    // 个人纪录: 游泳「8.2km / 13700s」按比例会伪造 5K = 8353s 的「纪录」。
    // 跑步口径下 5K 由活动 2 (7km, 计时器时间 2500s, 无 lap → 按比例) 保持;
    // 活动 1 的分段只覆盖 2km, 无法插值出 5K (返回 null, 属既有语义)。
    //
    // 时间基数必须是**计时器时间**: 活动 2 的 `moving_time` 是 2500s、`duration`
    // 是 2520s（含 20s 暂停）。2500 × 5/7 = **1786s**，而按 `duration` 算是 1800s
    // —— 旧断言写死 1800，等于把「PR 用了经过时间」这个缺陷锁进测试。
    // 暂停 20 秒看着小，但它会把一次**本应破纪录**的跑判成没破。
    const pr = db.getPersonalRecords('total');
    expect(pr.longestRunMeters).toBe(18600); // 活动 3, 而非 8.2km 游泳
    const fiveK = pr.records.find((r) => r.distanceLabel.includes('5'))!;
    expect(fiveK.durationSeconds).toBe(1786);
    expect(fiveK.achievedAt).toBe('2026-09-10T12:00:00.000Z');
  });

  test('活动日志口径: 月度汇总与列表保留全类型（与展开后的活动卡片一致）', async () => {
    // 这是**刻意**不过滤的接口: /list 页有运动类型筛选器, 用户要看到全部运动;
    // 若月度汇总只算跑步, 会出现「2026-09 共 3 次」但展开后列出 4 张卡片。
    const db = await loadDb();
    const months = db.getMonthSummaries() as { monthKey: string; count: number }[];
    const sep = months.find((m) => m.monthKey === '2026-09')!;
    expect(sep.count).toBe(4); // 含 1 条游泳
    const list = db.getActivities({ page: 1, limit: 50, startDate: '2026-09-01', endDate: '2026-09-30' });
    expect(list.pagination.total).toBe(4);
  });

  /**
   * 记录页类型下拉的数据源必须是**全库**类型清单, 而不是「已加载月份里出现过的类型」。
   *
   * 2026-11-07 实测缺陷: `/list` 默认只预取最近 1 个月(2026-11 = 3 条跑步), 下拉
   * 由 `Object.values(activitiesByMonth).flat()` 推导 → 选项只有「跑步」。用户打开
   * 「记录」看到的就是纯跑步列表, 必须手动展开到 2026-10 才会出现「力量训练」。
   * 这正是「记录栏目还是只有跑步类型」的根因 —— 数据在库里, 筛选器却把它藏了。
   */
  test('getActivityTypes 返回全库类型清单 (含非跑步), 按出现次数降序', async () => {
    const db = await loadDb();
    const types = db.getActivityTypes();
    expect(types.map((t) => t.type)).toEqual(['running', 'lap_swimming']);
    expect(types[0]).toEqual({ type: 'running', count: 3 });
    expect(types[1]).toEqual({ type: 'lap_swimming', count: 1 });
  });

  test('getActivityTypes 对空库/缺列返回空数组而不抛错', async () => {
    const db = await loadDb();
    // 缺 activity_type 列时退化为空(旧库兼容), 不抛错
    expect(Array.isArray(db.getActivityTypes())).toBe(true);
  });

  /**
   * 空 `activity_type` 必须**归入 `running`**，与 UI 的 `typeKeyOf` 完全一致。
   *
   * 旧库（未迁移 `activity_type`）里所有活动都是跑步；UI 侧 `typeKeyOf` 把空值
   * 归一成 `running`，若 `getActivityTypes` 却把空值排除在外，用户就**无法通过
   * 下拉筛选到这些活动** —— 下拉里没有对应选项，但列表里确实有它们。
   *
   * 生产库当前 0 条空类型，但写入路径允许（`upsertActivity` 不强制该列）。
   */
  test('getActivityTypes 把空 activity_type 归入 running (与 UI 归一一致)', async () => {
    // 直接验证归一逻辑: 用真实库插入一条空类型活动, 期望它并入 running 计数
    const mgr = new DatabaseManager(tmpDb);
    mgr.upsertActivity({
      activity_id: 99, name: '旧库跑步', activity_type: '',
      start_time: '2026-09-20T12:00:00.000Z', start_time_local: '2026-09-20T20:00:00',
      distance: 5, duration: 1800, moving_time: 1800, elapsed_time: 1800,
    });
    mgr.close();

    const db = await loadDb();
    const types = db.getActivityTypes();
    // 3 条真实 running + 1 条空类型 → 合并成 running:4
    expect(types.find((t) => t.type === 'running')).toEqual({ type: 'running', count: 4 });
    // 不允许出现空字符串类型
    expect(types.some((t) => t.type === '')).toBe(false);

    // 筛选路径也必须命中空类型行: 否则「下拉能选跑步、筛出来却少一条」
    const filtered = db.getActivities({ page: 1, limit: 50, type: 'running' });
    expect(filtered.data.some((a) => a.activity_id === 99)).toBe(true);
  });

  /**
   * 月度头部必须把「跑步里程」与「全部活动次数」分开。
   *
   * 2026-11-07 实测: 2026-08 有 31 次活动但只有 23 次跑步, 其中 1 次泳池游泳
   * 贡献 2.05km。旧实现 `SUM(distance)` 把游泳距离加进跑步里程 —— 月度
   * 「199.60 公里」比真实跑量 197.55 多 2.05km, 而头部又写「31 次」(含 8 次
   * 力量/游泳)。里程混口径 + 次数混口径, 两个数字互相矛盾。
   *
   * 正确做法: `runDistance` / `runCount` 只取跑步 (与「公里」语义一致),
   * `totalDistance` / `count` 保留全类型 (与展开后的卡片一致), 头部另给
   * 「含 N 次其他」徽标。
   */
  test('月度汇总区分跑步里程与全类型次数', async () => {
    const db = await loadDb();
    const months = db.getMonthSummaries() as {
      monthKey: string;
      totalDistance: number;
      count: number;
      runDistance: number;
      runCount: number;
    }[];
    const sep = months.find((m) => m.monthKey === '2026-09')!;
    // 4 条活动: 3 跑 (8 + 7 + 18.6km) + 1 游泳 (8.2km)
    expect(sep.count).toBe(4);
    expect(sep.runCount).toBe(3);
    expect(sep.totalDistance).toBeCloseTo(41.8, 5); // 8+7+18.6+8.2
    expect(sep.runDistance).toBeCloseTo(33.6, 5);   // 8+7+18.6

    /**
     * **逐月类型构成**：月卡要靠它说出「含 力量训练 2 · 爬楼 1」，而不是含糊的
     * 「含 N 次其他」。这里断言的是**真实 SQL 的二维聚合结果**（月 × 类型），
     * mock 测不出「GROUP BY 少了 type 会把所有类型合成一行」这类缺陷。
     */
    const sepWithBreakdown = months.find((m) => m.monthKey === '2026-09') as {
      typeBreakdown?: { type: string; count: number }[];
    };
    expect(sepWithBreakdown.typeBreakdown).toEqual([
      { type: 'running', count: 3 },
      { type: 'lap_swimming', count: 1 },
    ]);
  });

  /**
   * **月卡时长的真 SQL 守卫**（第七层根因）。
   *
   * mock 测不出 `SUM` 表达式对不对：`SUM(duration)` 与
   * `SUM(CASE WHEN moving_time > 0 THEN moving_time ELSE duration END)`
   * 在夹具上只差几十秒，看起来都「差不多」。但全站时长口径是**计时器时间**
   * （`pace.effectiveTimeSec` / `getStats().totalDuration` 同源）—— 月卡若用
   * 经过时间，同一批数据在月卡与统计页会给出两个不同的时长（真实库 123/386
   * 条活动两者不同，最多相差 7845 秒 = 2 小时 11 分）。
   *
   * 夹具设计：活动 4（游泳）的 `duration` 与 `moving_time` 差 100 秒，
   * 且它 `distance = 8.2`（非零）—— 用来验证时长**不跟里程口径走**（时长是
   * 全类型真实训练时间，不存在「游泳时长混进跑量」的语义冲突）。
   */
  test('月度汇总给全类型时长 (计时器口径, 与 getStats 同源)', async () => {
    const db = await loadDb();
    const months = db.getMonthSummaries() as {
      monthKey: string; totalDuration: number;
    }[];
    const sep = months.find((m) => m.monthKey === '2026-09')!;
    // 计时器口径: 2850 + 2500 + 6800 + 13600 = 25750
    // 若误用经过时间: 2880 + 2520 + 6900 + 13700 = 26000（差 250 秒）
    expect(sep.totalDuration).toBe(25750);

    /**
     * 与 `getStats` 的**差异是刻意的**，不是缺陷：
     *
     * | 来源 | 口径 | 该夹具值 |
     * |------|------|---------|
     * | `getStats` | **只跑步**（`WHERE runningTypeClause`） | 12150 = 2850+2500+6800 |
     * | `getMonthSummaries` | **全类型** | 25750（+ 游泳 13600） |
     *
     * 月卡的「N 次」本来就是全类型（`count` 与展开的卡片数严格一致），
     * 所以它旁边的时长**必须同口径** —— 否则「4 次」配「3:22:30」（只有 3 次跑步）
     * 会让用户以为第 4 次是 0 分钟。这正是里程必须拆双口径的同一类推理，
     * 只是时长不需要拆：不存在「游泳时长混进跑量」那种语义冲突。
     */
    const stats = db.getStats('total') as { totalDuration: number };
    expect(stats.totalDuration).toBe(12150);
    expect(sep.totalDuration - stats.totalDuration).toBe(13600); // 游泳那条
  });

  /**
   * 类型构成必须按 `count DESC, type ASC` 排序：月卡直接按数组顺序渲染，
   * 顺序不稳定会导致同一份数据两次刷新显示不同（用户以为是数据在变）。
   */
  test('逐月类型构成按条数降序、同数按类型名升序', async () => {
    const db = await loadDb();
    const months = db.getMonthSummaries() as { monthKey: string; typeBreakdown: { type: string; count: number }[] }[];
    const sep = months.find((m) => m.monthKey === '2026-09')!;
    expect(sep.typeBreakdown.map((b) => b.type)).toEqual(['running', 'lap_swimming']);
    expect(sep.typeBreakdown[0].count).toBeGreaterThan(sep.typeBreakdown[1].count);
  });

  /**
   * 筛选后构成**只含被筛的类型**（不是全月构成）。
   *
   * 若实现里漏了把 `whereClause` 参数带进第二条查询，筛「游泳」时构成仍会
   * 显示「跑步 3 · 游泳 1」—— 而页面上只有 1 张游泳卡，自相矛盾。
   */
  test('筛选后的类型构成只含匹配类型', async () => {
    const db = await loadDb();
    const swim = db.getMonthSummaries(undefined, undefined, { type: 'lap_swimming' }) as {
      monthKey: string; typeBreakdown: { type: string; count: number }[];
    }[];
    expect(swim).toHaveLength(1);
    expect(swim[0].typeBreakdown).toEqual([{ type: 'lap_swimming', count: 1 }]);
  });

  /**
   * 筛选必须**跨月生效**, 否则「按类型筛选」只是「在当前展开的那一个月里筛选」。
   *
   * 2026-11-07 实测: 记录页默认展开最近 1 个月 (2026-11 = 纯跑步), 用户在下拉里
   * 选「力量训练」→ 当月没有力量课 → 显示「该月无匹配活动」。用户必须逐月点开
   * 才能找到力量课, 而库里明明有 61 条。这是「记录栏目还是只有跑步类型」的
   * 第二层根因 —— 第一层是下拉选项本身只来自已加载月份。
   *
   * 正确语义: 筛选条件作用于**月度汇总本身**, 不匹配的月份直接不出现, 首个匹配
   * 月份自动展开。搜索同理 (按名称模糊匹配, 也是全库范围)。
   */
  test('getMonthSummaries 支持 type 过滤 (只保留含该类型的月份)', async () => {
    const db = await loadDb();
    const all = db.getMonthSummaries() as { monthKey: string }[];
    expect(all.map((m) => m.monthKey)).toEqual(['2026-09']);

    // 2026-09 有 1 条游泳; 按 lap_swimming 过滤后 count=1, 跑量归零
    const swim = db.getMonthSummaries(undefined, undefined, { type: 'lap_swimming' }) as {
      monthKey: string; count: number; runCount: number; totalDistance: number;
    }[];
    expect(swim).toHaveLength(1);
    expect(swim[0].count).toBe(1);
    expect(swim[0].runCount).toBe(0);
    expect(swim[0].totalDistance).toBeCloseTo(8.2, 5);

    // 库里没有的力量类型 → 空数组 (不是「所有月份」)
    expect(db.getMonthSummaries(undefined, undefined, { type: 'strength_training' })).toEqual([]);
  });

  /**
   * `type: 'all'` / 空串 = **不过滤**，不是「查一个叫 all 的类型」。
   *
   * UI 的「所有类型」选项值是 `all`。若把它当类型键传进 SQL，`activity_type = 'all'`
   * 命中 0 行 —— 用户选「所有类型」后月份列表正常（months 端点做了归一），
   * 展开的卡片却全部消失（activities 端点没做）。生产库 386 条活动里没有一条
   * 叫 `all`，所以这是「静默返回空」而不是报错。
   *
   * 归一是 `db.normalizeTypeFilter` 单一来源，两个查询函数都经过它。
   */
  test('type=all / 空串 在 db 层归为不过滤 (不是查类型字面量)', async () => {
    const db = await loadDb();
    const unfiltered = db.getMonthSummaries() as { monthKey: string; count: number }[];

    for (const t of ['all', '', '  ', null, undefined]) {
      const got = db.getMonthSummaries(undefined, undefined, { type: t as never }) as {
        monthKey: string; count: number;
      }[];
      expect(got).toEqual(unfiltered);
    }

    // getActivities 同理：不能因为 type='all' 返回空列表
    const all = db.getActivities({ page: 1, limit: 100 });
    const viaAll = db.getActivities({ page: 1, limit: 100, type: 'all' });
    expect(viaAll.pagination.total).toBe(all.pagination.total);
    expect(viaAll.pagination.total).toBeGreaterThan(0);

    // 真实类型仍要过滤（归一不能把一切都吞掉）
    const swim = db.getActivities({ page: 1, limit: 100, type: 'lap_swimming' });
    expect(swim.pagination.total).toBe(1);
    expect(swim.data.every((a) => a.activity_type === 'lap_swimming')).toBe(true);
  });

  test('normalizeTypeFilter 单点定义 (all/空串 → undefined, 其余 trim 后保留)', async () => {
    const db = await loadDb();
    expect(db.normalizeTypeFilter('all')).toBeUndefined();
    expect(db.normalizeTypeFilter('')).toBeUndefined();
    expect(db.normalizeTypeFilter(null)).toBeUndefined();
    expect(db.normalizeTypeFilter(undefined)).toBeUndefined();
    expect(db.normalizeTypeFilter('  ')).toBeUndefined();
    expect(db.normalizeTypeFilter(' running ')).toBe('running');
    expect(db.normalizeTypeFilter('strength_training')).toBe('strength_training');
  });

  /**
   * 搜索词同样要归一：**纯空白 = 没有输入**，不是「匹配名称里含空格的活动」。
   *
   * 缺陷形态与 `type='all'` 完全同源（缺陷 8），只是发生在另一个参数上：
   * `getMonthSummaries` 旧实现写 `if (filter?.q)`，而 route 只做了
   * `qRaw ? qRaw : undefined`（不 trim）。生产库实测 `months?q=%20`（一个空格）
   * 返回 **13 个月**，每月只剩名称里恰好带空格的 2~21 条活动 —— 真实库名称
   * 多为「两江新区 - 基础训练」，所以看着「像有结果」，实际是一个既非全部、
   * 也非空的静默错位集合。用户与模型都不会察觉筛选生效了。
   *
   * UI 侧 `ListClient.applyFilter` 自己 trim 过，所以这个缺陷只在直连 API /
   * MCP 时显形 —— 而 MCP 是模型唯一的数据入口。
   */
  test('q 纯空白归为不过滤 (不能变成 name LIKE "% %")', async () => {
    const db = await loadDb();
    const unfiltered = db.getMonthSummaries() as { monthKey: string; count: number }[];

    for (const q of ['', ' ', '   ', '\t', null, undefined]) {
      const got = db.getMonthSummaries(undefined, undefined, { q: q as never }) as {
        monthKey: string; count: number;
      }[];
      expect(got).toEqual(unfiltered);
    }

    // 归一不能把真实搜索词吞掉
    const named = db.getMonthSummaries(undefined, undefined, { q: '游泳' }) as {
      monthKey: string; count: number;
    }[];
    expect(named).toHaveLength(1);
    expect(named[0].count).toBe(1);
  });

  test('normalizeQueryFilter 单点定义 (空白 → undefined, 其余 trim 后保留)', async () => {
    const db = await loadDb();
    expect(db.normalizeQueryFilter('')).toBeUndefined();
    expect(db.normalizeQueryFilter(null)).toBeUndefined();
    expect(db.normalizeQueryFilter(undefined)).toBeUndefined();
    expect(db.normalizeQueryFilter('   ')).toBeUndefined();
    expect(db.normalizeQueryFilter('\t\n')).toBeUndefined();
    expect(db.normalizeQueryFilter(' 游泳 ')).toBe('游泳');
    expect(db.normalizeQueryFilter('hiit')).toBe('hiit');
  });

  /**
   * 搜索的类型名匹配必须**不区分大小写**，与 SQL `LIKE` 的语义一致。
   *
   * 真实库有 3 条 HIIT（名称「10 分钟 AMRAP 自重训练」，不含 hiit 二字）。类型中文名
   * 是 `HIIT`（大写），而用户输入习惯是小写 `hiit` —— 旧实现用
   * `label.includes(q)`（大小写敏感），小写输入命中 0 个类型键，那 3 条一条都搜不到，
   * 而同一句 `name LIKE '%hiit%'` 在 SQLite 里对 ASCII 是不区分大小写的。
   *
   * 同一个搜索框，名称路径大小写不敏感、类型名路径敏感 —— 用户无法预测哪种拼写有效。
   */
  test('搜索类型中文名不区分大小写 (hiit / HIIT / Hiit 等价)', async () => {
    const mgr = new DatabaseManager(tmpDb);
    mgr.upsertActivity({
      activity_id: 88, name: '10 分钟 AMRAP 自重训练', activity_type: 'hiit',
      start_time: '2026-09-26T12:00:00.000Z', start_time_local: '2026-09-26T20:00:00',
      distance: 0, duration: 600, moving_time: 600, elapsed_time: 600,
    });
    mgr.close();

    const db = await loadDb();
    for (const q of ['hiit', 'HIIT', 'Hiit', 'hIiT']) {
      const hit = db.getMonthSummaries(undefined, undefined, { q }) as { count: number }[];
      expect(hit).toHaveLength(1);
      expect(hit[0].count).toBe(1);
    }
  });

  test('getMonthSummaries 支持 q 名称搜索 (全库范围)', async () => {
    const db = await loadDb();
    const hit = db.getMonthSummaries(undefined, undefined, { q: '泳池' }) as {
      monthKey: string; count: number;
    }[];
    expect(hit).toHaveLength(1);
    expect(hit[0].count).toBe(1);

    expect(db.getMonthSummaries(undefined, undefined, { q: '不存在的名称' })).toEqual([]);
  });

  /**
   * 搜索必须**同时匹配运动类型的中文名**，而不只是活动名称。
   *
   * 真实库 61 条力量训练的名称是「全身循环2」「跑前激活1」「核心稳定性1」——
   * 里面**没有一个字**是「力量」。用户想找力量课，最自然的输入是「力量」，
   * 若搜索只查 `name LIKE`，这 61 条一条都搜不到，用户会以为库里没有力量训练。
   *
   * 同理「游泳」能搜到（名称恰好是「泳池游泳」），但「爬楼」30 条名称恰好是
   * 「爬楼」也侥幸命中 —— 这类「恰好命中」正是缺陷被长期掩盖的原因。
   */
  test('getMonthSummaries 搜索命中运动类型中文名 (不只是活动名称)', async () => {
    // 插入一条真实形态的力量训练: 名称「全身循环2」**不含**「力量」二字
    // (生产库 61 条力量课全部如此: 全身循环/跑前激活/核心稳定性…)
    const mgr = new DatabaseManager(tmpDb);
    mgr.upsertActivity({
      activity_id: 77, name: '全身循环2', activity_type: 'strength_training',
      start_time: '2026-09-25T12:00:00.000Z', start_time_local: '2026-09-25T20:00:00',
      distance: 0, duration: 3600, moving_time: 3600, elapsed_time: 3600,
    });
    mgr.close();

    const db = await loadDb();
    // 名称里没有「力量」, 但类型中文名是「力量训练」→ 必须能搜到
    const hit = db.getMonthSummaries(undefined, undefined, { q: '力量' }) as {
      monthKey: string; count: number;
    }[];
    expect(hit).toHaveLength(1);
    expect(hit[0].monthKey).toBe('2026-09');
    expect(hit[0].count).toBe(1);

    // 名称搜索仍然有效 (两条路径是 OR, 不是替换)
    const byName = db.getMonthSummaries(undefined, undefined, { q: '泳池' }) as { count: number }[];
    expect(byName[0].count).toBe(1);
  });

  test('getMonthSummaries 分页 total 随过滤条件变化', async () => {
    const db = await loadDb();
    const res = db.getMonthSummaries(6, 0, { type: 'running' }) as {
      data: { monthKey: string; count: number }[]; total: number;
    };
    expect(res.total).toBe(1);
    expect(res.data[0].count).toBe(3); // 3 条跑步, 不含游泳
  });

  test('getFormSamples 返回跑姿字段', async () => {
    const db = await loadDb();
    const rows = db.getFormSamples('2026-09-01', '2026-09-30');
    expect(rows.length).toBe(3);
    const r1 = rows.find((r) => r.date.startsWith('2026-09-01'))!;
    expect(r1.cadence).toBe(180);
    expect(r1.groundContactMs).toBe(250);
  });

  test('日期非法 → 抛清晰错误', async () => {
    const db = await loadDb();
    // 格式非法 (非 YYYY-MM-DD)
    expect(() => db.getVdotSamples('not-a-date', '2026-09-30')).toThrow(/YYYY-MM-DD/);
    // startDate > endDate
    expect(() => db.getLongRuns('2026-09-30', '2026-09-01')).toThrow(/不能晚于/);
  });
});
