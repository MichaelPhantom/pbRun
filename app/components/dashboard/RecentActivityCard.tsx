import Link from "next/link";
import type { Activity } from "@/app/lib/types";
import { formatDistance, formatDuration, formatPaceShort, formatListDateTime } from "@/app/lib/format";
import { activityTypeLabel, isInformativeTypeValue, isRunningType, isSwimmingType, needsTypeBadge } from "@/app/lib/sport";
import { effectiveTimeSec, paceSecPer100m, formatPacePer100m, speedKmh } from "@/app/lib/pace";
import { typeMetricsOf } from "@/app/lib/type-metrics";
import { formatTrainingEffect, TRAINING_EFFECT_LABEL } from "@/app/lib/training-effect";
import { activityDetailPath } from "@/app/lib/routes";

/** 仪表盘「最近活动」紧凑卡 (server component)。 */
export function RecentActivityCard({ activity }: { activity: Activity }) {
  const running = isRunningType(activity.activity_type);
  // 游泳的配速语言是秒/100m（与详情页/AI 数据块同一来源 `pace.paceSecPer100m`）。
  // 首页这张卡此前对游泳只显示「时长 + 类型徽标」，用户看不出游得多快。
  const swimPace100 = isSwimmingType(activity.activity_type)
    ? formatPacePer100m(
        paceSecPer100m(speedKmh(activity.distance, effectiveTimeSec(activity)) ?? activity.average_speed),
      )
    : null;
  // 无名称时按运动类型兜底 —— 库里同时有篮球/游泳/力量训练，一律写「跑步」是错的。
  const name =
    activity.name ||
    `${activityTypeLabel(activity.activity_type)} ${formatListDateTime(activity.start_time_local ?? activity.start_time)}`;
  // 时长走唯一口径（计时器时间优先，见 `app/lib/pace.ts`）。
  // `??` 不行：`moving_time = 0`（设备未写 timer time）会被当成有值，显示 `0:00`。
  const duration = effectiveTimeSec(activity);
  const km = activity.distance != null ? Number(activity.distance) : null;
  // 类型专属核心指标（楼层 / 总次数）。派生规则唯一来源
  // `app/lib/type-metrics.ts` —— 与 `/list` 卡片、详情页共用同一份。
  //
  // 首页此前对非跑步活动只有「时长 + 类型徽标 + 心率」：爬楼 30 条
  // （distance 全 0、training_load 全 null）在首页卡片上几乎是个空壳。
  // 楼层只对爬楼派生、总次数只对语义已确认类型展示，两条门控都在模块内。
  const typeMetrics = typeMetricsOf(activity);
  // 训练效果（TE）—— 与 `/list` 卡片、详情页共用 `app/lib/training-effect.ts`。
  // 非跑步活动 `training_load` 全为 NULL，TE 是它们唯一的强度量化手段。
  const trainingEffect = formatTrainingEffect(activity.total_training_effect);

  return (
    <Link
      href={activityDetailPath(activity.activity_id)}
      className="card-hover group relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-xl border border-border bg-surface p-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="line-clamp-1 min-w-0 text-sm font-medium text-fg">{name}</h3>
        <time
          className="shrink-0 text-[11px] text-fg-muted"
          dateTime={activity.start_time_local ?? activity.start_time ?? undefined}
        >
          {formatListDateTime(activity.start_time_local ?? activity.start_time)}
        </time>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        {/*
          距离三态必须分开（真实库 107/386 条活动 `distance = 0`）：
          - `null` → `--`（数据缺失，用户需要知道没同步到）
          - `0` → 不渲染（力量训练按组、爬楼按层、HIIT/跳绳按次，本来就没有
            距离语义；`formatDistance(0)` 会输出「0.00 km」，读起来像异常数据）
          - `> 0` → 正常里程
        */}
        {km == null ? (
          <span className="tnum text-lg font-semibold text-fg">--</span>
        ) : km > 0 ? (
          <span className="tnum text-lg font-semibold text-fg">{formatDistance(km)}</span>
        ) : null}
        <span className="tnum text-xs text-fg-secondary">
          {formatDuration(duration)}
          {/* 配速只对跑步有意义: 游泳/篮球的 average_pace 不是跑步配速 */}
          {running && ` · ${formatPaceShort(activity.average_pace)}`}
          {/* 游泳换成本行话的秒/100m（不是秒/公里 —— 量级差 10 倍）。 */}
          {!running && swimPace100 && ` · ${swimPace100}/100m`}
        </span>
        {/* 徽标走 `needsTypeBadge`（不能写 `!running`）：田径场/跑步机属于跑步口径，
            旧条件会让这 14 条活动在首页卡片上完全没有类型标识。 */}
        {needsTypeBadge(activity.activity_type) && (
          <span className="rounded-md bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-fg-secondary">
            {activityTypeLabel(activity.activity_type)}
          </span>
        )}
        {/* 第三十三类：`running` 也可能带更具体的子类型（真实库 543568996 田径场 /
            549890376 跑步机）。与 `/list` 卡片、详情页徽标同一份判定
            `isInformativeTypeValue`，三处消费面不许只修两处。 */}
        {activity.sub_sport_type && isInformativeTypeValue(activity.sub_sport_type, activity.activity_type) && (
          <span className="rounded-md bg-[var(--surface-2)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-fg-secondary">
            {activity.sub_sport_type}
          </span>
        )}
      </div>
      {(activity.vdot_value != null ||
        activity.training_load != null ||
        activity.average_heart_rate != null ||
        trainingEffect != null ||
        typeMetrics.floorsText != null ||
        typeMetrics.cycles != null ||
        typeMetrics.workingSets != null) && (
        <div className="flex flex-wrap gap-3 text-[11px] text-fg-secondary">
          {/* VDOT 是跑步跑力指标: 非跑步活动即使 DB 里残留了值也不展示
              (详情页同样按 running 门控「即时跑力」)。 */}
          {running && activity.vdot_value != null && (
            <span>
              VDOT <span className="tnum font-medium text-fg-secondary">{activity.vdot_value.toFixed(1)}</span>
            </span>
          )}
          {activity.training_load != null && (
            <span>
              负荷 <span className="tnum font-medium text-fg-secondary">{activity.training_load.toFixed(1)}</span>
            </span>
          )}
          {activity.average_heart_rate != null && (
            <span>
              心率 <span className="tnum font-medium text-fg-secondary">{Math.round(activity.average_heart_rate)}</span>
            </span>
          )}
          {/* 训练效果（TE）—— 非跑步活动唯一的强度量化手段（`training_load` 全 NULL）。
              `TE = 0` 是有效值，门控在 `formatTrainingEffect` 内用 `!= null`。 */}
          {trainingEffect != null && (
            <span>
              {TRAINING_EFFECT_LABEL} <span className="tnum font-medium text-fg-secondary">{trainingEffect}</span>
            </span>
          )}
          {/* 类型专属核心指标（楼层 / 总次数）—— 非跑步活动的「这项运动练了什么」。 */}
          {typeMetrics.floorsText != null && (
            <span className="font-medium text-fg-secondary">{typeMetrics.floorsText}</span>
          )}
          {typeMetrics.cycles != null && typeMetrics.cyclesLabel != null && (
            <span>
              <span className="tnum font-medium text-fg-secondary">{typeMetrics.cycles}</span>{' '}
              {typeMetrics.cyclesLabel.unit}
            </span>
          )}
          {/* 力量课有效组数（来自 workout_steps 的组结构，不是 total_cycles）。 */}
          {typeMetrics.workingSets != null && (
            <span>
              <span className="tnum font-medium text-fg-secondary">{typeMetrics.workingSets}</span> 组
            </span>
          )}
        </div>
      )}
      <span className="mt-0.5 text-[10px] font-medium text-[var(--brand-text)]">
        查看详情 · AI 复盘 →
      </span>
    </Link>
  );
}

export default RecentActivityCard;
