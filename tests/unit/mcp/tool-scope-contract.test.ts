/**
 * MCP 工具**统计口径声明**契约。
 *
 * 背景：`db.ts` 里有两套口径 —— 表现分析只取跑步（`runningTypeClause`，19 处查询），
 * 活动日志保留全类型。MCP 是 LLM 的唯一数据入口，若 tool description 不声明口径，
 * 模型会把「游泳/篮球不计入」的统计当成全部运动的总量来解读（例如看到 totalDistance
 * 只有跑步，却推断「用户几乎不运动」）。这类缺陷不会报错、不会让测试变红，只在
 * 模型输出里显形，所以必须用测试把声明钉住。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { registerTools } from '../../../mcp-server/tools';

/** 捕获每个 tool 的配置（含 description）。 */
const configs = new Map<string, { description?: string; title?: string }>();

const fakeServer = {
  registerTool: (name: string, config: unknown) => {
    configs.set(name, config as { description?: string; title?: string });
  },
};

beforeAll(async () => {
  await registerTools(fakeServer as never);
});

/** 表现分析口径的工具：description 必须明确声明只统计跑步。 */
const RUNNING_SCOPED = [
  'get_stats',
  'get_personal_records',
  'get_vdot_history',
  'get_vdot_trend',
  'get_hr_zone_analysis',
  'get_pace_zone_analysis',
  'get_power_zone_analysis',
  'compare_periods',
  'get_daily_distances',
];

/**
 * **合并口径**的工具：负荷含力量训练，但里程/时长/次数仍只统计跑步。
 * 必须显式声明两者，否则模型会把「负荷总量」当成跑步负荷。
 */
const COMBINED_SCOPED = ['get_training_load_analysis'];

/** 力量训练专属工具：必须声明数据边界（重量/次数不可得）。 */
const STRENGTH_SCOPED = ['get_strength_sessions', 'get_strength_loads'];

/** 活动日志口径的工具：必须声明含全部运动类型。 */
const ALL_TYPE_SCOPED = ['list_activities', 'get_activity_types'];

/**
 * **双口径**工具：同一行同时返回跑步口径与全类型口径字段。
 *
 * `get_month_summaries` 不再能简单归入「全类型口径」—— 它的 `runDistance`/`runCount`
 * 只算跑步，`totalDistance`/`count` 算全类型。若 description 只声明一种，模型会把
 * 「月度跑量」当成全部运动总里程（真实库 2026-08 因此差 2.05km，来自 1 条泳池游泳）。
 */
const DUAL_SCOPED = ['get_month_summaries'];

