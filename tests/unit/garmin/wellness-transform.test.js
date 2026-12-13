/**
 * wellness-transform 单测。
 *
 * 重点不是覆盖率，而是**把口径钉住**：
 *  - 睡眠必须存秒（不是小时/分钟）
 *  - 缺数据必须是 null（不是 0）
 *  - 非法日期必须抛错（否则会写进一行 calendar_date 乱七八糟的数据，且主键冲突后静默覆盖）
 *  - hasAnySignal 决定「Garmin 那天真的没数据」与「字段全空」的边界
 */
const {
  normalizeDailyWellness,
  hasAnySignal,
  enumerateDates,
  lastNDates,
  businessDateOf,
  toInt,
  toNum,
  toText,
} = require('../../../scripts/garmin/wellness-transform');

describe('wellness-transform / 基础类型转换', () => {
  test('toInt 四舍五入，非有限值 → null', () => {
    expect(toInt(45.6)).toBe(46);
    expect(toInt('47')).toBe(47);
    expect(toInt(undefined)).toBeNull();
    expect(toInt(null)).toBeNull();
    expect(toInt('abc')).toBeNull();
    expect(toInt(Infinity)).toBeNull();
  });

  test('toNum 保留小数，非有限值 → null', () => {
    expect(toNum(92.4)).toBe(92.4);
    expect(toNum('14.2')).toBe(14.2);
    expect(toNum(NaN)).toBeNull();
    expect(toNum(undefined)).toBeNull();
  });

  test('toText 空串/非字符串 → null（不要把 "" 写进库）', () => {
    expect(toText(' BALANCED ')).toBe('BALANCED');
    expect(toText('')).toBeNull();
    expect(toText('   ')).toBeNull();
    expect(toText(123)).toBeNull();
    expect(toText(null)).toBeNull();
  });
});

describe('wellness-transform / 日期区间', () => {
  test('enumerateDates 含两端且连续', () => {
    expect(enumerateDates('2026-11-01', '2026-11-04')).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
    ]);
  });

  test('enumerateDates 单日区间', () => {
    expect(enumerateDates('2026-11-25', '2026-11-25')).toEqual(['2026-11-25']);
  });

  test('enumerateDates 反向 / 非法格式抛错', () => {
    expect(() => enumerateDates('2026-11-05', '2026-11-01')).toThrow(/区间非法/);
    expect(() => enumerateDates('2026/11/01', '2026-11-02')).toThrow(/YYYY-MM-DD/);
  });

  test('enumerateDates 跨月/跨年不丢日', () => {
    const d = enumerateDates('2026-12-30', '2027-01-02');
    expect(d).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  test('lastNDates 含今天，长度 = N', () => {
    const today = new Date(Date.UTC(2026, 10, 25)); // 2026-11-25
    expect(lastNDates(3, today)).toEqual(['2026-11-23', '2026-11-24', '2026-11-25']);
    expect(lastNDates(1, today)).toEqual(['2026-11-25']);
  });

  // 回归：2026-12-14 实测。CST 07:17 跑同步时 UTC 还是 12-13，旧实现用 UTC
  // 分量当"今天"，窗口终点算成 12-13 → 当天睡眠/RHR/HRV 整段丢失，而
  // WELLNESS_STALE 还会把它误报成「Garmin 滞后 1 天」。
  test('lastNDates 用业务时区(+480)而非 UTC 判定"今天"', () => {
    // CST 2026-12-14 07:17 == UTC 2026-12-13 23:17（危险窗口）
    const danger = new Date('2026-12-13T23:17:00Z');
    expect(businessDateOf(danger)).toBe('2026-12-14');
    expect(lastNDates(14, danger).slice(-1)[0]).toBe('2026-12-14');
    expect(lastNDates(14, danger)).toContain('2026-12-14');
    expect(lastNDates(1, danger)).toEqual(['2026-12-14']);
  });

  test('lastNDates 覆盖 CST 一天的两端边界', () => {
    // CST 00:00 整（= 前一天 UTC 16:00）
    expect(lastNDates(1, new Date('2026-12-13T16:00:00Z'))).toEqual(['2026-12-14']);
    // CST 23:59（= 当天 UTC 15:59）
    expect(lastNDates(1, new Date('2026-12-14T15:59:00Z'))).toEqual(['2026-12-14']);
    // CST 08:00，UTC 恰好跨日
    expect(lastNDates(1, new Date('2026-12-14T00:00:00Z'))).toEqual(['2026-12-14']);
  });

  test('lastNDates 结果不随进程时区漂移', () => {
    // 业务契约是固定 +480：同一时刻在任何 TZ 下都必须给出同一窗口。
    // 这里无法改进程 TZ，但可以断言窗口与 TZ 无关的硬编码期望值。
    const instant = new Date('2026-12-13T23:17:00Z');
    const window = lastNDates(14, instant);
    expect(window[0]).toBe('2026-12-01');
    expect(window[window.length - 1]).toBe('2026-12-14');
    expect(window).toHaveLength(14);
  });

  test('lastNDates 窗口连续无空洞且严格递增', () => {
    const window = lastNDates(30, new Date('2026-12-13T23:17:00Z'));
    expect(window).toHaveLength(30);
    for (let i = 1; i < window.length; i += 1) {
      const prev = Date.parse(`${window[i - 1]}T00:00:00Z`);
      const cur = Date.parse(`${window[i]}T00:00:00Z`);
      expect(cur - prev).toBe(86400000);
    }
  });
});

