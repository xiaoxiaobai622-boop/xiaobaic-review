ALTER TABLE "Project" ADD COLUMN "isSystemSample" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Project_teamId_isSystemSample_idx" ON "Project"("teamId", "isSystemSample");
