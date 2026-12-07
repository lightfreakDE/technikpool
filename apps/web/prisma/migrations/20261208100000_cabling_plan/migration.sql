-- Cabling plan (Verkabelung): areas, devices, cables and DMX universes of a production.

CREATE TABLE "CablingArea" (
    "id" TEXT NOT NULL,
    "productionId" TEXT NOT NULL,
    "name" TEXT COLLATE "natural" NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CablingArea_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CablingDevice" (
    "id" TEXT NOT NULL,
    "productionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productionItemId" TEXT,
    "areaId" TEXT,
    "name" TEXT COLLATE "natural" NOT NULL,
    "notes" TEXT,
    "ip" TEXT,
    "dmxModeId" TEXT,
    "dmxChannels" INTEGER,
    "dmxUniverse" INTEGER,
    "dmxAddress" INTEGER,
    "dmxLinkId" TEXT,
    "portLabels" JSONB NOT NULL DEFAULT '{}',
    "portUniverses" JSONB NOT NULL DEFAULT '{}',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CablingDevice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CablingConnection" (
    "id" TEXT NOT NULL,
    "productionId" TEXT NOT NULL,
    "aDeviceId" TEXT NOT NULL,
    "aPort" TEXT NOT NULL,
    "bDeviceId" TEXT NOT NULL,
    "bPort" TEXT NOT NULL,
    "label" TEXT COLLATE "natural",
    "cableType" TEXT,
    "lengthCm" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CablingConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CablingUniverse" (
    "id" TEXT NOT NULL,
    "productionId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT,
    "align" TEXT NOT NULL DEFAULT 'dense',

    CONSTRAINT "CablingUniverse_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CablingArea_productionId_idx" ON "CablingArea"("productionId");
CREATE INDEX "CablingDevice_productionId_idx" ON "CablingDevice"("productionId");
CREATE INDEX "CablingConnection_productionId_idx" ON "CablingConnection"("productionId");
CREATE UNIQUE INDEX "CablingUniverse_productionId_number_key" ON "CablingUniverse"("productionId", "number");

ALTER TABLE "CablingArea" ADD CONSTRAINT "CablingArea_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_productionItemId_fkey" FOREIGN KEY ("productionItemId") REFERENCES "ProductionItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_areaId_fkey" FOREIGN KEY ("areaId") REFERENCES "CablingArea"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_dmxModeId_fkey" FOREIGN KEY ("dmxModeId") REFERENCES "DmxMode"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CablingDevice" ADD CONSTRAINT "CablingDevice_dmxLinkId_fkey" FOREIGN KEY ("dmxLinkId") REFERENCES "CablingDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CablingConnection" ADD CONSTRAINT "CablingConnection_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingConnection" ADD CONSTRAINT "CablingConnection_aDeviceId_fkey" FOREIGN KEY ("aDeviceId") REFERENCES "CablingDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingConnection" ADD CONSTRAINT "CablingConnection_bDeviceId_fkey" FOREIGN KEY ("bDeviceId") REFERENCES "CablingDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CablingUniverse" ADD CONSTRAINT "CablingUniverse_productionId_fkey" FOREIGN KEY ("productionId") REFERENCES "Production"("id") ON DELETE CASCADE ON UPDATE CASCADE;