describe('MCP tool description 必须声明统计口径', () => {
  test.each(RUNNING_SCOPED)('%s 声明「跑步口径」', (name) => {
    const cfg = configs.get(name);
    expect(cfg).toBeDefined();
    expect(cfg!.description).toMatch(/跑步口径/);
  });

  test.each(COMBINED_SCOPED)('%s 声明「合并口径」(跑步负荷 + 力量负荷)', (name) => {
    const cfg = configs.get(name);
    expect(cfg).toBeDefined();
    expect(cfg!.description).toMatch(/合并口径/);
    expect(cfg!.description).toMatch(/力量训练/);
    // 必须澄清里程/次数仍只统计跑步 (否则模型会以为里程也合并了)
    expect(cfg!.description).toMatch(/只统计跑步/);
    // 必须显式声明**其余非跑步活动不纳入** —— 否则模型看到「合并口径」会以为
    // 游泳/球类/爬楼的负荷也在里面, 进而把 ACWR 当成「全部运动总负荷」解读。
    expect(cfg!.description).toMatch(/不含游泳|游泳\/球类/);
  });

  test.each(STRENGTH_SCOPED)('%s 声明力量训练的数据边界 (无重量/次数)', (name) => {
    const cfg = configs.get(name);
    expect(cfg).toBeDefined();
    expect(cfg!.description).toMatch(/力量训练|strength_training/);
    expect(cfg!.description).toMatch(/重量|次数|exerciseSets/);
  });

  test.each(ALL_TYPE_SCOPED)('%s 声明「全类型口径」', (name) => {
    const cfg = configs.get(name);
    expect(cfg).toBeDefined();
    expect(cfg!.description).toMatch(/全类型口径/);
  });

  test.each(DUAL_SCOPED)('%s 同时声明双口径 (跑步字段 + 全类型字段)', (name) => {
    const cfg = configs.get(name);
    expect(cfg).toBeDefined();
    // 必须点名跑步字段, 否则模型会把 runDistance 当成全类型里程
    expect(cfg!.description).toMatch(/runDistance/);
    expect(cfg!.description).toMatch(/runCount/);
    expect(cfg!.description).toMatch(/totalDistance/);
    expect(cfg!.description).toMatch(/全类型/);
  });

  test('list_activities 不再自称「列出跑步活动」(实际返回全类型)', () => {
    // 旧文案与 db.getActivities 的默认行为（全类型）冲突：模型会以为筛选过了。
    expect(configs.get('list_activities')!.description).not.toMatch(/列出跑步活动/);
  });

  /**
   * 活动日志类工具返回的 `distance` / `distanceKm` 必须声明**三态**。
   *
   * 真实库 107/386 条活动 `distance = 0`（力量 61、爬楼 30、室内有氧 9、HIIT/跳绳/
   * 室内骑行 7）—— 这些运动本来就没有距离语义（按组/按层/按次）。模型只看到
   * `distance: 0` 会得出「这次几乎没运动」的结论，而实际是 1 小时力量课。
   *
   * `null`（未同步到）与 `0`（无语义）是两个不同的结论，必须分别声明。
   */
  test.each(['list_activities', 'get_activity', 'get_activity_comparables'])(
    '%s 声明 distance 三态 (null 缺失 / 0 无语义 / >0 正常)',
    (name) => {
      const desc = configs.get(name)!.description ?? '';
      expect(desc).toMatch(/三态/);
      expect(desc).toMatch(/没有距离语义/);
      expect(desc).toMatch(/不要读成/);
    },
  );

  /**
   * 按非跑步类型筛选（或搜索非跑步关键词）时 `runDistance`/`runCount` 恒为 0 ——
   * 必须显式警告，否则模型会把这个 0 读成「这个月没运动」。
   *
   * 真实库实证：`months?type=lap_swimming` 与 `months?q=游泳` 的 totalDistance
   * 都是 2.05 / 3.28 / 0.78km，而 runDistance 三个月全为 0。模型若只看
   * runDistance 就会说「用户最近三个月没有训练」。
   */
  test('get_month_summaries 声明筛选非跑步活动时 runDistance 恒为 0', () => {
    const desc = configs.get('get_month_summaries')!.description ?? '';
    expect(desc).toMatch(/按非跑步 type 筛选或搜索非跑步关键词时/);
    expect(desc).toMatch(/恒为 0/);
    expect(desc).toMatch(/不要读成/);
  });

  /**
   * `type=all` 的语义必须在 description 里写明。
   *
   * 这是 UI「所有类型」的选项值，不是库里的类型键（生产库 386 条无一条叫 all）。
   * 若模型照字面传 `all` 而服务端没归一，会拿到空列表并推断「用户没有活动」——
   * 这是「数据在库里、模型看不到」的静默缺陷，只有写进 description 才能防住。
   */
  test('list_activities / get_month_summaries 声明 type=all 为不过滤', () => {
    for (const name of ['list_activities', 'get_month_summaries']) {
      const desc = configs.get(name)!.description ?? '';
      expect(desc).toMatch(/all/);
      expect(desc).toMatch(/不过滤/);
    }
  });

  test('get_activity_comparables 声明 running=false 时配速派生字段为 null', () => {
    const desc = configs.get('get_activity_comparables')!.description ?? '';
    expect(desc).toMatch(/running=false/);
    expect(desc).toMatch(/averagePaceSecPerKm 恒为 null/);
  });

  /**
   * 分段距离的三态必须写进 description：模型拿到 `distance: 0` 会当成
   * 「这一段没移动」，而它实际是「该运动/该段没有距离语义」（力量/爬楼/跳绳
   * 整组为 0；游泳与间歇的休息段也是 0）。真实库 44/79 条游泳 lap 距离为 0。
   */
  test('get_activity_laps 声明距离三态 (null / 0 / >0)', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).toMatch(/距离三态/);
    expect(desc).toMatch(/null/);
    expect(desc).toMatch(/无距离语义/);
    expect(desc).toMatch(/不要把 `0` 当「没移动」/);
  });

  /**
   * 分段爬升的三态必须写进 description，**且必须与距离三态的判定区分开**。
   *
   * 真实库 8 类运动（跑步机 68/68、泳池 79/79、篮球/跳绳/乒乓/羽毛球/室内骑行/
   * 室内有氧各 1–3 段）的 lap `total_ascent` **整类全 null** —— 室内与球类设备
   * 不记海拔。这与「这次没测到」不同：模型若说「海拔同步失败」就是在编造问题。
   *
   * 反向陷阱同样要写：真实库 5 条活动（田径场 `539341292` 6 段 + 4 条平路跑）
   * 的 lap 爬升**整组全 0**，那是「真的没爬升」，不是缺数据 —— 0 是答案。
   */
  test('get_activity_laps 声明 total_ascent 三态，且与 distance 判定不同', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).toMatch(/`total_ascent` 三态/);
    // 必须点明「与 distance 的判定不同」—— 同一个「全 0」在两种语义下结论相反
    expect(desc).toMatch(/与 distance 的判定不同/);
    // 整类全 null = 设备不写海拔（不是「这次没测到」）
    expect(desc).toMatch(/8 类运动/);
    expect(desc).toMatch(/设备不记海拔|设备不写海拔/);
    // 全 0 = 真的没爬升（平路合法事实）
    expect(desc).toMatch(/真的没爬升/);
    expect(desc).toMatch(/不要.*读成「缺数据」/);
  });

  /**
   * 课表字段单位契约。`workout_steps` 在旧库里 `duration_sec` 是 FIT 原始**毫秒**
   * （536624700: 2400000 vs 实际 2404 秒）、目标配速是 **mm/s**（2944/3361）。
   * 回填后是秒与秒/公里，但 `target_low/high` 仍保留设备原始 mm/s ——
   * description 若不说明，模型会把 2944 当秒/公里（49 分钟/公里）读。
   */
  test('get_activity 声明课表单位 (duration_sec 秒 / target_pace 秒每公里)', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/workout_steps/);
    expect(desc).toMatch(/多步课表完整/);
    expect(desc).toMatch(/duration_sec 单位秒/);
    expect(desc).toMatch(/target_pace_sec_per_km 单位秒\/公里/);
    // 原始值必须显式标为「仅供追溯」，否则模型会当配速用
    expect(desc).toMatch(/target_low\/high 是设备原始 mm\/s 仅供追溯/);
  });

  /**
   * 功率强度字段的口径契约（2026-10-27）。
   *
   * 三个字段设备**从不写入**（`intensity_factor` / `training_stress_score` /
   * `average_power_to_weight` 真实库 0/386），但可由 NP ÷ FTP、时长 × IF²、
   * 平均功率 ÷ 体重推算。MCP 若不说明，模型会以为「字段为空 = 该活动没功率数据」，
   * 或把派生的 TSS 与官方 TL 当同一指标。
   */
  test('get_activity 声明 IF/TSS/W·kg⁻¹ 可由其他字段推算, 且与 TL 是两套口径', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/intensity_factor/);
    expect(desc).toMatch(/training_stress_score/);
    expect(desc).toMatch(/average_power_to_weight/);
    expect(desc).toMatch(/推算/);
    expect(desc).toMatch(/与 training_load 是两套口径/);
  });

  test('get_activity 声明 FTP 缺省回退 power_zone_boundaries[3]', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/functional_threshold_power/);
    expect(desc).toMatch(/power_zone_boundaries\[3\]/);
    expect(desc).toMatch(/恒等/);
  });

  test('get_activity 声明 max_power 是瞬时峰值且尖峰不可信', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/max_power/);
    expect(desc).toMatch(/瞬时峰值/);
    // 「3 倍」是 peakPower 的过滤阈值, 不说明的话模型会拿 3866W 当冲刺能力
    expect(desc).toMatch(/3 倍/);
  });

  /**
   * HRV 字段的口径契约（第七类缺陷，2026-11-07）。
   *
   * `hrv_rmssd` 曾经算错：FIT `hrv.time` 是逐拍 RR 长度，但设备漏检心搏时会把
   * 2~3 个间期合并成一条（`0.725 ≈ 2 × 0.363`）。旧实现对合并值直接求相邻差，
   * 修复当时 20 条活动里 4 条算出「RMSSD > 全程 RR 极差」的物理不可能值，且
   * `r(平均心率, RMSSD) = +0.723`（生理上应为负相关）。
   *
   * description 必须说明三件事，否则模型会把它当可靠指标引用：
   *   ① 已拆分漏拍合并值（数字可信的前提）；
   *   ② 覆盖极低、不做跨活动对比；
   *   ③ `hrv_rmssd_ratio` 的生理区间与失效判据（自证性检验）。
   *
   * **第三十六类缺陷（2026-11-08）**：这条断言原来钉的是 `20/353` —— 一个
   * **会随每次同步漂移的绝对分母**。库里进第 387 条活动时它会转红，而
   * description 的**结论**（覆盖极低、不能跨活动比）完全没错。同一纪律已在
   * `skill-doc-contract.test.ts` 里为 skill 定过：模型读到的文本里只写
   * **稳定量级**，绝对计数留给文档。
   */
  test('get_activity 声明 hrv_rmssd 已拆分漏拍合并值且覆盖极低', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/hrv_rmssd/);
    // ① 算法口径
    expect(desc).toMatch(/拆分.*漏拍合并/);
    // ② 覆盖率（量级，不是绝对分母）与使用边界
    expect(desc).toMatch(/覆盖仅约\s*\d+%/);
    expect(desc).toMatch(/不做跨活动对比/);
    // 且不得再写死会漂移的绝对分母（`20/353` 这类）
    expect(desc).not.toMatch(/hrv_rmssd[^\n]{0,60}\d+\s*\/\s*\d{3,}/);
    // ③ 无量纲自证字段
    expect(desc).toMatch(/hrv_rmssd_ratio/);
    expect(desc).toMatch(/< 0\.10/);
    expect(desc).toMatch(/> 0\.2/);
  });

  /**
   * 曾经把设备**配置值**当个人指标写进 description：
   * `user_weight/user_height/resting_heart_rate_fit(用户档案)`。
   *
   * `resting_heart_rate_fit` 是手表日级配置（243/386 仅 7 个取值 42–48，同日多
   * 活动同值），`user_height` 全站仅 4 个取值且无任何计算引用。把它们并列成
   * 「用户档案」会让模型以为拿到了本次训练的个体化指标。
   */
  test('get_activity 不再把设备配置值说成「用户档案」', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).not.toMatch(/user_height\/resting_heart_rate_fit\(用户档案\)/);
    expect(desc).not.toMatch(/user_weight\/user_height/);
    // 体重是唯一被真实消费的（功率体重比），必须保留且说清用途
    expect(desc).toMatch(/user_weight\(体重公斤, 供功率体重比推算\)/);
  });

  /**
   * 区间列现在是**两套**：统一口径列（本地 5 区，可聚合）与设备原始列（仅追溯）。
   *
   * 曾经的描述把 `time_in_power_zone` 写成「设备原始数组, 不要按索引跨活动聚合」——
   * 口径统一后这句话对**统一列**就是错的（它长度恒为 5、%FTP 归一、正是为了可聚合）。
   * 若不同步改描述，AI 客户端会拒绝做本来合法的跨活动聚合。
   */
  test('get_activity 声明 time_in_power_zone 是本地 5 区口径且可跨活动聚合', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/time_in_power_zone/);
    expect(desc).toMatch(/本地 5 区 %FTP 口径/);
    expect(desc).toMatch(/长度恒为 5/);
    expect(desc).toMatch(/可直接按索引跨活动聚合/);
    // 五个边界必须写全, 否则模型不知道 Z3 到底是多少 %FTP
    expect(desc).toMatch(/Z1<65%\/Z2<80%\/Z3<90%\/Z4<100%\/Z5≥100%/);
  });

  test('get_activity 声明 device_time_in_power_zone 才是不可聚合的设备原始列', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/device_time_in_power_zone/);
    expect(desc).toMatch(/绝对瓦数边界随 FTP 而变/);
    expect(desc).toMatch(/不要按索引跨活动聚合/);
    // 旧描述把「设备原始」贴给统一列, 且理由写成「边界方案随固件而变」——
    // 那是心率列的措辞。功率列的理由是「绝对瓦数边界随 FTP 而变」。
    expect(desc).not.toMatch(/设备原始功率区间秒数, 边界方案随固件而变/);
  });

  test('所有 tool 都有非空 description 与 title', () => {
    for (const [name, cfg] of configs) {
      expect({ name, hasDesc: !!cfg.description?.trim() }).toEqual({ name, hasDesc: true });
      expect({ name, hasTitle: !!cfg.title?.trim() }).toEqual({ name, hasTitle: true });
    }
  });

  /**
   * 功率区间工具的口径契约 —— 与心率/配速区间工具**必须不同**。
   *
   * 心率区间的分母是 MAX_HR、配速区间的分母是 VDOT, 两者在用户范围内唯一,
   * 所以「Z2 心率 140-155」可以直接当定义域讲。功率区间的分母是 **FTP, 且逐活动
   * 不同**（真实库 269 条活动 15 个不同值, 336–379W）。description 若只说
   * 「Z2<80%」而不点明「按各活动自身 FTP」+「reference 是参照值」, 模型会拿
   * 参照 FTP 的瓦数范围去解读所有活动, 得出错误的强度结论。
   */
  test('get_power_zone_analysis 声明 %FTP 五区、逐活动 FTP 与参照 FTP 语义', () => {
    const desc = configs.get('get_power_zone_analysis')!.description ?? '';
    // 五个边界写全, 模型才知道 Z3 到底是多少 %FTP
    expect(desc).toMatch(/Z1<65% \/ Z2<80% \/ Z3<90% \/ Z4<100% \/ Z5≥100%/);
    // 归区口径: 按每次活动自己的 FTP
    expect(desc).toMatch(/每次活动各自的 FTP/);
    // 参照值不是定义域
    expect(desc).toMatch(/不是任何一次活动的 FTP/);
    // 不可按绝对瓦数跨活动聚合
    expect(desc).toMatch(/不是绝对瓦数/);
    // 单位
    expect(desc).toMatch(/total_distance 为米/);
    expect(desc).toMatch(/total_duration 为秒/);
    // 无 FTP 的 lap 被跳过, 不猜默认值
    expect(desc).toMatch(/laps_without_ftp/);
  });

  test('get_power_zone_analysis 不与心率区间工具共用措辞 (分母不同)', () => {
    const desc = configs.get('get_power_zone_analysis')!.description ?? '';
    // 心率工具的 BPM 区间说明不该出现在功率工具里
    expect(desc).not.toMatch(/MAX_HR/);
    expect(desc).not.toMatch(/BPM 区间/);
    // 配速工具的 VDOT 说明也不该出现
    expect(desc).not.toMatch(/VDOT/);
  });

  test('工具总数与文档一致 (21 个: 15 基础 + 3 AI + 2 力量训练 + 1 健康)', () => {
    expect(configs.size).toBe(21);
  });

  /**
   * 类型清单工具：LLM 按类型筛选时的**唯一可靠入口**。
   *
   * 与 Web 记录页的缺陷完全同源：没有这个工具，模型只能从 `list_activities`
   * 首页结果推断类型 —— 默认按时间倒序、最近往往全是跑步，于是模型以为库里
   * 只有跑步，永远不会去查那 61 条力量课。description 必须写明「先调本工具
   * 再按类型筛选」，否则模型不会想到用它。
   */
  test('get_activity_types 声明为全库清单 + 先调再筛', () => {
    const cfg = configs.get('get_activity_types');
    expect(cfg).toBeDefined();
    expect(cfg!.description).toMatch(/全库/);
    expect(cfg!.description).toMatch(/全类型口径/);
    expect(cfg!.description).toMatch(/先调本工具/);
    expect(cfg!.description).toMatch(/strength_training/);
  });
});

