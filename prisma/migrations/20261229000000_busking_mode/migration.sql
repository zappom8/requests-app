-- Busking mode: requests need a tip. Additive only.
ALTER TABLE "Settings" ADD COLUMN "buskingMode" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Settings" ADD COLUMN "buskingMinTipCents" INTEGER NOT NULL DEFAULT 200;
ALTER TABLE "Settings" ADD COLUMN "buskingMessage" TEXT;
-- A request made in busking mode whose tip hasn't gone through yet (hidden everywhere until it does).
ALTER TABLE "Request" ADD COLUMN "awaitingTip" BOOLEAN NOT NULL DEFAULT false;
