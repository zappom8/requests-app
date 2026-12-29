import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";

export type DateRange = { from: Date; to: Date; daysOfWeek?: number[] };

// A date range for one performer's data.
// venueId narrows to one venue; omitted = all venues.
export type StatsScope = DateRange & { performerId: string; venueId?: string };

// daysOfWeek entries are 0 (Sunday) .. 6 (Saturday), matching Postgres's
// EXTRACT(DOW). Invalid/out-of-range values are dropped rather than
// throwing, since this only ever comes from a query string.
export function resolveDateRange(dateFrom?: string, dateTo?: string, days?: string[]): DateRange {
  const daysOfWeek = days
    ?.map((d) => Number(d))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  return {
    // Explicit +10:00 (not left to the server process's own timezone,
    // which on Vercel defaults to UTC) so "dateFrom: Aug 14" means the
    // start of Aug 14 in Brisbane, not 10am Brisbane time.
    from: dateFrom ? new Date(`${dateFrom}T00:00:00+10:00`) : new Date(0),
    to: dateTo ? new Date(`${dateTo}T23:59:59.999+10:00`) : new Date(),
    ...(daysOfWeek && daysOfWeek.length > 0 ? { daysOfWeek } : {}),
  };
}

// requestedAt is stored as a UTC instant (timestamptz); the DB session's
// timezone is UTC by default, so a bare EXTRACT(HOUR/DOW FROM ...) or
// date_trunc('month', ...) reports the UTC hour/day/month, not the gig's
// actual local one. Brisbane (this business's location, per its Square
// Locations entry) never observes daylight saving, so a fixed offset
// conversion is safe year-round with no DST edge cases to worry about.
const LOCAL_TZ = "Australia/Brisbane";
const localRequestedAt = Prisma.sql`("requestedAt" AT TIME ZONE ${LOCAL_TZ})`;

// Appended to a raw query's WHERE clause after the requestedAt BETWEEN
// condition. Empty fragment when no day-of-week filter is active.
function dowFilter(daysOfWeek: number[] | undefined) {
  if (!daysOfWeek || daysOfWeek.length === 0) return Prisma.sql``;
  return Prisma.sql`AND EXTRACT(DOW FROM ${localRequestedAt})::int IN (${Prisma.join(daysOfWeek)})`;
}

// Appended to every query below so only real audience requests count
// towards "most requested" or any other Statistics figure, regardless of
// status. Excludes rows auto-added via a SongPairing rule
// (src/actions/requests.ts) or Banger Mode (src/actions/bangers.ts
// activateBangerMode), and test requests — any whose requester or billing
// name contains "test", or whose requester contains "zappo" (Lochie's own
// testing name), any case. Song titles aren't checked, so a real
// request for e.g. "The Greatest Show" still counts. History applies the
// same rule (src/lib/history.ts buildHistoryWhere).
// Also scoped to one performer's databases.
function realRequestsOnly(performerId: string, venueId?: string) {
  const venue = venueId ? Prisma.sql`AND "venueId" = ${venueId}` : Prisma.sql``;
  return Prisma.sql`${venue} AND "songDatabaseId" IN (SELECT "id" FROM "SongDatabase" WHERE "performerId" = ${performerId}) AND "isPairedAddition" = false AND "isBangerAddition" = false AND "awaitingTip" = false AND "requesterName" NOT ILIKE '%test%' AND COALESCE("billingName", '') NOT ILIKE '%test%' AND "requesterName" NOT ILIKE '%zappo%'`;
}

// A repeat: an earlier request for the same song, from the same person, in the
// previous 4 hours. "Same person" is the same device when both rows have a
// device id, otherwise (older requests) the same name. Such repeats are not
// extra demand, so they don't count towards request counts — tip money
// still counts, it's real. Qualified against the outer "Request" table, so
// queries using this must not alias it.
const repeatRequest = Prisma.sql`EXISTS (
  SELECT 1 FROM "Request" prev
  WHERE prev."id" <> "Request"."id"
    AND prev."awaitingTip" = false
    AND "Request"."songId" IS NOT NULL
    AND prev."songId" = "Request"."songId"
    AND prev."requestedAt" < "Request"."requestedAt"
    AND "Request"."requestedAt" - prev."requestedAt" < INTERVAL '4 hours'
    AND prev."isPairedAddition" = false AND prev."isBangerAddition" = false
    AND (
      (prev."deviceId" IS NOT NULL AND "Request"."deviceId" IS NOT NULL AND prev."deviceId" = "Request"."deviceId")
      OR ((prev."deviceId" IS NULL OR "Request"."deviceId" IS NULL)
          AND LOWER(TRIM(prev."requesterName")) = LOWER(TRIM("Request"."requesterName")))
    )
)`;

export type Overview = {
  totalRequests: number;
  totalTipCents: number;
  tippedRequestCount: number;
  averageTipCents: number;
};