/**
 * 游泳「每 100m 配速」的单位契约（2026-11 修）。
 *
 * 游泳的行业口径是**秒/100m**，而 MCP 三个活动日志工具返回的 `average_pace`
 * 是秒/公里 —— 量级差 10 倍。旧 description 只写「配速为秒/公里」，模型拿到
 * 泳池 1670 s/km 会直接说「你游泳配速 27:50/km」，与游泳者的语言完全错位。
 *
 * 更危险的是换算方向：`average_speed` 是 km/h，对 km/h 做 ÷10 得 0.25
 * （读成「每 100 米 0.25 秒」）。所以 description 必须写清「÷10 只对秒/公里成立」。
 */
describe('游泳每 100m 配速的单位声明', () => {
  test.each(['get_activity', 'get_activity_laps', 'get_activity_comparables'])(
    '%s 声明游泳用秒/100m 且 ÷10 只对秒/公里成立',
    (name) => {
      const desc = configs.get(name)!.description ?? '';
      expect(desc).toMatch(/100m|100 米/);
      expect(desc).toMatch(/÷ ?10/);
      // 必须点明 km/h 的换算不是 ÷10, 否则模型会套错公式
      expect(desc).toMatch(/km\/h/);
      expect(desc).toMatch(/360/);
    },
  );

  test('get_activity_laps 声明休息段配速为 null 不是 0', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).toMatch(/休息段/);
    expect(desc).toMatch(/没有配速语义/);
  });
});

