/**
 * @jest-environment node
 *
 * `updateLapFields` / `updateLapCycles` 的「只改指定列」契约。
 *
 * ## 为什么这两个方法必须单独测（而不是靠 `insertLaps` 的用例顺带覆盖）
 *
 * 它们是**回填**路径：`backfill-fit-fields.js` 用 `updateLapFields(id, laps,
 * ['total_cycles','intensity','swim_stroke'])` 给已有 3426 段真实 lap 补列。
 * `insertLaps` 是 DELETE + 整体 INSERT，解析器不产出的列会被写成 NULL ——
 * 回填若走那条路，等于用「这次没解析到的字段」覆盖「上次已经回填好的字段」。
 * 所以「只动传入的列、其它列一字不改」是数据安全的前提，而不是风格偏好。
 *
 * 这里钉四件事，全是「错了不报错、只静默改坏数据」的类型：
 *   1. 只更新传入的列，其余列保持原值（核心契约）；
 *   2. 列名白名单：未知列被丢弃，不拼进 SQL（注入面）；
 *   3. 该 lap 所有目标列都为空 → 跳过（不写一行 NULL 覆盖已有值）；
 *   4. 返回实际更新段数，空入参返回 0（调用方用它打日志）。
 *
 * 用真实内存库（`jest.unmock('better-sqlite3')`）：价值全在「对真实 schema
 * 的 UPDATE 是否真的只碰那几列」。
 */
jest.unmock('better-sqlite3');
const DatabaseManager = require('../../../scripts/common/db-manager');

function makeDb() {
  const mgr = new DatabaseManager(':memory:');
  // 满足 activities NOT NULL 约束
  const nn = mgr.db
    .prepare('PRAGMA table_info(activities)')
    .all()
    .filter((c) => c.notnull && c.name !== 'activity_id');
  const act = {
    activity_id: 1,
    start_time: '2026-09-01T00:00:00Z',
    start_time_local: '2026-09-01T08:00:00',
  };
  for (const c of nn) act[c.name] = c.type === 'INTEGER' || c.type === 'REAL' ? 0 : 'x';
  mgr.upsertActivity(act);
  return mgr;
}

const readLaps = (mgr) =>
  mgr.db
    .prepare('SELECT * FROM activity_laps WHERE activity_id = 1 ORDER BY lap_index')
    .all();

