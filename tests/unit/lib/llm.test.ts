import { buildAnalysisMessages, buildFollowupMessages } from '@/app/lib/llm';
import type { Activity, ActivityLap } from '@/app/lib/types';

/** 最小可用 Activity 桩（DB 原单位：distance 为公里）。 */
function fakeActivity(over: Partial<Activity> = {}): Activity {
  return {
    activity_id: 1,
    name: '测试跑',
    activity_type: 'running',
    start_time: '2026-09-12T11:08:31.000Z',
    start_time_local: '2026-09-12T19:08:31',
    distance: 16.18497, // 公里（DB 原单位）
    duration: 6425,
    moving_time: 6089,
    elapsed_time: 6425,
    average_pace: 396.97,
    average_heart_rate: 137,
    max_heart_rate: 165,
    average_cadence: 188,
    vdot_value: 35.8,
    training_load: 143,
    ...over,
  } as Activity;
}

function fakeLaps(): ActivityLap[] {
  return [
    { activity_id: 1, lap_index: 0, distance: 1000, duration: 759, average_pace: 759, average_heart_rate: 131, average_cadence: 188, average_power: 241, total_ascent: 17 },
    { activity_id: 1, lap_index: 1, distance: 1000, duration: 405, average_pace: 405, average_heart_rate: 135, average_cadence: 189, average_power: 286, total_ascent: 5 },
  ] as ActivityLap[];
}