/**
 * 游泳划频的单位声明（2026-11 修）。
 *
 * 真实库 4/4 条游泳活动都有 `average_cadence`（44/48/48/46 次/分）——
 * 是**划频**，不是跑步的步频（spm）。模型若把它当步频解读，会得出
 * 「步频 44，严重偏低」这种完全错误的结论（跑步正常 160–190 spm）。
 */
describe('游泳划频的单位声明', () => {
  test.each(['get_activity', 'get_activity_comparables'])(
    '%s 声明 average_cadence 对游泳是划频不是步频',
    (name) => {
      const desc = configs.get(name)!.description ?? '';
      expect(desc).toMatch(/划频/);
      expect(desc).toMatch(/不是步频|非步频/);
    },
  );
});

describe('分段角色必须声明「来自设备 intensity，不是配速推断」（第十二类缺陷）', () => {
  /**
   * 缺陷 24：详情页分段「角色」列一直按配速推断，而设备在 FIT lap 的
   * `intensity` 里明确记录了计划意图（覆盖约 97.7% 的分段）。两者只有
   * 约 72% 一致 —— 模型若不知道这一点，会自己按配速重判主课段。
   */
  test('get_activity 声明分段角色来自设备 intensity', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/intensity/);
    expect(desc).toMatch(/设备记录|来自设备/);
    expect(desc).toMatch(/不是配速推断|不是.*推断/);
    expect(desc).toMatch(/约\s*72%/);
  });

  test('get_activity 声明 active 只表示「在计时」不是主课', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/active[^\n]{0,60}(在计时|不是主课)/);
    expect(desc).toMatch(/657456825/);
  });

  test('get_activity_laps 声明 intensity 的映射与 active 陷阱', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).toMatch(/intensity/);
    expect(desc).toMatch(/97\.7%/);
    // 第三十六类：不得写会随同步漂移的绝对分母（`3074/3153` 这类）
    expect(desc).not.toMatch(/\d{3,}\s*\/\s*\d{3,}/);
    expect(desc).toMatch(/warmup/);
    expect(desc).toMatch(/interval/);
    expect(desc).toMatch(/active/);
    expect(desc).toMatch(/不是主课/);
  });

  test('get_activity_laps 不得把 intensity 说成「按配速推断」', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).not.toMatch(/intensity[^\n]{0,40}按配速(推断|计算)/);
  });
});

