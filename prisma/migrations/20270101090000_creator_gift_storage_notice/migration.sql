-- CreateTable
CREATE TABLE "CreatorGiftCampaign" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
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

    CONSTRAINT "CreatorGiftCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamCreatorGift" (
    "teamId" TEXT NOT NULL,
    "teamCreatedAt" TIMESTAMP(3) NOT NULL,
    "campaignId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamCreatorGift_pkey" PRIMARY KEY ("teamId")
);

-- CreateTable
CREATE TABLE "TeamStorageNotice" (
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "shownAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamStorageNotice_pkey" PRIMARY KEY ("teamId","userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CreatorGiftCampaign_batchId_key" ON "CreatorGiftCampaign"("batchId");

-- CreateIndex
CREATE INDEX "TeamCreatorGift_campaignId_idx" ON "TeamCreatorGift"("campaignId");

-- AddForeignKey
ALTER TABLE "TeamCreatorGift" ADD CONSTRAINT "TeamCreatorGift_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamCreatorGift" ADD CONSTRAINT "TeamCreatorGift_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "CreatorGiftCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamStorageNotice" ADD CONSTRAINT "TeamStorageNotice_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
