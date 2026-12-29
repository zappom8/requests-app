"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createRequest, createRequestWithTip } from "@/actions/requests";
import { logSearch } from "@/actions/search-log";
import type { SongResult } from "@/lib/search";
import PaymentStep from "./PaymentStep";
import PromoLinks from "../PromoLinks";
import { formatDollars, type BuskingRules } from "@/lib/busking";
import { pickTipThanks, type TipThanksTier } from "@/lib/tipThanks";

// The requester's name is remembered on their own device for 3 hours from
// their first submitted request, so a repeat request is pre-filled (still
// editable). Later submissions update the name but not the clock.
const NAME_STORAGE_KEY = "requesterName";
const NAME_TTL_MS = 3 * 60 * 60 * 1000;

function readSavedName(): { name: string; firstAt: number } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(NAME_STORAGE_KEY) ?? "null");
    if (saved && typeof saved.name === "string" && typeof saved.firstAt === "number") {
      if (Date.now() - saved.firstAt < NAME_TTL_MS) return saved;
      localStorage.removeItem(NAME_STORAGE_KEY);
    }
  } catch {
    // storage unavailable (private mode etc.) — just don't remember
  }
  return null;
}

// A random id kept on this device only (never tied to a person). The server
// uses it to refuse the same device requesting the same song repeatedly.
const DEVICE_ID_KEY = "requestDeviceId";
let memoryDeviceId: string | null = null;
function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    memoryDeviceId ??= crypto.randomUUID();
    return memoryDeviceId;
  }
}

function saveName(name: string) {
  try {
    const firstAt = readSavedName()?.firstAt ?? Date.now();
    localStorage.setItem(NAME_STORAGE_KEY, JSON.stringify({ name, firstAt }));
  } catch {
    // ignore
  }
}

type Props = {
  songDatabaseId: string;
  initialSongs: SongResult[];
  artists: string[];
  decades: string[];
  tipPresetsCents: number[];
  recentlyPlayed: Record<string, string>;
  recentlyPlayedPromptEnabled: boolean;
  tipThankYouTiers: TipThanksTier[];
  // Busking mode rules, or null when it's off.
  initialBusking: BuskingRules | null;
};

type Step = "browse" | "details" | "payment" | "confirmation";
type BrowseMode = "songs" | "artists" | "decades";
type TipOption = number | "other" | null;

