/**
 * 活动详情页 app/pages/[id]/page.tsx (此前 0%) +
 * ActivityDetailClient.tsx (此前 0%)。
 *
 * 页面: 非法 id 兜底、活动缺失 notFound、四路并行取数、逐秒记录降采样、
 *      画像信号构建 (成功/异常双分支)。
 * 客户端: 概览 11 项指标 (含建议恢复)、GPS 路线卡、趋势图、跑步动态、分段表 (最快徽章/
 *      角色徽章/空态)、insight 拉取降级。
 */
import { render, screen, waitFor, within } from '@testing-library/react';

const notFound = jest.fn(() => {
  throw Object.assign(new Error('NEXT_NOT_FOUND'), { digest: 'NEXT_NOT_FOUND' });
});
jest.mock('next/navigation', () => ({
  notFound: (...args: unknown[]) => notFound(...args),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useParams: () => ({ id: '1001' }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
  redirect: jest.fn(),
}));

jest.mock('@/app/lib/db', () => ({
  getActivityById: jest.fn(),
  getActivityLaps: jest.fn(),
  getActivityRecords: jest.fn(),
  getActivityTrack: jest.fn(),
}));

// RouteMap 走 next/dynamic (ssr:false); 其自身在 map-route.test.tsx 单测
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => {
    const Stub = () => <div data-testid="route-map" />;
    return Stub;
  },
}));

// AI 面板 (本机 freellm + 模型目录) 与深挖面板与本页编排无关, 只断言入参
jest.mock('@/app/lib/components/ai/AiAnalysis', () => ({
  AiAnalysis: (props: { activityId: number; profileSignal?: unknown }) => (
    <div data-testid="ai-analysis" data-activity-id={props.activityId} data-signal={props.profileSignal ? '1' : '0'} />
  ),
}));

jest.mock('@/app/lib/components/charts/ActivityInsightPanel', () => {
  const actual = jest.requireActual('@/app/lib/components/charts/ActivityInsightPanel');
  return {
    ...actual,
    ActivityInsightPanel: ({ data }: { data: unknown }) => (
      <div data-testid="insight-panel" data-has={data ? '1' : '0'} />
    ),
  };
});

const buildRunnerProfile = jest.fn();
jest.mock('@/app/lib/runner-profile', () => ({
  buildRunnerProfile: (...args: unknown[]) => buildRunnerProfile(...args),
}));

const setOption = jest.fn();
jest.mock('echarts', () => ({
  init: jest.fn(() => ({
    setOption,
    resize: jest.fn(),
    dispose: jest.fn(),
    clear: jest.fn(),
    isDisposed: () => false,
  })),
  registerTheme: jest.fn(),
}));

import { getActivityById, getActivityLaps, getActivityRecords, getActivityTrack } from '@/app/lib/db';
import ActivityDetailPage from '@/app/pages/[id]/page';

const db = {
  getActivityById: getActivityById as jest.Mock,
  getActivityLaps: getActivityLaps as jest.Mock,
  getActivityRecords: getActivityRecords as jest.Mock,
  getActivityTrack: getActivityTrack as jest.Mock,
};

const activity = {
  activity_id: 1001,
  name: '两江新区 - 乳酸阈值',
  activity_type: 'running',
  sport_type: '跑步',
  sub_sport_type: '路跑',
  start_time: '2026-09-20T12:00:00.000Z',
  start_time_local: '2026-09-20T20:00:00',
  distance: 8.0,
  duration: 2800,
  moving_time: 2750,
  elapsed_time: 2800,
  average_pace: 350,
  average_heart_rate: 158,
  max_heart_rate: 176,
  vdot_value: 46.2,
  training_load: 180.5,
  total_ascent: 64.4,
  total_descent: 61.2,
  max_speed: 28.7532,
  avg_altitude: 282.7,
  min_altitude: 280.6,
  max_altitude: 286.4,
  average_temperature: 24.5,
  total_training_effect: 3.6,
  total_anaerobic_training_effect: 0.8,
  calories: 542,
  garmin_vo2max: 51.4,
  average_cadence: 178,
  average_stride_length: 1.08,
  average_power: 280,
  average_gct_balance: 50.2,
  average_ground_contact_time: 231,
  average_vertical_oscillation: 7.4,
  average_vertical_ratio: 8.1,
  // Garmin 官方字段: 真实库 386/386 全有值（含 117 条非跑步活动）。
  // 此前库里有值、prompt 也要求回答「本次后需要多少恢复时间」, 但 UI/prompt 都没拿到。
  recovery_time: 1454,
  primary_benefit: '有氧阈值',
};

const laps = [
  {
    id: 1,
    activity_id: 1001,
    lap_index: 1,
    duration: 340,
    cumulative_time: 340,
    distance: 1000,
    average_pace: 340,
    average_heart_rate: 150,
    average_cadence: 176,
    average_power: 258,
    total_ascent: 10,
  },
  {
    id: 2,
    activity_id: 1001,
    lap_index: 2,
    duration: 330,
    cumulative_time: 670,
    distance: 1000,
    average_pace: 330,
    average_heart_rate: 162,
    average_cadence: 180,
    average_power: 302,
    total_ascent: 12,
  },
];

const records = [0, 1, 2].map((i) => ({
  activity_id: 1001,
  record_index: i,
  elapsed_sec: i * 5,
  heart_rate: 150 + i,
  cadence: 178,
  pace: 340,
  altitude: 250 + i,
  distance: i * 20,
}));

const track = {
  coords: [
    [29.56, 106.55],
    [29.57, 106.56],
    [29.58, 106.57],
  ],
  n: 3000,
};

beforeAll(() => {
  // @ts-expect-error test shim
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let fetchMock: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  setOption.mockClear();
  fetchMock = jest.fn().mockResolvedValue({ ok: false, statusText: 'skip' });
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
  db.getActivityById.mockReturnValue(activity);
  db.getActivityLaps.mockReturnValue(laps);
  db.getActivityRecords.mockReturnValue(records);
  db.getActivityTrack.mockReturnValue(track);
  buildRunnerProfile.mockReturnValue({
    tsb: -8.4,
    intensityDist: [
      { zone: 2, pct: 60 },
      { zone: 4, pct: 20 },
      { zone: 5, pct: 10 },
    ],
    weeklyVolumeChangePct: 12.5,
    vdotTrend: 'up',
  });
});

const page = (id: string) => ActivityDetailPage({ params: Promise.resolve({ id }) });

