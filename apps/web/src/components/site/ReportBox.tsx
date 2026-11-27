"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { useSession } from "@/components/site/SessionProvider";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, sendReport, type ReportKind } from "@/lib/api";
import { readCsrfToken } from "@/lib/csrf";
import { cn } from "@/lib/utils";

import { REPORT_TEXT_MAX, reportHref, reportLine, reportLoginHref } from "./report";

const FRAME = "mx-auto w-full max-w-(--container-content) px-4 py-8";

/** The footer link, after `contact`: it carries the page it is on. */
export function ReportLink({ className }: { className: string }) {
  const pathname = usePathname();
  return (
    <Link href={reportHref(pathname)} rel="nofollow" className={className}>
      report a bug or idea
    </Link>
  );
}

/**
 * `/report`: the box `report a bug or suggestion`, signed in with X only.
 * `from` is the page the link was on, already checked as a site path by the page.
 */
export function ReportBox({ from }: { from: string | null }) {
  const { profile } = useSession();
  const [kind, setKind] = useState<ReportKind | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    const token = readCsrfToken();
    if (token === null || kind === null || text.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      await sendReport({ kind, text, path: from }, token);
      setSent(true);
    } catch (failure) {
      setError(reportLine(failure instanceof ApiError ? failure.code : "request_failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReportView
      signedIn={profile !== null}
      from={from}
      kind={kind}
      text={text}
      busy={busy}
      sent={sent}
      error={error}
      onKind={setKind}
      onText={setText}
      onSend={() => void send()}
    />
  );
}

export interface ReportViewProps {
  readonly signedIn: boolean;
  /** The page the link was on, for the sign in that comes back here. */
  readonly from: string | null;
  readonly kind: ReportKind | null;
  readonly text: string;
  readonly busy: boolean;
  readonly sent: boolean;
  readonly error: string | null;
  readonly onKind: (kind: ReportKind) => void;
  readonly onText: (text: string) => void;
  readonly onSend: () => void;
}

const KINDS: readonly ReportKind[] = ["bug", "idea"];

/** The box itself, no state. */
export function ReportView(props: ReportViewProps) {
  const { signedIn, from, kind, text, busy, sent, error } = props;
  const ready = kind !== null && text.trim() !== "" && !busy;

  return (
    <main className={FRAME}>
      <section className="card mx-auto max-w-xl p-4 md:p-5">
        <h1 className="type-h2">report a bug or suggestion</h1>
        {!signedIn ? (
          <>
            <p className="type-body mt-3 text-chad-text-dim">sign in with X first.</p>
            <a href={reportLoginHref(from)} className="btn btn-x mt-5">
              sign in with X
            </a>
          </>
        ) : sent ? (
          <p className="type-body mt-3 text-chad-text" role="status">
            thanks, we read every report.
          </p>
        ) : (
          <>
            <div className="mt-4 flex gap-2" role="group" aria-label="bug or idea">
              {KINDS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={kind === option}
                  onClick={() => props.onKind(option)}
                  className={cn(
                    "interactive type-body h-11 rounded-md px-4 font-medium",
                    kind === option
                      ? "bg-chad-surface-2 text-chad-text hover:bg-chad-surface-2"
                      : "bg-chad-surface text-chad-text-dim hover:text-chad-text",
                  )}
                >
                  {option}
                </button>
              ))}
            </div>
            <label htmlFor="report-text" className="type-label mt-4 block">
              what happened, or what would help
            </label>
            <Textarea
              id="report-text"
              value={text}
              maxLength={REPORT_TEXT_MAX}
              onChange={(event) => props.onText(event.target.value)}
              className="type-body mt-2 min-h-36 rounded-lg border-chad-border bg-chad-surface"
            />
            <p className="type-small mt-1 text-right text-chad-text-dim">
              {`${String(text.length)} / ${String(REPORT_TEXT_MAX)}`}
            </p>
            {error === null ? null : (
              <p className="type-small mt-2 text-chad-text" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              disabled={!ready}
              onClick={props.onSend}
              className="btn btn-primary mt-3 h-11 px-5"
            >
              send
            </button>
          </>
        )}
      </section>
    </main>
  );
}
