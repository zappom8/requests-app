"use client";

import { useEffect, useRef, useState } from "react";
import { confirmTipPayment } from "@/actions/requests";
import { loadSquareSdk, type SquarePaymentMethod, type SquareVerificationDetails } from "@/lib/square-web-sdk";

export default function PaymentStep({
  requestId,
  requesterName,
  amountCents,
  awaitingTip,
  onSuccess,
  onBack,
}: {
  requestId: string;
  requesterName: string;
  amountCents: number;
  // Busking mode: the song only joins the queue once this is paid.
  awaitingTip: boolean;
  onSuccess: () => void;
  onBack: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applePayAvailable, setApplePayAvailable] = useState(false);
  const [googlePayAvailable, setGooglePayAvailable] = useState(false);

  const cardRef = useRef<SquarePaymentMethod | null>(null);
  const applePayRef = useRef<SquarePaymentMethod | null>(null);
  const googlePayRef = useRef<SquarePaymentMethod | null>(null);

  useEffect(() => {
    // Dev-mode React Strict Mode double-invokes this effect (mount, cleanup,
    // mount again) to catch missing-cleanup bugs. Track instances THIS
    // invocation created in local closure variables (not the shared refs,
    // which the second invocation would overwrite) so each invocation's
    // cleanup destroys exactly what it made — otherwise the two invocations
    // race to attach() the same DOM container and the card field never
    // reliably renders.
    let cancelled = false;
    let localCard: SquarePaymentMethod | null = null;
    let localApplePay: SquarePaymentMethod | null = null;
    let localGooglePay: SquarePaymentMethod | null = null;

    async function setup() {
      try {
        const Square = await loadSquareSdk();
        if (!Square) throw new Error("Square SDK unavailable");

        const payments = Square.payments(
          process.env.NEXT_PUBLIC_SQUARE_APPLICATION_ID!,
          process.env.NEXT_PUBLIC_SQUARE_LOCATION_ID!
        );

        const card = await payments.card();
        if (cancelled) {
          await card.destroy();
          return;
        }
        localCard = card;
        await card.attach("#square-card-container");
        if (cancelled) return;
        cardRef.current = card;
        // Don't setCardReady yet — Apple Pay/Google Pay setup below also
        // calls methods on this same shared `payments` object. If the user
        // can tap Pay while those are still in flight, tokenize() on the
        // card intermittently fails with a generic SDK-internal error
        // (reproduced directly: tokenize always succeeds when everything on
        // `payments` is awaited to completion first, and fails when a
        // wallet-method call is still pending). Wait for wallet setup to
        // fully settle before the card becomes usable.

        const paymentRequest = payments.paymentRequest({
          countryCode: "AU",
          currencyCode: "AUD",
          total: { amount: (amountCents / 100).toFixed(2), label: "Tip" },
        });

        let applePayOk = false;
        try {
          const applePay = await payments.applePay(paymentRequest);
          if (cancelled) {
            await applePay.destroy();
          } else {
            localApplePay = applePay;
            // Square: Apple Pay is NOT attached like the card field — the page
            // styles #apple-pay-button itself (globals.css) and its onClick
            // calls tokenize().
            if (!cancelled) {
              applePayRef.current = applePay;
              applePayOk = true;
              setApplePayAvailable(true);
            }
          }
        } catch {
          // Apple Pay unavailable (non-Safari, no card in Wallet, etc.) — hide it, card still works.
        }

        // On an Apple device Apple Pay is the wallet — Safari would otherwise
        // also offer a Google Pay button that bounces to a Google page.
        if (!applePayOk) {
          try {
            const googlePay = await payments.googlePay(paymentRequest);
            if (cancelled) {
              await googlePay.destroy();
            } else {
              localGooglePay = googlePay;
              await googlePay.attach("#google-pay-button");
              if (!cancelled) {
                googlePayRef.current = googlePay;
                setGooglePayAvailable(true);
              }
            }
          } catch {
            // Google Pay unavailable — hide it, card still works.
          }
        }

        if (!cancelled) setCardReady(true);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load payment form.");
      }
    }

    setup();

    return () => {
      cancelled = true;
      localCard?.destroy();
      localApplePay?.destroy();
      localGooglePay?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handlePay(method: SquarePaymentMethod | null, isWallet = false) {
    if (!method) return;
    setSubmitting(true);
    setError(null);

    // Square requires buyer-verification details (SCA) directly in tokenize()
    // now — verifyBuyer() as a separate call is deprecated. AU-only business,
    // so countryCode is hardcoded; name is all we collect on this form.
    const verificationDetails: SquareVerificationDetails = {
      amount: (amountCents / 100).toFixed(2),
      currencyCode: "AUD",
      intent: "CHARGE",
      customerInitiated: true,
      sellerKeyedIn: false,
      billingContact: { givenName: requesterName, countryCode: "AU" },
    };

    try {
      // Wallets (Apple/Google Pay) tokenize with no arguments; only the card
      // field takes the buyer-verification details.
      const result = isWallet ? await method.tokenize() : await method.tokenize(verificationDetails);
      if (result.status !== "OK" || !result.token) {
        throw new Error(result.errors?.[0]?.message ?? "Payment method wasn't accepted. Please try again.");
      }
      const confirmResult = await confirmTipPayment(requestId, result.token, amountCents);
      if (!confirmResult.success) {
        setError(confirmResult.error);
        setSubmitting(false);
        return;
      }
      onSuccess();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Payment failed. Please try again.");
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen w-full px-4 py-6 max-w-md mx-auto flex flex-col gap-6">
      <button onClick={onBack} className="text-sm text-foreground-muted text-left hover:text-foreground">
        ← Back
      </button>
      <div>
        <h2 className="text-xl font-semibold">Complete your tip</h2>
        <p className="text-sm text-foreground-muted">
          {awaitingTip
            ? "Your song joins the queue as soon as your tip goes through."
            : "Your request is already in the queue — this just moves it up."}
        </p>
      </div>

      <div className="flex flex-col gap-4">
        {/* The wallet-button containers must already be in the DOM when the
            SDK's attach() runs (before we know the wallet is available), so
            they're always rendered and just collapsed until it is. */}
        <div className={applePayAvailable || googlePayAvailable ? "flex flex-col gap-2" : "h-0 overflow-hidden"}>
          <div
            id="apple-pay-button"
            onClick={() => handlePay(applePayRef.current, true)}
            className={applePayAvailable ? "h-12 rounded-lg overflow-hidden cursor-pointer" : "h-0 overflow-hidden"}
          />
          <div
            id="google-pay-button"
            onClick={() => handlePay(googlePayRef.current, true)}
            className={googlePayAvailable ? "h-12 rounded-lg overflow-hidden cursor-pointer" : "h-0 overflow-hidden"}
          />
          {(applePayAvailable || googlePayAvailable) && (
            <p className="text-xs text-foreground-muted text-center">— or pay with card —</p>
          )}
        </div>

        <div id="square-card-container" className="rounded-lg border border-border bg-surface p-3" />
        {error && <p className="text-sm text-danger">{error}</p>}
        <button
          onClick={() => handlePay(cardRef.current)}
          disabled={submitting || !cardReady}
          className="rounded-lg bg-accent px-4 py-3 text-base font-medium text-accent-foreground hover:bg-accent-hover disabled:opacity-50"
        >
          {submitting ? "Processing…" : `Pay $${(amountCents / 100).toFixed(2)}`}
        </button>
      </div>
    </div>
  );
}