describe('泳姿必须声明「lap 级才有真实值，session 级恒 255」（第十三类缺陷）', () => {
  /**
   * 缺陷 25：旧文档与 skill 都写「泳姿仅 Garmin 云端可见」——
   * 那句话只对 **session 级**成立（4/4 恒 255 无效），而 **lap 级一直有真实值**
   * （真实库 4 条游泳 79 段里 35 段）。模型若不知道这一点，会告诉用户
   * 「泳姿拿不到」，或者更糟：把 `mixed` 当未知而丢掉一条真实信息。
   */
  test('get_activity 声明泳姿看 lap 级 swim_stroke', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/swim_stroke/);
    expect(desc).toMatch(/session 级恒为 255|session 级恒 255/);
    expect(desc).toMatch(/lap 级/);
  });

  test('get_activity 声明 mixed 是真实取值且不给效率', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).toMatch(/mixed/);
    expect(desc).toMatch(/真实取值/);
    expect(desc).toMatch(/不要给它算|不要算|不给.*效率/);
  });

  test('get_activity_laps 声明 swim_stroke 枚举与 mixed 纪律', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).toMatch(/swim_stroke/);
    expect(desc).toMatch(/freestyle/);
    expect(desc).toMatch(/breaststroke/);
    expect(desc).toMatch(/mixed/);
    // session 级无效这一句必须在（否则模型会去 session 级找泳姿）
    expect(desc).toMatch(/session 级.*255/);
  });

  test('get_activity_laps 不得再声称泳姿「未入库 / 云端才有」', () => {
    const desc = configs.get('get_activity_laps')!.description ?? '';
    expect(desc).not.toMatch(/泳姿.*未入库/);
    expect(desc).not.toMatch(/泳姿.*云端/);
  });

  test('get_activity 不得再声称泳姿「未入库 / 云端才有」', () => {
    const desc = configs.get('get_activity')!.description ?? '';
    expect(desc).not.toMatch(/泳姿.*未入库/);
    expect(desc).not.toMatch(/泳姿仅 Garmin 云端可见/);
  });
});