describe('buildAnalysisMessages', () => {
  test('距离按公里原样呈现（回归：曾误除以1000显示0.02km）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), fakeLaps());
    expect(user.content).toContain('距离: 16.18 km');
    expect(user.content).not.toContain('0.02 km');
  });

  test('整公里距离保留两位小数', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ distance: 10 }), []);
    expect(user.content).toContain('距离: 10.00 km');
  });

  // 回归: max_speed 在库里是 km/h（FIT 解析器 speedUnit:'km/h'，实测 16.49 落库 16.49）。
  // 旧实现按「Garmin 原始 m/s」乘 3.6，把 20.76km/h 报成 74.7km/h —— 那是 0:48/km，
  // 比人类极限快一倍，模型据此判定「冲刺能力惊人」。这里同时断言正确值出现、
  // 错误值不出现，否则只改一处仍可能留下另一种写法。
  test('max_speed 按 km/h 原样呈现（回归：曾误乘 3.6 显示 74.7 km/h）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ max_speed: 20.76 }), []);
    expect(user.content).toContain('最大速度: 20.8 km/h');
    expect(user.content).not.toContain('74.7');
    expect(user.content).not.toContain('74.8');
  });

  /**
   * 单位修对之后还有第二层：它是**设备瞬时峰值**，不是可持续速度。
   * 实测 653862644 峰值 20.8 km/h 那一刻心率只有 102bpm、前两秒 cadence=0
   * （人在停步）—— GPS 重捕抖动；33 条有值的跑步活动里 9 条超过最快分段速度
   * 1.5 倍（最高 2.6 倍）。两个 prompt 的分析框架都**没有**最大速度这一维度，
   * 模型却会拿它下「冲刺能力」结论。故必须带「瞬时峰值」限定语。
   */
  test('最大速度标注「设备瞬时峰值」, 防止被读成可持续冲刺能力', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ max_speed: 20.76 }), []);
    expect(user.content).toContain('设备瞬时峰值');
    expect(user.content).toContain('不代表持续能力');
  });

  test('非跑步活动不输出最大速度 (乒乓球 8.03km/h 是挥拍抖动, 均速 0.12)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'table_tennis', max_speed: 8.03 }),
      [],
    );
    // 不是「值错了」而是「这项指标对本运动无意义」—— 整项不出现
    expect(user.content).not.toContain('最大速度');
    expect(user.content).not.toContain('8.0');
    // 非跑步仍有平均速度（乒乓 0.12km/h 虽低但语义正确）
    expect(user.content).toContain('平均速度:');
  });

  test('缺 max_speed 时整行不输出 (86% 跑步活动没有该字段, 不留 -- 噪音)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).not.toContain('最大速度');
    expect(user.content).not.toContain('-- km/h');
    // 平均配速这一行仍在（它总是有值）
    expect(user.content).toContain('平均配速: 6:37');
  });

  /**
   * 恢复时间 / 训练收益：Garmin 官方字段，真实库 **386/386** 全有值
   * （recovery_time 0–5020 分钟、primary_benefit 8 类，含全部 117 条非跑步活动）。
   *
   * SYSTEM_PROMPT §5 明确要求「本次后需要多少恢复时间？」—— 但数据块此前**从不**
   * 提供该字段，模型只能凭空估算。这是「prompt 承诺、数据缺席」的缺陷：不是模型
   * 不会答，是它拿不到。Garmin VO2max（261/269）同理：基本只在跑步产出（非跑步仅
   * 1 条室内骑行有值，且骑行 VO2max 与跑步 VO2max 不是同一个量，故仍按跑步门控）。
   */
  test('恢复时间 / 训练收益 / Garmin VO2max 进入数据块 (prompt 要求的字段必须有数据)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ recovery_time: 1454, primary_benefit: '有氧阈值', garmin_vo2max: 54.1 }),
      [],
    );
    // 1454 分钟 ≈ 1.0 天 —— 与详情页同一份单位判定 (formatRecoveryTime)
    expect(user.content).toContain('建议恢复: 1.0天');
    expect(user.content).toContain('训练收益: 有氧阈值');
    expect(user.content).toContain('Garmin VO2max: 54.1ml/kg/min');
  });

  test('恢复时间为 0 时照常输出 (0 = 无需恢复, 是有效结论而非缺失)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ recovery_time: 0 }), []);
    expect(user.content).toContain('建议恢复: 0分');
  });

  test('Garmin VO2max 对非跑步整项不输出 (非跑步 0/117 从不产出)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'table_tennis', garmin_vo2max: 54.1, recovery_time: 66 }),
      [],
    );
    expect(user.content).not.toContain('Garmin VO2max');
    // 恢复/收益不属于跑步专属, 非跑步照常输出
    expect(user.content).toContain('建议恢复: 1小时');
  });

  test('三个字段全缺时整行不输出 (不留 -- 噪音)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).not.toContain('建议恢复');
    expect(user.content).not.toContain('训练收益');
    expect(user.content).not.toContain('Garmin VO2max');
  });

  /**
   * 缺失距离 → `--`（不是 `0.00 km`）。
   *
   * `0.00 km` 把「数据缺失」写成了「距离为零」，模型会据此说「这次几乎没跑」。
   * 与零距离活动（该运动无距离语义）的显示分开：两者都不该出现 `0.00 km`。
   */
  test('缺失距离时显示 -- 而非 0.00 km / NaN', () => {
    const a = fakeActivity();
    delete (a as Partial<Activity>).distance;
    const [, user] = buildAnalysisMessages(a, []);
    expect(user.content).toContain('距离: --');
    expect(user.content).not.toContain('0.00 km');
    expect(user.content).not.toContain('NaN');
  });

  /**
   * 零距离活动（力量训练/爬楼/HIIT/跳绳）不能写「距离: 0.00 km」。
   *
   * 真实库 107/386 条活动 `distance = 0`，其中力量训练 61 条、爬楼 30 条 ——
   * 这些运动**本来就没有距离语义**。写「0.00 km」会让模型按「几乎没动」解读，
   * 进而在复盘里说「本次训练量极低」，而实际是练了 1 小时的核心课。
   * 与 `/list` 卡片、仪表盘卡片、详情页概览同一纪律。
   */
  test('零距离活动 (力量训练) 不写「距离: 0.00 km」', () => {
    const a = fakeActivity({
      activity_type: 'strength_training',
      distance: 0,
      duration: 3609,
      moving_time: 3609,
    });
    const [, user] = buildAnalysisMessages(a, []);
    expect(user.content).not.toContain('0.00 km');
    expect(user.content).toContain('移动时长: 1:00:09');
  });

  test('分段行使用累计距离区间（laps含非整公里段，序号会误导）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), fakeLaps());
    expect(user.content).toContain('0.0-1.0km 12:39');
    expect(user.content).toContain('1.0-2.0km 6:45');
    expect(user.content).not.toContain('K1 ');
  });

  test('非整公里分段按实际累计区间标注', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 709.44, duration: 214, average_pace: 301.6 },
      { activity_id: 1, lap_index: 1, distance: 472.15, duration: 247, average_pace: 523.1 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(fakeActivity(), laps);
    expect(user.content).toContain('0.0-0.7km');
    expect(user.content).toContain('0.7-1.2km');
  });

  test('profileBlock 非空时置于活动数据之前', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity(),
      [],
      '【跑者画像】\n生涯: 累计 1000 km / 200 次',
    );
    expect(user.content).toContain('【跑者画像】');
    expect(user.content).toContain('累计 1000 km / 200 次');
    // 画像应在【活动】之前
    expect(user.content.indexOf('【跑者画像】')).toBeLessThan(user.content.indexOf('【活动】'));
  });

  test('profileBlock 缺省时不出现【跑者画像】', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).not.toContain('【跑者画像】');
  });

  test('contextBlock 非空时追加在活动数据之后（可比样本）', () => {
    const block = '【本次表现与可比样本】\n同路线/同名样本: 样本 5 次（含本次）';
    const [, user] = buildAnalysisMessages(fakeActivity(), [], '', block);
    expect(user.content).toContain('【本次表现与可比样本】');
    expect(user.content.indexOf('【每公里分段】')).toBeLessThan(
      user.content.indexOf('【本次表现与可比样本】'),
    );
  });

  test('contextBlock 缺省时不出现可比样本段', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).not.toContain('【本次表现与可比样本】');
  });

  test('system prompt 含因材施教与深度分析要求', () => {
    const [system] = buildAnalysisMessages(fakeActivity(), []);
    // 个性化解读以跑者画像为基准
    expect(system.content).toContain('跑者画像');
    expect(system.content).toContain('个性化');
    // 深度分析: 心率漂移 / 脱耦 / 跑步经济性 / 训练性质判定
    expect(system.content).toContain('心率漂移');
    expect(system.content).toContain('脱耦');
    expect(system.content).toContain('跑步经济性');
    expect(system.content).toContain('训练性质');
    // 可执行处方（只到「下一次」与「本周内的下一次质量课」）
    expect(system.content).toContain('下一次训练怎么练');
    // 能力边界: 单次活动 prompt 必须声明「不做多月规划」并把越界问题指向汇总页
    expect(system.content).toContain('职责边界');
    expect(system.content).toContain('汇总页');
    expect(system.content).toContain('绝不编造');
    // 判别式: 单次活动 prompt 不含任何「长期」板块（那是统计类界面的职责）
    expect(system.content).not.toContain('📅');
    // 横向可比 + 环境修正
    expect(system.content).toContain('横向');
    expect(system.content).toContain('同温档');
    expect(system.content).toContain('环境代价');
  });

  test('非跑步活动: 换用综合体能教练 prompt, 不出现跑步术语', () => {
    const [system, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sport_type: '游泳', sub_sport_type: '泳池游泳' }),
      [],
    );
    expect(system.content).toContain('综合体能教练');
    expect(system.content).toContain('交叉训练');
    // 跑步框架特有的分析章节不应出现 (非跑步 prompt 只是「禁止使用」这些词,
    // 不会把它们当分析维度)
    for (const section of [
      '跑步经济性与动力学',
      'Jack Daniels VDOT 训练体系',
      '触地平衡**：左右对称性',
      '配速策略分析',
      'E/M/T/I/R/LSD/恢复',
    ]) {
      expect(system.content).not.toContain(section);
    }
    // 明确要求不套用跑步术语
    expect(system.content).toContain('绝不套用跑步术语');
    expect(user.content).toContain('（非跑步）');
    expect(user.content).toContain('泳池游泳');
  });

  test('非跑步活动: 活动数据不含配速/步频/步幅/VDOT 行 (语义不同, 不给模型错值)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        sport_type: '游泳',
        sub_sport_type: '泳池游泳',
        average_pace: 1670,
        average_cadence: 32,
        vdot_value: null,
        // 真实库非跑步 117 条里只有力量 61 条有派生回填的 training_load，其余 56 条
        // 全为 NULL（sync.js 的 runnableTypes2 只算跑步）—— 故用游泳夹具仍是 0 值，
        // 夹具必须同样为 null —— 否则「非跑步不输出训练负荷」这条永远不会被测到。
        training_load: null,
      }),
      [],
    );
    for (const label of ['平均配速', '平均步频', '步幅', '触地平衡', 'VDOT', '训练负荷']) {
      expect(user.content).not.toContain(label);
    }
    // 所有运动共有的指标照常输出
    expect(user.content).toContain('平均心率: 137bpm');
    expect(user.content).toContain('平均速度:');
  });

  /**
   * 非跑步活动的「功率 / 标准化功率 / 平均海拔 / 温度 / 训练负荷」在真实库
   * **117/117 全部为空**（写入口限定跑步类型），旧 prompt 却整行输出 `--`，
   * 同时 NON_RUNNING_SYSTEM_PROMPT 还要求模型「用训练负荷评估强度」并把负荷
   * 列为「所有运动都有的指标」—— prompt 与数据源直接矛盾，模型只能编或抱怨缺数据。
   */
  /**
   * 游泳（及球类/爬楼/跳绳）**不计算**训练负荷 —— 数据里不会出现，prompt 不得引用。
   *
   * 注意：2026-11 力量训练接入后，**力量课有派生负荷**（数据块会给「力量负荷」），
   * 所以「非跑步一律无负荷」不再成立。本条只针对**非力量**的非跑步活动；
   * 力量训练的口径见 `describe('buildAnalysisMessages — 力量训练')`。
   */
  test('非力量的非跑步活动 (游泳) 不得引用负荷/TSS/IF', () => {
    const [system, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', training_load: null, average_power: null }),
      [],
    );
    expect(system.content).not.toContain('训练负荷（TL）');
    expect(system.content).not.toContain('负荷定位');
    // 「所有运动都有的指标」这句本身没问题，但不能把负荷算进去（它只有跑步/力量有）
    expect(system.content).toContain('时长 / 心率 / 热量');
    expect(system.content).not.toContain('时长 / 心率 / 负荷 / 热量');
    // 明确告知模型游泳不计算负荷（力量训练另有说明）
    expect(system.content).toContain('不计算负荷');
    // 数据块里也不出现这些整行
    expect(user.content).not.toContain('平均功率');
    expect(user.content).not.toContain('标准化功率');
    expect(user.content).not.toContain('训练负荷');
    expect(user.content).not.toContain('力量负荷');
  });

  test('非跑步活动的分段用时长而非配速 (游泳每段「配速」不是跑步配速)', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 500, duration: 620, average_pace: 1240, average_heart_rate: 130, average_cadence: 30 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sport_type: '游泳', sub_sport_type: '泳池游泳' }),
      laps,
    );
    expect(user.content).toContain('【分段明细】');
    expect(user.content).toContain('0.0-0.5km 10:20');
    expect(user.content).toContain('130bpm');
    expect(user.content).not.toContain('30spm'); // 划频不是步频, 不按 spm 展示
  });

  /**
   * 游泳分段的**本段划水次数**与**每划距离**（第十类缺陷续）。
   *
   * 真实库 4 条游泳的 `Σlap.total_cycles == session.total_cycles` 精确成立
   * （518/518、798/798、923/923、695/695），所以分段划水次数能与活动级对上。
   * 这是「哪一趟效率高」的唯一证据：同距离划得少 = 抓水效率高。
   */
  test('游泳分段输出划水次数与每划距离 (真实库 75m/55 次 → 1.36m/划)', () => {
    const laps = [
      {
        activity_id: 1, lap_index: 0, distance: 75, duration: 164,
        average_heart_rate: 140, total_cycles: 55,
      },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sport_type: '游泳', sub_sport_type: '泳池游泳' }),
      laps,
    );
    expect(user.content).toContain('55划');
    expect(user.content).toContain('1.36m/划');
  });

  test('游泳 0 距离休息段不输出划水次数（0 是「没有划水」不是「划水 0 次」）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 26, total_cycles: 0 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sport_type: '游泳', sub_sport_type: '泳池游泳' }),
      laps,
    );
    expect(user.content).not.toContain('0划');
    expect(user.content).not.toContain('m/划');
  });

  test('跑步分段不输出划水次数（lap cycles 是步幅周期数, 无语义）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 1000, duration: 300, average_pace: 300, total_cycles: 450 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'running' }),
      laps,
    );
    expect(user.content).not.toContain('划');
  });

  test('跑步但有不满整段的收尾段 → 标题中性化为「分段明细」(不再谎称「每公里」)', () => {
    // 真实库 269 条跑步活动里「每段都约 1 km」只有 1 条：几乎每次跑都有
    // `session_end` 残段（285 段里 275 段 < 950 m）。旧实现按运动类型写死
    // 「【每公里分段】」，在这些活动上就是假话。
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 1000, duration: 360, average_pace: 360, average_heart_rate: 140 },
      { activity_id: 1, lap_index: 1, distance: 1000, duration: 350, average_pace: 350, average_heart_rate: 150 },
      { activity_id: 1, lap_index: 2, distance: 26, duration: 8, average_pace: 300, average_heart_rate: 152 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(fakeActivity(), laps);
    expect(user.content).toContain('【分段明细】');
    expect(user.content).not.toContain('【每公里分段】');
    // 区间标签必须仍然自证：26 m 残段在一位小数下会零宽（2.0-2.0km），
    // 故精度自适应到两位 —— 与 `lap-label.ts` 的「打印宽度 ≤ 真实宽度 ×1.2」一致。
    expect(user.content).toContain('2.00-2.03km');
  });

  test('跑步活动的分段仍用配速 + 步频 (口径未被非跑步分支破坏)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), fakeLaps());
    expect(user.content).toContain('【每公里分段】');
    // 分段功率: 真实库 3306/3306 条跑步 lap 都有 average_power。SYSTEM_PROMPT §6
    // 要求「功率 - 配速」交叉分析, 只有活动级平均功率时无法判断主课段是否真的
    // 比恢复段更用力。
    expect(user.content).toContain('0.0-1.0km 12:39 131bpm 188spm 241W');
  });

  /**
   * `average_temperature` 是**整课均值**，而 contextBlock 里还有一行
   * 「温度漂移: 22.0°C → 27.5°C（+5.5°C）」（首尾温差）。两行同处一个 prompt。
   *
   * 旧实现数据块写「温度: 24.0°C」，模型会把它和「温度漂移 +5.5°C」当成同一
   * 指标的两个矛盾答案（与详情页概览「平均温度」不一致 —— 第四类缺陷：数据块
   * 给了模型的数字，页面上要能找到出处）。
   */
  test('数据块用「平均温度」而不是「温度」(与「温度漂移」区分)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ average_temperature: 24.3 }),
      fakeLaps(),
    );
    expect(user.content).toContain('平均温度: 24.3°C');
    // 裸「温度:」不得出现 —— 它是歧义标签（负向断言：前面不能是「平均」以外的字符）
    expect(user.content).not.toMatch(/(?<!平均)温度: 24\.3/);
  });

  test('非跑步分段不输出功率 (真实库 0/120 非跑步 lap 有 average_power)', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 500, duration: 620, average_pace: 1240, average_heart_rate: 130, average_cadence: 30, average_power: 120 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sport_type: '游泳', sub_sport_type: '泳池游泳' }),
      laps,
    );
    expect(user.content).not.toMatch(/\d+W/);
  });

  /**
   * 游泳的「每 100m 配速」必须由**数据块给出**，不能让模型自己换。
   *
   * 旧提示词写「由平均速度换算每 100m 配速（÷10 即秒/100m）」，两处都错：
   * 数据块给的是 `average_speed`（km/h），而 ÷10 只对「秒/公里」成立 ——
   * 对 2.535 km/h 做 ÷10 得 0.25，模型会输出「每 100 米 0.25 秒」。
   * 正确换算是 `360 ÷ 速度(km/h)`：2.535 → 142.0 s/100m = 2:22。
   *
   * 真实库 630387237：2.05 km / 2911 s（计时器）→ 2.535 km/h → 2:22/100m。
   */
  test('游泳输出「每 100m 配速」(真实库 2.05km/2911s → 2:22)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        sport_type: '游泳',
        sub_sport_type: '泳池游泳',
        distance: 2.05,
        duration: 3425,
        moving_time: 2911,
        average_speed: 2.5352112676056335,
        average_pace: 1420.0000000000002,
        average_cadence: 30,
      }),
      [],
    );
    expect(user.content).toContain('每 100m 配速: 2:22/100m');
    // 时间基数必须是计时器时间（2911s），不是经过时间（3425s = 2:47/100m）
    expect(user.content).not.toContain('2:47/100m');
    // 平均速度行保留（km/h 对游泳仍是有意义的外部参照），但不能只有它
    expect(user.content).toContain('平均速度: 2.54 km/h');
  });

  test('游泳缺 distance 时用 average_speed 兜底 (仍不给模型自己换算)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'open_water',
        distance: null as never,
        moving_time: 0,
        duration: 1800,
        average_speed: 1.3362068965517242,
        average_pace: 2694.1935483872966,
      }),
      [],
    );
    expect(user.content).toContain('每 100m 配速: 4:29/100m');
  });

  test('游泳两者皆缺 → 整行不输出 (不留「--/100m」噪音)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        distance: null as never,
        moving_time: 0,
        duration: 0,
        average_speed: undefined,
        average_pace: undefined,
      }),
      [],
    );
    expect(user.content).not.toContain('每 100m 配速');
    expect(user.content).not.toContain('--/100m');
  });

  test('非游泳活动不输出「每 100m 配速」(跑步/篮球/力量都没有 100m 语义)', () => {
    for (const t of ['running', 'basketball', 'strength_training', 'floor_climbing']) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: t, average_speed: 2.535 }),
        [],
      );
      expect(user.content).not.toContain('每 100m 配速');
    }
  });

  /**
   * **总划水次数 / 每划距离** —— 第十类缺陷（2026-11-07）。
   *
   * 旧提示词与 skill 四处断言「总划水次数不可得，不要索要」（`coach-prompts.ts`
   * 两处、`SKILL.md`、`mcp-server/tools.ts`）—— 而 FIT session 的 `total_cycles`
   * 一直有：真实库 **4/4** 条游泳都有（518/798/923/695）。
   *
   * 双重自证（都不依赖外部标准）：
   *  1. `Σlap cycles == session cycles`（4/4 精确相等）；
   *  2. `total_cycles ÷ 活跃时间 ≈ average_cadence`（518/21.4min = 24.2 vs 24）。
   *
   * 有了它才能算「每划距离」（775m/518=1.50m）—— 游泳技术分析的核心指标：
   * 划频高但每划距离短 = 抓水效率低。
   */
  test('游泳输出总划水次数 + 每划距离（真实库 775m/518 次 → 1.50 m/划）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        sport_type: '游泳',
        sub_sport_type: '泳池游泳',
        distance: 0.775,
        moving_time: 2088,
        duration: 2321,
        average_speed: 1.336,
        average_cadence: 48,
        total_cycles: 518,
      }),
      [],
    );
    expect(user.content).toContain('总划水次数: 518 次');
    expect(user.content).toContain('每划距离: 1.50 m/划');
  });

  test('游泳无 total_cycles → 不输出划水次数（不写「0 次」）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        sport_type: '游泳',
        distance: 0.775,
        moving_time: 2088,
        average_cadence: 48,
      }),
      [],
    );
    expect(user.content).not.toContain('总划水次数');
    expect(user.content).not.toContain('每划距离');
  });

  test('非游泳活动不输出总划水次数', () => {
    for (const t of ['running', 'basketball', 'strength_training']) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: t, total_cycles: 3000 }),
        [],
      );
      expect(user.content).not.toContain('总划水次数');
      expect(user.content).not.toContain('每划距离');
    }
  });

  /**
   * **跳绳总次数** —— 同一条 `total_cycles`，不同语义。
   * 真实库 3/3 条跳绳都有（189/187/193）。「跳了多少个」是跳绳唯一的量化
   * 执行指标，旧数据块完全没有。
   */
  test('跳绳输出总跳跃次数 + 跳跃频率（真实库 189 次 / 99s → 115 次/分）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'jump_rope',
        distance: 0,
        duration: 99,
        moving_time: 99,
        total_cycles: 189,
        average_cadence: 342,
      }),
      [],
    );
    expect(user.content).toContain('总跳跃次数: 189 次');
    expect(user.content).toContain('跳跃频率: 115 次/分');
  });

  test('非跳绳活动不输出总跳跃次数', () => {
    for (const t of ['running', 'floor_climbing', 'basketball']) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: t, total_cycles: 300 }),
        [],
      );
      expect(user.content).not.toContain('总跳跃次数');
    }
  });

  /**
   * 爬楼（`floor_climbing`）是真实库第二大类型（**30 条**），但 AI 数据块
   * 此前只给「累计爬升 46m」。**爬楼的行业语言是「楼层」不是「米」** ——
   * 用户爬了 15 层，模型拿到 46m 只能自己猜换算比例。
   *
   * 换算依据（`app/lib/floors.ts`）：真实库 6 个不同爬升值 27/30/40/43/46/49m
   * 全部精确等于 `round(层数 × 3.048)`，6/6 残差 < 0.5m。按 3.0 反推时
   * 40/43/46/49 残差恰好都是 1.0m（系统性偏移），故 3.0 是错的。
   *
   * 真实库 30 条爬楼最高 49m（16 层）、最低 27m（9 层）。
   */
  test('爬楼输出「楼层（约）」而不是让模型自己拿米数换算', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'floor_climbing', total_ascent: 46, distance: 0 }),
      [],
    );
    expect(user.content).toContain('楼层（约）: 约 15 层');
    // 原始米数必须同时保留（楼层是派生量，不能替代原始值）
    expect(user.content).toContain('累计爬升: 46m');
  });

  test('爬楼 49m → 约 16 层 / 27m → 约 9 层（真实库两端）', () => {
    const cases: Array<[number, string]> = [
      [49, '约 16 层'],
      [27, '约 9 层'],
    ];
    for (const [ascent, expected] of cases) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: 'floor_climbing', total_ascent: ascent, distance: 0 }),
        [],
      );
      expect(user.content).toContain(expected);
    }
  });

  /**
   * **只有爬楼才派生楼层**。山地跑累计爬升 300m 是「爬升了 300m 的高度」，
   * 不是「爬了 98 层楼」—— 后者会让人以为跑楼梯。语义完全不同。
   */
  test('非爬楼活动即使有累计爬升也不输出楼层', () => {
    for (const t of ['running', 'track_running', 'basketball', 'hiit']) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: t, total_ascent: 300 }),
        [],
      );
      expect(user.content).not.toContain('楼层');
    }
  });

  test('爬楼无 total_ascent → 不输出楼层行（不写「约 0 层」）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'floor_climbing', total_ascent: null, distance: 0 }),
      [],
    );
    expect(user.content).not.toContain('楼层');
  });

  /**
   * 类型名缺陷：真实库 386 条活动里 `sub_sport_type='通用'` 有 **297 条**
   * （255 跑步 + 篮球 3 / 爬楼 30 / HIIT 3 / 跳绳 3 / 乒乓 2 / 羽毛球 1）。
   * 旧实现 `sub_sport_type || sport_type || label` 让它 truthy 胜出 —— AI 数据块
   * 对 77% 的活动输出「类型: 通用」。非跑步 prompt 的核心原则第 3 条要求
   * 「按运动专项解读：游泳看每 100m 配速、力量训练看组数、球类看间歇密度」，
   * 类型名失效时模型只能靠活动名称猜，猜错就整套框架都错位。
   */
  test('类型名不得退化成「通用」(真实库 297/386 条 sub_sport_type=通用)', () => {
    const cases: Array<[string, string, string, string]> = [
      // [activity_type, sub_sport_type, sport_type, 期望出现在数据块里的类型名]
      ['basketball', '通用', 'basketball', '类型: 篮球（非跑步）'],
      ['floor_climbing', '通用', 'floor_climbing', '类型: 爬楼（非跑步）'],
      ['hiit', '通用', '通用', '类型: HIIT（非跑步）'],
      ['jump_rope', '通用', '通用', '类型: 跳绳（非跑步）'],
      ['table_tennis', '通用', 'tennis', '类型: 乒乓球（非跑步）'],
      ['badminton', '通用', '通用', '类型: 羽毛球（非跑步）'],
      ['running', '通用', '跑步', '类型: 跑步'],
    ];
    for (const [type, sub, sport, expected] of cases) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: type, sub_sport_type: sub, sport_type: sport }),
        [],
      );
      expect(user.content).toContain(expected);
      expect(user.content).not.toContain('类型: 通用');
    }
  });

  test('有价值的子类型细节保留 (田径场 / 室内骑行), 冗余不重复', () => {
    const [, track] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'running', sub_sport_type: '田径场', sport_type: '跑步' }),
      [],
    );
    expect(track.content).toContain('类型: 跑步（田径场）');
    const [, swim] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', sub_sport_type: '泳池', sport_type: '游泳' }),
      [],
    );
    // 「泳池」已被规范名「泳池游泳」包含 → 不重复拼接
    expect(swim.content).toContain('类型: 泳池游泳（非跑步）');
  });

  /**
   * 课表目标配速（FIT workout_step）。
   *
   * SYSTEM_PROMPT §2 要求「评估实际执行与预期目标的匹配度（如：计划节奏跑但实际
   * 心率过高）」，但数据块此前**从未提供任何目标**：真实库 285 条带课表活动里
   * 225 条跑步活动全部有 `target_type='speed'` 的目标配速区间，模型只能凭
   * 「配速看着像节奏跑」猜计划意图。
   *
   * 三层坑（都在 `app/lib/workout.ts` 里处理，这里断言最终呈现）：
   *  1. 多步课表曾被解析器压成最后一步（133/133 受影响，70 条最后一步是冷身）；
   *  2. `duration_sec` 旧格式是 FIT 原始毫秒（2400000 vs 实际 2404 秒）；
   *  3. 目标配速旧格式是 mm/s（2944/3361），不是秒/公里。
   */
  test('课表 + 执行判定进入数据块 (旧格式毫秒/mm-s 都要换算)', () => {
    // 真实库 536624700 的旧格式落库值
    const steps = JSON.stringify([
      {
        index: 0,
        name: '',
        duration_type: 'time',
        duration_sec: 2400000,
        target_type: 'speed',
        target_low: 2944,
        target_high: 3361,
        intensity: 'interval',
      },
    ]);
    const [, user] = buildAnalysisMessages(
      fakeActivity({ workout_name: '基础训练', workout_steps: steps, average_pace: 314 }),
      [],
    );
    expect(user.content).toContain('课表: 基础训练 — 间歇 40:00 @ 5:40-4:58/km');
    expect(user.content).toContain('课表执行: 计划 5:40-4:58/km，实际 5:14 → 区间内');
    // 绝不能把毫秒当秒（27.8 天）或把 mm/s 当秒/公里（49 分钟/公里）
    expect(user.content).not.toContain('666:40:00');
    expect(user.content).not.toContain('2944');
  });

  test('多步课表不只剩冷身一步 (真实库 540880879「节奏」3 步)', () => {
    const steps = JSON.stringify([
      { index: 0, duration_type: 'time', duration_type_label: '时长', duration_sec: 600, target_type: 'speed', target_pace_sec_per_km: { fast: 308, slow: 346 }, intensity: 'warmup', intensity_label: '热身' },
      { index: 1, duration_type: 'time', duration_type_label: '时长', duration_sec: 1320, target_type: 'speed', target_pace_sec_per_km: { fast: 263, slow: 284 }, intensity: 'interval', intensity_label: '间歇' },
      { index: 2, duration_type: 'time', duration_type_label: '时长', duration_sec: 600, target_type: 'speed', target_pace_sec_per_km: { fast: 308, slow: 346 }, intensity: 'cooldown', intensity_label: '冷身' },
    ]);
    const [, user] = buildAnalysisMessages(
      fakeActivity({ workout_name: '节奏', workout_steps: steps, average_pace: 318 }),
      [],
    );
    const planLine = user.content.split('\n').find((l) => l.startsWith('课表: '))!;
    expect(planLine).toContain('热身');
    expect(planLine).toContain('间歇');
    expect(planLine).toContain('冷身');
    // 加权区间 284-314，不是冷身的 308-346 —— 否则「整体均速 vs 冷身目标」口径错
    const execLine = user.content.split('\n').find((l) => l.startsWith('课表执行: '))!;
    expect(execLine).toContain('计划 5:14-4:44/km');
    expect(execLine).toContain('多步课表');
  });

  test('无课表 / 课表无目标配速 → 不输出课表行 (不是空壳)', () => {
    const noWorkout = buildAnalysisMessages(fakeActivity(), [])[1];
    expect(noWorkout.content).not.toContain('课表');

    // 只有循环控制步（无时长/距离/次数）→ 无可执行计划
    const controlOnly = buildAnalysisMessages(
      fakeActivity({ workout_steps: JSON.stringify([{ index: 0, duration_type: 'repeat_until_steps_cmplt', intensity: 'active' }]) }),
      [],
    )[1];
    expect(controlOnly.content).not.toContain('课表');
  });

  test('非跑步活动: 课表照常输出, 但不做配速执行判定', () => {
    // 真实库 60 条非跑步课表 0 条有 speed 目标；average_pace 语义也不同
    const steps = JSON.stringify([
      { index: 0, duration_type: 'time', duration_type_label: '时长', duration_sec: 60, target_type: 'open', intensity: 'active', intensity_label: '主课' },
    ]);
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'indoor_cardio',
        sub_sport_type: '有氧',
        sport_type: '训练',
        workout_name: '5 分钟平板支撑挑战',
        workout_steps: steps,
        average_pace: 1200,
        training_load: null,
      }),
      [],
    );
    expect(user.content).toContain('课表: 5 分钟平板支撑挑战 — 主课 1:00');
    expect(user.content).not.toContain('课表执行');
  });

  test('空 activity_type 按跑步处理 (旧库兼容)', () => {
    const [system, user] = buildAnalysisMessages(fakeActivity({ activity_type: '' }), []);
    expect(system.content).toContain('精英跑步教练');
    expect(user.content).toContain('平均配速');
    expect(user.content).not.toContain('（非跑步）');
  });

  test('无分段时给出占位提示', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).toContain('(无分段数据)');
  });

  test('返回system+user两条消息', () => {
    const msgs = buildAnalysisMessages(fakeActivity(), fakeLaps());
    expect(msgs).toHaveLength(2);
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].role).toBe('user');
  });

  test('心率区间时间正常渲染 Z1..Zn', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ time_in_hr_zone: JSON.stringify([100, 200, 300]) } as never),
      [],
    );
    expect(user.content).toContain('Z1:');
    expect(user.content).toContain('Z3:');
  });

  test('回归: 区间中间 null 保留占位为 "--" (不错位)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ time_in_hr_zone: JSON.stringify([100, null, 300]) } as never),
      [],
    );
    expect(user.content).toContain('Z1:');
    expect(user.content).toContain('Z2:--');
    expect(user.content).toContain('Z3:');
  });
});

