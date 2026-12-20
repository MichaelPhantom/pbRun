/**
 * Database manager for Garmin activities data
 */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

class DatabaseManager {
  constructor(dbPath = 'app/data/activities.db') {
    // `:memory:` 是 SQLite 的**特殊名字**，不是文件路径。`path.resolve(':memory:')`
    // 会把它变成 `<cwd>/:memory:` —— 于是「内存库」悄悄在磁盘上建了一个真文件，
    // 而且不同 cwd 下落到不同位置（本次 `declaredColumns()` 就用到了内存库，
    // 差点把 `:memory:` 文件留在仓库根目录）。故内存库必须原样传给 better-sqlite3。
    const isMemory = dbPath === ':memory:';
    this.dbPath = isMemory ? dbPath : path.resolve(dbPath);

    // Ensure data directory exists（内存库没有目录）
    if (!isMemory) {
      const dataDir = path.dirname(this.dbPath);
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
    }

    this.db = new Database(this.dbPath);
    this._initDatabase();
  }

  _initDatabase() {
    // Create activities table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activities (
        -- 基础信息
        activity_id INTEGER PRIMARY KEY,              -- 活动ID（主键）
        name TEXT NOT NULL,                           -- 活动名称
        activity_type TEXT DEFAULT 'running',         -- 活动类型（默认：跑步）
        sport_type TEXT,                              -- 运动主类型（FIT sport，如跑步、健身器械）
        sub_sport_type TEXT,                          -- 运动子类型（FIT sub_sport，如跑步机、路跑、越野）
        start_time DATETIME NOT NULL,                 -- 开始时间（UTC 绝对时刻, 带 Z）
        start_time_local DATETIME NOT NULL,           -- 开始时间（本地墙钟, 无时区标记, 如 2026-10-06T07:41:39.000）
        start_tz_offset_min INTEGER,                  -- start_time_local 相对 UTC 的分钟偏移（Asia/Shanghai = 480）

        -- 基础指标
        distance REAL NOT NULL,                       -- 距离（公里）
        duration INTEGER NOT NULL,                    -- 总时长 = FIT total_elapsed_time（含暂停）
        moving_time INTEGER NOT NULL,                 -- 移动时间 = FIT total_timer_time（计时器时间）
        elapsed_time INTEGER NOT NULL,                -- 经过时间（与 duration 同值）

        -- 配速和速度
        -- **时间基数 = moving_time（计时器时间）**，不是 duration。
        -- duration 含暂停，用它算配速会让「6.63 km / 43.7 分钟」的活动显示
        -- 26:19/km（配速×距离 = 174 分钟，自相矛盾）。真实库 281 条有配速的
        -- 活动中 102 条 duration ≠ moving_time，其中 19 条跑步偏差 >10%。
        -- 口径唯一实现见 app/lib/pace.ts（CJS 镜像 scripts/common/pace.js）。
        average_pace REAL,                            -- 平均配速（秒/公里，计时器时间口径）
        average_speed REAL,                           -- 平均速度（公里/小时，同上口径）
        max_speed REAL,                               -- 最大速度（公里/小时；与 average_speed 同单位）

        -- 心率数据
        average_heart_rate INTEGER,                   -- 平均心率（bpm）
        max_heart_rate INTEGER,                       -- 最大心率（bpm）

        -- 跑步动态数据
        average_cadence INTEGER,                      -- 平均步频（步/分钟）
        max_cadence INTEGER,                          -- 最大步频（步/分钟）
        average_stride_length REAL,                   -- 平均步幅（米）
        average_vertical_oscillation REAL,            -- 平均垂直摆动（厘米）
        average_vertical_ratio REAL,                  -- 平均垂直步幅比（%）
        average_ground_contact_time REAL,             -- 平均触地时间（毫秒）
        average_gct_balance REAL,                     -- 平均触地时间平衡（%）
        average_step_rate_loss REAL,                  -- 平均步速损失（厘米/秒）
        average_step_rate_loss_percent REAL,          -- 平均步速损失百分比（%）

        -- 功率数据
        average_power INTEGER,                        -- 平均功率（瓦）
        max_power INTEGER,                            -- 最大功率（瓦）
        average_power_to_weight REAL,                 -- 平均功率体重比（瓦/公斤）
        max_power_to_weight REAL,                     -- 最大功率体重比（瓦/公斤）

        -- 爬升数据
        total_ascent REAL,                            -- 累计爬升（米）
        total_descent REAL,                           -- 累计下降（米）

        -- 坡度（%）
        avg_grade REAL,                               -- 平均坡度
        avg_pos_grade REAL,                            -- 平均正坡度（上坡）
        avg_neg_grade REAL,                            -- 平均负坡度（下坡）
        max_pos_grade REAL,                            -- 最大正坡度
        max_neg_grade REAL,                            -- 最大负坡度

        -- 训练效果与负荷
        total_training_effect REAL,                    -- 有氧训练效果（0–5）
        total_anaerobic_training_effect REAL,          -- 无氧训练效果（0–5）
        normalized_power INTEGER,                     -- 标准化功率（瓦）
        training_stress_score INTEGER,                -- 训练负荷指数 TSS
        intensity_factor REAL,                        -- 强度因子 IF

        -- 海拔（米）
        avg_altitude REAL,                             -- 平均海拔
        max_altitude REAL,                             -- 最大海拔
        min_altitude REAL,                             -- 最低海拔

        -- 区间时间（秒），JSON 数组，如 [z0,z1,z2,...]
        -- time_in_hr_zone 口径 = app 的 5 区模型（Z1<70%/Z2<80%/Z3<87%/Z4<93%/Z5>=93% MAX_HR），
        -- 由逐秒心率推导，覆盖全部活动；跨活动可按索引聚合。
        -- device_time_in_hr_zone 是设备原始 time_in_zone（边界方案随固件而变，仅供追溯）。
        time_in_hr_zone TEXT,                          -- 心率区间秒数（本地 5 区口径，全活动覆盖）
        device_time_in_hr_zone TEXT,                   -- 设备原始心率区间秒数（不可跨活动聚合）
        device_time_in_speed_zone TEXT,                -- 设备原始速度区间秒数（app 无对应模型，仅追溯）
        device_time_in_cadence_zone TEXT,              -- 设备原始步频区间秒数（app 无对应模型，仅追溯）
        time_in_power_zone TEXT,                       -- 功率区间秒数（app 5 区 %FTP 口径，由逐秒功率推导）

        -- 其他
        calories INTEGER,                             -- 热量消耗（卡路里）
        average_temperature REAL,                     -- 平均温度（摄氏度）
        total_cycles INTEGER,                         -- 总计数（游泳=总划水次数/跳绳=总跳跃/跑步=步幅周期/爬楼=总步数）
        -- 泳池规格（游泳 SWOLF 的两个输入；真实库 4/4）
        pool_length INTEGER,                          -- 池长（米，25/50；FIT scale=100 已应用）
        num_active_lengths INTEGER,                   -- 活跃趟数（不含池边休息；× pool_length == distance）
        -- 主观感受（唯一由用户主动输入的字段；真实库 276/388）
        workout_feel INTEGER,                         -- 主观感受 0/25/50/75/100（很糟→很好）
        workout_rpe INTEGER,                          -- 主观用力程度 1–10（Borg CR10）
        -- 估计出汗量（真实库 384/388；设备估算值，速率上限约 1000ml/h）
        est_sweat_loss INTEGER,                       -- 估计出汗量（毫升）
        vdot_value REAL,                              -- VDOT 跑力值
        training_load INTEGER,                        -- 训练负荷

        -- 路线与地理 (track 由 FIT 解析写入; start_lat/lng 为首点, 供同起点查询走索引)
        track TEXT,                                   -- 降采样 GPS 轨迹 JSON (coords/bounds/elev)
        start_lat REAL,                               -- 轨迹首点纬度 (无 GPS 为 NULL)
        start_lng REAL,                               -- 轨迹首点经度 (无 GPS 为 NULL)
        -- 路线签名 (由 track 派生, 供跨名称形状聚类走 SQL 预筛; 见 scripts/common/route-signature.js)
        route_cells TEXT,                             -- geohash-7 网格签名 JSON 数组
        route_bounds TEXT,                            -- 抗尖峰包围盒 JSON {minLat,minLng,maxLat,maxLng}
        route_km REAL,                                -- 清洗后轨迹长度 (公里)

        -- 元数据
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,    -- 创建时间
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP     -- 更新时间
      )
    `);

    // Create indexes
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_activities_start_time
      ON activities(start_time)
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_activities_activity_type
      ON activities(activity_type)
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_activities_vdot
      ON activities(vdot_value)
    `);

    // 为已存在的数据库添加新列（兼容旧库）
    try {
      this.db.exec('ALTER TABLE activities ADD COLUMN sport_type TEXT');
    } catch (e) {
      if (!/duplicate column name/i.test(e.message)) throw e;
    }
    try {
      this.db.exec('ALTER TABLE activities ADD COLUMN sub_sport_type TEXT');
    } catch (e) {
      if (!/duplicate column name/i.test(e.message)) throw e;
    }
    const newActivityColumns = [
      // Garmin 官方指标（FIT activity_metrics 消息）
      ['garmin_vo2max', 'REAL'],                     // Garmin 官方 VO2max（区别于本地推算的 vdot_value）
      ['recovery_time', 'INTEGER'],                  // 恢复时间（分钟）
      ['primary_benefit', 'TEXT'],                   // 训练主要收益（FIT primary_benefit，见 fit-parser BENEFIT_LABELS）
      // 区间数据（FIT time_in_zone 消息，JSON 数组）
      ['hr_zone_boundaries', 'TEXT'],                // 心率区间上限边界（bpm）
      ['power_zone_boundaries', 'TEXT'],             // 功率区间上限边界（瓦）
      ['time_in_power_zone', 'TEXT'],                // 各功率区间停留秒数（app 5 区 %FTP 口径，由逐秒功率推导）
      ['device_time_in_power_zone', 'TEXT'],         // 设备原始功率区间秒数（绝对瓦数边界，原始 18 套/归一 3 套，跨活动不可比；仅供追溯）
      ['device_time_in_hr_zone', 'TEXT'],            // 设备原始心率区间秒数（边界方案随固件而变，跨活动不可比；仅供追溯）
      ['device_time_in_speed_zone', 'TEXT'],         // 设备原始速度区间秒数（app 无对应模型，仅追溯）
      ['device_time_in_cadence_zone', 'TEXT'],       // 设备原始步频区间秒数（app 无对应模型，仅追溯）
      // 阈值元数据（FIT time_in_zone 消息，用于区间与强度分析）
      ['threshold_heart_rate', 'INTEGER'],           // 乳酸阈心率（bpm）
      ['max_heart_rate_fit', 'INTEGER'],             // 设备设置的最大心率（bpm）
      ['functional_threshold_power', 'INTEGER'],     // FTP 功能性阈值功率（瓦）
      // 设备与用户档案（FIT device_infos / user_profile 消息，已脱敏无序列号）
      ['devices', 'TEXT'],                           // 参与设备列表 JSON [{device_type,manufacturer,product,firmware}]
      ['user_weight', 'REAL'],                       // 体重（公斤，FIT user_profile.weight）
      ['user_height', 'REAL'],                       // 身高（米，FIT user_profile.height ×1000 由 km 还原）
      ['resting_heart_rate_fit', 'INTEGER'],         // 静息心率（bpm，FIT user_profile）
      // 课表（FIT workout / workout_step 消息）
      ['workout_name', 'TEXT'],                      // 课表名称（如 基础训练、10 分钟 AMRAP 自重训练）
      ['workout_steps', 'TEXT'],                     // 课表步骤 JSON [{index,name,duration_type,duration_sec,target_type,target_low,target_high,intensity}]
      // 心率变异性（FIT hrv 消息，仅部分活动有）
      ['hrv_rmssd', 'REAL'],                         // RMSSD（毫秒，由 RR 间期计算；已拆分漏拍合并值）
      ['hrv_rmssd_ratio', 'REAL'],                   // RMSSD/meanRR（无量纲，运动中应 < 0.10）
      // 时区（2026-10-06 修复 start_time_local 时区缺陷时引入）
      ['start_tz_offset_min', 'INTEGER'],            // start_time_local 相对 UTC 的分钟偏移（Asia/Shanghai = 480）
      // 路线与地理（新库直接建表；旧库经 ALTER 补齐）
      ['track', 'TEXT'],                             // 降采样 GPS 轨迹 JSON
      ['start_lat', 'REAL'],                         // 轨迹首点纬度
      ['start_lng', 'REAL'],                         // 轨迹首点经度
      // 路线签名（由 track 派生；同步/回填时写入）
      ['route_cells', 'TEXT'],                       // geohash-7 网格签名 JSON 数组
      ['route_bounds', 'TEXT'],                      // 抗尖峰包围盒 JSON
      ['route_km', 'REAL'],                          // 清洗后轨迹长度 (公里)
      // 总计数（FIT session/lap 的 total_cycles；第十类缺陷 2026-11-07）
      ['total_cycles', 'INTEGER'],                   // 游泳=总划水/跳绳=总跳跃/跑步=步幅周期/爬楼=总步数
      // 泳池规格 + 主观感受 + 出汗量（第十类缺陷第二轮 2026-11-07）
      ['pool_length', 'INTEGER'],                    // 池长（米）；SWOLF 的基准
      ['num_active_lengths', 'INTEGER'],             // 活跃趟数；× pool_length == distance
      ['workout_feel', 'INTEGER'],                   // 主观感受 0/25/50/75/100
      ['workout_rpe', 'INTEGER'],                    // 主观用力 1–10（Borg CR10）
      ['est_sweat_loss', 'INTEGER']                  // 估计出汗量（ml）
    ];
    for (const [name, type] of newActivityColumns) {
      try {
        this.db.exec(`ALTER TABLE activities ADD COLUMN ${name} ${type}`);
      } catch (e) {
        if (!/duplicate column name/i.test(e.message)) throw e;
      }
    }
    // 索引放在 ALTER 之后: 旧库先补 start_lat/lng 列, 再建索引
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_activities_start_geo
      ON activities(start_lat, start_lng)
    `);
    // 路线长度索引: 形状聚类先按长度比粗筛（同路线不同距离不混组）
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_activities_route_km
      ON activities(route_km)
    `);
    // 旧库首点回填: 只补 start_lat 仍为空的轨迹行; 幂等且无需 FIT 缓存。
    this.db.exec(`
      UPDATE activities
      SET start_lat = json_extract(track, '$.coords[0][0]'),
          start_lng = json_extract(track, '$.coords[0][1]')
      WHERE track IS NOT NULL
        AND json_valid(track)
        AND start_lat IS NULL
    `);

    // Create activity_laps table
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activity_laps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,         -- 分段ID（主键，自增）
        activity_id INTEGER NOT NULL,                 -- 活动ID（外键）
        lap_index INTEGER NOT NULL,                   -- 分段编号

        -- 时间数据
        duration INTEGER NOT NULL,                    -- 分段时长 = FIT total_elapsed_time（含暂停）
        cumulative_time INTEGER NOT NULL,             -- 累积时间（秒）
        moving_time INTEGER,                          -- 移动时间 = FIT total_timer_time（计时器时间）

        -- 距离和配速
        -- 时间基数同活动级：**moving_time**（计时器时间），不是 duration。
        -- 旧实现用 duration 时，活动 598287817 第 7 段（16 m / 392 s）显示 60792 s/km。
        distance REAL NOT NULL,                       -- 分段距离（米）
        average_pace REAL,                            -- 平均配速（秒/公里，计时器时间口径）
        average_pace_gap REAL,                        -- 平均坡度调整配速（秒/公里）
        best_pace REAL,                               -- 最佳配速（秒/公里）
        average_speed REAL,                           -- 平均速度（公里/小时，同上口径）
        average_moving_pace REAL,                     -- 平均移动配速（秒/公里）; 与 average_pace 同值（历史冗余列）

        -- 心率
        average_heart_rate INTEGER,                   -- 平均心率（bpm）
        max_heart_rate INTEGER,                       -- 最大心率（bpm）

        -- 爬升
        total_ascent REAL,                            -- 累计爬升（米）
        total_descent REAL,                           -- 累计下降（米）

        -- 功率
        average_power INTEGER,                        -- 平均功率（瓦）
        average_power_to_weight REAL,                 -- 平均功率体重比（瓦/公斤）
        max_power INTEGER,                            -- 最大功率（瓦）
        max_power_to_weight REAL,                     -- 最大功率体重比（瓦/公斤）

        -- 跑步动态
        average_cadence INTEGER,                      -- 平均步频（步/分钟）
        max_cadence INTEGER,                          -- 最大步频（步/分钟）
        average_stride_length REAL,                   -- 平均步幅（米）
        average_ground_contact_time REAL,             -- 平均触地时间（毫秒）
        average_gct_balance REAL,                     -- 平均触地时间平衡（%）
        average_vertical_oscillation REAL,            -- 平均垂直摆动（厘米）
        average_vertical_ratio REAL,                  -- 平均垂直步幅比（%）
        average_step_rate_loss REAL,                  -- 平均步速损失（厘米/秒）
        average_step_rate_loss_percent REAL,          -- 平均步速损失百分比（%）

        -- 坡度（%）
        avg_grade REAL,                               -- 平均坡度
        avg_pos_grade REAL,                           -- 平均正坡度（上坡）
        avg_neg_grade REAL,                           -- 平均负坡度（下坡）
        max_pos_grade REAL,                           -- 最大正坡度
        max_neg_grade REAL,                            -- 最大负坡度

        -- 区间时间（秒），JSON 数组
        -- **口径纪律（与 activities 表同一条）**：不带前缀的列只装 app 的 5 区模型结果，
        -- 可按索引跨活动/lap 聚合；设备原始数组一律进 device_* 列，仅供追溯。
        --   time_in_hr_zone    = 本地 5 区（Z1<70%/Z2<80%/Z3<87%/Z4<93%/Z5>=93% MAX_HR），
        --                        由逐秒心率按 lap 时间窗推导，长度恒为 5。
        --   time_in_power_zone = app 5 区 %FTP（Z1<65/Z2<80/Z3<90/Z4<100/Z5>=100），
        --                        由逐秒功率按 lap 时间窗推导，长度恒为 5。
        -- 设备从不写 lap 级区间数组（实测 3455/3455 lap 为空），device_* 列只为
        -- 将来真有固件写入时留出正确的落点 —— 绝不能落进上面的统一列。
        time_in_hr_zone TEXT,                          -- 心率区间秒数（本地 5 区口径，长度恒 5）
        time_in_power_zone TEXT,                       -- 功率区间秒数（app 5 区 %FTP 口径，长度恒 5）
        device_time_in_hr_zone TEXT,                   -- 设备原始心率区间秒数（不可跨 lap 聚合）
        device_time_in_power_zone TEXT,                -- 设备原始功率区间秒数（绝对瓦数边界，不可聚合）
        device_time_in_speed_zone TEXT,                -- 设备原始速度区间秒数（app 无对应模型，仅追溯）
        device_time_in_cadence_zone TEXT,              -- 设备原始步频区间秒数（app 无对应模型，仅追溯）

        -- 触发方式与时间戳
        lap_trigger TEXT,                              -- 分段触发方式（如 manual、distance、time）
        start_time DATETIME,                           -- 分段开始时间（UTC）

        -- 其他
        calories INTEGER,                             -- 热量消耗（卡路里）
        average_temperature REAL,                     -- 平均温度（摄氏度）
        total_cycles INTEGER,                         -- 总计数（游泳=本段划水次数/跳绳=本段跳跃次数）
        -- 训练角色（FIT lap intensity）：warmup/interval/recovery/rest/cooldown/active。
        -- **设备记录的计划结构**，不是按配速推断的（第十二类缺陷 2026-11-07）。
        -- 覆盖 3376/3455 lap（97.7%）；active 只表示「在计时」不表示主课。
        intensity TEXT,
        -- 泳姿（FIT lap swim_stroke）：freestyle/backstroke/breaststroke/butterfly/
        -- drill/mixed/im。**session 级恒 255（无效），只有 lap 级有真实值**
        -- （第十三类缺陷 2026-11-07）。存原始枚举，中文名属展示层。
        -- mixed 是「这一段混合了多种泳姿」，不是未知 —— 不能摊到单一泳姿上。
        swim_stroke TEXT,

        FOREIGN KEY (activity_id) REFERENCES activities(activity_id) ON DELETE CASCADE
      )
    `);

    // 为已存在的 activity_laps 表添加新列（兼容旧库）
    const newLapColumns = [
      ['avg_grade', 'REAL'], ['avg_pos_grade', 'REAL'], ['avg_neg_grade', 'REAL'], ['max_pos_grade', 'REAL'], ['max_neg_grade', 'REAL'],
      ['time_in_hr_zone', 'TEXT'], ['time_in_power_zone', 'TEXT'],
      ['device_time_in_hr_zone', 'TEXT'], ['device_time_in_power_zone', 'TEXT'],
      ['device_time_in_speed_zone', 'TEXT'], ['device_time_in_cadence_zone', 'TEXT'],
      ['lap_trigger', 'TEXT'], ['start_time', 'DATETIME'],
      ['total_cycles', 'INTEGER'],
      ['intensity', 'TEXT'],
      ['swim_stroke', 'TEXT']
    ];
    for (const [name, type] of newLapColumns) {
      try {
        this.db.exec(`ALTER TABLE activity_laps ADD COLUMN ${name} ${type}`);
      } catch (e) {
        if (!/duplicate column name/i.test(e.message)) throw e;
      }
    }

    // 丢弃**旧口径遗留列**（2026-10-27）。
    //
    // `time_in_speed_zone` / `time_in_cadence_zone` 这两列在 app 侧**没有**任何
    // 5 区模型，正确落点是 `device_*` 前缀列（设备原始数组仅供追溯）。旧 schema
    // 直接用了不带前缀的名字 —— 留着就是一个口径陷阱：下一个人看到「有
    // `time_in_speed_zone` 列」就会以为它是统一口径、按索引跨活动聚合，而设备
    // 边界方案随固件而变，聚合结果没有物理含义（与心率/功率踩过的坑同源）。
    //
    // ## 为什么不能直接 DROP
    //
    // 生产库实测 4 列（activities + activity_laps 各 2）**全部 100% NULL**，直接
    // DROP 不丢数据。但 `_initDatabase` 会对**任何**打开的库执行（包括用户从备份
    // 恢复的旧库、别人的库）—— 无条件 DROP 等于「凡是有值的旧库都静默丢数据」，
    // 而迁移本身不报错、没人会发现。所以按数据决定动作：
    //
    // - **全 NULL** → 直接 DROP（无数据可丢）
    // - **有值** → 先搬到 `device_<同名列>`（不覆盖该列已有值），再 DROP
    //
    // 这样迁移既清掉了口径陷阱，又保证了「旧库里的设备数组不会因为升级而消失」。
    // 搬运目标列此时一定存在（上面 newActivityColumns / newLapColumns 刚补过）。
    // SQLite 3.35+ 支持 DROP COLUMN；旧版本或列不存在时跳过（不阻断建库）。
    for (const table of ['activities', 'activity_laps']) {
      for (const col of ['time_in_speed_zone', 'time_in_cadence_zone']) {
        try {
          const present = this.db
            .prepare(`PRAGMA table_info(${table})`)
            .all()
            .some((c) => c.name === col);
          if (!present) continue;

          const nonNull = this.db
            .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IS NOT NULL`)
            .get().n;
          if (nonNull > 0) {
            // 保留原始设备数据: 只填空目标列，绝不覆盖已有值（目标列可能已经被
            // 回填脚本按新口径写过，覆盖就等于用旧方案污染统一列）。
            this.db
              .prepare(
                `UPDATE ${table}
                    SET device_${col} = COALESCE(device_${col}, ${col})
                  WHERE ${col} IS NOT NULL`
              )
              .run();
          }
          this.db.exec(`ALTER TABLE ${table} DROP COLUMN ${col}`);
        } catch {
          /* 列不存在 / SQLite 太旧 / 有约束引用: 保留即可, 不阻断建库 */
        }
      }
    }

    // Create indexes for laps
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_laps_activity_id
      ON activity_laps(activity_id)
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_laps_lap_index
      ON activity_laps(activity_id, lap_index)
    `);

    // activity_records: 单条活动内逐条记录（心率/步频/步幅/配速趋势）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS activity_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        activity_id INTEGER NOT NULL,
        record_index INTEGER NOT NULL,
        elapsed_sec REAL NOT NULL,
        heart_rate INTEGER,
        cadence INTEGER,
        step_length REAL,
        pace REAL,
        power INTEGER,                                -- 功率（瓦）
        altitude REAL,                                -- 海拔（米）
        temperature REAL,                             -- 逐秒温度（°C，部分设备/传感器才有）
        -- **单位必须与 fit-parser 的写入口径一致**（lengthUnit='km' /
        -- speedUnit='km/h'）：speed 是 km/h、distance 是公里。
        -- 旧注释写「米/秒」「米」，与真实数据差 3.6× / 1000× —— 这类注释错位会
        -- 让下一位读者按 m/s 写过滤条件（解耦曾因此把 0.5 km/h 当 0.5 m/s）。
        speed REAL,                                   -- 速度（公里/小时）
        distance REAL,                                -- 累计距离（公里）
        FOREIGN KEY (activity_id) REFERENCES activities(activity_id) ON DELETE CASCADE
      )
    `);
    try {
      this.db.exec('ALTER TABLE activity_records ADD COLUMN pace REAL');
    } catch (e) {
      if (!/duplicate column name/i.test(e.message)) throw e;
    }
    // 逐秒记录扩展列（功率/海拔/速度/距离）
    const newRecordColumns = [
      ['power', 'INTEGER'], ['altitude', 'REAL'], ['temperature', 'REAL'],
      ['speed', 'REAL'], ['distance', 'REAL']
    ];
    for (const [name, type] of newRecordColumns) {
      try {
        this.db.exec(`ALTER TABLE activity_records ADD COLUMN ${name} ${type}`);
      } catch (e) {
        if (!/duplicate column name/i.test(e.message)) throw e;
      }
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_records_activity_id
      ON activity_records(activity_id)
    `);

    // daily_wellness: Garmin 每日健康快照（**按天**，与当天有无训练无关）
    //
    // 为什么不能复用 activities.resting_heart_rate_fit：那个字段来自活动 FIT 的
    // user_profile 消息，**只有训练日才有值**（真实库 225/368 ≈ 61%），休息日/生病日
    // 整段空白。2026-10 的流感窗口就是因为这个盲区，导致「静息心率基线」结论无法落地。
    // 采集口径见 scripts/garmin/wellness-cdp.js，归一化见 wellness-transform.js。
    //
    // 单位：睡眠一律**秒**（与 activities.duration 同口径）；心率 bpm；HRV 毫秒。
    // 未采集到 = NULL，**不用 0 代替**（0 是有效值，如 total_steps）。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS daily_wellness (
        calendar_date TEXT PRIMARY KEY,              -- 本地日历日 YYYY-MM-DD（Garmin calendarDate）
        resting_heart_rate INTEGER,                  -- 静息心率（bpm，Garmin 当日报值）
        resting_hr_7d_avg INTEGER,                   -- 静息心率 7 日均值（趋势用这个，单日噪声大）
        min_heart_rate INTEGER,                      -- 全天最低心率
        max_heart_rate INTEGER,                      -- 全天最高心率（含训练）
        sleeping_seconds INTEGER,                    -- 睡眠时长（秒）
        sleep_score INTEGER,                         -- 睡眠综合分 0-100
        sleep_deep_seconds INTEGER,                  -- 深睡（秒）
        sleep_rem_seconds INTEGER,                   -- REM（秒）
        sleep_light_seconds INTEGER,                 -- 浅睡（秒）
        sleep_awake_seconds INTEGER,                 -- 夜间清醒（秒）
        sleep_avg_stress INTEGER,                    -- 睡眠期间平均压力
        sleep_avg_heart_rate INTEGER,                -- 睡眠期间平均心率
        sleep_spo2_avg REAL,                         -- 睡眠平均血氧（%）
        sleep_respiration_avg REAL,                  -- 睡眠平均呼吸率（次/分）
        avg_stress_level INTEGER,                    -- 全天平均压力
        max_stress_level INTEGER,                    -- 全天最高压力
        body_battery_at_wake INTEGER,                -- 起床时 Body Battery（0-100）
        body_battery_lowest INTEGER,                 -- 全天最低
        body_battery_highest INTEGER,                -- 全天最高
        total_steps INTEGER,                         -- 全天步数
        total_distance_meters INTEGER,               -- 全天移动距离（米）
        active_kilocalories INTEGER,                 -- 活动消耗（kcal）
        hrv_last_night_avg INTEGER,                  -- 昨夜 HRV 均值（ms）
        hrv_weekly_avg INTEGER,                      -- HRV 周均值（ms）
        hrv_last_night_5min_high INTEGER,            -- 昨夜 5 分钟最高 HRV（ms）
        hrv_status TEXT,                             -- BALANCED / LOW / UNBALANCED / HIGH
        hrv_baseline_low INTEGER,                    -- 个人基线区间下界（ms）
        hrv_baseline_high INTEGER,                   -- 个人基线区间上界（ms）
        hrv_feedback TEXT,                           -- Garmin 反馈短语（英文枚举）
        source TEXT NOT NULL DEFAULT 'garmin-cdp',   -- 采集通道
        fetched_at TEXT NOT NULL                     -- 采集时刻（ISO 8601）
      )
    `);
  }

  upsertActivity(activityData) {
    const columns = Object.keys(activityData);
    const placeholders = columns.map(() => '?').join(', ');
    const values = columns.map(col => activityData[col]);

    const updateCols = columns.filter(col => col !== 'activity_id');
    const updateClause = updateCols.map(col => `${col} = excluded.${col}`).join(', ');

    const query = `
      INSERT INTO activities (${columns.join(', ')})
      VALUES (${placeholders})
      ON CONFLICT(activity_id) DO UPDATE SET
        ${updateClause},
        updated_at = CURRENT_TIMESTAMP
    `;

    const stmt = this.db.prepare(query);
    stmt.run(...values);
  }

  /**
   * 只更新指定字段（不整体 upsert），用于回填场景。
   * patch: { column: value }。列名经 PRAGMA 白名单校验, 非 activities 表
   * 实际列一律忽略 —— 防止拼接任意列名 (原实现无校验, 与其 JSDoc 声明不符)。
   * @returns {{ updated: string[], rejected: string[] }}
   */
  updateActivityFields(activityId, patch) {
    if (!patch || typeof patch !== 'object') return { updated: [], rejected: [] };
    const allowed = this._activityColumns();
    const cols = Object.keys(patch).filter(c => allowed.has(c));
    const rejected = Object.keys(patch).filter(c => !allowed.has(c));
    if (rejected.length > 0) {
      console.warn(
        `[db-manager] updateActivityFields 忽略非 activities 列: ${rejected.join(', ')}`
      );
    }
    if (cols.length === 0) return { updated: [], rejected };
    const setClause = cols.map(c => `${c} = ?`).join(', ');
    const stmt = this.db.prepare(
      `UPDATE activities SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE activity_id = ?`
    );
    stmt.run(...cols.map(c => patch[c]), activityId);
    return { updated: cols, rejected };
  }

  /** activities 表实际列名集合 (缓存)。 */
  _activityColumns() {
    if (!this._activityColsCache) {
      const rows = this.db.prepare('PRAGMA table_info(activities)').all();
      this._activityColsCache = new Set(rows.map(r => r.name));
    }
    return this._activityColsCache;
  }

  /**
   * 按 `lap_index` 只更新**指定列**（回填专用）。
   *
   * 为什么不复用 `insertLaps`：那是「先 DELETE 再整体 INSERT」，拿解析结果
   * 覆盖库里的 lap。解析器不产出的列会被写成 NULL —— 对已有 3455 段真实数据
   * 的库风险太大。本方法只动传入的列，幂等且不碰其它字段。
   *
   * @param {number} activityId
   * @param {Array<{lap_index:number}>} laps
   * @param {string[]} columns 要更新的列名（必须来自白名单，防止拼 SQL 注入）
   * @returns {number} 实际更新的 lap 段数
   */
  updateLapFields(activityId, laps, columns) {
    if (!Array.isArray(laps) || laps.length === 0) return 0;
    if (!Array.isArray(columns) || columns.length === 0) return 0;
    // 列名白名单：只允许已知的 lap 列，杜绝把外部字符串拼进 SQL。
    const allowed = new Set(this._lapColumns());
    const cols = columns.filter((c) => allowed.has(c));
    if (cols.length === 0) return 0;
    const setClause = cols.map((c) => `${c} = ?`).join(', ');
    const stmt = this.db.prepare(
      `UPDATE activity_laps SET ${setClause} WHERE activity_id = ? AND lap_index = ?`
    );
    let n = 0;
    const tx = this.db.transaction((rows) => {
      for (const lap of rows) {
        // 至少有一列非空才更新，否则纯属空转。
        if (!cols.some((c) => lap[c] != null)) continue;
        const values = cols.map((c) => lap[c] ?? null);
        const r = stmt.run(...values, activityId, lap.lap_index);
        n += r.changes;
      }
    });
    tx(laps);
    return n;
  }

  /** activity_laps 表实际列名集合 (缓存)。 */
  _lapColumns() {
    if (!this._lapColsCache) {
      const rows = this.db.prepare('PRAGMA table_info(activity_laps)').all();
      this._lapColsCache = new Set(rows.map((r) => r.name));
    }
    return this._lapColsCache;
  }

  /**
   * 按 `lap_index` 只更新 `total_cycles` 一列（回填专用，保留旧签名）。
   *
   * @deprecated 用 `updateLapFields(activityId, laps, ['total_cycles'])`。
   */
  updateLapCycles(activityId, laps) {
    if (!Array.isArray(laps) || laps.length === 0) return 0;
    const stmt = this.db.prepare(
      'UPDATE activity_laps SET total_cycles = ? WHERE activity_id = ? AND lap_index = ?'
    );
    let n = 0;
    const tx = this.db.transaction((rows) => {
      for (const lap of rows) {
        if (lap.total_cycles == null || lap.total_cycles <= 0) continue;
        const r = stmt.run(lap.total_cycles, activityId, lap.lap_index);
        n += r.changes;
      }
    });
    tx(laps);
    return n;
  }

  insertLaps(activityId, lapsData) {
    // DELETE 与 INSERT 必须在同一事务内 —— 否则插入失败时回滚不回删除,
    // 导致该活动原有 laps 被永久清空 (静默数据丢失)。
    const deleteStmt = this.db.prepare('DELETE FROM activity_laps WHERE activity_id = ?');
    if (!lapsData || lapsData.length === 0) {
      deleteStmt.run(activityId);
      return;
    }

    // 列集合必须取**所有** lap 的键并集, 不能只看 lapsData[0]。
    //
    // 真实缺陷 (2026-10-27): 解析器对每个 lap 只写「该 lap 有值的字段」, 所以
    // 首个 lap 常常缺键 —— 例如 `599287904` / `614598589` 的 lap 0 是 26/28 秒的
    // 起步碎片 (`avg_cadence: 0` → `average_cadence` 不写、`total_distance: 0` →
    // `average_speed`/`average_pace` 不写), 而 lap 1..27 全都有。旧实现取
    // `Object.keys(lapsData[0])` 拼 INSERT 列, 于是**后面 14 个 lap 的配速/速度/
    // 步频被静默丢弃** (实测这两条活动在库里这些列 100% NULL)。
    //
    // 反向不会出问题: lap 0 有、后面 lap 没有的键在 bind 时得到 `undefined`,
    // better-sqlite3 把 `undefined` 绑成 NULL —— 语义正确 (「该 lap 没有这个值」)。
    const columns = [];
    const seen = new Set();
    for (const lap of lapsData) {
      for (const key of Object.keys(lap)) {
        if (!seen.has(key)) {
          seen.add(key);
          columns.push(key);
        }
      }
    }
    const placeholders = columns.map(() => '?').join(', ');

    const insertStmt = this.db.prepare(`
      INSERT INTO activity_laps (${columns.join(', ')})
      VALUES (${placeholders})
    `);

    const replaceMany = this.db.transaction((laps) => {
      deleteStmt.run(activityId);
      for (const lap of laps) {
        const values = columns.map(col => lap[col]);
        insertStmt.run(...values);
      }
    });

    replaceMany(lapsData);
  }

  insertActivityRecords(activityId, recordsData) {
    // 同 insertLaps: 删除与插入同事务, 防插入失败导致原有逐秒记录被清空。
    const deleteStmt = this.db.prepare('DELETE FROM activity_records WHERE activity_id = ?');
    if (!recordsData || recordsData.length === 0) {
      deleteStmt.run(activityId);
      return;
    }

    const columns = ['activity_id', 'record_index', 'elapsed_sec', 'heart_rate', 'cadence', 'step_length', 'pace', 'power', 'altitude', 'temperature', 'speed', 'distance'];
    const placeholders = columns.map(() => '?').join(', ');
    const insertStmt = this.db.prepare(`
      INSERT INTO activity_records (${columns.join(', ')})
      VALUES (${placeholders})
    `);

    const insertMany = this.db.transaction((rows) => {
      deleteStmt.run(activityId);
      for (const row of rows) {
        insertStmt.run(
          row.activity_id,
          row.record_index,
          row.elapsed_sec,
          row.heart_rate ?? null,
          row.cadence ?? null,
          row.step_length ?? null,
          row.pace ?? null,
          row.power ?? null,
          row.altitude ?? null,
          row.temperature ?? null,
          row.speed ?? null,
          row.distance ?? null
        );
      }
    });

    insertMany(recordsData);
  }

  getActivity(activityId) {
    const stmt = this.db.prepare('SELECT * FROM activities WHERE activity_id = ?');
    return stmt.get(activityId);
  }

  getAllActivityIds() {
    const stmt = this.db.prepare('SELECT activity_id FROM activities ORDER BY start_time DESC');
    return stmt.all().map(row => row.activity_id);
  }

  getActivityCount() {
    const stmt = this.db.prepare('SELECT COUNT(*) as count FROM activities');
    return stmt.get().count;
  }

  /**
   * 批量 upsert 每日健康快照。以 `calendar_date` 为主键，重复采集会覆盖旧值
   * （Garmin 会回填/修正最近几天的睡眠与 HRV，覆盖是正确行为）。
   *
   * 只写入**表里声明过**的列，未知键直接忽略 —— 与 `upsertActivity` 的自由拼接不同：
   * 健康数据来自外部 JSON，键名不可控，白名单比「按对象键拼 SQL」安全。
   *
   * @param {object[]} rows normalizeDailyWellness() 的返回值
   * @returns {number} 写入行数
   */
  upsertDailyWellness(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return 0;

    const columns = [
      'calendar_date',
      'resting_heart_rate', 'resting_hr_7d_avg', 'min_heart_rate', 'max_heart_rate',
      'sleeping_seconds', 'sleep_score', 'sleep_deep_seconds', 'sleep_rem_seconds',
      'sleep_light_seconds', 'sleep_awake_seconds', 'sleep_avg_stress',
      'sleep_avg_heart_rate', 'sleep_spo2_avg', 'sleep_respiration_avg',
      'avg_stress_level', 'max_stress_level',
      'body_battery_at_wake', 'body_battery_lowest', 'body_battery_highest',
      'total_steps', 'total_distance_meters', 'active_kilocalories',
      'hrv_last_night_avg', 'hrv_weekly_avg', 'hrv_last_night_5min_high',
      'hrv_status', 'hrv_baseline_low', 'hrv_baseline_high', 'hrv_feedback',
      'source', 'fetched_at',
    ];

    const placeholders = columns.map(() => '?').join(', ');
    const updateClause = columns
      .filter((c) => c !== 'calendar_date')
      .map((c) => `${c} = excluded.${c}`)
      .join(', ');

    const stmt = this.db.prepare(`
      INSERT INTO daily_wellness (${columns.join(', ')})
      VALUES (${placeholders})
      ON CONFLICT(calendar_date) DO UPDATE SET ${updateClause}
    `);

    let written = 0;
    const insertMany = this.db.transaction((items) => {
      for (const row of items) {
        if (!row || !row.calendar_date) continue;
        const values = columns.map((c) => (row[c] === undefined ? null : row[c]));
        stmt.run(...values);
        written++;
      }
    });
    insertMany(rows);
    return written;
  }

  /** 读取 [startDate, endDate] 内的健康快照，按日期正序。 */
  getDailyWellnessRange(startDate, endDate) {
    return this.db
      .prepare(
        `SELECT * FROM daily_wellness
         WHERE calendar_date >= ? AND calendar_date <= ?
         ORDER BY calendar_date`
      )
      .all(startDate, endDate);
  }

  close() {
    this.db.close();
  }

  /**
   * 本代码**声明的**列集合（`CREATE TABLE` + `newActivityColumns`/`newLapColumns`
   * 迁移合并后的结果），来自真实建表路径而非文本解析。
   *
   * 用途：检测**生产库落后于代码**。`_initDatabase` 只在 `DatabaseManager` 打开
   * 库时补列，而有些脚本/回填直接用 `better-sqlite3` 打开同一个库 —— 那些路径
   * 永远不会触发迁移。于是会出现「代码里写 `device_time_in_speed_zone`、库里
   * 只有旧列 `time_in_speed_zone`」这种漂移，而**读写两侧都不报错**：
   * `upsertActivity` 按对象键拼 SQL，写到不存在的列才炸，没写到的列只是静默缺失。
   *
   * @param {'activities'|'activity_laps'} table
   * @returns {string[]} 列名（顺序同建表顺序）
   */
  static declaredColumns(table) {
    if (table !== 'activities' && table !== 'activity_laps') {
      throw new Error(`declaredColumns: 未知表 ${table}`);
    }
    // 内存库走同一条建表+迁移路径 → 得到的就是「新库应有的列」。
    const probe = new DatabaseManager(':memory:');
    try {
      return probe.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name);
    } finally {
      probe.close();
    }
  }
}

module.exports = DatabaseManager;