describe('app/pages/[id]/page.tsx 取数与兜底', () => {
  test('非法 id → 提示文案, 不打库', async () => {
    const el = await page('abc');
    render(el);
    expect(screen.getByText('无效的活动 ID')).toBeInTheDocument();
    expect(db.getActivityById).not.toHaveBeenCalled();

    const empty = await page('');
    render(empty);
    expect(db.getActivityById).not.toHaveBeenCalled();
  });

  test('活动不存在 → notFound() (NEXT_NOT_FOUND 抛出)', async () => {
    db.getActivityById.mockReturnValue(null);
    await expect(page('404')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
    expect(db.getActivityById).toHaveBeenCalledWith(404);
  });

  test('合法 id → 四路取数均以整型 id 发起', async () => {
    render(await page('1001'));
    expect(db.getActivityById).toHaveBeenCalledWith(1001);
    expect(db.getActivityLaps).toHaveBeenCalledWith(1001);
    expect(db.getActivityRecords).toHaveBeenCalledWith(1001);
    expect(db.getActivityTrack).toHaveBeenCalledWith(1001);
  });

  test('画像构建抛错 → 静默降级, 详情页仍渲染', async () => {
    buildRunnerProfile.mockImplementation(() => {
      throw new Error('画像缺数据');
    });
    render(await page('1001'));
    expect(screen.getByTestId('ai-analysis')).toHaveAttribute('data-signal', '0');
    expect(screen.getByRole('heading', { name: /两江新区 - 乳酸阈值/ })).toBeInTheDocument();
  });
});

describe('app/pages/[id]/ActivityDetailClient.tsx 渲染', () => {
  test('概览指标 + 路线 + 趋势 + 跑步动态 + 分段表 + 最快徽章', async () => {
    render(await page('1001'));

    expect(screen.getByRole('heading', { name: /两江新区 - 乳酸阈值/ })).toBeInTheDocument();
    expect(screen.getByText('#1001')).toBeInTheDocument();
    expect(screen.getByText('路跑')).toBeInTheDocument();

    // 概览指标（含「建议恢复」与 2026-11 补的官方字段）
    const overview = screen.getByText('活动概览').closest('section')!;
    for (const label of [
      '即时跑力',
      '距离',
      '平均配速',
      '时长',
      '平均心率',
      '训练负荷',
      '累计爬升',
      '步频',
      '步幅',
      '平均功率',
      '建议恢复',
      // 2026-11 补齐：全部 386/386（或 385/386）有值却零展示
      '最大心率',
      '有氧训练效果',
      '热量',
      '累计下降',
    ]) {
      expect(within(overview).getByText(label)).toBeInTheDocument();
    }
    // 1454 分钟 ≈ 1.0 天 (>=1440 走「天」, 避免写成「24 小时」)
    expect(within(overview).getByText('1.0')).toBeInTheDocument();
    expect(within(overview).getByText('天')).toBeInTheDocument();
    expect(screen.getByText('46.2')).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(screen.getByText('158')).toBeInTheDocument();

    // 路线 (coords>1) + 趋势图 + 跑步动态
    expect(screen.getByText('路线地图')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('route-map')).toBeInTheDocument());
    expect(screen.getByText(/配速 \/ 心率 \/ 步频 \/ 海拔 趋势/)).toBeInTheDocument();
    expect(screen.getByText('触地平衡')).toBeInTheDocument();
    expect(screen.getByText('触地时间')).toBeInTheDocument();
    expect(screen.getByText('垂直摆动')).toBeInTheDocument();
    expect(screen.getByText('垂直振幅比')).toBeInTheDocument();

    // 分段表: 最快 K2 徽章 + 行
    expect(screen.getByText(/最快 K2/)).toBeInTheDocument();
    expect(screen.getByText('每公里分段数据')).toBeInTheDocument();
    expect(screen.getAllByText('1.00')).toHaveLength(2); // 两段各 1.00 km

    // AI 面板拿到画像信号
    expect(screen.getByTestId('ai-analysis')).toHaveAttribute('data-signal', '1');
    expect(screen.getByTestId('ai-analysis')).toHaveAttribute('data-activity-id', '1001');
  });

  test('insight 拉取成功 → 深挖面板拿到数据; 角色徽章入表', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          lapAnalysis: {
            laps: [
              { lapIndex: 1, role: 'warmup' },
              { lapIndex: 2, role: 'work' },
            ],
          },
        },
      }),
    });
    render(await page('1001'));

    await waitFor(() =>
      expect(screen.getByTestId('insight-panel')).toHaveAttribute('data-has', '1'),
    );
    expect(fetchMock.mock.calls[0][0]).toBe('/pbrun/api/activities/1001/insight');
    // 角色徽章 (ROLE_LABEL: warmup/work)
    await waitFor(() => expect(screen.getByText('热身')).toBeInTheDocument());
    expect(screen.getByText('主课')).toBeInTheDocument();
  });

  test('insight 拉取失败 → 静默降级, 深挖面板拿不到数据', async () => {
    fetchMock.mockRejectedValueOnce(new Error('网络断开'));
    render(await page('1001'));
    await waitFor(() =>
      expect(screen.getByTestId('insight-panel')).toHaveAttribute('data-has', '0'),
    );
    // 无角色徽章 → 表内兜底 "--"
    expect(screen.getAllByText('--').length).toBeGreaterThan(0);
  });

  test('标题副信息与整数值分支: 非"跑步"类型显示徽章, 整分钟/整公里不补小数', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      name: '晨跑',
      sport_type: '骑行',
      sub_sport_type: '路跑',
      distance: 9, // 整数 km → 显示 "9" 而非 9.00
      moving_time: 2700, // 45.0 分 → 显示 "45" 而非 45.0
      duration: 2700,
      vdot_value: 46.25,
    });
    render(await page('1001'));

    expect(screen.getByText('骑行')).toBeInTheDocument();
    expect(screen.getByText('路跑')).toBeInTheDocument();
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('9')).toBeInTheDocument();
    expect(within(overview).getByText('45')).toBeInTheDocument();
    expect(within(overview).getByText('46.3')).toBeInTheDocument(); // vdot toFixed(1)
  });

  /**
   * 徽标缺陷：真实库 297/386 条活动的 `sub_sport_type` 是「通用」。
   * 旧实现无条件渲染两个徽标 → 详情页出现「通用」「训练」这类**零信息**标签，
   * 而真正有意义的「田径场」反而和「通用」并列。同一条活动还会因为
   * `sport_type='跑步'` 被排除而漏掉细节。
   */
  test('类型徽标过滤退化值: 不出现「通用」「训练」这类零信息标签', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      sport_type: 'basketball', // 设备原始枚举, 未翻译
      sub_sport_type: '通用', // 真实库 297/386 条的取值
      name: '',
    });
    render(await page('2002'));
    expect(screen.queryByText('通用')).toBeNull();
    expect(screen.queryByText('basketball')).toBeNull();
    // 标题兜底与类型徽标都用规范名
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/篮球/);
  });

  test('有价值的子类型徽标保留 (田径场), 规范名已含的不重复', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      sport_type: '跑步',
      sub_sport_type: '田径场',
      name: '田径场训练',
    });
    render(await page('2003'));
    // 「田径场」有意义 → 保留徽标; 「跑步」已被类型名包含 → 不再重复一个徽标
    expect(screen.getByText('田径场')).toBeInTheDocument();
    expect(screen.queryByText('跑步')).toBeNull();
  });

  /**
   * 训练课表卡片。真实库 321/386 条活动有 `workout_steps`，其中 251 条跑步活动
   * 全部带 speed 目标配速区间 —— 这是「执行质量」唯一客观基准，此前 UI 与 AI 都没呈现。
   * 解析层三层缺陷见 app/lib/workout.ts（多步压成最后一步 / 毫秒当秒 / mm/s）。
   */
  test('训练课表: 多步课表完整展示 + 执行判定徽标', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      workout_name: '节奏',
      average_pace: 318,
      workout_steps: JSON.stringify([
        { index: 0, duration_type: 'time', duration_type_label: '时长', duration_sec: 600, target_type: 'speed', target_pace_sec_per_km: { fast: 308, slow: 346 }, intensity: 'warmup', intensity_label: '热身' },
        { index: 1, duration_type: 'time', duration_type_label: '时长', duration_sec: 1320, target_type: 'speed', target_pace_sec_per_km: { fast: 263, slow: 284 }, intensity: 'interval', intensity_label: '间歇' },
        { index: 2, duration_type: 'time', duration_type_label: '时长', duration_sec: 600, target_type: 'speed', target_pace_sec_per_km: { fast: 308, slow: 346 }, intensity: 'cooldown', intensity_label: '冷身' },
      ]),
    });
    render(await page('2100'));

    const card = screen.getByText('训练课表').closest('section')!;
    expect(within(card).getByText('节奏')).toBeInTheDocument();
    // 三步都在 —— 旧实现只会有「冷身 10:00」
    const plan = within(card).getByText(/热身/);
    expect(plan.textContent).toContain('热身');
    expect(plan.textContent).toContain('间歇');
    expect(plan.textContent).toContain('冷身');
    // 执行判定: 加权区间 5:14-4:44, 实际 5:18 → 偏慢 4s/km
    expect(within(card).getByText(/计划 5:14-4:44/)).toBeInTheDocument();
    expect(within(card).getByText(/偏慢 4s\/km/)).toBeInTheDocument();
    expect(within(card).getByText(/实际平均配速 5:18/)).toBeInTheDocument();
    // 多步课表要提示「混合强度」, 否则用户会以为整体均速就是主课配速
    expect(within(card).getByText(/多步课表/)).toBeInTheDocument();
  });

  test('训练课表: 区间内时显示「区间内」而不是偏离量', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      workout_name: '基础训练',
      average_pace: 314,
      workout_steps: JSON.stringify([
        { index: 0, duration_type: 'time', duration_type_label: '时长', duration_sec: 2400, target_type: 'speed', target_pace_sec_per_km: { fast: 298, slow: 340 }, intensity: 'interval', intensity_label: '间歇' },
      ]),
    });
    render(await page('2101'));
    const card = screen.getByText('训练课表').closest('section')!;
    expect(within(card).getByText(/区间内/)).toBeInTheDocument();
    expect(within(card).queryByText(/偏慢|偏快/)).toBeNull();
    // 单步课表不出现「混合强度」提示
    expect(within(card).queryByText(/多步课表/)).toBeNull();
  });

  test('无课表 / 课表只有循环控制步 → 整张卡片不渲染', async () => {
    db.getActivityById.mockReturnValue({ ...activity, workout_name: null, workout_steps: null });
    const { unmount } = render(await page('2102'));
    expect(screen.queryByText('训练课表')).toBeNull();
    unmount();

    // 真实库 63 条有课表名但无可执行步（只有 repeat_until_steps_cmplt）
    db.getActivityById.mockReturnValue({
      ...activity,
      workout_name: '核心循环1',
      workout_steps: JSON.stringify([
        { index: 0, duration_type: 'repeat_until_steps_cmplt', intensity: 'active' },
      ]),
    });
    render(await page('2103'));
    expect(screen.queryByText('训练课表')).toBeNull();
  });

  test('非跑步活动: 课表照常展示, 但不做配速执行判定', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'indoor_cardio',
      sport_type: '训练',
      sub_sport_type: '有氧',
      workout_name: '5 分钟平板支撑挑战',
      average_pace: 1200,
      workout_steps: JSON.stringify([
        { index: 0, duration_type: 'time', duration_type_label: '时长', duration_sec: 60, target_type: 'open', intensity: 'active', intensity_label: '主课' },
      ]),
    });
    render(await page('2104'));
    const card = screen.getByText('训练课表').closest('section')!;
    expect(within(card).getByText(/主课 1:00/)).toBeInTheDocument();
    // 非跑步的 average_pace 语义不同（泳池 1670s/km），不能当跑步配速判定
    expect(within(card).queryByText(/计划 |区间内|偏慢|偏快/)).toBeNull();
  });

  test('轨迹点不足 (<2) → 不渲染路线地图', async () => {
    db.getActivityTrack.mockReturnValue({ coords: [[29.5, 106.5]], n: 1 });
    render(await page('1001'));
    expect(screen.queryByText('路线地图')).not.toBeInTheDocument();
  });

  test('分段表「时长」列的单位与渲染格式一致 (h:mm:ss, 不是 min)', async () => {
    render(await page('1001'));
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent ?? '');
    const durHeader = headers.find((h) => h.includes('时长'))!;
    // 单元格渲染 `formatDuration` = `5:40` / `1:02:30`，故单位必须是 h:mm:ss。
    // 旧文案写 `min`，与「5:40」并列会被读成 5.67 分钟。
    expect(durHeader).toContain('h:mm:ss');
    expect(durHeader).not.toContain('min');
    // 值确实是分:秒形态（340 s → 5:40），与 h:mm:ss 声明自洽。
    // 用 getAllByText: 概览的「时长」格也可能恰好渲染同一个字符串（46:40 不同，
    // 但夹具改动后可能撞车），这里只关心分段表里确实有分:秒形态的值。
    expect(within(table).getAllByText('5:40').length).toBeGreaterThanOrEqual(1);
  });

  test('分段缺心率/步频/爬升 → 表内 -- 兜底; 最快段仍能识别', async () => {
    db.getActivityLaps.mockReturnValue([
      { id: 1, activity_id: 1001, lap_index: 1, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 300 },
      { id: 2, activity_id: 1001, lap_index: 2, duration: 320, cumulative_time: 620, distance: 1000 },
    ]);
    render(await page('1001'));
    // 只有第 1 段有配速 → 最快 K1
    expect(screen.getByText(/最快 K1/)).toBeInTheDocument();
    expect(screen.getAllByText('--').length).toBeGreaterThan(0);
  });

  test('画像信号: intensityDist 为空 → 强度占比为 null (不报错)', async () => {
    buildRunnerProfile.mockReturnValue({
      tsb: -3,
      intensityDist: [],
      weeklyVolumeChangePct: null,
      vdotTrend: 'flat',
    });
    render(await page('1001'));
    expect(screen.getByTestId('ai-analysis')).toHaveAttribute('data-signal', '1');
  });

  test('insight 有数据 → 深挖面板与角色列同时渲染', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          lapAnalysis: { laps: [{ lapIndex: 1, role: 'work' }], workLaps: 1, workDistanceMeters: 1000, workAvgPaceSecPerKm: 300, workHrDrift: 2, bestPaceSecPerKm: 300, bestLapIndex: 1 },
          comparison: null,
          decouplingPct: 4.2,
          hrZoneBreakdown: [{ zone: 2, seconds: 600, pct: 100 }],
        },
      }),
    });
    render(await page('1001'));
    await waitFor(() => expect(screen.getByTestId('insight-panel')).toHaveAttribute('data-has', '1'));
    await waitFor(() => expect(screen.getByText('主课')).toBeInTheDocument());
  });

  /**
   * 概览「有值就展示」的判别式（2026-11 审计）。
   *
   * 这一族缺陷：字段在库里 **386/386** 有值、AI 数据块也给了模型，但详情页从不展示 ——
   * 用户看到模型说「训练效果 3.6、消耗 542 kcal」，却在页面上找不到出处。
   *
   * 真实库覆盖（activities 全 386 条）：
   * | 字段 | 覆盖 | 缺陷性质 |
   * |------|------|----------|
   * | `max_heart_rate` | 386/386 | 只有平均值，无法判断「有没有顶到极限」 |
   * | `total_training_effect` | 386/386 | 非跑步唯一的强度量化手段（提示词明确要求用它） |
   * | `calories` | 386/386 | 同上，提示词要求「TE + 区间 + 热量」量化非跑步强度 |
   * | `total_descent` | 291/386 | 只给爬升会漏掉下坡的离心负荷 |
   * | `garmin_vo2max` | 261/269 跑步 | 103 条「即时跑力」为 --，其中 101 条官方值在库里（另 2 条跑步机两者皆无） |
   */
  test('高覆盖官方字段必须展示: 最大心率/训练效果/热量/累计下降/Garmin VO2max', async () => {
    render(await page('1007'));
    const overview = screen.getByText('活动概览').closest('section')!;
    // 最大心率与平均心率成对（158 / 176）
    expect(within(overview).getByText('最大心率')).toBeInTheDocument();
    expect(within(overview).getByText('176')).toBeInTheDocument();
    // 训练效果：有氧 3.6 / 无氧 0.8（无氧为 0 时整格不渲染，见下一条）
    expect(within(overview).getByText('有氧训练效果')).toBeInTheDocument();
    expect(within(overview).getByText('3.6')).toBeInTheDocument();
    expect(within(overview).getByText('无氧训练效果')).toBeInTheDocument();
    expect(within(overview).getByText('0.8')).toBeInTheDocument();
    // 热量
    expect(within(overview).getByText('热量')).toBeInTheDocument();
    expect(within(overview).getByText('542')).toBeInTheDocument();
    expect(within(overview).getByText('kcal')).toBeInTheDocument();
    // 累计下降（不是净高差，两者语义不同）
    expect(within(overview).getByText('累计下降')).toBeInTheDocument();
    expect(within(overview).getByText('61')).toBeInTheDocument();
    // Garmin 官方 VO2max 与本地推算的「即时跑力」必须并列且标签不同
    expect(within(overview).getByText('Garmin VO2max')).toBeInTheDocument();
    expect(within(overview).getByText('51.4')).toBeInTheDocument();
    expect(within(overview).getByText('即时跑力')).toBeInTheDocument();
    // 平均海拔 261/386、平均温度 254/386 —— 数据块给了模型，页面也必须有出处。
    // 海拔是「同配速为什么更累」的基准线（重庆 250–300m vs 昆明 1890m）；
    // 温度是提示词要求引用的「环境可比」输入。
    expect(within(overview).getByText('平均海拔')).toBeInTheDocument();
    expect(within(overview).getByText('283')).toBeInTheDocument(); // 282.7 → round
    expect(within(overview).getByText('平均温度')).toBeInTheDocument();
    expect(within(overview).getByText('24.5')).toBeInTheDocument();
    expect(within(overview).getByText('°C')).toBeInTheDocument();
    // 瞬时最大速度 71/386（跑步 61）—— AI 数据块给了模型，页面必须有出处。
    // 标签必须带「瞬时」：这不是可持续能力（与 max_power 同一纪律）。
    expect(within(overview).getByText('瞬时最大速度')).toBeInTheDocument();
    expect(within(overview).getByText('28.8')).toBeInTheDocument();
  });

  test('无氧训练效果 = 0 时不渲染该格 (有氧课为 0 是常态, 显示 0.0 像缺数据)', async () => {
    db.getActivityById.mockReturnValue({ ...activity, total_anaerobic_training_effect: 0 });
    render(await page('1008'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('无氧训练效果')).toBeNull();
    // 有氧效果照常
    expect(within(overview).getByText('有氧训练效果')).toBeInTheDocument();
  });

  test('缺 Garmin VO2max 的跑步活动不渲染该格, 但仍给本地推算的即时跑力', async () => {
    // treadmill_running 6/6 全无 garmin_vo2max —— 真实库的典型形态
    db.getActivityById.mockReturnValue({ ...activity, garmin_vo2max: null });
    render(await page('1009'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('Garmin VO2max')).toBeNull();
    expect(within(overview).getByText('即时跑力')).toBeInTheDocument();
    // 训练收益 386/386 有值（8 类），与「建议恢复」同属 Garmin 官方结论
    expect(within(overview).getByText('训练收益')).toBeInTheDocument();
    expect(within(overview).getByText('有氧阈值')).toBeInTheDocument();
  });

  test('非跑步活动不渲染 Garmin VO2max (官方值仅跑步产出; 室内骑行那 1 条是误写)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      garmin_vo2max: 55,
      vdot_value: null,
    });
    render(await page('1010'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('Garmin VO2max')).toBeNull();
    expect(within(overview).queryByText('55.0')).toBeNull();
    // 但训练效果/热量/最大心率与运动类型无关, 仍然展示
    expect(within(overview).getByText('有氧训练效果')).toBeInTheDocument();
    expect(within(overview).getByText('热量')).toBeInTheDocument();
    expect(within(overview).getByText('最大心率')).toBeInTheDocument();
  });

  test('非整数公里 → 距离保留两位小数 (distance % 1 !== 0 侧)', async () => {
    db.getActivityById.mockReturnValue({ ...activity, distance: 8.46 });
    render(await page('1006'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('8.46')).toBeInTheDocument();
  });

  test('分段缺 distance → 表内 -- (缺失不是零)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 9, lap_index: 1, distance: null, average_pace: null, average_heart_rate: null, average_cadence: null, total_ascent: null },
      { ...laps[1], id: 10, lap_index: 2, distance: null, average_pace: null },
    ]);
    db.getActivityById.mockReturnValue({ ...activity, distance: null, average_pace: null, average_cadence: null });
    render(await page('1005'));
    // 概览「距离」走 -- 且单位不渲染 (distance>0 的 false 侧)
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getAllByText('--').length).toBeGreaterThanOrEqual(1);
    // 分段表的距离列仍渲染（有 null = 数据缺失，用户要知道），单元格是 -- 而非 0.00
    expect(screen.getByText('分段数据')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /距离/ })).toBeInTheDocument();
    expect(within(table).queryByText('0.00')).not.toBeInTheDocument();
    expect(within(table).getAllByText('--').length).toBeGreaterThanOrEqual(2);
  });

  /**
   * 零距离运动（爬楼 30 条 / 跳绳 3 条 / 室内骑行 1 条 / 室内有氧 1 条）的
   * 分段表**整列**距离都是 0.00 —— 该运动本来就没有距离语义，这一列对用户
   * 零信息量，还会被读成「每段只移动了 0 米」的异常数据。
   *
   * 与卡片/概览/AI prompt 的距离三态同一纪律：`0` 不渲染，`null` 显示 `--`。
   * 注意区分**整组全 0**（该运动无距离语义 → 整列不渲染）与**部分 lap 为 0**
   * （游泳的休息段 / 间歇的恢复段 → 保留 0.00，那是真实数据）。
   */
  test('整组分段距离全为 0 → 「距离」列不渲染 (该运动无距离语义)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 21, lap_index: 1, distance: 0, average_pace: null, average_cadence: null, average_power: null },
      { ...laps[1], id: 22, lap_index: 2, distance: 0, average_pace: null, average_cadence: null, average_power: null },
    ]);
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'floor_climbing',
      distance: 0,
      average_pace: null,
      average_cadence: null,
      vdot_value: null,
    });
    render(await page('1010'));
    const table = screen.getByRole('table');
    // 表头里不应出现「距离」列
    expect(within(table).queryByRole('columnheader', { name: /距离/ })).not.toBeInTheDocument();
    // 也不该有 0.00 的单元格
    expect(within(table).queryByText(/0\.00/)).not.toBeInTheDocument();
    // 其他列仍在（时长/心率），证明是「少一列」而不是整表没渲染
    expect(within(table).getByRole('columnheader', { name: /时长/ })).toBeInTheDocument();
  });

  /**
   * 部分 lap 距离为 0 时必须**保留** 0.00 —— 那是游泳的休息段 / 间歇的恢复段，
   * 是真实数据，不是「该运动无距离语义」。整列隐藏会把休息段从表里抹掉。
   */
  test('部分分段距离为 0 → 「距离」列保留 (休息段是真实数据)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 31, lap_index: 1, distance: 400, average_pace: 770, average_cadence: null, average_power: null },
      { ...laps[1], id: 32, lap_index: 2, distance: 0, average_pace: null, average_cadence: null, average_power: null },
    ]);
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      distance: 0.4,
      average_pace: 770,
      average_cadence: null,
      vdot_value: null,
    });
    render(await page('1011'));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /距离/ })).toBeInTheDocument();
    expect(within(table).getByText('0.40')).toBeInTheDocument();
    expect(within(table).getByText('0.00')).toBeInTheDocument();
  });

  /**
   * 分段表「爬升」列 —— 第三十四类缺陷（与「距离」列同一纪律）。
   *
   * 真实库实证：**8 类运动**的 lap `total_ascent` 整类全为 NULL ——
   * `treadmill_running` 68/68、`lap_swimming` 79/79、`basketball` 3/3、
   * `jump_rope` 3/3、`table_tennis` 2/2、`badminton` 1/1、`indoor_cycling` 1/1、
   * `indoor_cardio` 1/1（室内/泳池/球类设备不写海拔）。
   *
   * 旧实现无条件渲染 `{ key: 'asc', label: '爬升', unit: 'm' }`，于是这 8 类
   * 活动的分段表右侧永远挂着一列全 `--`，读起来像同步失败 —— 与「累计爬升」
   * 在 85 条活动上恒为 `--`（第十六类）是同一个错误的另一种形态。
   *
   * 但「整列全空」≠「这次没测到」：跑步/田径场/爬楼的 lap 爬升是**有值**的，
   * 个别 lap 缺值时必须保留该列并显示 `--`（下面的第二条用例守住反向）。
   */
  test('整组分段爬升全为 NULL → 「爬升」列不渲染 (该运动不产出海拔)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 41, lap_index: 1, total_ascent: null, average_pace: 344, average_cadence: 142, average_power: 263 },
      { ...laps[1], id: 42, lap_index: 2, total_ascent: null, average_pace: 235, average_cadence: 186, average_power: 378 },
    ]);
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'treadmill_running',
      total_ascent: null,
      total_descent: null,
    });
    render(await page('1012'));
    const table = screen.getByRole('table');
    // 表头里不应出现「爬升」列
    expect(within(table).queryByRole('columnheader', { name: /爬升/ })).not.toBeInTheDocument();
    // 其他列仍在（时长/心率/功率），证明是「少一列」而不是整表没渲染
    expect(within(table).getByRole('columnheader', { name: /时长/ })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: /心率/ })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: /功率/ })).toBeInTheDocument();
  });

  /**
   * 反向：**部分** lap 缺爬升时必须保留该列并显示 `--`。
   *
   * 「有 lap 为 null」= 数据缺失（用户需要知道这一段没同步到），
   * 与「整组全 null」= 该运动不产出，是两件不同的事。
   * 整列隐藏会把「缺了哪一段」这个事实抹掉。
   */
  test('部分分段爬升缺失 → 「爬升」列保留并显示 -- (缺失不是不产出)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 51, lap_index: 1, total_ascent: 10 },
      { ...laps[1], id: 52, lap_index: 2, total_ascent: null },
    ]);
    render(await page('1013'));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /爬升/ })).toBeInTheDocument();
    // 第一段 10m 照常显示；第二段缺失显示 --
    expect(within(table).getByText('10')).toBeInTheDocument();
    expect(within(table).getAllByText('--').length).toBeGreaterThanOrEqual(1);
  });

  /**
   * 第三态：整组 lap 爬升**全为 0**（真的没爬升）→ 必须**保留**该列并显示 `0`。
   *
   * 这一条与距离列**故意相反**：距离整组全 0 只可能是「该运动没有距离语义」，
   * 而爬升全 0 对跑步是合法事实（真实库 5 条：田径场 `539341292` 6 段全 0、
   * 4 条平路跑）。隐藏它会让用户把「这次是平路」读成「海拔没同步到」。
   * 0 是答案，不是缺失。
   */
  test('整组分段爬升全为 0 → 「爬升」列保留并显示 0 (平路是真实答案)', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 61, lap_index: 1, total_ascent: 0 },
      { ...laps[1], id: 62, lap_index: 2, total_ascent: 0 },
    ]);
    db.getActivityById.mockReturnValue({ ...activity, total_ascent: 0, total_descent: 0 });
    render(await page('1014'));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /爬升/ })).toBeInTheDocument();
    // 两段的爬升单元格都必须是 0（不是 --）
    const rows = within(table).getAllByRole('row').slice(1);
    for (const r of rows) {
      const cells = within(r).getAllByRole('cell');
      expect(cells[cells.length - 1]).toHaveTextContent('0');
    }
  });

  test('核心字段全缺 (distance/moving_time/duration/pace/cadence/start_time_local) → 概览与标题全兜底', async () => {
    db.getActivityTrack.mockReturnValue(null);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityById.mockReturnValue({
      ...activity,
      name: '',
      start_time_local: null,
      distance: null,
      moving_time: null,
      duration: null,
      average_pace: null,
      average_cadence: null,
    });

    render(await page('1003'));

    // 距离/时长/配速/步频 均 -- (各 > 0 / != null 的 false 侧 + ?? 右侧)
    const dashes = screen.getAllByText('--');
    expect(dashes.length).toBeGreaterThanOrEqual(4);
    // 标题用 start_time 兜底 (formatDateTime(activity.start_time))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/跑步/);
  });

  test('整分钟与整数公里的显示: distance 取整、duration 整分不补小数', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      distance: 10,
      moving_time: 3600,
      average_pace: 300,
      average_cadence: 180,
    });
    render(await page('1004'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('10')).toBeInTheDocument();
    expect(within(overview).getByText('60')).toBeInTheDocument();
  });

  /**
   * `moving_time = 0` 表示「设备没写 timer time」，必须回退 `duration`。
   *
   * 旧实现 `activity.moving_time ?? activity.duration` 用 `??`：0 非 null/undefined，
   * 于是「有值」判定成立 → 概览「时长」格显示 `--`（因为 0 分钟走 false 侧），
   * 分段表显示 `0:00`。用户看到一次 50 分钟的跑步「没有时长」。
   *
   * 判别式：`moving_time: 0` / `duration: 3000`。正确实现显示 50 分。
   */
  test('moving_time = 0 (设备未写 timer time) → 时长回退 duration, 不显示 --', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      distance: 10,
      moving_time: 0,
      duration: 3000,
      average_pace: 300,
    });
    render(await page('1007'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('50')).toBeInTheDocument();
    expect(within(overview).getByText('分')).toBeInTheDocument();
  });

  /**
   * 零距离活动（力量训练 61 条、爬楼 30 条等）的「距离」格必须**整格不渲染**，
   * 而不是显示 `--`。
   *
   * 与「平均功率」同一原则（见上一条测试）：一个恒为空的数据格会让人以为数据
   * 缺失/同步失败，而不是「这项运动没有距离语义」。真实库 107/386 条活动
   * `distance = 0`，其中 61 条力量训练、30 条爬楼。
   *
   * 注意与 `distance = null`（数据缺失）区分：那种情况仍显示 `--`。
   */
  test('零距离活动 (力量训练): 概览不渲染「距离」格, 时长/心率/负荷照常', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '力量训练',
      sub_sport_type: '通用',
      name: '核心稳定性1',
      distance: 0,
      duration: 3609,
      moving_time: 3609,
      average_pace: null,
      average_cadence: null,
      average_stride_length: null,
      vdot_value: null,
      average_heart_rate: 73,
      training_load: 60,
      average_power: null,
    });
    render(await page('2002'));

    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('距离')).toBeNull();
    for (const label of ['时长', '平均心率', '训练负荷']) {
      expect(within(overview).getByText(label)).toBeInTheDocument();
    }
  });

  /**
   * 田径场跑 / 跑步机必须显示类型徽标 —— 它们属于跑步口径（`isRunningType` 为真），
   * 旧条件 `!running` 会让这 14 条活动**完全没有类型标识**。
   *
   * 为什么这不是「细节」：跑步机的 avg_altitude / total_ascent / GPS 轨迹全为 NULL，
   * 配速不含风阻与坡度；田径场每圈 400m，配速可精确对标。三种跑步的可比性不同。
   */
  test('田径场跑 (track_running) 属于跑步口径但仍显示类型徽标', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'track_running',
      sport_type: '跑步',
      sub_sport_type: '田径场',
    });
    render(await page('4001'));
    expect(screen.getByText('田径场跑')).toBeInTheDocument();
    // 仍按跑步渲染：配速/步频/步幅照常
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('平均配速')).toBeInTheDocument();
    expect(within(overview).getByText('步频')).toBeInTheDocument();
  });

  test('跑步机 (treadmill_running) 属于跑步口径但仍显示类型徽标', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'treadmill_running',
      sport_type: '跑步',
      sub_sport_type: '跑步机',
    });
    render(await page('4002'));
    expect(screen.getByText('跑步机')).toBeInTheDocument();
  });

  test('普通路跑 (running) 不渲染类型徽标 (避免每条都是「跑步」噪音)', async () => {
    render(await page('4003'));
    // 概览里有「平均配速」等，但徽标区不应出现「跑步」这个 Badge
    expect(screen.queryByText('跑步')).toBeNull();
  });

  test('非跑步活动 (泳池游泳): 隐藏配速/步频/步幅/跑力, 保留距离/时长/心率, 标题带类型徽标', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      name: '',
      distance: 1.5,
      average_pace: 1670, // 27:50/km —— 绝不是跑步配速
      average_cadence: 32,
      average_stride_length: null,
      vdot_value: null,
      average_heart_rate: 132,
      training_load: 45,
      average_power: null,
      average_gct_balance: null,
    });
    render(await page('2001'));

    const overview = screen.getByText('活动概览').closest('section')!;
    // 跑步专属指标整列不渲染 (不是显示 '--')
    for (const label of ['即时跑力', '平均配速', '步频', '步幅']) {
      expect(within(overview).queryByText(label)).toBeNull();
    }
    // 通用指标照常
    for (const label of ['距离', '时长', '平均心率']) {
      expect(within(overview).getByText(label)).toBeInTheDocument();
    }
    // 训练负荷：游泳**不产出**（真实库 4/4 条 `training_load` 全 NULL）。
    // 夹具里故意给了 45 —— 门控必须看「这个运动产不产出」，不看「这次有没有值」。
    expect(within(overview).queryByText('训练负荷')).toBeNull();
    // 游泳专属: 秒/100m 而不是秒/公里。1670 s/km 直接展示是「27:50 /km」,
    // 量级与真实能力差 10 倍且不是游泳者的语言。1.5km / 2750s = 1.9636 km/h
    // → 360/1.9636 = 183.3 s/100m → 3:03。
    expect(within(overview).getByText('每 100m 配速')).toBeInTheDocument();
    expect(within(overview).getByText('3:03')).toBeInTheDocument();
    expect(within(overview).getByText('/100m')).toBeInTheDocument();
    // 划频（次/分）: 真实库 4/4 条游泳有 average_cadence（44/48/48/46）。
    // 旧实现 running 门控把「步频」整格藏掉 → 连划频也消失。
    expect(within(overview).getByText('划频')).toBeInTheDocument();
    expect(within(overview).getByText('次/分')).toBeInTheDocument();
    expect(within(overview).getByText('32')).toBeInTheDocument();
    // 但绝不能把它当步频（spm）展示
    expect(within(overview).queryByText('步频')).toBeNull();
    expect(within(overview).queryByText('spm')).toBeNull();
    // 平均功率: 真实库 117 条非跑步活动全部无功率(0/117) → 整格不渲染,
    // 而不是永远显示 '--' 让人以为同步失败
    expect(within(overview).queryByText('平均功率')).toBeNull();
    expect(within(overview).queryByText("27'50''")).toBeNull();

    // 标题兜底用类型名而不是「跑步」; 类型徽标可见
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/泳池游泳/);
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveTextContent(/跑步/);
    expect(screen.getAllByText('泳池游泳').length).toBeGreaterThanOrEqual(1);
  });

  /**
   * 第十类缺陷：FIT `total_cycles` 被解析器整体丢弃。
   *
   * 它是三种运动的核心计数：游泳=总划水次数、跳绳=总跳跃次数、爬楼=总步数。
   * 标签**必须随类型变** —— 同一个数在游泳里是技术指标，在跳绳里是唯一执行指标，
   * 在跑步里是噪音（步幅周期数）。跑步刻意不给这一格。
   */
  test('游泳概览展示「总划水次数」(真实库 518/798/923/695)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      distance: 0.775,
      average_cadence: 48,
      total_cycles: 518,
      vdot_value: null,
    });
    render(await page('5001'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('总划水次数')).toBeInTheDocument();
    expect(within(overview).getByText('518')).toBeInTheDocument();
    expect(within(overview).getByText('次划水')).toBeInTheDocument();
  });

  test('跳绳概览展示「总跳跃次数」(真实库 189/187/193)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'jump_rope',
      sport_type: '跳绳',
      distance: 0,
      average_cadence: 342,
      total_cycles: 189,
      vdot_value: null,
    });
    render(await page('5002'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('总跳跃次数')).toBeInTheDocument();
    expect(within(overview).getByText('189')).toBeInTheDocument();
    expect(within(overview).getByText('次跳跃')).toBeInTheDocument();
    // 不能叫「总划水次数」（同字段不同语义, 标签必须跟着运动走）
    expect(within(overview).queryByText('总划水次数')).toBeNull();
  });

  test('跑步概览不展示「总计数」(步幅周期数 3352 对跑者没有语义)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      total_cycles: 3352,
    });
    render(await page('5003'));
    const overview = screen.getByText('活动概览').closest('section')!;
    for (const label of ['总计数', '总划水次数', '总跳跃次数', '总步数']) {
      expect(within(overview).queryByText(label)).toBeNull();
    }
  });

  /**
   * 爬楼楼层派生（`app/lib/floors.ts`）。
   *
   * 真实库 30 条爬楼只有 6 个爬升值（27/30/40/43/46/49m），全部精确等于
   * `round(层数 × 3.048)`。按常识的 3.0 反推时 40/43/46/49 残差**恰好都是 1.0m**。
   * 文案必须带「约」—— 3.048 是 Garmin 的标准楼层假设。
   */
  test('爬楼概览展示「楼层（约）」与「总步数」(真实库 46m → 约 15 层)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'floor_climbing',
      sport_type: '爬楼',
      distance: 0,
      total_ascent: 46,
      total_cycles: 349,
      vdot_value: null,
    });
    render(await page('5004'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('楼层（约）')).toBeInTheDocument();
    expect(within(overview).getByText('15')).toBeInTheDocument();
    expect(within(overview).getByText('层')).toBeInTheDocument();
    expect(within(overview).getByText('总步数')).toBeInTheDocument();
    expect(within(overview).getByText('349')).toBeInTheDocument();
  });

  test('非爬楼活动即使有累计爬升也不展示楼层 (山地跑 300m 不是「98 层楼」)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      total_ascent: 300,
    });
    render(await page('5005'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('楼层（约）')).toBeNull();
  });

  test('游泳分段表展示「划水次数」列 (Σlap == session, 可自证)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 51, lap_index: 1, distance: 50, total_cycles: 41 },
      { ...laps[1], id: 52, lap_index: 2, distance: 25, total_cycles: 5 },
    ]);
    render(await page('5006'));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /划水次数/ })).toBeInTheDocument();
    expect(within(table).getByText('41')).toBeInTheDocument();
    expect(within(table).getByText('5')).toBeInTheDocument();
  });

  /**
   * 游泳 SWOLF + 池长/趟数（第十类缺陷第二轮）。
   *
   * SWOLF = 单趟用时(秒) + 单趟划水次数。它把「快」和「省」合成一个数：
   * 同样 25m，48s+20划=68 比 40s+32划=72 更高效（后者虽快但每划推进短）。
   *
   * **文案必须带池长**：50m 池的值天然约为 25m 的两倍，直接跨池长比较会得出
   * 「25m 池更高效」的错误结论；折算也是错的（50m 的 75 折成 37 会远低于任何
   * 真实 25m 值，因为转身蹬壁在长池里被摊薄）。
   */
  test('游泳概览展示 SWOLF（带池长）+ 池长/活跃趟数', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      pool_length: 25,
      num_active_lengths: 31,
      moving_time: 2088,
      average_cadence: 24,
      vdot_value: null,
    });
    // 活跃 lap：1283s / 518 划；另有 804s 池边休息段（必须不计入）
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 61, lap_index: 1, distance: 775, moving_time: 1283, duration: 1283, total_cycles: 518 },
      { ...laps[1], id: 62, lap_index: 2, distance: 0, moving_time: 804, duration: 804, total_cycles: 0 },
    ]);
    render(await page('5007'));
    const overview = screen.getByText('活动概览').closest('section')!;
    // 1283/31 = 41.4s + 518/31 = 16.7划 = 58.1 → 58
    expect(within(overview).getByText('SWOLF')).toBeInTheDocument();
    expect(within(overview).getByText('58（25m 池）')).toBeInTheDocument();
    // 池长与趟数是 SWOLF 的输入，必须同屏才能自证（趟数 × 池长 == 距离）
    expect(within(overview).getByText('池长')).toBeInTheDocument();
    expect(within(overview).getByText('25')).toBeInTheDocument();
    expect(within(overview).getByText('活跃趟数')).toBeInTheDocument();
    expect(within(overview).getByText('31')).toBeInTheDocument();
  });

  test('50m 池的 SWOLF 标注 50m（不可与 25m 池的值直接比）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 2.2,
      total_cycles: 923,
      pool_length: 50,
      num_active_lengths: 44,
      average_cadence: 23,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 63, lap_index: 1, distance: 2200, moving_time: 2369, duration: 2369, total_cycles: 923 },
    ]);
    render(await page('5008'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('75（50m 池）')).toBeInTheDocument();
    expect(within(overview).queryByText(/25m 池/)).toBeNull();
  });

  /**
   * 第十三类缺陷：泳姿（FIT lap `swim_stroke`）。
   *
   * **session 级恒 255（无效），lap 级才有真实值** —— 旧文档写「泳姿仅 Garmin
   * 云端可见」，那句话只对 session 级成立。真实库 4 条游泳 79 段里 35 段有
   * freestyle/backstroke/breaststroke/mixed。
   *
   * `mixed` 是设备记录的**真实取值**（这一段换了泳姿），不是「未知」——
   * 必须显示「混合泳姿」，而不是 `--`（那是数据缺失的信号）。
   */
  test('游泳概览展示泳姿构成 + 分段表有「泳姿」列', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      pool_length: 25,
      num_active_lengths: 31,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 71, lap_index: 1, distance: 50, moving_time: 97, duration: 97, total_cycles: 41, swim_stroke: 'breaststroke' },
      { ...laps[1], id: 72, lap_index: 2, distance: 0, moving_time: 12, duration: 12, total_cycles: 0, swim_stroke: '255' },
      { ...laps[2], id: 73, lap_index: 3, distance: 75, moving_time: 164, duration: 164, total_cycles: 55, swim_stroke: 'mixed' },
      { ...laps[3], id: 74, lap_index: 4, distance: 50, moving_time: 94, duration: 94, total_cycles: 56, swim_stroke: 'freestyle' },
    ]);
    render(await page('5010'));

    // 概览：泳姿构成（混合泳姿必须出现，不能当成未知）
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('泳姿')).toBeInTheDocument();
    expect(within(overview).getByText(/蛙泳/)).toBeInTheDocument();
    expect(within(overview).getByText(/混合泳姿/)).toBeInTheDocument();
    expect(within(overview).getByText(/自由泳/)).toBeInTheDocument();

    // 分段表：泳姿列 + 逐段中文名
    const table = screen.getByRole('table');
    expect(within(table).getByRole('columnheader', { name: /泳姿/ })).toBeInTheDocument();
    expect(within(table).getByText('蛙泳')).toBeInTheDocument();
    expect(within(table).getByText('混合泳姿')).toBeInTheDocument();
    expect(within(table).getByText('自由泳')).toBeInTheDocument();
  });

  /**
   * 整列门控：**没有一条 lap 有泳姿**时整列不渲染（而不是一列全 `--`）。
   *
   * 与「距离全 0 → 整列不渲染」同一纪律：恒为空的列会被读成「同步失败」，
   * 而真相是「这次设备没写泳姿」。
   */
  test('无任何 lap 泳姿 → 「泳姿」列整列不渲染', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.4,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 75, lap_index: 1, distance: 400, moving_time: 456, duration: 456, total_cycles: 177, swim_stroke: '255' },
    ]);
    render(await page('5011'));
    const table = screen.getByRole('table');
    expect(within(table).queryByRole('columnheader', { name: /泳姿/ })).not.toBeInTheDocument();
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('泳姿')).toBeNull();
  });

  test('非游泳活动不渲染泳姿（即使 lap 上有该字段）', async () => {
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 76, lap_index: 1, swim_stroke: 'freestyle' },
    ]);
    render(await page('5012'));
    const table = screen.getByRole('table');
    expect(within(table).queryByRole('columnheader', { name: /泳姿/ })).not.toBeInTheDocument();
  });

  test('缺 pool_length → SWOLF 整项不渲染（不猜池长）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      pool_length: null,
      num_active_lengths: null,
      vdot_value: null,
    });
    render(await page('5009'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('SWOLF')).toBeNull();
    expect(within(overview).queryByText('池长')).toBeNull();
  });

  /**
   * 主观感受 / 主观用力 / 估计出汗量（第十类缺陷第二轮）。
   *
   * `workout_feel` / `workout_rpe` 是**唯一由用户主动输入**的数据（274/386）。
   * 两格都按**字段存在性**渲染，不按运动类型门控 —— 力量/球类不弹窗是设备
   * 行为，不是「这类运动不该有体感」。跑步必须显示（233/233 有值）。
   */
  test('跑步概览展示「主观感受」与「主观用力」（用户主动输入, 不是类型专属）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      workout_feel: 25,
      workout_rpe: 6,
    });
    render(await page('5010'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('主观感受')).toBeInTheDocument();
    expect(within(overview).getByText('较差')).toBeInTheDocument();
    expect(within(overview).getByText('主观用力（有点吃力）')).toBeInTheDocument();
    expect(within(overview).getByText('6')).toBeInTheDocument();
  });

  test('feel = 0 必须渲染「很差」（14/252 条是 0, 真值判断会丢掉它们）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      workout_feel: 0,
      workout_rpe: 8,
    });
    render(await page('5011'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('主观感受')).toBeInTheDocument();
    expect(within(overview).getByText('很差')).toBeInTheDocument();
  });

  test('feel/rpe 缺失 → 两格都不渲染（不是「--」）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      workout_feel: null,
      workout_rpe: null,
    });
    render(await page('5012'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('主观感受')).toBeNull();
    expect(within(overview).queryByText(/主观用力/)).toBeNull();
  });

  test('力量课有 feel/rpe 也要展示（按字段存在性, 不按类型门控）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '训练',
      distance: 0,
      average_pace: null,
      average_cadence: null,
      vdot_value: null,
      workout_feel: 75,
      workout_rpe: 3,
    });
    render(await page('5013'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('主观感受')).toBeInTheDocument();
    expect(within(overview).getByText('良好')).toBeInTheDocument();
  });

  test('估计出汗量带「约」（设备估算值, 382/386）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'running',
      est_sweat_loss: 1794,
    });
    render(await page('5014'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('估计出汗量')).toBeInTheDocument();
    expect(within(overview).getByText('约 1794 ml')).toBeInTheDocument();
    // 去掉「约」就变成「实测 1794ml」的假话
    expect(within(overview).queryByText('1794 ml')).toBeNull();
  });

  test('游泳出汗量缺失（0/4）→ 整格不渲染', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      est_sweat_loss: null,
      vdot_value: null,
    });
    render(await page('5015'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('估计出汗量')).toBeNull();
  });

  /**
   * **可推算却从未推算** 缺陷族在详情页的呈现（2026-10-27）。
   *
   * `intensity_factor` / `training_stress_score` / `average_power_to_weight`
   * 三列真实库 **0/386** 有值（TSS/IF 是 Garmin Connect 云端算的，不写进 FIT），
   * 旧实现因此整项不渲染 —— 用户看不到「这次跑得多用力」。输入其实全在：
   * NP 269/269、`power_zone_boundaries[3]`=FTP 269/269、体重 269/269。
   */
  test('跑步概览展示推算的 FTP/IF/TSS/功率体重比', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      // 真实样本 536178521
      power_zone_boundaries: '[241,297,334,371,427,4000,null,null]',
      normalized_power: 303,
      average_power: 292,
      max_power: 437,
      moving_time: 2201,
      duration: 5000,
      user_weight: 68.5,
      intensity_factor: null,
      training_stress_score: null,
      average_power_to_weight: null,
    });
    render(await page('3001'));

    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('强度因子 IF')).toBeInTheDocument();
    expect(within(overview).getByText('0.82')).toBeInTheDocument();
    expect(within(overview).getByText('TSS')).toBeInTheDocument();
    expect(within(overview).getByText('41')).toBeInTheDocument();
    expect(within(overview).getByText('功率体重比')).toBeInTheDocument();
    expect(within(overview).getByText('4.26')).toBeInTheDocument();
    expect(within(overview).getByText('W/kg')).toBeInTheDocument();
    // IF 与 TSS 必须能自证: IF = NP ÷ FTP (303/371 = 0.8166 → 0.82),
    // TSS = 2201/3600 × 0.82² × 100 = 41.1 → 41。两个输入都必须出现在页面上,
    // 否则用户只看到一个 0.82 无从核对（与「均配速可由总时长/总距离自证」同一纪律）。
    expect(within(overview).getByText('标准化功率')).toBeInTheDocument();
    expect(within(overview).getByText('303')).toBeInTheDocument();
    expect(within(overview).getByText('FTP')).toBeInTheDocument();
    expect(within(overview).getByText('371')).toBeInTheDocument();
    // 瞬时峰值功率: 437 / 292 = 1.5 倍 → 合理, 展示且标签带「瞬时」
    expect(within(overview).getByText('瞬时峰值功率')).toBeInTheDocument();
    expect(within(overview).getByText('437')).toBeInTheDocument();
  });

  test('非跑步活动不渲染 FTP/标准化功率 (非跑步 0/117 有功率), 但官方训练效果照常', async () => {
    // 真实库非跑步活动 average_power / normalized_power 全为 NULL（0/117），
    // power_zone_boundaries 也全是 [null×8]。这四格必须整块不渲染，而不是显示 `--`。
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      sport_type: '篮球',
      sub_sport_type: '通用',
      name: '九龙坡区 篮球',
      distance: 1.66581,
      average_power: null,
      max_power: null,
      normalized_power: null,
      power_zone_boundaries: '[null,null,null,null,null,null,null,null]',
      functional_threshold_power: null,
      user_weight: null,
      average_cadence: 16,
      vdot_value: null,
    });
    render(await page('3010'));
    const overview = screen.getByText('活动概览').closest('section')!;
    for (const label of ['FTP', '标准化功率', '功率体重比', '强度因子 IF', 'TSS', '瞬时峰值功率', '平均功率']) {
      expect(within(overview).queryByText(label)).toBeNull();
    }
    // 与运动类型无关的官方字段仍展示（这是非跑步唯一的强度量化手段）
    expect(within(overview).getByText('有氧训练效果')).toBeInTheDocument();
    expect(within(overview).getByText('热量')).toBeInTheDocument();
  });

  /**
   * 第十五类缺陷：详情页「训练负荷」对 56 条非跑步活动恒显示 `--`。
   *
   * 项目纪律（`docs/features.md` §「活动数据块的『缺失』分两类」）：
   * 「该运动不产出」→ **整项不输出**；「该活动没测到」→ 保留标签 + `--`。
   * AI 数据块早就按 `fmtNumIf` 整项略去，详情页却无条件渲染。
   *
   * 真实库 386 条实证：跑步 269/269 有值、力量 61/61 有值，
   * **其余 9 类 0/56 全 NULL**（爬楼 30 / 室内有氧 9 / 游泳 4 / 篮球 3 /
   * HIIT 3 / 跳绳 3 / 乒乓 2 / 羽毛球 1 / 室内骑行 1）。
   *
   * 夹具故意给 `training_load: 45`：门控必须看「这个运动产不产出」，
   * 不是「这次有没有值」—— 否则库里出现脏值时仍会渲染。
   */
  test.each([
    [7101, 'basketball', '篮球'],
    [7102, 'floor_climbing', '爬楼'],
    [7103, 'indoor_cardio', '室内有氧'],
    [7104, 'hiit', 'HIIT'],
    [7105, 'jump_rope', '跳绳'],
    [7106, 'table_tennis', '乒乓球'],
    [7107, 'badminton', '羽毛球'],
    [7108, 'indoor_cycling', '室内骑行'],
  ])('非跑步活动 (%s) 概览不渲染「训练负荷」整格 (真实库 0/56 有值)', async (id, type, label) => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: type,
      sport_type: label,
      sub_sport_type: '通用',
      distance: 0,
      training_load: 45, // 脏值: 即便有值也不该出现
      average_pace: null,
      vdot_value: null,
    });
    render(await page(String(id)));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('训练负荷')).toBeNull();
    // 与运动类型无关的官方字段仍展示
    expect(within(overview).getByText('时长')).toBeInTheDocument();
    expect(within(overview).getByText('平均心率')).toBeInTheDocument();
  });

  test('力量训练仍渲染「训练负荷」(61/61 有值, 2026-11-07 起按 TE 派生)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '力量训练',
      sub_sport_type: '通用',
      distance: 0,
      training_load: 60,
      average_pace: null,
      vdot_value: null,
    });
    render(await page('7001-strength'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('训练负荷')).toBeInTheDocument();
    expect(within(overview).getByText('60.0')).toBeInTheDocument();
  });

  test('非跑步活动不渲染平均海拔/平均温度 (非跑步 0/117 有值, 室内无 GPS 无环境温度)', async () => {
    // 真实库 `avg_altitude` / `average_temperature` 在 117 条非跑步活动上全为 NULL
    // （写入口限定跑步类型）。即使库里被写入脏值，也不该出现在力量/球类页面上。
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '力量训练',
      sub_sport_type: '通用',
      name: '核心稳定性1',
      distance: 0,
      average_pace: null,
      average_cadence: null,
      average_stride_length: null,
      vdot_value: null,
      average_power: null,
      avg_altitude: null,
      average_temperature: null,
    });
    render(await page('3011'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('平均海拔')).toBeNull();
    expect(within(overview).queryByText('平均温度')).toBeNull();
    expect(within(overview).queryByText('瞬时最大速度')).toBeNull();
  });

  test('非跑步活动即使库里有 max_speed 也不渲染瞬时最大速度 (比值可达 85 倍, 语义不同)', async () => {
    // 乒乓球 553691088: average_speed 0.053 km/h、max_speed 4.536 km/h（85.6 倍）。
    // 那是「挥拍瞬间手腕位移」，不是移动速度 —— 展示成「最大速度」纯属误导。
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'table_tennis',
      sport_type: '乒乓球',
      sub_sport_type: '通用',
      name: '乒乓球',
      distance: 0.0392,
      average_speed: 0.053,
      max_speed: 4.536,
      average_pace: 67959,
      average_cadence: null,
      average_stride_length: null,
      vdot_value: null,
      average_power: null,
    });
    render(await page('3012'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('瞬时最大速度')).toBeNull();
    expect(within(overview).queryByText('4.5')).toBeNull();
  });

  test('传感器尖峰 (max_power 12.6 倍均值) 不展示, 不给模型/用户怪物数据', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      average_power: 306,
      max_power: 3866, // 548397123: 67kg 即 57.7 W/kg
      user_weight: 67,
    });
    render(await page('3002'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('瞬时峰值功率')).toBeNull();
    expect(within(overview).queryByText('3866')).toBeNull();
  });

  test('海拔净高差与累计爬升分开呈现 (218/261 条净高差 < 累计爬升)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      min_altitude: 435,
      max_altitude: 511,
      avg_altitude: 470,
      total_ascent: 194,
      total_descent: 203,
    });
    render(await page('3003'));
    const overview = screen.getByText('活动概览').closest('section')!;
    // 累计爬升 194 与净高差 76 同时出现 —— 标签必须能区分, 否则用户以为数据矛盾。
    expect(within(overview).getByText('累计爬升')).toBeInTheDocument();
    expect(within(overview).getByText('194')).toBeInTheDocument();
    expect(within(overview).getByText('海拔净高差')).toBeInTheDocument();
    expect(within(overview).getByText('76')).toBeInTheDocument();
  });

  test('缺 max_altitude/min_altitude 时不渲染海拔净高差 (261/386 有值)', async () => {
    db.getActivityById.mockReturnValue({ ...activity, avg_altitude: 300, total_ascent: 50, max_altitude: null, min_altitude: null });
    render(await page('3004'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('累计爬升')).toBeInTheDocument();
    expect(within(overview).queryByText('海拔净高差')).toBeNull();
  });

  test('最高步频进「跑步动态」卡 (269/269 跑步活动有值, 此前零消费)', async () => {
    db.getActivityById.mockReturnValue({ ...activity, average_cadence: 180, max_cadence: 188 });
    render(await page('3005'));
    const card = screen.getByText('跑步动态').closest('section')!;
    expect(within(card).getByText('最高步频')).toBeInTheDocument();
    expect(within(card).getByText('188 spm')).toBeInTheDocument();
  });

  test('只有 max_cadence 无跑姿三项时, 跑步动态卡仍渲染 (渲染条件不能只靠单一罕见字段)', async () => {
    // 真实库 average_gct_balance 386/386 全为 NULL; 若渲染条件只判它就永远不渲染。
    db.getActivityById.mockReturnValue({
      ...activity,
      average_gct_balance: null,
      average_ground_contact_time: null,
      average_vertical_oscillation: null,
      average_vertical_ratio: null,
      max_cadence: 192,
    });
    render(await page('3006'));
    const card = screen.getByText('跑步动态').closest('section')!;
    expect(within(card).getByText('最高步频')).toBeInTheDocument();
  });

  test('非跑步活动不展示最高步频 (球类步频语义不同)', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      average_power: null,
      max_cadence: 250,
      average_gct_balance: null,
      average_ground_contact_time: null,
      average_vertical_oscillation: null,
      average_vertical_ratio: null,
    });
    render(await page('3007'));
    expect(screen.queryByText('最高步频')).toBeNull();
    expect(screen.queryByText('跑步动态')).toBeNull();
  });

  /**
   * 分段功率列。真实库 **3306/3306** 条跑步 lap 都有 `average_power`
   * （track/treadmill 也 100%），非跑步 lap **0/120** —— 不是「这次没测到」，
   * 是这类运动不产出。旧实现只有活动级「平均功率」一个数，逐段功率从未展示，
   * 于是「间歇的主课段功率是否真的高于恢复段」这个执行质量核心证据不可见。
   */
  test('跑步分段表展示功率列', async () => {
    render(await page('2001'));
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    expect(within(table).getByText('功率')).toBeInTheDocument();
    expect(within(table).getByText('258')).toBeInTheDocument();
    expect(within(table).getByText('302')).toBeInTheDocument();
  });

  test('非跑步活动的分段表不展示配速/步频列, 也不给「最快 K」徽章', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      name: '篮球',
      average_pace: 1616,
      average_cadence: 16,
    });
    render(await page('2002'));

    expect(screen.queryByText(/最快 K/)).toBeNull();
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    expect(within(table).queryByText('配速')).toBeNull();
    expect(within(table).queryByText('步频')).toBeNull();
    expect(within(table).queryByText('功率')).toBeNull();
    expect(within(table).getByText('距离')).toBeInTheDocument();
    expect(within(table).getByText('时长')).toBeInTheDocument();
  });

  test('游泳分段表展示「每 100m 配速」列 (秒/公里对游泳无意义), 休息段为 --', async () => {
    // 真实库 630387237：400m/308s（4.68 km/h → 1:17/100m）、0m/60s 休息段、
    // 250m/344s（2.62 km/h → 2:18/100m）。旧实现整列隐藏，游泳页只能看时长。
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      name: '泳池游泳',
      distance: 2.05,
      average_pace: 1420,
      average_cadence: 30,
    });
    db.getActivityLaps.mockReturnValue([
      { id: 1, activity_id: 1001, lap_index: 0, duration: 308, cumulative_time: 308, distance: 400, average_pace: 770, average_speed: 4.6753 },
      { id: 2, activity_id: 1001, lap_index: 1, duration: 60, cumulative_time: 368, distance: 0, average_pace: null, average_speed: null },
      { id: 3, activity_id: 1001, lap_index: 2, duration: 344, cumulative_time: 712, distance: 250, average_pace: 1376, average_speed: 2.6163 },
    ]);
    render(await page('2005'));

    const table = screen.getByRole('table', { name: '分段明细数据' });
    expect(within(table).getByText('配速')).toBeInTheDocument();
    expect(within(table).getByText('/100m')).toBeInTheDocument();
    // 400m/308s → 360/(0.4/308*3600) = 360/4.6753 = 77.0 → 1:17
    expect(within(table).getByText('1:17')).toBeInTheDocument();
    // 250m/344s → 2.6163 km/h → 137.6 s/100m → 2:18
    expect(within(table).getByText('2:18')).toBeInTheDocument();
    // 休息段没有配速语义 → --（不是 0:00，也不是空）。该行还有其它 --（角色/心率），
    // 故按列位断言：列序 # / 角色 / 距离 / 配速 / 时长 / 心率 / 主要区间 / 爬升。
    const restCells = within(within(table).getAllByRole('row')[2]).getAllByRole('cell');
    expect(restCells[3]).toHaveTextContent('--');
    expect(restCells[3]).not.toHaveTextContent('0:00');
    // 跑步的秒/公里配速列不该出现
    expect(within(table).queryByText('/km')).toBeNull();
  });

  test('非跑步活动的趋势图标题不宣称配速/步频', async () => {
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'indoor_cardio', name: '室内有氧' });
    render(await page('2003'));
    // 标题由实际数据派生: 非跑步去掉配速/步频, 但记录里有 altitude → 保留海拔
    expect(screen.getByText('心率 / 海拔 趋势')).toBeInTheDocument();
    expect(screen.queryByText(/配速 \/ 心率 \/ 步频 \/ 海拔 趋势/)).toBeNull();
  });

  test('非跑步且记录无海拔 → 标题只说「心率 趋势」, 不空承诺海拔', async () => {
    // 真实库实测: 117 条非跑步活动的 activity_records 里 altitude 全部为
    // 0/null(0/117), 旧标题写死「心率 / 海拔 趋势」是空承诺。
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'lap_swimming', name: '泳池游泳' });
    db.getActivityRecords.mockReturnValue(
      records.map((r) => ({ ...r, altitude: 0, cadence: 48, pace: null })),
    );
    render(await page('2004'));
    expect(screen.getByText('心率 趋势')).toBeInTheDocument();
    expect(screen.queryByText(/海拔 趋势/)).toBeNull();
    // 趋势图标题不得承诺配速（游泳的逐秒 pace 恒为 null）。
    // 注意不能全局查「配速」：游泳**应该**有「每 100m 配速」概览格与分段配速列
    // （见下方游泳用例），那是秒/100m 口径，不是跑步配速。
    expect(screen.queryByText(/配速 趋势/)).toBeNull();
  });

  test('gct_balance 缺失但有触地时间/垂直摆动 → 跑步动态仍渲染(真实库 386/386 全是这种)', async () => {
    // 真实库实测: average_gct_balance 386/386 全为 NULL, 而触地时间与垂直摆动
    // 在 269/269 条跑步活动中都有值。旧展示条件只判 gct_balance, 导致这张卡片
    // 在生产环境从未渲染过 —— 已有的跑姿数据用户永远看不到。
    db.getActivityById.mockReturnValue({
      ...activity,
      average_gct_balance: null,
      average_ground_contact_time: 241.5,
      average_vertical_oscillation: 7.39,
      average_vertical_ratio: 8.1,
    });
    render(await page('1005'));

    expect(screen.getByText('跑步动态')).toBeInTheDocument();
    expect(screen.getByText('触地时间')).toBeInTheDocument();
    expect(screen.getByText(/^242 ms$/)).toBeInTheDocument(); // 241.5 四舍五入
    expect(screen.getByText('垂直摆动')).toBeInTheDocument();
    expect(screen.getByText(/^7\.4 cm$/)).toBeInTheDocument();
    expect(screen.getByText('垂直振幅比')).toBeInTheDocument();
    expect(screen.getByText(/^8\.1 %$/)).toBeInTheDocument();
    // 无 gct_balance → 不渲染「触地平衡」, 而不是显示 '--'
    expect(screen.queryByText('触地平衡')).toBeNull();
  });

  test('非跑步活动即便有触地时间/垂直摆动也不渲染跑步动态', async () => {
    // 这三项是跑步步态指标: 游泳/球类没有步态语义。真实库非跑步全为 NULL(0/117),
    // 但写入门控一旦失效就会泄漏, 所以 UI 侧也按 running 双保险。
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      name: '篮球',
      average_gct_balance: null,
      average_ground_contact_time: 220,
      average_vertical_oscillation: 8.1,
    });
    render(await page('2005'));

    expect(screen.queryByText('跑步动态')).toBeNull();
    expect(screen.queryByText('触地时间')).toBeNull();
    expect(screen.queryByText('垂直摆动')).toBeNull();
  });

  test('无 GPS / 无逐秒记录 / 无分段 / 无跑步动态 → 对应区块不渲染', async () => {
    db.getActivityTrack.mockReturnValue(null);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityById.mockReturnValue({
      ...activity,
      name: '',
      average_gct_balance: null,
      average_ground_contact_time: null,
      average_vertical_oscillation: null,
      average_vertical_ratio: null,
      average_power: null,
      vdot_value: null,
      training_load: null,
      total_ascent: null,
      total_descent: null,
      average_heart_rate: null,
      average_stride_length: null,
    });

    render(await page('1002'));

    expect(screen.queryByText('路线地图')).not.toBeInTheDocument();
    expect(screen.queryByText(/配速 \/ 心率 \/ 步频 \/ 海拔 趋势/)).not.toBeInTheDocument();
    expect(screen.queryByText('跑步动态')).not.toBeInTheDocument();
    expect(screen.getByText('暂无分段数据')).toBeInTheDocument();
    // 「该活动没测到」→ `--` 兜底（即时跑力 / 平均心率 / 训练负荷 / 步幅 4 格）
    const dashes = screen.getAllByText('--');
    expect(dashes.length).toBe(4);
    // 「该运动不产出」→ 整格不渲染。`total_ascent = null` 时**不能**留一个
    // 孤零零的「-- 累计爬升」—— 真实库 85 条活动（全部室内运动 + 1 条无 GPS 跑步）
    // 的 `total_ascent` / `total_descent` 成对为空（mismatch = 0），同页
    // 「累计下降」早就按字段门控了，两者必须同口径。
    expect(screen.queryByText('累计爬升')).toBeNull();
    expect(screen.queryByText('累计下降')).toBeNull();
    // 无 name → 用日期时间标题
    expect(screen.getByText(/跑步/)).toBeInTheDocument();
  });
});

