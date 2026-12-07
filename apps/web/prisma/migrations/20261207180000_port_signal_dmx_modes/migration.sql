-- AlterTable
ALTER TABLE "ProductPort" ADD COLUMN     "signal" TEXT,
ADD COLUMN     "namePattern" TEXT;

-- CreateTable
CREATE TABLE "DmxMode" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "channels" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DmxMode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DmxMode_productId_idx" ON "DmxMode"("productId");

-- AddForeignKey
ALTER TABLE "DmxMode" ADD CONSTRAINT "DmxMode_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Mode names are listed and sorted like every other name ("6ch" before "16ch").
ALTER TABLE "DmxMode" ALTER COLUMN "name" TYPE TEXT COLLATE "natural";
