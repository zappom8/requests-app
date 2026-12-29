import { getSettings } from "@/lib/settings";
import { getCurrentPerformer } from "@/lib/auth";
import { updateSettings } from "@/actions/settings";
import ImageUploadForm from "./ImageUploadForm";
import ForScoreReceiverSettings from "./ForScoreReceiverSettings";
import AbletonReceiverSettings from "./AbletonReceiverSettings";
import TipThanksEditor from "./TipThanksEditor";
import CancelledArtistsEditor from "./CancelledArtistsEditor";
import BuskingEditor from "./BuskingEditor";
import { DEFAULT_BUSKING_MIN_CENTS } from "@/lib/busking";
import { prisma } from "@/lib/prisma";
import { parseTipThanksTiers } from "@/lib/tipThanks";

export const dynamic = "force-dynamic";

function textField(label: string, name: string, defaultValue: string | null | undefined, type = "text") {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-sm font-medium" htmlFor={name}>
        {label}
      </label>
      <input
        id={name}
        name={name}
        type={type}
        defaultValue={defaultValue ?? ""}
        className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
      />
    </div>
  );
}

export default async function SettingsPage() {
  const performer = await getCurrentPerformer();
  const settings = await getSettings(performer.id);

  const cancelledArtists = settings?.cancelledArtists ?? [];
  const cancelledCounts: Record<string, number> = {};
  for (const name of cancelledArtists) {
    cancelledCounts[name.toLowerCase()] = await prisma.song.count({
      where: {
        songDatabase: { performerId: performer.id },
        artist: { contains: name, mode: "insensitive" },
      },
    });
  }

  const defaultTipAmounts = (settings?.defaultTipAmountsCents ?? [500, 1000, 2000])
    .map((c) => (c / 100).toString())
    .join(", ");

  return (
    <div className="space-y-8 max-w-2xl">
      <div>
        <h1 className="text-xl font-semibold mb-1">Settings</h1>
        <p className="text-sm text-foreground-muted">Profile, social links, and branding.</p>
      </div>

      <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <h2 className="text-sm font-medium">Photo &amp; Logo</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
          <ImageUploadForm field="photoUrl" label="Profile Photo" currentUrl={settings?.photoUrl ?? null} />
          <ImageUploadForm field="logoUrl" label="Logo" currentUrl={settings?.logoUrl ?? null} />
        </div>
      </div>

      <BuskingEditor
        initialMinCents={settings?.buskingMinTipCents ?? DEFAULT_BUSKING_MIN_CENTS}
        initialMessage={settings?.buskingMessage ?? null}
      />

      <CancelledArtistsEditor initial={cancelledArtists} counts={cancelledCounts} />

      <ForScoreReceiverSettings />
      <AbletonReceiverSettings />

      <form action={updateSettings} className="rounded-lg border border-border bg-surface p-4 space-y-4">
        <h2 className="text-sm font-medium">Profile</h2>
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium" htmlFor="bio">
            Bio
          </label>
          <textarea
            id="bio"
            name="bio"
            rows={3}
            defaultValue={settings?.bio ?? ""}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        <h2 className="text-sm font-medium pt-2">Social Links</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {textField("Instagram", "instagramUrl", settings?.instagramUrl)}
          {textField("Facebook", "facebookUrl", settings?.facebookUrl)}
          {textField("TikTok", "tiktokUrl", settings?.tiktokUrl)}
          {textField("YouTube", "youtubeUrl", settings?.youtubeUrl)}
          {textField("Spotify", "spotifyUrl", settings?.spotifyUrl)}
          {textField("Website", "websiteUrl", settings?.websiteUrl)}
          {textField("Contact Email", "contactEmail", settings?.contactEmail, "email")}
        </div>

        <h2 className="text-sm font-medium pt-2">Tipping</h2>
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium" htmlFor="defaultTipAmounts">
            Default tip amounts ($, comma-separated)
          </label>
          <input
            id="defaultTipAmounts"
            name="defaultTipAmounts"
            type="text"
            defaultValue={defaultTipAmounts}
            placeholder="5, 10, 20"
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </div>

        <TipThanksEditor initial={parseTipThanksTiers(settings?.tipThankYouTiers)} />

        <h2 className="text-sm font-medium pt-2">Brand Colours</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="brandPrimaryColor">
              Primary (buttons, accents)
            </label>
            <input
              id="brandPrimaryColor"
              name="brandPrimaryColor"
              type="color"
              defaultValue={settings?.brandPrimaryColor ?? "#7c3aed"}
              className="h-10 w-full rounded-lg border border-border bg-background"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-sm font-medium" htmlFor="brandSecondaryColor">
              Secondary (tip highlights)
            </label>
            <input
              id="brandSecondaryColor"
              name="brandSecondaryColor"
              type="color"
              defaultValue={settings?.brandSecondaryColor ?? "#f59e0b"}
              className="h-10 w-full rounded-lg border border-border bg-background"
            />
          </div>
        </div>

        <h2 className="text-sm font-medium pt-2">Gigs Calendar</h2>
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium" htmlFor="gigsCalendarUrls">
            Public calendar links (one per line)
          </label>
          <textarea
            id="gigsCalendarUrls"
            name="gigsCalendarUrls"
            rows={3}
            defaultValue={(settings?.gigsCalendarUrls ?? []).join("\n")}
            placeholder={"https://p123-caldav.icloud.com/published/2/...\nhttps://p123-caldav.icloud.com/published/2/..."}
            className="rounded-lg border border-border bg-background px-3 py-2 text-sm font-mono outline-none focus:border-accent"
          />
          <p className="text-xs text-foreground-muted mt-1">
            The <a href="/gigs" className="underline hover:text-foreground">/gigs</a> page shows upcoming events
            (next 2 months) merged from every calendar link here — e.g. a general gigs calendar plus a separate
            weekly residency calendar. Add gigs from your phone&apos;s Calendar app and they show up automatically,
            no need to come back here. In the Calendar app: create (or pick) a calendar → tap the info button next
            to it → turn on &quot;Public Calendar&quot; → &quot;Copy Link&quot;. Paste each link on its own line, but
            change <code className="mx-1 rounded bg-surface-elevated px-1">webcal://</code> at the start of each to
            <code className="mx-1 rounded bg-surface-elevated px-1">https://</code>.
          </p>
        </div>

        <h2 className="text-sm font-medium pt-2">Request Behaviour</h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="disableRecentlyPlayedPrompt"
            defaultChecked={settings?.disableRecentlyPlayedPrompt ?? false}
            className="h-4 w-4 accent-accent"
          />
          Disable the &quot;this was played recently&quot; pop-up on the request page
        </label>

        <button
          type="submit"
          className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground hover:bg-accent-hover"
        >
          Save Settings
        </button>
      </form>
    </div>
  );
}