describe('db-manager.updateLapFields', () => {
  let mgr;
  beforeEach(() => {
    mgr = makeDb();
    // 三段真实形态：1 km / 1 km / 收尾 0.4 km
    mgr.insertLaps(1, [
      { activity_id: 1, lap_index: 0, distance: 1000, duration: 300, cumulative_time: 300 },
      { activity_id: 1, lap_index: 1, distance: 1000, duration: 305, cumulative_time: 605 },
      { activity_id: 1, lap_index: 2, distance: 400, duration: 120, cumulative_time: 725 },
    ]);
  });
  afterEach(() => mgr.close());

  test('只更新传入的列，其余列一字不改', () => {
    // 先写入两列「已有值」，模拟前一轮回填的结果
    mgr.db
      .prepare('UPDATE activity_laps SET average_power = 300, intensity = ? WHERE activity_id = 1')
      .run('active');

    const n = mgr.updateLapFields(
      1,
      [
        { lap_index: 0, total_cycles: 300 },
        { lap_index: 1, total_cycles: 305 },
        { lap_index: 2, total_cycles: 120 },
      ],
      ['total_cycles'],
    );

    expect(n).toBe(3);
    const laps = readLaps(mgr);
    expect(laps.map((l) => l.total_cycles)).toEqual([300, 305, 120]);
    // 关键：没传的列必须原样保留（旧实现走 insertLaps 会把它们写成 NULL）
    expect(laps.map((l) => l.average_power)).toEqual([300, 300, 300]);
    expect(laps.map((l) => l.intensity)).toEqual(['active', 'active', 'active']);
    // 其它基础列也不受影响
    expect(laps.map((l) => l.distance)).toEqual([1000, 1000, 400]);
    expect(laps.map((l) => l.cumulative_time)).toEqual([300, 605, 725]);
  });

  test('多列同写：每列各取各的值', () => {
    const n = mgr.updateLapFields(
      1,
      [
        { lap_index: 0, total_cycles: 300, intensity: 'warmup', swim_stroke: 'freestyle' },
        { lap_index: 1, total_cycles: 305, intensity: 'active', swim_stroke: 'mixed' },
      ],
      ['total_cycles', 'intensity', 'swim_stroke'],
    );
    expect(n).toBe(2);
    const laps = readLaps(mgr);
    expect(laps[0].total_cycles).toBe(300);
    expect(laps[0].intensity).toBe('warmup');
    expect(laps[0].swim_stroke).toBe('freestyle');
    expect(laps[1].intensity).toBe('active');
    expect(laps[1].swim_stroke).toBe('mixed');
    // 未传的 lap 2 保持 NULL
    expect(laps[2].total_cycles).toBeNull();
    expect(laps[2].intensity).toBeNull();
  });

  test('未知列名被白名单丢弃，不拼进 SQL（注入面）', () => {
    const n = mgr.updateLapFields(
      1,
      [{ lap_index: 0, total_cycles: 300 }],
      ['total_cycles', 'average_pace; DROP TABLE activity_laps; --'],
    );
    // 只剩合法列 → 仍然更新成功，且表还在
    expect(n).toBe(1);
    const laps = readLaps(mgr);
    expect(laps).toHaveLength(3);
    expect(laps[0].total_cycles).toBe(300);
  });

  test('全部列名都非法 → 返回 0，一行都不改', () => {
    const n = mgr.updateLapFields(1, [{ lap_index: 0, total_cycles: 999 }], ['not_a_column']);
    expect(n).toBe(0);
    expect(readLaps(mgr)[0].total_cycles).toBeNull();
  });

  test('该 lap 所有目标列都为空 → 跳过，不覆盖已有值', () => {
    mgr.db.prepare('UPDATE activity_laps SET total_cycles = 111 WHERE activity_id = 1').run();
    const n = mgr.updateLapFields(
      1,
      [
        { lap_index: 0, total_cycles: null },
        { lap_index: 1, total_cycles: 305 },
      ],
      ['total_cycles'],
    );
    expect(n).toBe(1);
    const laps = readLaps(mgr);
    // lap 0 被跳过 → 保留 111（写成 NULL 就是静默丢数据）
    expect(laps[0].total_cycles).toBe(111);
    expect(laps[1].total_cycles).toBe(305);
  });

  test('入参为空 / 非数组 → 返回 0', () => {
    expect(mgr.updateLapFields(1, [], ['total_cycles'])).toBe(0);
    expect(mgr.updateLapFields(1, null, ['total_cycles'])).toBe(0);
    expect(mgr.updateLapFields(1, [{ lap_index: 0, total_cycles: 1 }], [])).toBe(0);
    expect(mgr.updateLapFields(1, [{ lap_index: 0, total_cycles: 1 }], null)).toBe(0);
    expect(readLaps(mgr)[0].total_cycles).toBeNull();
  });

  test('幂等：同一批数据重复调用，结果与段数不变', () => {
    const laps = [
      { lap_index: 0, total_cycles: 300 },
      { lap_index: 1, total_cycles: 305 },
    ];
    expect(mgr.updateLapFields(1, laps, ['total_cycles'])).toBe(2);
    expect(mgr.updateLapFields(1, laps, ['total_cycles'])).toBe(2);
    expect(readLaps(mgr).map((l) => l.total_cycles)).toEqual([300, 305, null]);
  });

  test('只影响指定 activity_id（不串行到别的活动）', () => {
    mgr.upsertActivity({
      activity_id: 2,
      start_time: '2026-09-02T00:00:00Z',
      start_time_local: '2026-09-02T08:00:00',
      name: 'x',
      distance: 0,
      duration: 0,
      moving_time: 0,
      elapsed_time: 0,
    });
    mgr.insertLaps(2, [
      { activity_id: 2, lap_index: 0, distance: 1000, duration: 300, cumulative_time: 300 },
    ]);
    mgr.updateLapFields(1, [{ lap_index: 0, total_cycles: 300 }], ['total_cycles']);
    const other = mgr.db
      .prepare('SELECT total_cycles FROM activity_laps WHERE activity_id = 2')
      .all();
    expect(other[0].total_cycles).toBeNull();
  });

  test('lap_index 不匹配时返回 0（不误改相邻段）', () => {
    const n = mgr.updateLapFields(1, [{ lap_index: 99, total_cycles: 300 }], ['total_cycles']);
    expect(n).toBe(0);
    expect(readLaps(mgr).every((l) => l.total_cycles === null)).toBe(true);
  });
});

describe('db-manager.updateLapCycles（deprecated 薄封装）', () => {
  let mgr;
  beforeEach(() => {
    mgr = makeDb();
    mgr.insertLaps(1, [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 60, cumulative_time: 60 },
      { activity_id: 1, lap_index: 1, distance: 50, duration: 97, cumulative_time: 157 },
    ]);
  });
  afterEach(() => mgr.close());

  test('只写 total_cycles，且跳过 0 / NULL 段', () => {
    const n = mgr.updateLapCycles(1, [
      { lap_index: 0, total_cycles: 0 }, // 0 距离休息段 → 跳过
      { lap_index: 1, total_cycles: 42 },
    ]);
    expect(n).toBe(1);
    const laps = readLaps(mgr);
    expect(laps[0].total_cycles).toBeNull();
    expect(laps[1].total_cycles).toBe(42);
  });

  test('入参为空 / 非数组 → 返回 0', () => {
    expect(mgr.updateLapCycles(1, [])).toBe(0);
    expect(mgr.updateLapCycles(1, null)).toBe(0);
  });
});
