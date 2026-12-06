// New Garmin fields require review before appearing in compact responses.
// Exact dates, activity IDs and the health measurements themselves remain personal.
const containers = new Set(`
  data items chunks values entries activities summaries dailySummaries summary stats activityType
  dailySleepDTO sleepScores overall dailyStress heartRate heartRateValues heartRateZones
  hrvSummary weeklyAvg baseline bodyBattery bodyBatteryValuesArray bodyBatteryStatList
  dailySpO2 dailySpo2 sleepLevels sleepMovement dailyWeightSummaries dateWeightList
  weightSummaries userData userSleep goals hydration dailyHydration wellnessActivities
  workouts workoutSegments workoutSteps nutrition dailyTotals nutrients cycleSummary
  periodSummary sleepScore feedback restingHeartRateValues dailyValues dailySummary zones sportHeartRateZones
  userProfile userSleepData dailySleepScores dailyStressDTO bodyBatteryValues weightGoal nutritionSummary
`.trim().split(/\s+/));

const measures = new Set(`
  steps totalSteps dailyStepGoal averageSteps floorsAscended floorsDescended distance totalDistanceMeters
  distanceInMeters duration durationInSeconds movingDuration elapsedDuration elevationGain elevationLoss
  calories activeKilocalories bmrKilocalories totalKilocalories consumedKilocalories averageHR maxHR
  minHeartRate maxHeartRate averageHeartRate restingHeartRate lastSevenDaysAvgRestingHeartRate
  currentDayRestingHeartRate minRestingHeartRate maxRestingHeartRate avgStressLevel maxStressLevel
  overallStressLevel stressLevel stressDuration restStressDuration lowStressDuration mediumStressDuration
  highStressDuration sleepTimeSeconds napTimeSeconds unmeasurableSleepSeconds deepSleepSeconds
  lightSleepSeconds remSleepSeconds awakeSleepSeconds awakeCount score value min max average
  lastNightAvg lastNight5MinHigh lowUpper balancedLow balancedUpper averageSpO2 lowestSpO2
  averageSpO2Value lowestSpO2Value averageSleepingSpO2 averageRespirationValue
  charged drained bodyBatteryHighestValue bodyBatteryLowestValue bodyBatteryMostRecentValue
  weight weightInGrams weightAverage bodyFat bodyWater bmi boneMass muscleMass metabolicAge
  fitnessAge chronologicalAge achievableFitnessAge vo2Max vo2MaxValue goal goalValue
  valueInML goalInML sweatLossInML totalIntakeInML hydrationAmountInML
  protein fat carbs carbohydrates fiber sodium sugar totalCalories cycleLength dayInCycle
  periodLength startHR endHR zoneNumber zoneFloor zoneCeiling zoneLowBoundary zoneHighBoundary
  speed averageSpeed maxSpeed averageRunningCadenceInStepsPerMinute averageBikingCadenceInRevPerMinute
  moderateIntensityMinutes vigorousIntensityMinutes intensityMinutesGoal stepOrder iterations
`.trim().split(/\s+/));
const dates = new Set(['date', 'calendarDate', 'startDate', 'endDate', 'summaryDate', 'sleepDate']);
const labels: Record<string, ReadonlySet<string>> = {
  typeKey: new Set(['running', 'cycling', 'walking', 'swimming', 'hiking', 'strength_training', 'other']),
  measurementSystem: new Set(['metric', 'statute', 'nautical']),
};
const MAX_KEYS = 24, MAX_ITEMS = 3, MAX_DEPTH = 4;
export const MAX_SUMMARY_ITEMS = MAX_ITEMS;

export interface Projection { [key: string]: Projection | null }
export function projection(paths: string[] | undefined) {
  if (!paths?.length) return undefined;
  const root: Projection = Object.create(null);
  for (const path of paths) {
    const segments = path.split('.');
    let node = root;
    for (const [index, key] of segments.entries()) {
      if (node[key] === null) break;
      if (index === segments.length - 1) node[key] = null;
      else node = node[key] ??= Object.create(null);
    }
  }
  return root;
}

export function selectRaw(value: any, fields?: Projection | null): any {
  if (!fields || value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(row => selectRaw(row, fields));
  const result = Object.create(null);
  for (const [key, children] of Object.entries(fields)) {
    if (Object.hasOwn(value, key)) result[key] = selectRaw(value[key], children);
  }
  return result;
}

function safeScalar(key: string, value: unknown) {
  if (value === null) return null;
  if (key === 'activityId') {
    if (typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value)) return value;
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  }
  if (dates.has(key) && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (Object.hasOwn(labels, key) && typeof value === 'string' && labels[key].has(value)) return value;
  if ((measures.has(key) || containers.has(key)) && typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

export function summarize(value: any, depth = 0, fields?: Projection | null, parent = 'data'): any {
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return { count: value.length };
    const items = value.slice(0, MAX_ITEMS).map(item => summarize(item, depth + 1, fields, parent));
    return { count: value.length, items, ...(value.length > MAX_ITEMS ? { omitted_count: value.length - MAX_ITEMS } : {}) };
  }
  if (!value || typeof value !== 'object') return safeScalar(parent, value) ?? null;

  const result = Object.create(null);
  let kept = 0, eligible = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key) || (fields && !Object.hasOwn(fields, key))) continue;
    const item = value[key];
    const nested = item !== null && typeof item === 'object';
    if (nested ? !containers.has(key) : !(measures.has(key) || containers.has(key) || dates.has(key) || key === 'activityId' || Object.hasOwn(labels, key))) continue;
    const scalar = nested ? undefined : safeScalar(key, item);
    if (!nested && scalar === undefined) continue;
    eligible++;
    if (kept >= MAX_KEYS || depth >= MAX_DEPTH) continue;
    result[key] = nested ? summarize(item, depth + 1, fields?.[key], key) : scalar;
    kept++;
  }
  if (depth >= MAX_DEPTH) return { type: 'object', field_count: eligible };
  if (eligible > kept) result.omitted_field_count = eligible - kept;
  return { ...result };
}
