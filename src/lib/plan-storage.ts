import type { DisplayPlan } from './team-entitlements'

// Plan allowances are binary GiB. TeamQuota rows retain the historical
// allocation and the independent limits for seats, projects and videos.
export const PLAN_STORAGE_GB = {
  FREE: 5,
  CREATOR: 30,
  ENTERPRISE: 1024,
} as const satisfies Record<DisplayPlan, number>