describe('wellness-transform / normalizeDailyWellness', () => {
  const summary = {
    restingHeartRate: 49,
    lastSevenDaysAvgRestingHeartRate: 46,
    minHeartRate: 44,
    maxHeartRate: 91,
    sleepingSeconds: 12600,
    averageStressLevel: 47,
    maxStressLevel: 96,
    bodyBatteryAtWakeTime: 15,
    bodyBatteryLowestValue: 5,
    bodyBatteryHighestValue: 44,
    totalSteps: 3200,
    totalDistanceMeters: 2900,
    activeKilocalories: 190,
  };
  const hrv = {
    hrvSummary: {
      calendarDate: '2026-10-26',
      weeklyAvg: 72,
      lastNightAvg: 50,
      lastNight5MinHigh: 88,
      baseline: { lowUpper: 73, balancedLow: 77, balancedUpper: 97 },
      status: 'LOW',
      feedbackPhrase: 'HRV_LOW_2',
    },
  };
  const sleep = {
    dailySleepDTO: {
      sleepTimeSeconds: 12600,
      deepSleepSeconds: 3200,
      remSleepSeconds: 4100,
      lightSleepSeconds: 4800,
      awakeSleepSeconds: 500,
      avgSleepStress: 21,
      avgHeartRate: 51,
      averageSpO2Value: 91.5,
      averageRespirationValue: 14.8,
      sleepScores: { overall: { value: 42 } },
    },
  };

  test('三个端点合并成一行，单位钉死为秒/bpm/ms', () => {
    const row = normalizeDailyWellness({ date: '2026-10-26', summary, hrv, sleep });
    expect(row.calendar_date).toBe('2026-10-26');
    expect(row.resting_heart_rate).toBe(49);
    expect(row.resting_hr_7d_avg).toBe(46);
    expect(row.sleeping_seconds).toBe(12600); // 3.5 小时 = 12600 秒，不是 3.5
    expect(row.sleep_score).toBe(42);
    expect(row.sleep_deep_seconds).toBe(3200);
    expect(row.body_battery_at_wake).toBe(15);
    expect(row.hrv_last_night_avg).toBe(50);
    expect(row.hrv_weekly_avg).toBe(72);
    expect(row.hrv_status).toBe('LOW');
    expect(row.hrv_baseline_low).toBe(77);
    expect(row.hrv_baseline_high).toBe(97);
    expect(row.sleep_spo2_avg).toBe(91.5);
    expect(row.source).toBe('garmin-cdp');
    expect(typeof row.fetched_at).toBe('string');
  });

  test('端点全缺失 → 除主键/元数据外全 null，且 hasAnySignal=false', () => {
    const row = normalizeDailyWellness({ date: '2026-10-26', summary: null, hrv: null, sleep: null });
    expect(row.calendar_date).toBe('2026-10-26');
    expect(row.resting_heart_rate).toBeNull();
    expect(row.sleeping_seconds).toBeNull();
    expect(row.hrv_status).toBeNull();
    expect(hasAnySignal(row)).toBe(false);
  });

  test('只有睡眠也要算「有数据」（休息日可能没有心率但有睡眠）', () => {
    const row = normalizeDailyWellness({
      date: '2026-11-15',
      summary: null,
      hrv: null,
      sleep: { dailySleepDTO: { sleepTimeSeconds: 25200 } },
    });
    expect(row.sleeping_seconds).toBe(25200);
    expect(row.resting_heart_rate).toBeNull();
    expect(hasAnySignal(row)).toBe(true);
  });

  test('sleeping_seconds 回退到 summary.sleepingSeconds（睡眠端点缺数据时）', () => {
    const row = normalizeDailyWellness({
      date: '2026-11-15',
      summary: { sleepingSeconds: 21600 },
      hrv: null,
      sleep: null,
    });
    expect(row.sleeping_seconds).toBe(21600);
  });

  test('非法日期抛错', () => {
    expect(() => normalizeDailyWellness({ date: '2026-1-5' })).toThrow(/非法日期/);
    expect(() => normalizeDailyWellness({})).toThrow(/非法日期/);
  });

  test('steps=0 是有效值，不能被当成缺失', () => {
    const row = normalizeDailyWellness({
      date: '2026-11-15',
      summary: { totalSteps: 0, restingHeartRate: 0 },
      hrv: null,
      sleep: null,
    });
    expect(row.total_steps).toBe(0);
    expect(row.resting_heart_rate).toBe(0);
    expect(hasAnySignal(row)).toBe(true);
  });

  test('自定义 source / fetchedAt 可透传（便于回填脚本区分来源）', () => {
    const row = normalizeDailyWellness({
      date: '2026-11-15',
      summary: {},
      source: 'backfill',
      fetchedAt: '2026-11-15T00:00:00.000Z',
    });
    expect(row.source).toBe('backfill');
    expect(row.fetched_at).toBe('2026-11-15T00:00:00.000Z');
  });
});