/**
 * **工具数量必须与文档一致**（第三十六类的同一形态：散文里的计数没有信号）。
 *
 * 真实踩到：`tools.ts` 已注册 20 个 tool，而 `README.md` 与
 * `mcp-server/README.md` 还写着 19 —— 加了 `get_activity_types` 之后没人回头改。
 * 数字写错不会让任何测试变红，只会让第一次接入的人以为少了一个能力。
 *
 * 反向也守：文档写多于实际同样算错（读者会去找一个不存在的 tool）。
 */
describe('文档声明的 tool 数量必须与 registerTools 实际注册数一致', () => {
  const root = path.resolve(__dirname, '../../..');
  // 注意：不能在 describe 体里读 `configs.size` —— `beforeAll` 还没跑，那时是 0。
  const actual = (): number => configs.size;

  test('实际注册数与期望的 21 一致（新增/删除 tool 时同步本断言与文档）', () => {
    expect(actual()).toBe(21);
  });

  test.each([
    ['README.md', /(\d+)\s*个 tools?/g],
    ['mcp-server/README.md', /tools\.ts`?\s*(\d+)\s*个 tool/g],
    ['docs/README.md', /(\d+)\s*个 tools/g],
    ['docs/features.md', /(\d+)\s*个 tools/g],
  ])('%s 里的 tool 数量等于实际注册数', (file, pattern) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const claims = Array.from(text.matchAll(pattern)).map((m) => Number(m[1]));
    expect({ file, claims }).not.toEqual({ file, claims: [] });
    expect({ file, wrong: claims.filter((n) => n !== actual()) }).toEqual({
      file,
      wrong: [],
    });
  });
});