describe('buildFollowupMessages', () => {
  test('保留 system + 活动数据 + 历史 + 新问题', () => {
    const history = [
      { role: 'user' as const, content: '分析结果' },
      { role: 'assistant' as const, content: '结论如下' },
    ];
    const msgs = buildFollowupMessages(fakeActivity(), fakeLaps(), '', history, '心率漂移说明什么?');
    expect(msgs[0].role).toBe('system');
    expect(msgs[1].content).toContain('【活动】');
    // 历史轮次保留
    expect(msgs.some((m) => m.content === '分析结果')).toBe(true);
    expect(msgs.some((m) => m.content === '结论如下')).toBe(true);
    // 最后一条为本次问题
    expect(msgs[msgs.length - 1]).toEqual({ role: 'user', content: '心率漂移说明什么?' });
  });

  test('画像块注入 activity 上下文', () => {
    const msgs = buildFollowupMessages(fakeActivity(), [], '【跑者画像】X', [], '追问');
    expect(msgs[1].content).toContain('【跑者画像】X');
  });

  test('可比样本块在多轮追问中保留', () => {
    const msgs = buildFollowupMessages(
      fakeActivity(),
      [],
      '【跑者画像】X',
      [],
      '追问',
      '【本次表现与可比样本】\n同距离样本: 样本 3 次',
    );
    expect(msgs[1].content).toContain('【本次表现与可比样本】');
    expect(msgs[1].content).toContain('同距离样本');
  });

  test('过滤非法 role 与超长历史, 只保留最近 12 轮', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const,
      content: `q${i}`,
    }));
    // 夹带一条非法 role 与超长内容
    (history as unknown[]).push({ role: 'system', content: 'bad' });
    (history as unknown[]).push({ role: 'user', content: 'x'.repeat(9000) });
    const msgs = buildFollowupMessages(fakeActivity(), [], '', history as never, '新问题');
    // system + 活动 + ≤12 历史 + 问题
    expect(msgs.length).toBeLessThanOrEqual(2 + 12 + 1);
    expect(msgs.some((m) => m.content === 'bad')).toBe(false);
    expect(msgs.some((m) => m.content.length > 8000)).toBe(false);
  });

  test('新问题被截断到 2000 字符', () => {
    const msgs = buildFollowupMessages(fakeActivity(), [], '', [], 'z'.repeat(5000));
    expect(msgs[msgs.length - 1].content.length).toBe(2000);
  });
});

