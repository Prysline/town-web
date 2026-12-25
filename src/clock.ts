// The town's calendar day. TOWN 1.40 runs on Japan time.
export const townDay = (now: number) => new Date(now + 9 * 3_600_000).toISOString().slice(0, 10);

// Dining-hall meals and take-away meals share one wait.
export const mealInterval = 30 * 60_000;
