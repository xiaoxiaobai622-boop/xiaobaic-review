-- Independent from the subscription, manual features and quota records.
BEGIN;
CREATE TABLE "BetaGiftCampaign" (
  "id" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "cutoffAt" TIMESTAMP(3) NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "manifestSha256" TEXT NOT NULL,
  "issuedCount" INTEGER NOT NULL,
  "actor" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "rolledBackAt" TIMESTAMP(3),
  "rollbackActor" TEXT,
  "rollbackReason" TEXT,
  CONSTRAINT "BetaGiftCampaign_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BetaGiftCampaign_once" CHECK ("id" = 'beta-launch-v1'),
  CONSTRAINT "BetaGiftCampaign_window" CHECK ("cutoffAt" <= "startsAt" AND "expiresAt" > "startsAt" AND "issuedCount" >= 0)
);
CREATE UNIQUE INDEX "BetaGiftCampaign_batchId_key" ON "BetaGiftCampaign"("batchId");

CREATE TABLE "TeamBetaGift" (
  "teamId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "teamCreatedAt" TIMESTAMP(3) NOT NULL,
  "basis" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "revokedBy" TEXT,
  "revokeReason" TEXT,
  CONSTRAINT "TeamBetaGift_pkey" PRIMARY KEY ("teamId"),
  CONSTRAINT "TeamBetaGift_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TeamBetaGift_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "BetaGiftCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "TeamBetaGift_campaignId_idx" ON "TeamBetaGift"("campaignId");
COMMIT;