/**
 * 分段「主要区间」列 —— lap 级区间秒数的唯一展示位。
 *
 * 背景：lap 级 `time_in_hr_zone` 修复前 0/3153 全 NULL（设备不写 lap 级区间数组，现 3425/3426），
 * 现由 fit-parser 从逐秒记录按 lap 时间窗推导（app 5 区口径、长度恒 5）。但
 * 「算了不展示」本身就是本项目的一类缺陷 —— 没有这一列，推导出来的 lap 级
 * 区间就永远不会被任何人看到。
 */
describe('分段表主要区间列', () => {
  /** 让 insight 接口返回带 hrZoneSeconds 的 lapAnalysis。 */
  function mockInsightZones(zones: (number[] | null)[]) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          lapAnalysis: {
            laps: zones.map((hrZoneSeconds, i) => ({
              lapIndex: i + 1,
              role: 'steady',
              hrZoneSeconds,
            })),
          },
        },
      }),
    });
  }

  test('有 lap 区间数据 → 展示「主要区间」列与 Z 徽章', async () => {
    mockInsightZones([
      [500, 0, 0, 0, 0], // 全在 Z1
      [0, 0, 0, 400, 0], // 全在 Z4
    ]);
    render(await page('1001'));

    await waitFor(() => expect(screen.getByText('Z1')).toBeInTheDocument());
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    expect(within(table).getByText('主要区间')).toBeInTheDocument();
    expect(within(table).getByText('Z1')).toBeInTheDocument();
    expect(within(table).getByText('Z4')).toBeInTheDocument();
  });

  test('无 lap 区间数据 → 列仍在, 单元格为 --（不是把列藏掉）', async () => {
    mockInsightZones([null, null]);
    render(await page('1001'));

    await waitFor(() =>
      expect(screen.getByTestId('insight-panel')).toHaveAttribute('data-has', '1'),
    );
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    // 列头必须存在: 数据缺失时藏列会让「这张表能看什么」随数据漂移
    expect(within(table).getByText('主要区间')).toBeInTheDocument();
    expect(within(table).queryByText('Z1')).toBeNull();
  });

  test('insight 未返回时列头仍存在（渐进增强, 不因接口慢而变表结构）', async () => {
    render(await page('1001'));
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    expect(within(table).getByText('主要区间')).toBeInTheDocument();
  });

  test('非跑步活动同样展示主要区间（心率区间不分运动类型）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      name: '篮球',
    });
    mockInsightZones([
      [0, 400, 0, 0, 0],
      [0, 0, 400, 0, 0],
    ]);
    render(await page('2002'));

    await waitFor(() => expect(screen.getByText('Z2')).toBeInTheDocument());
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    expect(within(table).getByText('主要区间')).toBeInTheDocument();
    expect(within(table).getByText('Z2')).toBeInTheDocument();
    expect(within(table).getByText('Z3')).toBeInTheDocument();
  });
});

