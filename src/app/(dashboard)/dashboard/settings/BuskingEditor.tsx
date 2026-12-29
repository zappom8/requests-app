"use client";

import { useState, useTransition } from "react";
import { updateBuskingSettings } from "@/actions/settings";
import { BUSKING_MESSAGE_PRESETS, fillBuskingMessage } from "@/lib/busking";

// Minimum tip and pop-up wording for busking mode, saved with its own button.
// Turning the mode on and off happens on the Live Queue.
export default function BuskingEditor({
  initialMinCents,
  initialMessage,
}: {
  initialMinCents: number;
  initialMessage: string | null;
}) {
  const [min, setMin] = useState((initialMinCents / 100).toString());
  const [message, setMessage] = useState(initialMessage || BUSKING_MESSAGE_PRESETS[0]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const minCents = Math.round((parseFloat(min) || 0) * 100);

  function save() {
    startTransition(async () => {
      try {
        const result = await updateBuskingSettings({ minCents, message });
        setStatus(result.success ? { ok: true, text: "Saved ✓" } : { ok: false, text: result.error });
      } catch {
        setStatus({ ok: false, text: "Couldn't save — try again" });
      }
    });
  }

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
      <div>
        <h2 className="text-sm font-medium">Busking mode</h2>
        <p className="text-xs text-foreground-muted">
          While it&apos;s on, a song only joins the queue once its tip is paid. Turn it on and off with the Busking
          button on the Live Queue.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-sm font-medium" htmlFor="buskingMin">
          Minimum tip ($)
        </label>
        <input
          id="buskingMin"
          type="number"
          inputMode="decimal"
          min="0.5"
          step="0.5"
          value={min}
          onChange={(e) => {
            setMin(e.target.value);
            setStatus(null);
          }}
          className="w-28 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
        />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium mb-1">Pop-up when someone doesn&apos;t tip enough</legend>
        {BUSKING_MESSAGE_PRESETS.map((preset) => (
          <label key={preset} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="buskingPreset"
              checked={message === preset}
              onChange={() => {
                setMessage(preset);
                setStatus(null);
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
            />
            {fillBuskingMessage(preset, minCents)}
          </label>
        ))}
      </fieldset>

      <div className="flex flex-col gap-1">
        <label className="text-xs text-foreground-muted" htmlFor="buskingMessage">
          Or edit it / write your own ({"{min}"} becomes the minimum tip)
        </label>
        <textarea
          id="buskingMessage"
          rows={2}
          maxLength={200}
          value={message}
          onChange={(e) => {
            setMessage(e.target.value);
            setStatus(null);
          }}
          className="rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-accent"
        />
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="rounded-lg bg-accent px-4 py-1.5 text-sm font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
        >
          {pending ? "Saving…" : "Save busking settings"}
        </button>
        {status && (
          <span className={`text-sm font-medium ${status.ok ? "text-success" : "text-danger"}`}>{status.text}</span>
        )}
      </div>
    </div>
  );
}