/**
 * 力量训练的 AI 数据块（2026-11-07 新增）。
 *
 * 力量课走的是「非跑步」分支，旧实现只输出「平均速度 / 训练效果 / 心率」——
 * 模型看不到**计划名、组结构、强度域**，也就无法回答「这堂课练得对不对」。
 * 而这三项恰好是力量训练唯一真实可推导的分析维度（FIT 无 set 消息，
 * 动作名/重量/次数不可得）。缺了它们，AI 只能凭时长和心率编故事。
 */
describe('buildAnalysisMessages — 力量训练', () => {
  // 复刻真实库「核心稳定性1」（14 步，末段 rest 为 open 无时长 → 计划 400s）
  const strengthSteps = JSON.stringify([
    ...Array.from({ length: 6 }, () => [
      { duration_type: 'time', duration_sec: 40, intensity: 'active' },
      { duration_type: 'time', duration_sec: 20, intensity: 'rest' },
    ]).flat(),
    { duration_type: 'time', duration_sec: 40, intensity: 'active' },
    { duration_type: 'open', duration_sec: null, intensity: 'rest' },
  ]);

  const strength = () =>
    fakeActivity({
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
      workout_steps: strengthSteps,
    });

  test('数据块含计划名 + 组结构 + 强度域 + 力量负荷', () => {
    const [, user] = buildAnalysisMessages(strength(), []);
    // 计划名（模型要能说「这堂课是核心稳定性1」）
    expect(user.content).toContain('核心稳定性1');
    // 组结构：真实形态是「× 6 → 40s 连续」（末段休息 open，不是整齐的 ×7）
    expect(user.content).toContain('40s 做 / 20s 歇 × 6 → 40s 连续');
    // 有效组数
    expect(user.content).toMatch(/有效组数: 7/);
    // 强度域（TE 0.1 → recovery）
    expect(user.content).toMatch(/强度域: 恢复/);
    // 负荷（合并口径下力量课也有负荷，模型才能解释 ACWR）
    expect(user.content).toContain('60');
  });

  test('计划时长与实际时长必须分开 (课表是一轮模板, 不是本次实际)', () => {
    const [, user] = buildAnalysisMessages(strength(), []);
    // 计划 400s = 6:40, 实际 3609s = 1:00:09
    expect(user.content).toMatch(/计划时长: 6:40/);
    expect(user.content).toMatch(/实际时长: 1:00:09/);
    // 绝不把 400s 当成「本次练了 6 分 40 秒」
    expect(user.content).not.toMatch(/移动时长: 7:00/);
  });

  test('数据边界写进数据块 (模型不得编造重量/次数)', () => {
    const [, user] = buildAnalysisMessages(strength(), []);
    expect(user.content).toMatch(/重量|次数/);
    expect(user.content).toMatch(/不可得|不含 set|exerciseSets/);
    // 边界句本身会写「组数×重量」作为**禁止项**；要断言的是容量不以**数据字段**出现
    // （例如「总容量: 1200 kg」「重量: 80kg」这种可被模型直接引用的行）。
    expect(user.content).not.toMatch(/^总容量:/m);
    expect(user.content).not.toMatch(/^训练容量:/m);
    expect(user.content).not.toMatch(/^\s*重量: \d/m);
    expect(user.content).not.toMatch(/\d+\s*kg/);
  });

  test('无课表的力量课 → 不输出组结构行 (而不是写一堆 0)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'strength_training',
        distance: 0,
        average_pace: null,
        workout_name: null,
        workout_steps: null,
      }),
      [],
    );
    expect(user.content).not.toMatch(/组结构:/);
    expect(user.content).not.toMatch(/有效组数:/);
  });

  test('跑步活动不出现力量专属行 (口径隔离)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), fakeLaps());
    expect(user.content).not.toMatch(/组结构:/);
    expect(user.content).not.toMatch(/强度域:/);
  });
});