/**
 * 「最快分段」只能有**一个**权威来源（服务端 `lapAnalysis`）。
 *
 * ## 缺陷（2026-10-27）
 *
 * 页面曾用 `laps.forEach` 自己再算一遍「最小 average_pace」，于是同一页面存在
 * 两套定义：徽章走本地口径、下方「深度分析」面板走服务端口径。两套今天恰好
 * 一致，但只要任一侧加了过滤（例如 `MIN_RELIABLE_LAP_SEC` 排除 4 秒尾段）
 * 就会**同页自相矛盾** —— 徽章说 K3、面板说第 2 段。
 *
 * 这里用「服务端给出的最快段与本地重算结果不同」的夹具锁住优先级：
 * 服务端说 K1（300 s/km），本地重算会选 K2（280 s/km）。徽章必须跟服务端。
 */
describe('最快分段以服务端为准 (不重复实现)', () => {
  test('服务端 bestLapIndex 优先于页面本地重算', async () => {
    db.getActivityLaps.mockReturnValue([
      // 本地重算会选 K2（280 < 300）
      { id: 1, activity_id: 1001, lap_index: 1, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 300 },
      { id: 2, activity_id: 1001, lap_index: 2, duration: 280, cumulative_time: 580, distance: 1000, average_pace: 280 },
    ]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          lapAnalysis: {
            laps: [
              { lapIndex: 1, role: 'work' },
              { lapIndex: 2, role: 'steady' },
            ],
            workLaps: 1,
            workDistanceMeters: 1000,
            workAvgPaceSecPerKm: 300,
            workHrDrift: null,
            // 服务端判定 K1 是最快段（因为它知道 K2 不可信 / 或另有口径）
            bestPaceSecPerKm: 300,
            bestLapIndex: 1,
          },
          comparison: null,
          decouplingPct: null,
          hrZoneBreakdown: [],
        },
      }),
    });
    render(await page('1001'));
    // 服务端值到位后徽章必须是 K1，而不是本地重算的 K2
    await waitFor(() => expect(screen.getByText(/最快 K1/)).toBeInTheDocument());
    expect(screen.queryByText(/最快 K2/)).toBeNull();
  });

  test('insight 拉取失败 → 退回本地口径, 徽章不消失', async () => {
    db.getActivityLaps.mockReturnValue([
      { id: 1, activity_id: 1001, lap_index: 1, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 320 },
      { id: 2, activity_id: 1001, lap_index: 2, duration: 280, cumulative_time: 580, distance: 1000, average_pace: 280 },
    ]);
    fetchMock.mockRejectedValueOnce(new Error('网络断开'));
    render(await page('1001'));
    // 渐进增强失败时仍要能看出最快段（本地兜底）
    expect(screen.getByText(/最快 K2/)).toBeInTheDocument();
  });
});

