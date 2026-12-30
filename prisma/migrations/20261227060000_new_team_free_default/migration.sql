-- Existing teams, quotas and grants must remain untouched.
ALTER TABLE "Team" ALTER COLUMN "subscriptionPlan" SET DEFAULT 'FREE';
