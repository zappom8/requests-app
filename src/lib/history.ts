import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import type { RequestStatus } from "@/generated/prisma/client";

export const HISTORY_PAGE_SIZE = 30;

export type HistoryFilters = {
  song?: string;
  artist?: string;
  requester?: string;
  status?: RequestStatus;
  songDatabaseId?: string;
  dateFrom?: string; // YYYY-MM-DD
  dateTo?: string; // YYYY-MM-DD
  venueId?: string;
  tip?: "any" | "tipped" | "untipped";
};

export type HistoryItem = {
  id: string;
  songName: string;
  artistName: string;
  requesterName: string;
  billingName: string | null;
  wantsShoutOut: boolean;
  status: RequestStatus;
  requestedAt: Date;
  tipAmountCents: number;
  paymentStatus: string;
  databaseName: string;
  venueName: string | null;
};

export function buildHistoryWhere(filters: HistoryFilters, performerId: string): Prisma.RequestWhereInput {
  // Auto-added rows — a SongPairing trigger or a Banger Mode activation —
  // were never a real request, so they're excluded from History (the list,
  // its count, and "delete all filtered") exactly like they already are
  // from Statistics and the recently-played prompt.
  const where: Prisma.RequestWhereInput = {
    songDatabase: { performerId },
    isPairedAddition: false,
    isBangerAddition: false,
    // Busking-mode requests whose tip was never paid never reached the queue.
    awaitingTip: false,
    // Test requests (requester or billing name containing "test", any
    // case) are hidden too — same rule as Statistics' realRequestsOnly.
    // billingName is usually NULL (only set with a tip), and a bare NOT on
    // a NULL comparison excludes the row in SQL, so NULL is allowed
    // explicitly.
    AND: [
      { NOT: { requesterName: { contains: "test", mode: "insensitive" } } },
      { NOT: { requesterName: { contains: "zappo", mode: "insensitive" } } },
      { OR: [{ billingName: null }, { NOT: { billingName: { contains: "test", mode: "insensitive" } } }] },
    ],
  };

  if (filters.song?.trim()) {
    where.songName = { contains: filters.song.trim(), mode: "insensitive" };
  }
  if (filters.artist?.trim()) {
    where.artistName = { contains: filters.artist.trim(), mode: "insensitive" };
  }
  if (filters.requester?.trim()) {
    // The Requester column shows billingName || requesterName, so match
    // whichever one is actually visible there.
    const q = filters.requester.trim();
    where.OR = [
      { requesterName: { contains: q, mode: "insensitive" } },
      { billingName: { contains: q, mode: "insensitive" } },
    ];
  }
  if (filters.status) where.status = filters.status;
  if (filters.songDatabaseId) where.songDatabaseId = filters.songDatabaseId;
  if (filters.venueId) where.venueId = filters.venueId;
  if (filters.tip === "tipped") where.tipAmountCents = { gt: 0 };
  if (filters.tip === "untipped") where.tipAmountCents = 0;

  if (filters.dateFrom || filters.dateTo) {
    where.requestedAt = {
      ...(filters.dateFrom ? { gte: new Date(`${filters.dateFrom}T00:00:00`) } : {}),
      ...(filters.dateTo ? { lte: new Date(`${filters.dateTo}T23:59:59.999`) } : {}),
    };
  }

  return where;
}

export async function getRequestHistory(
  filters: HistoryFilters,
  performerId: string,
  cursor: string | null
): Promise<{ items: HistoryItem[]; nextCursor: string | null }> {
  const where = buildHistoryWhere(filters, performerId);

  const requests = await prisma.request.findMany({
    where,
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    take: HISTORY_PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true,
      songName: true,
      artistName: true,
      requesterName: true,
      billingName: true,
      wantsShoutOut: true,
      status: true,
      requestedAt: true,
      tipAmountCents: true,
      paymentStatus: true,
      songDatabase: { select: { name: true } },
      venue: { select: { name: true } },
    },
  });

  const hasMore = requests.length > HISTORY_PAGE_SIZE;
  const page = hasMore ? requests.slice(0, HISTORY_PAGE_SIZE) : requests;

  return {
    items: page.map((r) => ({
      id: r.id,
      songName: r.songName,
      artistName: r.artistName,
      requesterName: r.requesterName,
      billingName: r.billingName,
      wantsShoutOut: r.wantsShoutOut,
      status: r.status,
      requestedAt: r.requestedAt,
      tipAmountCents: r.tipAmountCents,
      paymentStatus: r.paymentStatus,
      databaseName: r.songDatabase.name,
      venueName: r.venue?.name ?? null,
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  };
}

export async function countRequestHistory(filters: HistoryFilters, performerId: string): Promise<number> {
  return prisma.request.count({ where: buildHistoryWhere(filters, performerId) });
}
