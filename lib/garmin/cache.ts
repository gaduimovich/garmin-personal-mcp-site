// Only these endpoints have a reviewed compact storage representation.
// Unrecognized envelopes and detailed health endpoints stay request-local.
import { isSummaryContainer, safeScalar } from './output';

export const trendAliases: Record<string, string[]> = {
  steps: ['steps', 'totalSteps'],
  distance_meters: ['distance_meters', 'totalDistanceMeters', 'totalDistance'],
  total_calories: ['totalCalories', 'totalKilocalories', 'totalCaloriesBurned'],
  active_calories: ['activeCalories', 'activeKilocalories'],
  resting_heart_rate: ['restingHeartRate', 'restingHeartRateInBeatsPerMinute'],
  average_stress: ['averageStress', 'averageStressLevel'],
  body_battery: ['bodyBattery', 'bodyBatteryLevel'],
  moderate_intensity_minutes: ['moderateIntensityMinutes'],
  vigorous_intensity_minutes: ['vigorousIntensityMinutes'],
};

const daily = new Set([...Object.values(trendAliases).flat(), 'dailyStepGoal', 'floorsAscended', 'floorsDescended', 'bmrKilocalories']);
const steps = new Set(['steps', 'totalSteps', 'dailyStepGoal', 'averageSteps', 'distance', 'totalDistanceMeters', 'value', 'goal']);
const activities = new Set(['distance', 'duration', 'elapsedDuration', 'movingDuration', 'elevationGain', 'elevationLoss', 'calories', 'averageHR', 'maxHR', 'averageSpeed', 'maxSpeed']);

const measures = { daily, steps, activities };
type CacheKind = keyof typeof measures;

export function compactCacheKind(path: string): CacheKind | undefined {
  if (path === '/usersummary-service/v2/dailysummaries') return 'daily';
  if (path.startsWith('/usersummary-service/stats/steps/daily/')) return 'steps';
  if (path === '/activitylist-service/activities/search/activities') return 'activities';
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const wrappers = ['activities', 'activityList', 'dailySummaries', 'summaries', 'daily', 'items', 'results', 'data'];

function projectRow(value: unknown, kind: CacheKind) {
  if (!record(value) || wrappers.some(key => Array.isArray(value[key]))) return undefined;
  const row: Record<string, unknown> = {};
  for (const key of measures[kind]) {
    const item = value[key];
    if (typeof item === 'number' && Number.isFinite(item)) row[key] = item;
  }
  for (const key of ['date', 'calendarDate', 'summaryDate']) {
    const item = safeScalar(key, value[key]);
    if (typeof item === 'string') row[key] = item;
  }
  if (kind === 'activities') {
    const id = safeScalar('activityId', value.activityId);
    if (id != null) row.activityId = id;
    if (record(value.activityType)) {
      const type = safeScalar('typeKey', value.activityType.typeKey);
      if (type != null) row.activityType = { typeKey: type };
    }
  }
  // If the regular summary has additional usable data, serve it in memory.
  // A projected cache hit must not silently lose fields needed by a caller.
  for (const [key, item] of Object.entries(value)) {
    if (item == null || Object.hasOwn(row, key)) continue;
    if (typeof item === 'object' ? isSummaryContainer(key) : safeScalar(key, item) !== undefined) return undefined;
  }
  return Object.keys(row).length ? row : undefined;
}

export function projectCompactResponse(value: unknown, kind: CacheKind): unknown {
  const wrapper = record(value) ? wrappers.filter(key => Array.isArray(value[key])) : [];
  if (wrapper.length && (!record(value) || Object.keys(value).length !== 1)) return undefined;
  const list = record(value) && wrapper.length ? value[wrapper[0]] : value;
  if (!Array.isArray(list)) return projectRow(value, kind);
  if (list.length > (kind === 'activities' ? 100 : 366)) return undefined;
  const projected = [];
  for (const item of list) {
    const row = projectRow(item, kind);
    if (!row) return undefined;
    projected.push(row);
  }
  return wrapper.length ? { [wrapper[0]]: projected } : projected;
}