/**
 * 游泳划频 —— 数据里**真实存在**，提示词却说「本数据源不提供」。
 *
 * 真实库 4/4 条游泳活动都有 `average_cadence`（44/48/48/46 次/分，即划水频率）。
 * 提示词要求模型「不要提划频」，等于让它忽略一个它拿得到的字段：要么违反指令
 * 引用，要么装看不见 —— 两条路都在伤害可信度（与「力量训练不计算负荷」同源缺陷）。
 *
 * 注意单位：`average_cadence` 对跑步是 spm（步/分），对游泳是**次/分划频**。
 * 所以这里写「划频: 44 次/分」而不是 `44spm`（见上一条分段用例的反向断言）。
 */
describe('游泳划频', () => {
  test('游泳数据块输出划频 (次/分), 不是 spm', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        distance: 2.05,
        moving_time: 2911,
        average_speed: 2.5352112676056335,
        average_cadence: 44,
      }),
      [],
    );
    expect(user.content).toContain('划频: 44 次/分');
    expect(user.content).not.toContain('44spm');
  });

  test('缺划频 → 整行不输出 (不留「-- 次/分」噪音)', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_type: 'lap_swimming',
        distance: 2.05,
        moving_time: 2911,
        average_cadence: undefined,
      }),
      [],
    );
    expect(user.content).not.toContain('划频');
  });

  test('非游泳不输出划频 (跑步的 cadence 是步频, 已在跑步分支以 spm 输出)', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ average_cadence: 188 }), []);
    expect(user.content).not.toContain('划频');
    expect(user.content).toContain('188spm');
  });
});