export async function getOverview({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<Overview> {
  const rows = await prisma.$queryRaw<
    { totalRequests: bigint; totalTipCents: bigint | null; tippedRequestCount: bigint }[]
  >(Prisma.sql`
    SELECT
      COUNT(*) FILTER (WHERE NOT ${repeatRequest}) AS "totalRequests",
      SUM(CASE WHEN "tipAmountCents" > 0 THEN "tipAmountCents" ELSE 0 END) AS "totalTipCents",
      COUNT(*) FILTER (WHERE "tipAmountCents" > 0) AS "tippedRequestCount"
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)}
  `);

  const row = rows[0];
  const totalRequests = Number(row?.totalRequests ?? 0);
  const totalTipCents = Number(row?.totalTipCents ?? 0);
  const tippedRequestCount = Number(row?.tippedRequestCount ?? 0);

  return {
    totalRequests,
    totalTipCents,
    tippedRequestCount,
    averageTipCents: tippedRequestCount > 0 ? Math.round(totalTipCents / tippedRequestCount) : 0,
  };
}

export type RankedSong = { songName: string; artistName: string; value: number };

export async function getMostRequestedSongs({ from, to, daysOfWeek, performerId, venueId }: StatsScope, limit = 10): Promise<RankedSong[]> {
  const rows = await prisma.$queryRaw<{ songName: string; artistName: string; value: bigint }[]>(Prisma.sql`
    SELECT "songName", "artistName", COUNT(*) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY "songName", "artistName"
    ORDER BY value DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export async function getMostProfitableSongs(
  { from, to, daysOfWeek, performerId, venueId }: StatsScope,
  limit = 10
): Promise<RankedSong[]> {
  const rows = await prisma.$queryRaw<{ songName: string; artistName: string; value: bigint }[]>(Prisma.sql`
    SELECT "songName", "artistName", SUM("tipAmountCents") AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)}
    GROUP BY "songName", "artistName"
    HAVING SUM("tipAmountCents") > 0
    ORDER BY value DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export async function getTopTippingSongsByAverage(
  { from, to, daysOfWeek, performerId, venueId }: StatsScope,
  limit = 10
): Promise<RankedSong[]> {
  const rows = await prisma.$queryRaw<{ songName: string; artistName: string; value: number }[]>(Prisma.sql`
    SELECT "songName", "artistName", ROUND(AVG("tipAmountCents")) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} AND "tipAmountCents" > 0 ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)}
    GROUP BY "songName", "artistName"
    ORDER BY value DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export type RankedLabel = { label: string; value: number };

export async function getMostRequestedArtists(
  { from, to, daysOfWeek, performerId, venueId }: StatsScope,
  limit = 10
): Promise<RankedLabel[]> {
  const rows = await prisma.$queryRaw<{ label: string; value: bigint }[]>(Prisma.sql`
    SELECT "artistName" AS label, COUNT(*) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY "artistName"
    ORDER BY value DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export async function getMostRequestedDecades({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<RankedLabel[]> {
  const rows = await prisma.$queryRaw<{ label: string; value: bigint }[]>(Prisma.sql`
    SELECT COALESCE("decade", 'Unknown') AS label, COUNT(*) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY label
    ORDER BY value DESC
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export async function getMostRequestedDatabases({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<RankedLabel[]> {
  const rows = await prisma.$queryRaw<{ label: string; value: bigint }[]>(Prisma.sql`
    SELECT sd.name AS label, COUNT(*) AS value
    FROM "Request"
    JOIN "SongDatabase" sd ON sd.id = "Request"."songDatabaseId"
    WHERE "Request"."requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY sd.name
    ORDER BY value DESC
  `);
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

export type MonthlyPoint = { month: string; requests: number; tipCents: number };

export async function getMonthly({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<MonthlyPoint[]> {
  const rows = await prisma.$queryRaw<{ month: Date; requests: bigint; tipcents: bigint }[]>(Prisma.sql`
    SELECT date_trunc('month', ${localRequestedAt}) AS month, COUNT(*) FILTER (WHERE NOT ${repeatRequest}) AS requests, SUM("tipAmountCents") AS tipcents
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)}
    GROUP BY month
    ORDER BY month ASC
  `);
  return rows.map((r) => ({
    month: r.month.toLocaleDateString([], { year: "numeric", month: "short" }),
    requests: Number(r.requests),
    tipCents: Number(r.tipcents ?? 0),
  }));
}

export const DOW_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export async function getRequestsByDayOfWeek({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<RankedLabel[]> {
  const rows = await prisma.$queryRaw<{ dow: number; value: bigint }[]>(Prisma.sql`
    SELECT EXTRACT(DOW FROM ${localRequestedAt})::int AS dow, COUNT(*) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY dow
    ORDER BY value DESC
  `);
  return rows.map((r) => ({ label: DOW_LABELS[r.dow], value: Number(r.value) }));
}

export async function getRequestsByHour({ from, to, daysOfWeek, performerId, venueId }: StatsScope): Promise<RankedLabel[]> {
  const rows = await prisma.$queryRaw<{ hour: number; value: bigint }[]>(Prisma.sql`
    SELECT EXTRACT(HOUR FROM ${localRequestedAt})::int AS hour, COUNT(*) AS value
    FROM "Request"
    WHERE "requestedAt" BETWEEN ${from} AND ${to} ${dowFilter(daysOfWeek)} ${realRequestsOnly(performerId, venueId)} AND NOT ${repeatRequest}
    GROUP BY hour
    ORDER BY value DESC
  `);
  return rows.map((r) => ({ label: `${r.hour}:00`, value: Number(r.value) }));
}