export default function RequestFlow({
  songDatabaseId,
  initialSongs,
  artists,
  decades,
  tipPresetsCents,
  recentlyPlayed,
  recentlyPlayedPromptEnabled,
  tipThankYouTiers,
  initialBusking,
}: Props) {
  // From the page load, then corrected by the server if a request is refused
  // (the page may have been open since before busking mode was turned on).
  const [busking, setBusking] = useState(initialBusking);
  const [showBuskingPrompt, setShowBuskingPrompt] = useState(false);
  // In busking mode the minimum is always the first button.
  const tipPresets = (
    busking
      ? [busking.minCents, ...tipPresetsCents.filter((cents) => cents > busking.minCents)]
      : tipPresetsCents
  ).map((cents) => ({ cents, label: formatDollars(cents) }));
  const [step, setStep] = useState<Step>("browse");
  const [browseMode, setBrowseMode] = useState<BrowseMode>("songs");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SongResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  const [selectedDecade, setSelectedDecade] = useState<string | null>(null);
  const [selectedSong, setSelectedSong] = useState<SongResult | null>(null);

  const [requesterName, setRequesterName] = useState("");
  // True once a tip payment has actually gone through (not just a free request).
  const [tipPaid, setTipPaid] = useState(false);
  const [giveShoutOut, setGiveShoutOut] = useState(false);
  const [tipOption, setTipOption] = useState<TipOption>(null);
  const [otherAmountDollars, setOtherAmountDollars] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [createdRequestId, setCreatedRequestId] = useState<string | null>(null);
  const [createdAwaitingTip, setCreatedAwaitingTip] = useState(false);
  const [recentlyPlayedPrompt, setRecentlyPlayedPrompt] = useState<SongResult | null>(null);

  const tipAmountCents = useMemo(() => {
    if (tipOption === null) return 0;
    if (tipOption === "other") {
      const dollars = parseFloat(otherAmountDollars);
      if (!Number.isFinite(dollars) || dollars <= 0) return 0;
      return Math.round(dollars * 100);
    }
    return tipOption;
  }, [tipOption, otherAmountDollars]);

  // Live-typing search debounce — kept short so results feel instant. This is
  // separate from the ~1000ms debounce below, which decides when a search is
  // "settled" enough to log for Search Analytics.
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;

    let cancelled = false;
    const handle = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/songs/search?databaseId=${encodeURIComponent(songDatabaseId)}&q=${encodeURIComponent(trimmed)}`
        );
        const data = await res.json();
        if (!cancelled) setSearchResults(data.results ?? []);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [searchQuery, songDatabaseId]);

  // Search Analytics: log on submit / result-select / debounce-settle — never
  // per keystroke (locked decision). This UI has no explicit "submit" button
  // (search is live-as-you-type), so in practice logging happens either here
  // (query settled ~1s with no further typing) or in selectSong (user picked
  // a result before this timer fired). searchLoggedRef prevents double-
  // logging the same search term from both paths.
  const searchLoggedRef = useRef(false);
  const searchResultsRef = useRef<SongResult[] | null>(null);
  useEffect(() => {
    searchResultsRef.current = searchResults;
  }, [searchResults]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const handle = setTimeout(() => {
      if (searchLoggedRef.current) return;
      searchLoggedRef.current = true;
      logSearch({
        songDatabaseId,
        searchTerm: trimmed,
        resultsFound: (searchResultsRef.current ?? []).length > 0,
        eventType: "debounce",
      });
    }, 1000);
    return () => clearTimeout(handle);
  }, [searchQuery, songDatabaseId]);

  function handleSearchChange(value: string) {
    // Starting a search from the plain list: remember where the list was
    // scrolled to so "Request Another" can drop the search and go back there.
    if (!searchQuery.trim() && value.trim()) preSearchScrollRef.current = window.scrollY;
    setSearchQuery(value);
    searchLoggedRef.current = false;
    if (!value.trim()) setSearchResults(null);
  }

  const visibleSongs = useMemo(() => {
    if (searchQuery.trim()) return searchResults ?? [];
    if (browseMode === "artists" && selectedArtist) {
      return initialSongs.filter((s) => s.artist === selectedArtist);
    }
    if (browseMode === "decades" && selectedDecade) {
      return initialSongs.filter((s) => s.decade === selectedDecade);
    }
    if (browseMode === "songs") return initialSongs;
    return [];
  }, [searchQuery, searchResults, browseMode, selectedArtist, selectedDecade, initialSongs]);

  // Remembers where the audience member was scrolled to on the browse list
  // so "Request Another" (or "Back") returns them to the same spot — handy
  // mid-alphabet or mid-search-results, instead of dumping them back at the
  // top of the whole catalog every time.
  const browseScrollRef = useRef(0);
  // Scroll position of the unfiltered list from just before a search began.
  const preSearchScrollRef = useRef(0);

  function goToDetails(song: SongResult) {
    browseScrollRef.current = window.scrollY;
    setRequesterName(readSavedName()?.name ?? "");
    setSelectedSong(song);
    setStep("details");
    setError(null);
  }

  function selectSong(song: SongResult) {
    const trimmed = searchQuery.trim();
    if (trimmed && !searchLoggedRef.current) {
      searchLoggedRef.current = true;
      logSearch({ songDatabaseId, searchTerm: trimmed, resultsFound: true, eventType: "select" });
    }
    if (recentlyPlayedPromptEnabled && recentlyPlayed[song.id]) {
      setRecentlyPlayedPrompt(song);
      return;
    }
    goToDetails(song);
  }

  function backToBrowse(clearSearch = false) {
    if (clearSearch && searchQuery.trim()) {
      // "Request Another": drop the search and return to the spot in the
      // original list, not the search results.
      setSearchQuery("");
      setSearchResults(null);
      browseScrollRef.current = preSearchScrollRef.current;
    }
    setStep("browse");
    setSelectedSong(null);
    setRequesterName("");
    setGiveShoutOut(false);
    setTipOption(null);
    setOtherAmountDollars("");
    setCreatedRequestId(null);
    setTipPaid(false);
    setError(null);
    // Otherwise (Back) search query/results and browse mode are kept as-is —
    // see browseScrollRef above, same reasoning.
    searchLoggedRef.current = false;
  }

  // Runs after the browse list is back in the DOM (post-submit or "Back")
  // so its full height exists to scroll into — restores the exact spot
  // instead of leaving the visitor at the top of the whole catalog.
  useEffect(() => {
    if (step !== "browse") return;
    window.scrollTo(0, browseScrollRef.current);
  }, [step]);

  // Busking mode turned the request down: show its pop-up rather than an error line.
  function refuse(result: { error: string; busking?: BuskingRules }) {
    if (result.busking) {
      setBusking(result.busking);
      setShowBuskingPrompt(true);
    } else {
      setError(result.error);
    }
  }

  async function handleContinue() {
    if (!selectedSong) return;
    if (!requesterName.trim()) {
      setError("Please enter your name.");
      return;
    }
    if (tipOption === "other" && tipAmountCents < 50) {
      setError("Please enter a valid tip amount (at least $0.50).");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (tipAmountCents === 0) {
        const result = await createRequest({
          songDatabaseId,
          songId: selectedSong.id,
          songName: selectedSong.name,
          artistName: selectedSong.artist,
          decade: selectedSong.decade,
          requesterName,
          wantsShoutOut: giveShoutOut,
          deviceId: getDeviceId(),
        });
        if (!result.success) {
          refuse(result);
          return;
        }
        saveName(requesterName.trim());
        setTipPaid(false);
        setStep("confirmation");
        return;
      }

      // Already created a request for this song (e.g. came back from the
      // payment step and changed the amount) — reuse the same row rather
      // than creating a duplicate. Nothing is pre-created server-side for a
      // Square payment, so changing the amount just re-enters the payment
      // step with the new amount — no server round-trip needed.
      if (createdRequestId) {
        if (createdAwaitingTip && busking && tipAmountCents < busking.minCents) {
          setShowBuskingPrompt(true);
          return;
        }
        setStep("payment");
        return;
      }

      const result = await createRequestWithTip({
        songDatabaseId,
        songId: selectedSong.id,
        songName: selectedSong.name,
        artistName: selectedSong.artist,
        decade: selectedSong.decade,
        requesterName,
        wantsShoutOut: giveShoutOut,
        deviceId: getDeviceId(),
        tipAmountCents,
      });
      if (!result.success) {
        refuse(result);
        return;
      }
      saveName(requesterName.trim());
      setCreatedRequestId(result.id);
      setCreatedAwaitingTip(result.awaitingTip);
      setStep("payment");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (step === "confirmation") {
    const thankYou = tipPaid ? pickTipThanks(tipThankYouTiers, tipAmountCents) : null;
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-6 text-center gap-6">
        {tipPaid ? (
          // One message only: the tier message for this tip, or plain "Thank you!" when no tier applies.
          <h1 className="text-2xl font-semibold max-w-xs">{thankYou ?? "Thank you!"}</h1>
        ) : (
          <h1 className="text-2xl font-semibold">Request received!</h1>
        )}
        <div className="flex flex-col gap-3 w-full max-w-xs">
          <button
            onClick={() => backToBrowse(true)}
            className="rounded-lg bg-accent px-4 py-3 text-sm font-medium text-accent-foreground hover:bg-accent-hover text-center"
          >
            Request Another
          </button>
          <Link
            href="/queue"
            className="rounded-lg border border-border px-4 py-3 text-sm font-medium hover:border-accent text-center"
          >
            View Queue
          </Link>
          <Link
            href="/profile"
            className="rounded-lg border border-border px-4 py-3 text-sm font-medium hover:border-accent text-center"
          >
            Follow Lochie
          </Link>
        </div>
      </div>
    );
  }

  if (step === "payment" && createdRequestId) {
    return (
      <PaymentStep
        requestId={createdRequestId}
        requesterName={requesterName}
        amountCents={tipAmountCents}
        awaitingTip={createdAwaitingTip}
        onSuccess={() => {
          setTipPaid(true);
          setStep("confirmation");
        }}
        onBack={() => setStep("details")}
      />
    );
  }

  if (step === "details" && selectedSong) {
    return (
      <div className="min-h-screen w-full px-4 py-6 max-w-md mx-auto flex flex-col gap-6">
        <button
          onClick={() => backToBrowse()}
          className="self-start text-sm text-foreground-muted text-left hover:text-foreground py-3 -my-3"
        >
          ← Back
        </button>

        <div>
          <p className="text-xl font-semibold">{selectedSong.name}</p>
          <p className="text-foreground-muted">{selectedSong.artist}</p>
        </div>

        <div className="flex flex-col gap-2">
          <label className="text-sm font-medium" htmlFor="requesterName">
            Your Name
          </label>
          <input
            id="requesterName"
            type="text"
            value={requesterName}
            onChange={(e) => setRequesterName(e.target.value)}
            className="rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-accent"
            placeholder="Your name"
          />
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={giveShoutOut}
            onChange={(e) => setGiveShoutOut(e.target.checked)}
            className="h-4 w-4 accent-accent"
          />
          Give someone a shout-out?
        </label>

        <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
          <div>
            <p className="font-medium text-tip">Leave Lochie a tip</p>
            <p className="text-xs text-foreground-muted mt-1">
              {busking && (
                <span className="font-medium text-foreground">
                  Busking mode: requests need a tip of at least {formatDollars(busking.minCents)}.{" "}
                </span>
              )}
              Tipped requests move further toward the front of the queue. The bigger the tip, the higher your
              request moves.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {tipPresets.map((preset) => (
              <button
                key={preset.cents}
                type="button"
                onClick={() => {
                  setTipOption(tipOption === preset.cents ? null : preset.cents);
                  setOtherAmountDollars("");
                }}
                className={`flex-1 min-w-16 rounded-lg px-2 py-3 text-sm font-medium ${
                  tipOption === preset.cents
                    ? "bg-tip text-background"
                    : "border border-border text-foreground-muted hover:text-foreground"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <input
            type="number"
            inputMode="decimal"
            min="0.5"
            step="0.5"
            value={otherAmountDollars}
            onChange={(e) => {
              const value = e.target.value;
              setOtherAmountDollars(value);
              setTipOption(value.trim() ? "other" : null);
            }}
            placeholder="Custom amount"
            className={`rounded-lg border bg-background px-3 py-2 text-base outline-none focus:border-accent ${
              tipOption === "other" ? "border-tip" : "border-border"
            }`}
          />
        </div>

        {showBuskingPrompt && busking && (
          <div
            className="fixed inset-0 z-30 flex items-center justify-center bg-background/70 p-4"
            onClick={() => setShowBuskingPrompt(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="busking-message"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-lg"
            >
              <p id="busking-message" className="text-base font-medium">
                {busking.message}
              </p>
              <div className="flex gap-2 mt-4">
                <button
                  onClick={() => setShowBuskingPrompt(false)}
                  className="flex-1 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-accent"
                >
                  Not now
                </button>
                <button
                  onClick={() => {
                    setTipOption(busking.minCents);
                    setOtherAmountDollars("");
                    setShowBuskingPrompt(false);
                  }}
                  className="flex-1 rounded-lg bg-tip px-3 py-2 text-sm font-medium text-background"
                >
                  Tip {formatDollars(busking.minCents)}
                </button>
              </div>
            </div>
          </div>
        )}

        {error && <p className="text-sm text-danger">{error}</p>}

        <button
          onClick={handleContinue}
          disabled={submitting}
          className="rounded-lg bg-accent px-4 py-3 text-base font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
        >
          {submitting
            ? "Submitting…"
            : tipAmountCents > 0
              ? `Continue to Payment · $${(tipAmountCents / 100).toFixed(2)}`
              : "Submit Request"}
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full px-4 py-6 max-w-md mx-auto flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Request a Song</h1>
        <PromoLinks showBooking={false} />
      </div>

      {busking && (
        <p className="rounded-lg border border-tip px-3 py-2 text-sm">
          🎸 Busking mode: requests from {formatDollars(busking.minCents)}
        </p>
      )}

      {recentlyPlayedPrompt && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-background/70 p-4"
          onClick={() => setRecentlyPlayedPrompt(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-lg border border-border bg-surface p-4 shadow-lg"
          >
            <p className="text-sm">
              <span className="font-medium">{recentlyPlayedPrompt.name}</span> was played in the last hour.
            </p>
            <p className="text-sm text-foreground-muted mt-1">Request something else?</p>
            <div className="flex gap-2 mt-3">
              <button
                onClick={() => setRecentlyPlayedPrompt(null)}
                className="flex-1 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-accent"
              >
                Choose another
              </button>
              <button
                onClick={() => {
                  goToDetails(recentlyPlayedPrompt);
                  setRecentlyPlayedPrompt(null);
                }}
                className="flex-1 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground hover:bg-accent-hover"
              >
                Request anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sticky so the search box and Songs/Artists/Decades tabs stay reachable while scrolling a long list. */}
      <div className="sticky top-0 z-10 -mx-4 -my-2 flex flex-col gap-4 bg-background px-4 py-2">
        <div className="flex items-center gap-3">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search songs or artists…"
            className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-3 text-base outline-none focus:border-accent"
          />
          {/* The page header scrolls away on a long list, so the queue link
              also lives in this pinned row. */}
          <Link href="/queue" className="shrink-0 text-sm font-medium text-accent hover:text-accent-hover">
            Queue
          </Link>
        </div>

        {!searchQuery.trim() && (
        <div className="flex gap-2">
          {(["songs", "artists", "decades"] as BrowseMode[]).map((mode) => (
            <button
              key={mode}
              onClick={() => {
                setBrowseMode(mode);
                setSelectedArtist(null);
                setSelectedDecade(null);
              }}
              className={`flex-1 rounded-lg px-3 py-3 text-sm font-medium capitalize ${
                browseMode === mode
                  ? "bg-accent text-accent-foreground"
                  : "border border-border text-foreground-muted hover:text-foreground"
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      )}
      </div>

      {!searchQuery.trim() && browseMode === "artists" && !selectedArtist && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {artists.map((artist) => (
            <li key={artist}>
              <button
                onClick={() => setSelectedArtist(artist)}
                className="w-full text-left px-4 py-3 hover:bg-surface-elevated"
              >
                {artist}
              </button>
            </li>
          ))}
        </ul>
      )}

      {!searchQuery.trim() && browseMode === "decades" && !selectedDecade && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {decades.map((decade) => (
            <li key={decade}>
              <button
                onClick={() => setSelectedDecade(decade)}
                className="w-full text-left px-4 py-3 hover:bg-surface-elevated"
              >
                {decade}
              </button>
            </li>
          ))}
        </ul>
      )}

      {((!searchQuery.trim() && browseMode === "songs") ||
        (!searchQuery.trim() && browseMode === "artists" && selectedArtist) ||
        (!searchQuery.trim() && browseMode === "decades" && selectedDecade) ||
        searchQuery.trim()) && (
        <>
          {!searchQuery.trim() && (browseMode === "artists" ? selectedArtist : selectedDecade) && (
            <button
              onClick={() => (browseMode === "artists" ? setSelectedArtist(null) : setSelectedDecade(null))}
              className="text-sm text-foreground-muted text-left hover:text-foreground"
            >
              ← {browseMode === "artists" ? "All artists" : "All decades"}
            </button>
          )}

          {searching && <p className="text-sm text-foreground-muted">Searching…</p>}

          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {visibleSongs.map((song) => (
              <li key={song.id}>
                <button
                  onClick={() => selectSong(song)}
                  className="w-full text-left px-4 py-3 hover:bg-surface-elevated"
                >
                  <p className="font-medium">{song.name}</p>
                  <p className="text-xs text-foreground-muted">
                    {song.artist}
                    {song.decade ? ` · ${song.decade}` : ""}
                  </p>
                </button>
              </li>
            ))}
            {visibleSongs.length === 0 && !searching && (
              <li className="px-4 py-6 text-sm text-foreground-muted text-center">No songs found.</li>
            )}
          </ul>
        </>
      )}
    </div>
  );
}