/**
 * 第十类缺陷第二轮：主观感受 / 出汗量 / 游泳 SWOLF。
 *
 * 三个字段的共同点：**FIT 里一直有，解析器从不读，文档还宣称「不可得」**。
 *
 * | 字段 | 真实库覆盖 | 语义 |
 * |------|-----------|------|
 * | `workout_feel` | **274/386** | 主观感受 0/25/50/75/100 |
 * | `workout_rpe` | **274/386** | 主观用力 1–10（Borg CR10） |
 * | `est_sweat_loss` | **382/386** | 估计出汗量（ml，设备估算） |
 * | `pool_length` / `num_active_lengths` | **4/4**（游泳） | SWOLF 的两个输入 |
 *
 * 它们是「体感 vs 数据」对比的唯一来源 —— 客观指标说「这课很轻」，用户标了
 * RPE 9，才是真正需要解释的信号。实测 `r(feel, rpe) = −0.856`，且 feel 各档
 * 的 RPE 均值严格单调（8.1 / 6.0 / 3.7 / 2.4 / 1.3），说明是真实用户输入。
 */
describe('buildAnalysisMessages — 主观感受与出汗量', () => {
  test('feel / rpe 都输出中文档位而不是裸数字', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ workout_feel: 25, workout_rpe: 6 }),
      [],
    );
    expect(user.content).toContain('主观感受: 较差');
    expect(user.content).toContain('主观用力: RPE 6/10（有点吃力）');
    // 裸数字会让模型无法解读「25 比 50 好还是差」
    expect(user.content).not.toContain('主观感受: 25');
  });

  test('feel = 0 必须输出「很差」（14/252 条是 0，真值判断会丢掉它们）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ workout_feel: 0 }), []);
    expect(user.content).toContain('主观感受: 很差');
    // 绝不能因为 0 是 falsy 就整行不输出
    expect(user.content).not.toContain('主观感受: --');
  });

  test('两者都缺失 → 整行不输出（不是「主观感受: --」的噪音）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), []);
    expect(user.content).not.toContain('主观感受');
    expect(user.content).not.toContain('主观用力');
  });

  test('体感与数据偏离 → 输出「体感偏离: 是」（真实库仅 1/252 命中）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ workout_feel: 100, workout_rpe: 8 }),
      [],
    );
    expect(user.content).toContain('体感偏离: 是');
  });

  test('体感自洽 → 不输出偏离标记（0.4% 命中率, 不能恒为「是」）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ workout_feel: 75, workout_rpe: 2 }),
      [],
    );
    expect(user.content).not.toContain('体感偏离');
  });

  test('出汗量带「约」+ 速率 + 上限说明（382/386）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ est_sweat_loss: 1794, moving_time: 6588 }),
      [],
    );
    expect(user.content).toContain('估计出汗量: 约 1794 ml');
    expect(user.content).toContain('出汗速率: 约 980 ml/h');
    // 必须告诉模型这是估算值且有上限 —— 否则它会把 1794ml 当实测值
    expect(user.content).toContain('保守下限');
    expect(user.content).toContain('1000 ml/h');
  });

  test('出汗速率绝不输出 > 1000（88/342 条已触顶, 实测 max=999）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ est_sweat_loss: 500, moving_time: 600 }),
      [],
    );
    // 500ml / 600s = 3000 ml/h 属脏数据，必须被 cap 到 1000
    expect(user.content).toContain('出汗速率: 约 1000 ml/h');
    const m = user.content.match(/出汗速率: 约 (\d+) ml\/h/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThanOrEqual(1000);
  });

  test('出汗量缺失 → 整行不输出（游泳 0/4）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', est_sweat_loss: null }),
      [],
    );
    expect(user.content).not.toContain('估计出汗量');
    expect(user.content).not.toContain('出汗速率');
  });
});

/**
 * 游泳 SWOLF 的数据块接入。
 *
 * 真实库 4 条全部可算（活跃 lap 计时器时间之和 / 趟数 + 总划水 / 趟数）：
 *
 * | id | 池长 | 趟数 | 活跃秒 | 总划水 | SWOLF |
 * |----|------|------|--------|--------|-------|
 * | 599287904 | 25m | 31 | 1283 | 518 | 58 |
 * | 614598589 | 25m | 43 | 2010 | 798 | 65 |
 * | 617083438 | 50m | 44 | 2370 | 923 | 75 |
 * | 630387237 | 50m | 41 | 1862 | 695 | 62 |
 *
 * 时间基数必须是**活跃 lap 的计时器时间之和**：活动级 `moving_time` 含池边休息
 * （599287904 有 804s），用它会把 SWOLF 从 58 抬到 84。
 */