/**
 * 分段表的「序号 / 最快段标签」必须来自**位置与累计距离**，不是 `lap_index`。
 *
 * ## 缺陷（2026-10-27）
 *
 * `activity_laps.lap_index` 是 **0 基存储键**（生产库 287/287 个活动都是 `0..N-1`
 * 连续），但旧实现把它当展示量用了三处：
 *
 * | 位置 | 旧文案 | 真实库后果 |
 * |------|--------|-----------|
 * | `#` 列 | `lap.lap_index` | 表格第一行显示 **0** |
 * | 徽章 | `最快 K{bestLapIndex}` | **20/269** 条跑步活动渲染成 `最快 K0` |
 * | 徽章（间歇课） | 同上 | `650375691`（8.31km/16 段）写 `最快 K11`，而该段真实位置是 **5.81–6.81km** |
 *
 * `K{n}` 这个写法本身也在撒谎：真实库跑步 lap 只有 **59.1%**（1955/3306）落在
 * 950–1050 m，时间切段的间歇课可以有 0.08 km 的段。故只在「每段都约 1 km」时
 * 保留紧凑写法，否则改用累计距离区间（与 `llm.ts` 的分段行同一写法）。
 */
describe('分段序号与最快段标签 (位置/距离派生, 不用存储键)', () => {
  test('`#` 列是 1 基展示序号, 不打印 lap_index 原值', async () => {
    db.getActivityLaps.mockReturnValue([
      { id: 11, activity_id: 1001, lap_index: 0, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 300 },
      { id: 12, activity_id: 1001, lap_index: 1, duration: 310, cumulative_time: 610, distance: 1000, average_pace: 310 },
      { id: 13, activity_id: 1001, lap_index: 2, duration: 320, cumulative_time: 930, distance: 1000, average_pace: 320 },
    ]);
    render(await page('1001'));
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    // 三行 → 1 / 2 / 3，绝不能出现 0
    expect(within(table).getByText('1')).toBeInTheDocument();
    expect(within(table).getByText('2')).toBeInTheDocument();
    expect(within(table).getByText('3')).toBeInTheDocument();
    expect(within(table).queryByText('0')).toBeNull();
  });

  test('每段都约 1km → 徽章保留紧凑的「最快 K{n}」且 n 从 1 起', async () => {
    db.getActivityLaps.mockReturnValue([
      { id: 11, activity_id: 1001, lap_index: 0, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 330 },
      { id: 12, activity_id: 1001, lap_index: 1, duration: 280, cumulative_time: 580, distance: 1000, average_pace: 280 },
    ]);
    render(await page('1001'));
    // 第 2 段最快 → K2（旧实现会写 K1，因为存储键是 1）
    expect(screen.getByText(/最快 K2/)).toBeInTheDocument();
    expect(screen.queryByText(/最快 K1/)).toBeNull();
  });

  test('有非 1km 段 → 徽章改写成累计区间, 不再声称「第 n 公里」', async () => {
    // 复刻 `650375691` 的形态：整公里段 + 短间歇段 + 收尾残段。
    db.getActivityLaps.mockReturnValue([
      { id: 11, activity_id: 1001, lap_index: 0, duration: 365, cumulative_time: 365, distance: 1000, average_pace: 365 },
      { id: 12, activity_id: 1001, lap_index: 1, duration: 235, cumulative_time: 600, distance: 600, average_pace: 392 },
      { id: 13, activity_id: 1001, lap_index: 2, duration: 271, cumulative_time: 871, distance: 1000, average_pace: 271 },
      { id: 14, activity_id: 1001, lap_index: 3, duration: 120, cumulative_time: 991, distance: 300, average_pace: 400 },
    ]);
    render(await page('1001'));
    // 最快是下标 2（1.6–2.6km，271 s/km）
    expect(screen.getByText(/最快段 1\.6-2\.6km/)).toBeInTheDocument();
    expect(screen.queryByText(/最快 K\d/)).toBeNull();
  });

  test('有非 1km 段 → 表名中性化（「每公里分段数据」是假话）', async () => {
    db.getActivityLaps.mockReturnValue([
      { id: 11, activity_id: 1001, lap_index: 0, duration: 300, cumulative_time: 300, distance: 1000, average_pace: 300 },
      { id: 12, activity_id: 1001, lap_index: 1, duration: 60, cumulative_time: 360, distance: 200, average_pace: 300 },
    ]);
    render(await page('1001'));
    expect(screen.getByRole('table', { name: '分段明细数据' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: '每公里分段数据' })).toBeNull();
  });
});

