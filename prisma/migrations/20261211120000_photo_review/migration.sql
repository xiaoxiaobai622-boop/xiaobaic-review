BEGIN;

-- CreateEnum
CREATE TYPE "PhotoStatus" AS ENUM ('UPLOADING', 'PROCESSING', 'READY', 'ERROR', 'ROLLED_BACK');

-- DropForeignKey
ALTER TABLE "Photo" DROP CONSTRAINT "Photo_albumId_fkey";

-- AlterTable
ALTER TABLE "PhotoAlbum" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Photo" ADD COLUMN     "approved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "name" TEXT,
ADD COLUMN     "previewSize" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "processingError" TEXT,
ADD COLUMN     "projectId" TEXT,
ADD COLUMN     "reviewStatus" "VideoReviewStatus",
ADD COLUMN     "status" "PhotoStatus" NOT NULL DEFAULT 'UPLOADING',
ADD COLUMN     "thumbnailSize" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "uploadProgress" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "versionLabel" TEXT NOT NULL DEFAULT 'v1',
ALTER COLUMN "albumId" DROP NOT NULL;

-- Reserve each original base name before assigning numbered duplicates, so that
-- e.g. two "Portrait" uploads cannot steal a real "Portrait (2)" name.
CREATE TEMP TABLE "_photo_names" ON COMMIT DROP AS
SELECT p."id", a."projectId",
       COALESCE(NULLIF(regexp_replace(COALESCE(NULLIF(p."originalFileName", ''), p."fileName"), '[.][^.]+$', ''), ''), p."fileName") AS base,
       p."createdAt"
FROM "Photo" p JOIN "PhotoAlbum" a ON a."id" = p."albumId";

WITH first_photos AS (
  SELECT DISTINCT ON ("projectId", base) "id", base
  FROM "_photo_names" ORDER BY "projectId", base, "createdAt", "id"
)
UPDATE "Photo" p SET "projectId" = n."projectId",
    "name" = f.base,
    "status" = CASE
      WHEN p."fileType" LIKE 'INVALID - %' THEN 'ERROR'
      WHEN p."uploadCompletedAt" IS NULL THEN 'UPLOADING'
      WHEN p."thumbnailPath" IS NOT NULL THEN 'READY'
      ELSE 'PROCESSING' END::"PhotoStatus",
    "uploadProgress" = CASE WHEN p."uploadCompletedAt" IS NULL THEN 0 ELSE 100 END
FROM "_photo_names" n LEFT JOIN first_photos f ON f."id" = n."id"
WHERE p."id" = n."id";

CREATE INDEX "_photo_name_assignment" ON "Photo" ("projectId", "name");
DO $$
DECLARE
    row RECORD;
    suffix INTEGER;
    candidate TEXT;
    last_project TEXT;
    last_base TEXT;
BEGIN
    FOR row IN SELECT n.* FROM "_photo_names" n JOIN "Photo" p USING ("id")
      WHERE p."name" IS NULL ORDER BY n."projectId", n.base, n."createdAt", n."id"
    LOOP
      IF last_project IS DISTINCT FROM row."projectId" OR last_base IS DISTINCT FROM row.base THEN
        suffix := 2;
      END IF;
      LOOP
        candidate := row.base || ' (' || suffix || ')';
        suffix := suffix + 1;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM "Photo" p WHERE p."projectId" = row."projectId" AND p."name" = candidate);
      END LOOP;
      UPDATE "Photo" SET "name" = candidate WHERE "id" = row."id";
      last_project := row."projectId";
      last_base := row.base;
    END LOOP;
END $$;
DROP INDEX "_photo_name_assignment";

ALTER TABLE "Photo" ALTER COLUMN "projectId" SET NOT NULL, ALTER COLUMN "name" SET NOT NULL;

-- AlterTable
ALTER TABLE "Comment" ADD COLUMN     "photoId" TEXT,
ADD COLUMN     "photoVersion" INTEGER,
ALTER COLUMN "videoId" DROP NOT NULL;
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_one_media_host_check"
CHECK (("videoId" IS NOT NULL) <> ("photoId" IS NOT NULL));

-- CreateTable
CREATE TABLE "PhotoAsset" (
    "id" TEXT NOT NULL,
    "photoId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "originalFileName" TEXT,
    "fileSize" BIGINT NOT NULL,
    "fileType" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "category" TEXT,
    "uploadedBy" TEXT,
    "uploadedByName" TEXT,
    "uploadedBySessionId" TEXT,
    "uploadCompletedAt" TIMESTAMP(3),
    "commentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhotoAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PhotoAsset_photoId_idx" ON "PhotoAsset"("photoId");

-- CreateIndex
CREATE INDEX "PhotoAsset_commentId_idx" ON "PhotoAsset"("commentId");

-- CreateIndex
CREATE INDEX "PhotoAsset_storagePath_idx" ON "PhotoAsset"("storagePath");

-- CreateIndex
CREATE INDEX "PhotoAlbum_projectId_deletedAt_idx" ON "PhotoAlbum"("projectId", "deletedAt");

-- CreateIndex
CREATE INDEX "Photo_projectId_deletedAt_idx" ON "Photo"("projectId", "deletedAt");

-- CreateIndex
CREATE INDEX "Photo_projectId_albumId_deletedAt_idx" ON "Photo"("projectId", "albumId", "deletedAt");

-- CreateIndex
CREATE INDEX "Photo_projectId_name_idx" ON "Photo"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Photo_projectId_name_version_key" ON "Photo"("projectId", "name", "version");

-- CreateIndex
CREATE INDEX "Comment_photoId_idx" ON "Comment"("photoId");

-- AddForeignKey
ALTER TABLE "Photo" ADD CONSTRAINT "Photo_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Photo" ADD CONSTRAINT "Photo_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "PhotoAlbum"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoAsset" ADD CONSTRAINT "PhotoAsset_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "Photo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoAsset" ADD CONSTRAINT "PhotoAsset_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Comment" ADD CONSTRAINT "Comment_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "Photo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