describe('buildAnalysisMessages — 游泳 SWOLF', () => {
  const swimLaps = (): ActivityLap[] => [
    { activity_id: 1, lap_index: 0, distance: 50, moving_time: 97, duration: 97, total_cycles: 41 },
    { activity_id: 1, lap_index: 1, distance: 0, moving_time: 684, duration: 684, total_cycles: 0 },
    { activity_id: 1, lap_index: 2, distance: 25, moving_time: 18, duration: 18, total_cycles: 5 },
    { activity_id: 1, lap_index: 3, distance: 75, moving_time: 165, duration: 165, total_cycles: 55 },
  ] as ActivityLap[];

  const swim = (over: Partial<Activity> = {}) =>
    fakeActivity({
      activity_id: 599287904,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      distance: 0.775,
      average_pace: 1670,
      average_cadence: 24,
      vdot_value: null,
      total_cycles: 518,
      pool_length: 25,
      num_active_lengths: 31,
      moving_time: 2088,
      ...over,
    });

  test('SWOLF 带池长（25m 池的 58 与 50m 池的 58 不是一回事）', () => {
    // 与真实库等价的 lap：4 个活跃段共 1283s、518 划（Σlap == session，4/4 精确成立）
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 200, moving_time: 400, duration: 400, total_cycles: 160 },
      { activity_id: 1, lap_index: 1, distance: 200, moving_time: 400, duration: 400, total_cycles: 160 },
      { activity_id: 1, lap_index: 2, distance: 200, moving_time: 400, duration: 400, total_cycles: 160 },
      { activity_id: 1, lap_index: 3, distance: 175, moving_time: 83, duration: 83, total_cycles: 38 },
      { activity_id: 1, lap_index: 4, distance: 0, moving_time: 804, duration: 804, total_cycles: 0 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(swim(), laps);
    // 1283/31 = 41.4s + 518/31 = 16.7划 = 58.1 → 58
    expect(user.content).toContain('SWOLF: 58（25m 池）');
    expect(user.content).not.toContain('SWOLF: 58（50m 池）');
  });

  test('真实库 599287904：活跃 1283s / 31 趟 / 518 划 → SWOLF 58（25m 池）', () => {
    // 构造与真实库等价的 lap（14 个活跃段共 1283s、518 划；休息段 804s 不计入）
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 775, moving_time: 1283, duration: 1283, total_cycles: 518 },
      { activity_id: 1, lap_index: 1, distance: 0, moving_time: 804, duration: 804, total_cycles: 0 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(swim(), laps);
    expect(user.content).toContain('SWOLF: 58（25m 池）');
    expect(user.content).toContain('池长/趟数: 25m 池 × 31 趟');
    // 必须声明不可跨池长比较
    expect(user.content).toContain('只在同池长内可比');
  });

  test('50m 池的 SWOLF 必须标 50m（不可与 25m 池的 58 直接比）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 2200, moving_time: 2369, duration: 2369, total_cycles: 923 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      swim({ activity_id: 617083438, distance: 2.2, pool_length: 50, num_active_lengths: 44, total_cycles: 923 }),
      laps,
    );
    expect(user.content).toContain('SWOLF: 75（50m 池）');
    expect(user.content).not.toContain('SWOLF: 75（25m 池）');
  });

  test('缺 pool_length / num_active_lengths → 整项不输出（不能猜池长）', () => {
    const [, user] = buildAnalysisMessages(
      swim({ pool_length: null, num_active_lengths: null }),
      swimLaps(),
    );
    expect(user.content).not.toContain('SWOLF');
  });

  test('跑步活动绝不输出 SWOLF（步幅周期数不是划水次数）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity({ total_cycles: 3352 }), fakeLaps());
    expect(user.content).not.toContain('SWOLF');
  });
});

/**
 * 第十一类缺陷：`total_cycles` 的语义白名单。
 *
 * 第十类缺陷把 `total_cycles` 读进了库并按类型给标签，但留了「其余 = 总计数」的
 * 兜底 —— 把**语义未确认**的数字当确定值展示。两处反证：
 *
 * | 类型 | 反证 |
 * |------|------|
 * | 力量 | `r(cyc, 时长) = +0.080`（n=61）；同模板「核心稳定性4」15.2min→51、28.1min→40 |
 * | 室内有氧 | 同名「5 分钟平板支撑挑战」出现 5 / 19 / 66 / 474 |
 *
 * 现在只输出两条判据都满足的类型（结构自证 `Σlap==session` + 独立锚点）。
 * 语义唯一来源：`app/lib/cycles.ts`。
 */
describe('buildAnalysisMessages — total_cycles 语义白名单', () => {
  test('力量训练不输出「总计数」或任何 cycles 相关行（语义未确认）', () => {
    // 真实库 643296369「全身循环1」：cyc=436、30.5min、TE=2.1
    const [, user] = buildAnalysisMessages(
      fakeActivity({
        activity_id: 643296369,
        activity_type: 'strength_training',
        distance: 0,
        moving_time: 1828,
        duration: 1828,
        total_cycles: 436,
        total_training_effect: 2.1,
      }),
      [],
    );
    expect(user.content).not.toContain('总计数');
    expect(user.content).not.toContain('436');
  });

  test('室内有氧不输出 cycles（同名平板支撑出现 5/19/66/474）', () => {
    for (const cyc of [5, 19, 66, 474]) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({
          activity_type: 'indoor_cardio',
          distance: 0,
          total_cycles: cyc,
        }),
        [],
      );
      expect(user.content).not.toContain('总计数');
      // 不能出现「计数」「次」这类把裸值包装成确定计数的写法
      expect(user.content).not.toContain(`总计数: ${cyc}`);
      expect(user.content).not.toMatch(new RegExp(`(计数|次数):\\s*${cyc}`));
    }
  });

  test('HIIT / 球类不输出 cycles（无锚点）', () => {
    for (const t of ['hiit', 'basketball', 'table_tennis', 'badminton']) {
      const [, user] = buildAnalysisMessages(
        fakeActivity({ activity_type: t, total_cycles: 1685 }),
        [],
      );
      expect(user.content).not.toContain('总计数');
      expect(user.content).not.toContain('1685');
    }
  });

  test('力量课分段不输出「N划」（旧实现 !running 兜底会给力量课写划水次数）', () => {
    // 力量课真实库 0/61 有 lap，但即便有也不该标成「划」
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 600, total_cycles: 40 },
      { activity_id: 1, lap_index: 1, distance: 0, duration: 600, total_cycles: 50 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'strength_training', distance: 0, total_cycles: 90 }),
      laps,
    );
    // 只看分段行（「计划」里的「划」不算）
    expect(user.content).not.toMatch(/\d+划/);
    expect(user.content).not.toContain('m/划');
  });

  /**
   * **分段计数的单位必须跟着运动语义走**，且不得在调用方硬编码。
   *
   * 旧注释写「游泳用『划』，跳绳用『跳』，爬楼用『步』」，但代码是
   * `cycleSem.unit.replace(/^次/, '')` —— 实际输出「划水 / 跳跃 / 步」。
   * 注释与实现不符本身不致命，但它暴露了「没有守卫盯着真实输出」：
   * 若有人真按注释改成「跳」，跳绳分段会变成「189跳」，而单位来源
   * （`cycles.ts` 白名单）就不再是唯一来源了。
   *
   * 这里盯**用户/模型看到的字面**（分段行里的 `N<单位>`），不是变量名。
   */
  test('跳绳分段单位是「跳跃」（189跳跃，不是「189跳」也不是「189次」）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 99, total_cycles: 189 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'jump_rope', distance: 0, total_cycles: 189, moving_time: 99 }),
      laps,
    );
    expect(user.content).toContain('189跳跃');
    // 只盯**分段行**：活动级还有一行「总跳跃次数: 189 次」，那是散文形态
    // （带量词「次」是正确的）。全局 `not.toMatch(/189\s*次/)` 会撞上它 ——
    // 这正是「断言要盯用户看到的那一行」的反面教材。
    const segLine = user.content.split('\n').find((l) => l.includes('189跳跃'));
    expect(segLine).toBeDefined();
    expect(segLine).not.toContain('次');
    expect(segLine).not.toContain('189跳 ');
  });

  test('爬楼分段单位是「步」（307步）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 331, total_cycles: 307 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'floor_climbing', distance: 0, total_ascent: 43, total_cycles: 307 }),
      laps,
    );
    expect(user.content).toContain('307步');
  });

  test('跳绳分段不输出「N划」（跳跃不是划水）', () => {
    const laps = [
      { activity_id: 1, lap_index: 0, distance: 0, duration: 60, total_cycles: 95 },
    ] as ActivityLap[];
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'jump_rope', distance: 0, total_cycles: 95, moving_time: 60 }),
      laps,
    );
    expect(user.content).not.toContain('划');
    expect(user.content).toContain('总跳跃次数: 95 次');
  });

  test('爬楼仍输出总步数？—— 不，AI 数据块给「楼层」不给裸计数（语义已在楼层里）', () => {
    // 爬楼的 total_cycles 确实是步数（Σlap==session 30/30 + 14.6–29.0 步/层），
    // 但 AI 侧的有用表达是「楼层」—— 步数对模型没有额外信息量。
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'floor_climbing', total_ascent: 46, distance: 0, total_cycles: 349 }),
      [],
    );
    expect(user.content).toContain('楼层（约）: 约 15 层');
    expect(user.content).not.toContain('总计数');
  });
});

/**
 * 第十二类缺陷：分段**训练角色**来自设备（FIT lap `intensity`），不是配速推断。
 *
 * 设备在 lap 里记录了每段意图（warmup / interval / recovery / rest / cooldown），
 * 覆盖真实库 **3347/3426（97.7%）**。旧实现从不读它，AI 数据块只给配速序列 ——
 * 模型只能自己猜「哪几段是主课」，而配速推断与设备值仅**约 72% 一致**（1055 段里 293 段判错）。
 *
 * 间歇课复盘的核心问题正是「主课段执行得怎么样、恢复段够不够」，角色必须显式给出。
 */