/**
 * 力量训练详情页画像（2026-11-07 新增）。
 *
 * 数据边界：FIT 无 `set` 消息 → 动作名/重量/次数不可得。详情页只能呈现
 * 真实可推导的内容：计划名、组结构（工作/休息）、时长、HR、训练效应、恢复建议。
 * 硬造「深蹲 80kg × 5」就是假数据。
 */
describe('力量训练活动详情', () => {
  /**
   * 复刻**真实库**「核心稳定性1」的课表（activity 652761578, 14 步）。
   *
   * ⚠ 末段休息是 `open`（无 `duration_sec`）—— 若夹具写成整齐的 7×(40 做 + 20 歇)，
   * 计划时长会算成 420s、结构会折叠成「× 7」，而生产数据实际是 **400s** 与
   * 「× 6 → 40s 连续」。夹具比生产「干净」时，缺陷在测试里被合法化
   * （见 `docs/testing-strategy.md` §6.5）。
   */
  const CORE_STEPS = JSON.stringify([
    ...Array.from({ length: 6 }, () => [
      { duration_type: 'time', duration_sec: 40, intensity: 'active' },
      { duration_type: 'time', duration_sec: 20, intensity: 'rest' },
    ]).flat(),
    { duration_type: 'time', duration_sec: 40, intensity: 'active' },
    { duration_type: 'open', duration_sec: null, intensity: 'rest' },
  ]);

  const strengthActivity = {
    ...activity,
    activity_id: 652761578,
    name: '核心稳定性1',
    activity_type: 'strength_training',
    sport_type: '训练',
    sub_sport_type: '力量',
    distance: 0,
    duration: 3609,
    moving_time: 3609,
    average_pace: null,
    average_cadence: null,
    average_stride_length: null,
    vdot_value: null,
    average_heart_rate: 73,
    max_heart_rate: 108,
    calories: 127,
    training_load: 60,
    total_training_effect: 0.1,
    total_anaerobic_training_effect: 0,
    primary_benefit: '通用',
    recovery_time: 2089,
    workout_name: '核心稳定性1',
    workout_steps: CORE_STEPS,
    average_power: null,
    average_gct_balance: null,
  };

  test('力量课画像卡: 计划名/组数/工作休息比/时长/强度域/恢复建议', async () => {
    db.getActivityById.mockReturnValue(strengthActivity);
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityTrack.mockReturnValue(null);

    render(await page('652761578'));

    expect(screen.getByText('力量训练分析')).toBeInTheDocument();
    const card = screen.getByText('力量训练分析').closest('section')!;
    // 计划名
    expect(within(card).getByText('核心稳定性1')).toBeInTheDocument();
    // 7 个有效组 + 7 个休息段（两个独立 StatCard，各有一个 7）
    expect(within(card).getAllByText('7').length).toBe(2);
    expect(within(card).getByText('有效组数')).toBeInTheDocument();
    expect(within(card).getByText('休息段')).toBeInTheDocument();
    // 工作:休息 = 280 / 120 = 2.3:1（末段休息 open 无时长，故不是 280/140）
    expect(within(card).getByText('2.3:1')).toBeInTheDocument();
    // 结构类型
    expect(within(card).getByText(/循环\/间歇/)).toBeInTheDocument();
    // 强度域 (TE 0.1 → recovery)
    expect(within(card).getByText('恢复')).toBeInTheDocument();
  });

  test('数据边界必须对用户可见 (说明为什么没有重量/次数)', async () => {
    db.getActivityById.mockReturnValue(strengthActivity);
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityTrack.mockReturnValue(null);

    render(await page('652761578'));
    expect(screen.getByText(/重量与次数不可得/)).toBeInTheDocument();
    expect(screen.getByText(/exerciseSets/)).toBeInTheDocument();
  });

  test('无课表的力量课 → 不渲染画像卡 (而不是展示一堆 0)', async () => {
    db.getActivityById.mockReturnValue({
      ...strengthActivity,
      workout_name: null,
      workout_steps: null,
    });
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityTrack.mockReturnValue(null);

    render(await page('652761578'));
    expect(screen.queryByText('力量训练分析')).toBeNull();
  });

  test('跑步活动不渲染力量画像卡 (口径隔离)', async () => {
    render(await page('1001'));
    expect(screen.queryByText('力量训练分析')).toBeNull();
  });

  test('计划时长与实际时长并列展示 (课表是一轮模板, 不能混淆)', async () => {
    db.getActivityById.mockReturnValue(strengthActivity);
    db.getActivityLaps.mockReturnValue([]);
    db.getActivityRecords.mockReturnValue([]);
    db.getActivityTrack.mockReturnValue(null);

    render(await page('652761578'));
    const card = screen.getByText('力量训练分析').closest('section')!;
    // 计划 400s = 6:40, 实际 3609s = 1:00:09 —— 两个数字必须分开出现。
    // 若把计划时长当实际, 「每次练多久」会少算 8 倍。
    // 「计划 7:00」「实际 60:09」两个 <span> 必须同时存在且数字不同
    expect(within(card).getByText(/^计划$/).parentElement?.textContent).toContain('6:40');
    expect(within(card).getByText(/^实际$/).parentElement?.textContent).toContain('1:00:09');
  });
});

