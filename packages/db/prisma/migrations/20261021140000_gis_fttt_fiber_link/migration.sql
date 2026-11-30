-- GIS FTTT V2: tower type is descriptive; fiber work status lives on the link.

CREATE TYPE "GisTowerType" AS ENUM ('SST', 'MONOPOLE', 'MCV');
CREATE TYPE "GisFiberWorkStatus" AS ENUM ('EXISTING', 'ON_PROGRESS', 'PLANNING');
CREATE TYPE "GisFiberGeometrySource" AS ENUM ('MANUAL', 'KMZ', 'ENGINE', 'USER_EDIT');

ALTER TABLE "GisTower" ADD COLUMN "towerType" "GisTowerType";

CREATE TABLE "GisFiberLink" (
    "id" TEXT NOT NULL,
    "startTowerId" TEXT NOT NULL,
    "endTowerId" TEXT NOT NULL,
    "coordinates" JSONB NOT NULL,
    "workStatus" "GisFiberWorkStatus" NOT NULL,
    "geometrySource" "GisFiberGeometrySource" NOT NULL,
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GisFiberLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FtttPlanningDraft" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FtttPlanningDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GisFiberLink_startTowerId_idx" ON "GisFiberLink"("startTowerId");
CREATE INDEX "GisFiberLink_endTowerId_idx" ON "GisFiberLink"("endTowerId");
CREATE INDEX "GisFiberLink_workStatus_idx" ON "GisFiberLink"("workStatus");
CREATE INDEX "GisFiberLink_createdById_idx" ON "GisFiberLink"("createdById");
CREATE INDEX "FtttPlanningDraft_createdById_idx" ON "FtttPlanningDraft"("createdById");
CREATE INDEX "FtttPlanningDraft_updatedAt_idx" ON "FtttPlanningDraft"("updatedAt");

ALTER TABLE "GisFiberLink" ADD CONSTRAINT "GisFiberLink_startTowerId_fkey" FOREIGN KEY ("startTowerId") REFERENCES "GisTower"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "GisFiberLink" ADD CONSTRAINT "GisFiberLink_endTowerId_fkey" FOREIGN KEY ("endTowerId") REFERENCES "GisTower"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "GisFiberLink" ADD CONSTRAINT "GisFiberLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FtttPlanningDraft" ADD CONSTRAINT "FtttPlanningDraft_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