describe('buildAnalysisMessages — 分段训练角色（设备 intensity）', () => {
  const lap = (over: Partial<ActivityLap>): ActivityLap =>
    ({
      activity_id: 1,
      lap_index: 0,
      distance: 1000,
      duration: 300,
      average_pace: 300,
      average_heart_rate: 160,
      average_cadence: 180,
      ...over,
    }) as ActivityLap;

  test('warmup / interval / recovery / cooldown 都要出现在分段行里', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      lap({ lap_index: 0, intensity: 'warmup', average_pace: 400 }),
      lap({ lap_index: 1, intensity: 'interval', average_pace: 280 }),
      lap({ lap_index: 2, intensity: 'recovery', average_pace: 420 }),
      lap({ lap_index: 3, intensity: 'cooldown', average_pace: 410 }),
    ]);
    expect(user.content).toContain('热身');
    expect(user.content).toContain('主课段');
    expect(user.content).toContain('恢复段');
    expect(user.content).toContain('冷身');
  });

  test('rest 也归为「恢复段」（组间完全休息同属恢复）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      lap({ lap_index: 0, intensity: 'rest' }),
    ]);
    expect(user.content).toContain('恢复段');
  });

  /**
   * `active` 是**最重要的否定用例**：设备把匀速跑也标 active（真实库 657456825
   * 全程 22 段都是 active）。若把它当「主课段」，一次匀速慢跑会整场被标成主课，
   * 比现在的配速推断更糟。`active` 只说「这段在计时」。
   */
  test('active 不输出任何角色（只表示「在计时」，匀速跑全程都是 active）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      lap({ lap_index: 0, intensity: 'active' }),
      lap({ lap_index: 1, intensity: 'active' }),
    ]);
    expect(user.content).not.toContain('主课段');
    expect(user.content).not.toContain('热身');
    expect(user.content).not.toContain('匀速');
  });

  test('无 intensity 的分段不输出角色（不猜，交给模型看配速）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      lap({ lap_index: 0 }),
      lap({ lap_index: 1 }),
    ]);
    expect(user.content).not.toContain('主课段');
    expect(user.content).not.toContain('恢复段');
  });

  test('非跑步活动同样输出角色（游泳间歇也有 warmup/interval）', () => {
    const [, user] = buildAnalysisMessages(
      fakeActivity({ activity_type: 'lap_swimming', distance: 0.775, total_cycles: 518 }),
      [
        lap({ lap_index: 0, intensity: 'warmup', distance: 100 }),
        lap({ lap_index: 1, intensity: 'interval', distance: 200 }),
      ],
    );
    expect(user.content).toContain('热身');
    expect(user.content).toContain('主课段');
  });

  test('255 是无效哨兵，不输出角色', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      lap({ lap_index: 0, intensity: '255' }),
    ]);
    expect(user.content).not.toContain('主课段');
    expect(user.content).not.toContain('恢复段');
  });
});

/**
 * 第十三类缺陷：泳姿（FIT lap `swim_stroke`）。
 *
 * **session 级恒 255（无效），lap 级才有真实值** —— 旧文档与 skill 都写
 * 「泳姿仅 Garmin 云端可见」，那句话只对 session 级成立。真实库 4 条游泳
 * 79 段里 35 段有 freestyle/backstroke/breaststroke/mixed。
 *
 * 数据块必须同时给出两件事：
 *  1. **逐段泳姿**（汇总行会丢掉顺序，间歇/变换泳姿的结构看不出来）；
 *  2. **泳姿构成汇总**（各泳姿的距离/时长/划水/效率）。
 *
 * 两条纪律必须写进数据块，否则模型会编：
 *  - `mixed` 是真实取值，不是「未知」，但构成未知 → 不给每 100m 效率；
 *  - 泳姿分组秒数之和 ≠ SWOLF 的时间基数（后者含全部活跃段）。
 */
describe('buildAnalysisMessages — 泳姿（第十三类缺陷）', () => {
  const lap = (over: Partial<ActivityLap>): ActivityLap =>
    ({
      activity_id: 1,
      lap_index: 0,
      distance: 50,
      moving_time: 97,
      duration: 97,
      total_cycles: 41,
      ...over,
    }) as ActivityLap;

  const swim = (over: Partial<Activity> = {}) =>
    fakeActivity({
      activity_id: 599287904,
      activity_type: 'lap_swimming',
      sport_type: '游泳',
      sub_sport_type: '泳池游泳',
      distance: 0.775,
      average_pace: 1670,
      average_cadence: 24,
      vdot_value: null,
      total_cycles: 518,
      pool_length: 25,
      num_active_lengths: 31,
      ...over,
    });

  test('逐段输出泳姿中文名（真实库 599287904 的混合结构）', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, distance: 50, swim_stroke: 'breaststroke' }),
      lap({ lap_index: 1, distance: 0, moving_time: 12, total_cycles: 0, swim_stroke: '255' }),
      lap({ lap_index: 2, distance: 75, swim_stroke: 'mixed' }),
      lap({ lap_index: 3, distance: 50, swim_stroke: 'freestyle' }),
    ]);
    expect(user.content).toContain('蛙泳');
    expect(user.content).toContain('混合泳姿');
    expect(user.content).toContain('自由泳');
  });

  test('输出泳姿构成汇总（各泳姿距离与段数）', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, distance: 50, swim_stroke: 'breaststroke' }),
      lap({ lap_index: 1, distance: 100, moving_time: 200, swim_stroke: 'breaststroke' }),
      lap({ lap_index: 2, distance: 75, moving_time: 164, swim_stroke: 'mixed' }),
    ]);
    expect(user.content).toContain('泳姿构成');
    // 蛙泳 2 段 150m
    expect(user.content).toMatch(/蛙泳: 2 段 \/ 150m/);
    // mixed 1 段 75m
    expect(user.content).toMatch(/混合泳姿: 1 段 \/ 75m/);
  });

  /**
   * `mixed` 的效率字段必须缺席。给混合泳姿算「每 100m」等于编一个
   * 构成未知的数字 —— 模型会拿它跟单泳姿比较，得出错误结论。
   */
  test('混合泳姿不给每 100m 效率（构成未知, 不能编）', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, distance: 75, moving_time: 164, swim_stroke: 'mixed' }),
    ]);
    expect(user.content).toContain('混合泳姿: 1 段 / 75m');
    // 该行不能带「分/100m」或「m/划」
    const mixedLine = user.content.split('\n').find((l) => l.startsWith('混合泳姿:'))!;
    expect(mixedLine).not.toContain('分/100m');
    expect(mixedLine).not.toContain('m/划');
  });

  test('单一泳姿给每 100m 与每划距离', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, distance: 50, moving_time: 60, total_cycles: 40, swim_stroke: 'freestyle' }),
      lap({ lap_index: 1, distance: 50, moving_time: 60, total_cycles: 40, swim_stroke: 'freestyle' }),
    ]);
    // 100m / 120s → 2.00 分/100m；100m / 80 划 = 1.25 m/划
    expect(user.content).toMatch(/自由泳: 2 段 \/ 100m[^\n]*2\.00 分\/100m/);
    expect(user.content).toMatch(/自由泳: 2 段 \/ 100m[^\n]*1\.25 m\/划/);
  });

  test('必须声明 mixed 是真实取值、且分组秒数不能重算 SWOLF', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, distance: 50, swim_stroke: 'freestyle' }),
    ]);
    expect(user.content).toContain('不是「未知」');
    expect(user.content).toMatch(/不要用分组重算 SWOLF|≠ SWOLF/);
  });

  test('无任何泳姿 → 整块不输出（不是输出一行「泳姿: --」）', () => {
    const [, user] = buildAnalysisMessages(swim(), [
      lap({ lap_index: 0, swim_stroke: '255' }),
      lap({ lap_index: 1, swim_stroke: null }),
    ]);
    expect(user.content).not.toContain('泳姿构成');
    expect(user.content).not.toContain('泳姿说明');
  });

  test('跑步活动绝不输出泳姿（lap 上就算有该字段也不该有语义）', () => {
    const [, user] = buildAnalysisMessages(fakeActivity(), [
      { activity_id: 1, lap_index: 0, distance: 1000, duration: 300, swim_stroke: 'freestyle' } as ActivityLap,
    ]);
    expect(user.content).not.toContain('泳姿构成');
    expect(user.content).not.toContain('自由泳');
  });
});