/**
 * 第十一类缺陷：`total_cycles` 的语义白名单。
 *
 * 第十类缺陷修好后，详情页留了 `: '总计数'` 兜底 —— 把**语义未确认**的数字
 * 当成确定值展示。真实库两处反证：
 *
 * | 类型 | 反证 |
 * |------|------|
 * | 力量 | `r(total_cycles, 时长) = +0.080`（n=61）；同模板「核心稳定性4」15.2min→51、28.1min→40 |
 * | 室内有氧 | 同名「5 分钟平板支撑挑战」出现 5 / 19 / 66 / 474 |
 *
 * 现在只展示两条判据都满足的类型（结构自证 `Σlap==session` + 独立锚点）。
 */
describe('total_cycles 语义白名单（第十一类缺陷）', () => {
  test('力量训练不展示「总计数」（r(cyc, 时长) = −0.118）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '训练',
      distance: 0,
      total_cycles: 436,
      vdot_value: null,
    });
    render(await page('5100'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('总计数')).toBeNull();
    expect(within(overview).queryByText('436')).toBeNull();
  });

  test('室内有氧不展示「总计数」（同名平板支撑出现 5/19/66/474）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'indoor_cardio',
      sport_type: '室内有氧',
      distance: 0,
      total_cycles: 474,
      vdot_value: null,
    });
    render(await page('5101'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('总计数')).toBeNull();
    expect(within(overview).queryByText('474')).toBeNull();
  });

  test('球类不展示「总计数」（结构自证对得上但无独立锚点）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'basketball',
      sport_type: '篮球',
      distance: 1.66581,
      total_cycles: 1685,
      vdot_value: null,
    });
    render(await page('5102'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).queryByText('总计数')).toBeNull();
    expect(within(overview).queryByText('1685')).toBeNull();
  });

  test('游泳仍展示「总划水次数」（Σlap==session 4/4 + ÷时间≈划频）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      pool_length: 25,
      num_active_lengths: 31,
      vdot_value: null,
    });
    render(await page('5103'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('总划水次数')).toBeInTheDocument();
    expect(within(overview).getByText('518')).toBeInTheDocument();
  });

  test('爬楼仍展示「总步数」（Σlap==session 30/30 + 14.6–29.0 步/层）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'floor_climbing',
      sport_type: '爬楼',
      distance: 0,
      total_ascent: 46,
      total_cycles: 349,
      vdot_value: null,
    });
    render(await page('5104'));
    const overview = screen.getByText('活动概览').closest('section')!;
    expect(within(overview).getByText('总步数')).toBeInTheDocument();
    expect(within(overview).getByText('349')).toBeInTheDocument();
  });

  /**
   * 分段表列头的**单位行**必须与标签行互补，不能重复。
   *
   * `DataTable` 把 `unit` 渲染成标签下方的小字（`th` 里两行）。而
   * `cycleSemanticOf().unit` 是为卡片散文设计的（「189 次跳跃」「307 步」），
   * 直接当表格单位就变成：
   *
   * | 类型 | 修复前列头 | 问题 |
   * |------|-----------|------|
   * | 爬楼 | 步数 / 步 | 还行（「步」是量词也是名词，勉强可读） |
   * | 跳绳 | 跳跃次数 / 次跳跃 | 名词说两遍 |
   * | 游泳 | 划水次数 / 次 | ✅ 但靠调用方硬编码 `swimming ? '次' : unit` 特例 |
   *
   * 断言盯用户看到的**字面**：`columnheader` 的可访问名会把两行拼起来，
   * 所以爬楼必须能取到「步数 步」而不是「步数步」（`name` 按空格归一后匹配）。
   */
  test('跳绳分段表列头是「跳跃次数 / 次」，不是「跳跃次数 / 次跳跃」', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'jump_rope',
      sport_type: '通用',
      distance: 0,
      total_cycles: 189,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 81, lap_index: 1, distance: 0, total_cycles: 189 },
    ]);
    render(await page('5201'));
    const table = screen.getByRole('table');
    const header = within(table).getByRole('columnheader', { name: /跳跃次数/ });
    // 列头文字必须**只出现一次**「跳跃」这个名词 —— 标签里已说过，单位不该重复
    const text = (header.textContent ?? '').replace(/\s+/g, '');
    expect(text.match(/跳跃/g)?.length ?? 0).toBe(1);
  });

  test('爬楼分段表列头是「步数 / 步」（单位是量词，不与标签重复）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'floor_climbing',
      sport_type: 'floor_climbing',
      distance: 0,
      total_ascent: 43,
      total_cycles: 307,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 82, lap_index: 1, distance: 0, total_cycles: 307 },
    ]);
    render(await page('5202'));
    const table = screen.getByRole('table');
    const header = within(table).getByRole('columnheader', { name: /步数/ });
    const text = (header.textContent ?? '').replace(/\s+/g, '');
    // 「步数」+「步」→ 出现两次「步」是正常的（量词），但不能是「步数」+「步数」
    expect(text).toBe('步数步');
  });

  test('游泳分段表列头仍正常（不再靠调用方硬编码特例）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      distance: 0.775,
      total_cycles: 518,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 83, lap_index: 1, distance: 50, total_cycles: 41 },
    ]);
    render(await page('5203'));
    const table = screen.getByRole('table');
    const header = within(table).getByRole('columnheader', { name: /划水次数/ });
    expect((header.textContent ?? '').replace(/\s+/g, '')).toBe('划水次数次');
  });

  test('力量课分段表不出「计数」列（列名含糊比没有列更糟）', async () => {
    db.getActivityById.mockReturnValue({
      ...activity,
      activity_type: 'strength_training',
      sport_type: '训练',
      distance: 0,
      total_cycles: 436,
      vdot_value: null,
    });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 71, lap_index: 1, distance: 0, total_cycles: 40 },
      { ...laps[1], id: 72, lap_index: 2, distance: 0, total_cycles: 50 },
    ]);
    render(await page('5105'));
    const table = screen.queryByRole('table');
    if (table) {
      expect(within(table).queryByRole('columnheader', { name: /^计数$/ })).toBeNull();
    }
  });
});

