"use server";

import type { TipThanksTier } from "@/lib/tipThanks";
import { prisma } from "@/lib/prisma";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { REQUEST_PAGE_TAG } from "@/lib/requestPageData";
import { requirePerformer } from "@/lib/auth";
import { broadcastQueueChanged } from "@/lib/supabase/server";
import { getActiveSongDatabaseId } from "@/lib/settings";

// Matches Supabase's "branding" bucket cap — checked here too so a bad
// upload fails fast with a clear message instead of Supabase's own error.
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

// The <input accept="image/..."> and file.type/file.name on the client are
// both attacker-controlled — a request straight to this action can claim
// any type or filename it likes. Sniffing the actual file bytes' magic
// number is what actually proves the upload is one of these image formats,
// and the extension/content-type used for the Supabase upload below comes
// from this detection, never from the client-supplied name or MIME type.
const IMAGE_SIGNATURES: { mime: string; ext: string; check: (b: Uint8Array) => boolean }[] = [
  { mime: "image/png", ext: "png", check: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/jpeg", ext: "jpg", check: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/gif", ext: "gif", check: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  {
    mime: "image/webp",
    ext: "webp",
    check: (b) =>
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50,
  },
];

function detectImageType(bytes: Uint8Array): { mime: string; ext: string } | null {
  return IMAGE_SIGNATURES.find((sig) => sig.check(bytes)) ?? null;
}

function optionalString(formData: FormData, key: string): string | null {
  const value = String(formData.get(key) ?? "").trim();
  return value || null;
}

// "Cancelled artists" — hidden from requests and bangers (songs stay in the
// database). Saved on its own, not with the big Settings form.
export async function setCancelledArtists(formData: FormData): Promise<{ counts: Record<string, number> }> {
  const performer = await requirePerformer();
  const seen = new Set<string>();
  const cancelledArtists: string[] = [];
  for (const raw of formData.getAll("cancelledArtist")) {
    const name = String(raw).trim().slice(0, 100);
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      cancelledArtists.push(name);
    }
  }
  await prisma.settings.upsert({
    where: { performerId: performer.id },
    update: { cancelledArtists },
    create: { performerId: performer.id, cancelledArtists },
  });
  // How many songs each saved name now hides, so the page can confirm it.
  const counts: Record<string, number> = {};
  for (const name of cancelledArtists) {
    counts[name.toLowerCase()] = await prisma.song.count({
      where: { songDatabase: { performerId: performer.id }, artist: { contains: name, mode: "insensitive" } },
    });
  }
  revalidatePath("/dashboard/settings");
  revalidatePath("/dashboard/bangers");
  revalidatePath("/dashboard/queue");
  revalidatePath("/request");
  revalidateTag(REQUEST_PAGE_TAG, { expire: 0 });
  return { counts };
}

// The Busking button on the Live Queue. Takes effect at once: the server
// checks it on every request, and other open Live Queues are told.
export async function setBuskingMode(on: boolean) {
  const performer = await requirePerformer();
  const buskingMode = on === true;
  await prisma.settings.upsert({
    where: { performerId: performer.id },
    update: { buskingMode },
    create: { performerId: performer.id, buskingMode },
  });
  revalidatePath("/dashboard/queue");
  revalidatePath("/request");
  revalidateTag(REQUEST_PAGE_TAG, { expire: 0 });
  const activeSongDatabaseId = await getActiveSongDatabaseId(performer.id);
  if (activeSongDatabaseId) await broadcastQueueChanged(activeSongDatabaseId);
}

// Minimum tip and pop-up wording for busking mode.
export async function updateBuskingSettings(input: {
  minCents: number;
  message: string;
}): Promise<{ success: true } | { success: false; error: string }> {
  const performer = await requirePerformer();
  if (!Number.isInteger(input.minCents) || input.minCents < 50 || input.minCents > 100_00) {
    return { success: false, error: "Minimum tip must be between $0.50 and $100." };
  }
  const data = { buskingMinTipCents: input.minCents, buskingMessage: String(input.message).trim().slice(0, 200) || null };
  await prisma.settings.upsert({
    where: { performerId: performer.id },
    update: data,
    create: { performerId: performer.id, ...data },
  });
  revalidatePath("/dashboard/settings");
  revalidatePath("/request");
  revalidateTag(REQUEST_PAGE_TAG, { expire: 0 });
  return { success: true };
}