/**
 * 第十二类缺陷：分段**训练角色**来自设备（FIT lap `intensity`），不是配速推断。
 *
 * 设备在 lap 里记录了每段意图（覆盖真实库 3347/3426 = 97.7%）。旧实现从不读它，
 * 角色列按配速推断 —— 实测与设备值仅**约 72% 一致**（结构化多段 1055 段里 293 段判错）。
 * 最典型：第一段配速快就被推断成「主课」，而设备明确标的是「热身」。
 */
describe('分段角色优先取设备值（第十二类缺陷）', () => {
  test('lap.intensity = warmup → 直接显示「热身」，不等 insight 请求', async () => {
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'running' });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 81, lap_index: 1, intensity: 'warmup', average_pace: 300 },
      { ...laps[1], id: 82, lap_index: 2, intensity: 'interval', average_pace: 420 },
      { ...laps[0], id: 83, lap_index: 3, intensity: 'cooldown', average_pace: 400 },
    ]);
    // insight 故意不返回角色 —— 设备值必须独立生效
    render(await page('6001'));
    // 第一段配速 300 比第二段 420 快，配速推断会判它「主课」；设备值说是热身。
    expect(within(screen.getByRole('table', { name: '每公里分段数据' })).getAllByText('热身').length)
      .toBeGreaterThan(0);
    expect(within(screen.getByRole('table', { name: '每公里分段数据' })).getAllByText('主课').length)
      .toBeGreaterThan(0);
    expect(within(screen.getByRole('table', { name: '每公里分段数据' })).getAllByText('冷身').length)
      .toBeGreaterThan(0);
  });

  test('lap.intensity = active → 不显示设备角色（回落到推断，active 只说「在计时」）', async () => {
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'running' });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 84, lap_index: 1, intensity: 'active', average_pace: 340 },
    ]);
    render(await page('6002'));
    const table = screen.getByRole('table', { name: '每公里分段数据' });
    // 单段匀速跑：设备只标 active，不该出现「主课」
    expect(within(table).queryByText('主课')).toBeNull();
  });

  test('设备角色带「设备记录」提示（区分设备值与推断值）', async () => {
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'running' });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 85, lap_index: 1, intensity: 'interval', average_pace: 340 },
    ]);
    render(await page('6003'));
    const badge = screen.getAllByText('主课')[0].closest('span[title]');
    expect(badge).toHaveAttribute('title', expect.stringContaining('设备记录'));
    expect(badge).toHaveAttribute('title', expect.stringContaining('intensity'));
  });

  test('无 intensity 时回落 insight 推断角色', async () => {
    db.getActivityById.mockReturnValue({ ...activity, activity_type: 'running' });
    db.getActivityLaps.mockReturnValue([
      { ...laps[0], id: 86, lap_index: 1, average_pace: 340 },
    ]);
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { lapAnalysis: { laps: [{ lapIndex: 1, role: 'work' }] } } }),
    });
    render(await page('6004'));
    await waitFor(() => expect(screen.getByText('主课')).toBeInTheDocument());
    const badge = screen.getAllByText('主课')[0].closest('span[title]');
    expect(badge).toHaveAttribute('title', expect.stringContaining('推断'));
  });
});