export async function updateSettings(formData: FormData) {
  const performer = await requirePerformer();
  const bio = optionalString(formData, "bio");
  const instagramUrl = optionalString(formData, "instagramUrl");
  const facebookUrl = optionalString(formData, "facebookUrl");
  const tiktokUrl = optionalString(formData, "tiktokUrl");
  const youtubeUrl = optionalString(formData, "youtubeUrl");
  const spotifyUrl = optionalString(formData, "spotifyUrl");
  const websiteUrl = optionalString(formData, "websiteUrl");
  const contactEmail = optionalString(formData, "contactEmail");
  const brandPrimaryColor = optionalString(formData, "brandPrimaryColor");
  const brandSecondaryColor = optionalString(formData, "brandSecondaryColor");
  const disableRecentlyPlayedPrompt = formData.get("disableRecentlyPlayedPrompt") === "on";
  // Parallel lists from the Settings editor (one entry per row); rows with
  // no message or no valid amount are dropped. An empty result is saved as []
  // (= no messages), distinct from NULL (= defaults).
  const tierMins = formData.getAll("tierMin").map(String);
  const tierMessages = formData.getAll("tierMessage").map(String);
  const tipThankYouTiers: TipThanksTier[] = tierMins
    .map((min, i) => ({ minCents: Math.round(parseFloat(min) * 100), message: (tierMessages[i] ?? "").trim().slice(0, 200) }))
    .filter((t) => Number.isFinite(t.minCents) && t.minCents >= 0 && t.message)
    .sort((a, b) => a.minCents - b.minCents);
  const gigsCalendarUrls = String(formData.get("gigsCalendarUrls") ?? "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  const tipAmountsRaw = String(formData.get("defaultTipAmounts") ?? "");
  const defaultTipAmountsCents = tipAmountsRaw
    .split(",")
    .map((s) => Math.round(parseFloat(s.trim()) * 100))
    .filter((n) => Number.isFinite(n) && n > 0);

  await prisma.settings.upsert({
    where: { performerId: performer.id },
    update: {
      bio,
      instagramUrl,
      facebookUrl,
      tiktokUrl,
      youtubeUrl,
      spotifyUrl,
      websiteUrl,
      contactEmail,
      brandPrimaryColor,
      brandSecondaryColor,
      disableRecentlyPlayedPrompt,
      tipThankYouTiers,
      gigsCalendarUrls,
      ...(defaultTipAmountsCents.length > 0 ? { defaultTipAmountsCents } : {}),
    },
    create: {
      performerId: performer.id,
      bio,
      instagramUrl,
      facebookUrl,
      tiktokUrl,
      youtubeUrl,
      spotifyUrl,
      websiteUrl,
      contactEmail,
      brandPrimaryColor,
      brandSecondaryColor,
      disableRecentlyPlayedPrompt,
      tipThankYouTiers,
      gigsCalendarUrls,
      ...(defaultTipAmountsCents.length > 0 ? { defaultTipAmountsCents } : {}),
    },
  });

  revalidatePath("/dashboard/settings");
  revalidatePath("/profile");
  revalidatePath("/request");
  revalidateTag(REQUEST_PAGE_TAG, { expire: 0 });
  revalidatePath("/gigs");
}

export async function uploadBrandingImage(formData: FormData) {
  const field = String(formData.get("field") ?? ""); // "photoUrl" | "logoUrl"
  const file = formData.get("file") as File | null;
  if ((field !== "photoUrl" && field !== "logoUrl") || !file) {
    throw new Error("field and file are required");
  }
  const performer = await requirePerformer();

  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("Image must be 5MB or smaller.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = detectImageType(bytes);
  if (!detected) {
    throw new Error("File isn't a recognized image format (PNG, JPEG, GIF, or WebP).");
  }

  const path = `${performer.id}/${field}-${Date.now()}.${detected.ext}`;

  const supabase = getSupabaseAdminClient();
  const { error: uploadError } = await supabase.storage
    .from("branding")
    .upload(path, new Blob([bytes], { type: detected.mime }), {
      contentType: detected.mime,
      upsert: false,
    });
  if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);

  const { data } = supabase.storage.from("branding").getPublicUrl(path);

  await prisma.settings.upsert({
    where: { performerId: performer.id },
    update: { [field]: data.publicUrl },
    create: { performerId: performer.id, [field]: data.publicUrl },
  });

  revalidatePath("/dashboard/settings");
  revalidatePath("/profile");
}

export async function removeBrandingImage(formData: FormData) {
  const field = String(formData.get("field") ?? ""); // "photoUrl" | "logoUrl"
  if (field !== "photoUrl" && field !== "logoUrl") throw new Error("field is required");
  const performer = await requirePerformer();

  const settings = await prisma.settings.findUnique({ where: { performerId: performer.id } });
  const currentUrl = settings?.[field];

  if (currentUrl) {
    const path = currentUrl.split("/branding/")[1];
    if (path) {
      const supabase = getSupabaseAdminClient();
      await supabase.storage.from("branding").remove([path]);
    }
  }

  await prisma.settings.updateMany({ where: { performerId: performer.id }, data: { [field]: null } });

  revalidatePath("/dashboard/settings");
  revalidatePath("/profile");
}
