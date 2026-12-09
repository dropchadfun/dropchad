"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";

import { CopyButton } from "@/components/site/CopyButton";
import { useSession } from "@/components/site/SessionProvider";
import { XLoginNote } from "@/components/site/XLoginNote";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  getStreamOverlay,
  makeOverlayLink,
  pauseOverlay,
  saveOverlaySettings,
  skipOverlayClip,
  testOverlay,
  type OverlaySettings,
} from "@/lib/api";
import { readCsrfToken } from "@/lib/csrf";
import { cn } from "@/lib/utils";

import {
  QR_PAGE_LINE,
  actionLine,
  chatLine,
  chatLink,
  linkLine,
  parseBlocked,
  parseMinUsd,
  qrPageLink,
  settingsForm,
  type StreamForm,
} from "./stream-page";

const FRAME = "mx-auto w-full max-w-(--container-content) px-4 py-8";
const BOX = "type-body mt-2 rounded-lg border-chad-border bg-chad-surface";

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : "request_failed");

/**
 * `/stream`: the overlay link for OBS, the chat link with
 * its ready line and QR code, and the settings. Signed out it asks to sign in, like
 * `/multisends`. The overlay link is shown only in the answer that made it, never again.
 */
export function StreamPage() {
  const { profile } = useSession();
  const [settings, setSettings] = useState<OverlaySettings | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [form, setForm] = useState<StreamForm>({ minUsd: "", blocked: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const handle = profile?.handle ?? null;

  useEffect(() => {
    if (handle === null) return;
    const token = readCsrfToken();
    if (token === null) return;
    getStreamOverlay(token).then(
      (answer) => {
        setSettings(answer);
        setForm(settingsForm(answer));
      },
      () => setLine("the settings could not be read just now. try again in a minute."),
    );
  }, [handle]);

  useEffect(() => {
    if (handle === null) return;
    let cancelled = false;
    // Made in the browser: the chat link never leaves the page for a QR service.
    QRCode.toDataURL(chatLink(handle), {
      margin: 1,
      width: 320,
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [handle]);

  /** Runs one call with the CSRF token, busy while it runs. */
  async function run(call: (token: string) => Promise<void>, onError: (code: string) => void) {
    const token = readCsrfToken();
    if (token === null) return;
    setBusy(true);
    setLine(null);
    try {
      await call(token);
    } catch (error) {
      onError(codeOf(error));
    } finally {
      setBusy(false);
    }
  }

  const newLink = () =>
    run(
      async (token) => {
        setLinkError(null);
        const answer = await makeOverlayLink(token);
        setLink(answer.link);
        setSettings((old) => (old === null ? old : { ...old, hasLink: true }));
      },
      (code) => setLinkError(linkLine(code)),
    );

  const save = () => {
    const minUsd = parseMinUsd(form.minUsd);
    if (minUsd === null) {
      setFormError("the minimum is a usd number from 0 to 10000.");
      return;
    }
    const blocked = parseBlocked(form.blocked);
    if (!blocked.ok) {
      setFormError(blocked.line);
      return;
    }
    setFormError(null);
    void run(
      async (token) => {
        const answer = await saveOverlaySettings({ minUsd, blocked: blocked.handles }, token);
        setSettings(answer);
        setForm(settingsForm(answer));
        setLine("saved.");
      },
      (code) => setLine(actionLine("save", code)),
    );
  };

  const pause = () => {
    if (settings === null) return;
    const paused = !settings.paused;
    void run(
      async (token) => {
        await pauseOverlay(paused, token);
        setSettings((old) => (old === null ? old : { ...old, paused }));
      },
      (code) => setLine(actionLine("pause", code)),
    );
  };

  const skip = () =>
    run(
      async (token) => {
        await skipOverlayClip(token);
        setLine("skipped.");
      },
      (code) => setLine(actionLine("skip", code)),
    );

  const test = () =>
    run(
      async (token) => {
        await testOverlay(token);
        setLine("test sent to the overlay.");
      },
      (code) => setLine(actionLine("test", code)),
    );

  return (
    <StreamPageView
      signedIn={profile !== null}
      handle={handle ?? ""}
      settings={handle === null ? null : settings}
      link={link}
      linkError={linkError}
      qrDataUrl={qrDataUrl}
      form={form}
      formError={formError}
      line={line}
      busy={busy}
      onNewLink={() => void newLink()}
      onForm={setForm}
      onSave={save}
      onPause={pause}
      onSkip={() => void skip()}
      onTest={() => void test()}
    />
  );
}

export interface StreamPageViewProps {
  readonly signedIn: boolean;
  readonly handle: string;
  /** `null` while it loads. */
  readonly settings: OverlaySettings | null;
  /** The link, only right after it was made. */
  readonly link: string | null;
  readonly linkError: string | null;
  readonly qrDataUrl: string | null;
  readonly form: StreamForm;
  readonly formError: string | null;
  /** The answer of the last save, skip, pause or test, or a read error. */
  readonly line: string | null;
  readonly busy: boolean;
  readonly onNewLink: () => void;
  readonly onForm: (form: StreamForm) => void;
  readonly onSave: () => void;
  readonly onPause: () => void;
  readonly onSkip: () => void;
  readonly onTest: () => void;
}

/** The page itself, no state. */
export function StreamPageView(props: StreamPageViewProps) {
  const { signedIn, handle, settings, busy } = props;

  if (!signedIn) {
    return (
      <main className={FRAME}>
        <h1 className="type-h1">stream</h1>
        <p className="type-body mt-3 text-chad-text-dim">
          voice drops on your stream. sign in with X first.
        </p>
        {/* the login return keeps /stream. */}
        <a href="/api/auth/x/start?next=%2Fstream" className="btn btn-x mt-6">
          sign in with X
        </a>
        <XLoginNote className="mt-3" />
      </main>
    );
  }

  return (
    <main className={FRAME}>
      <h1 className="type-h1">stream</h1>
      <p className="type-small mt-1 text-chad-text-dim">
        voice drops to you play on your stream. only you see this page.
      </p>
      {settings === null ? (
        props.line === null ? null : (
          <p className="type-body mt-6 text-chad-text-dim">{props.line}</p>
        )
      ) : (
        <div className="mt-6 flex flex-col gap-4">
          <OverlayLinkCard {...props} settings={settings} />
          <ChatLinkCard handle={handle} qrDataUrl={props.qrDataUrl} />
          <SettingsCard {...props} />
          <section className="card p-3 md:p-4">
            <h2 className="type-label">on stream now</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={props.onPause}
                className="btn btn-secondary h-11 px-4"
              >
                {settings.paused ? "resume" : "pause"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={props.onSkip}
                className="btn btn-secondary h-11 px-4"
              >
                skip
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={props.onTest}
                className="btn btn-secondary h-11 px-4"
              >
                test
              </button>
            </div>
            <p className="type-small mt-2 text-chad-text-dim">
              {settings.paused
                ? "paused. new voices wait and play in order after resume."
                : "skip stops the voice playing now. test plays a sample voice."}
            </p>
            {props.line === null ? null : (
              <p className="type-small mt-2 text-chad-text" role="status">
                {props.line}
              </p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function OverlayLinkCard({
  settings,
  link,
  linkError,
  busy,
  onNewLink,
}: StreamPageViewProps & { readonly settings: OverlaySettings }) {
  const made = link !== null || settings.hasLink;
  return (
    <section className="card p-3 md:p-4">
      <h2 className="type-label">overlay link</h2>
      {link === null ? (
        <p className="type-body mt-2 text-chad-text-dim">
          {settings.hasLink
            ? "your overlay link is set. it is shown only once, so it is not shown here again."
            : "make the link, then paste it in an OBS browser source."}
        </p>
      ) : (
        <>
          <div className="mt-2 flex items-center gap-2">
            <p className="type-small min-w-0 flex-1 font-mono break-all">{link}</p>
            <CopyButton value={link} />
          </div>
          <p className="type-small mt-2 text-chad-text">
            shown once. paste it in an OBS browser source now and keep it private.
          </p>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={onNewLink}
          className={cn("btn h-11 px-4", made ? "btn-secondary" : "btn-primary")}
        >
          {made ? "make a new link" : "make the overlay link"}
        </button>
        {made ? (
          <span className="type-small text-chad-text-dim">the old link stops at once.</span>
        ) : null}
      </div>
      {linkError === null ? null : (
        <p className="type-small mt-2 text-chad-text" role="status">
          {linkError}
        </p>
      )}
    </section>
  );
}

function ChatLinkCard({ handle, qrDataUrl }: { handle: string; qrDataUrl: string | null }) {
  const link = chatLink(handle);
  const ready = chatLine(handle);
  return (
    <section className="card p-3 md:p-4">
      <h2 className="type-label">chat link</h2>
      <div className="mt-2 flex items-center gap-2">
        <p className="type-body min-w-0 flex-1 truncate">{link}</p>
        <CopyButton value={link} />
      </div>
      <p className="type-label mt-4">ready line for chat</p>
      <div className="mt-2 flex items-center gap-2">
        <p className="type-body min-w-0 flex-1 text-pretty">{ready}</p>
        <CopyButton value={ready} />
      </div>
      <div className="mt-4 flex items-center gap-4">
        {qrDataUrl === null ? (
          <div className="size-40 shrink-0 rounded-lg bg-chad-surface-2" aria-hidden="true" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- a data url made in the browser
          <img
            src={qrDataUrl}
            alt={`qr code for dropchad.com/@${handle}`}
            width={160}
            height={160}
            className="size-40 shrink-0 rounded-lg"
          />
        )}
        <p className="type-small text-chad-text-dim">viewers scan it to drop you a voice.</p>
      </div>
      <p className="type-label mt-4">qr for OBS</p>
      <div className="mt-2 flex items-center gap-2">
        <p className="type-body min-w-0 flex-1 truncate">{qrPageLink(handle)}</p>
        <CopyButton value={qrPageLink(handle)} />
      </div>
      <p className="type-small mt-1 text-chad-text-dim">{QR_PAGE_LINE}</p>
    </section>
  );
}

function SettingsCard({ form, formError, busy, onForm, onSave }: StreamPageViewProps) {
  return (
    <section className="card p-3 md:p-4">
      <h2 className="type-label">settings</h2>
      <div className="mt-3">
        <label htmlFor="min-usd" className="type-label block">
          minimum usd
        </label>
        <Input
          id="min-usd"
          value={form.minUsd}
          inputMode="decimal"
          placeholder="0"
          onChange={(event) => onForm({ ...form, minUsd: event.target.value })}
          className={cn(BOX, "h-10 md:max-w-40")}
        />
        <p className="type-small mt-1 text-chad-text-dim">
          a voice below this does not play. 0 plays all. a drop with no usd price plays only at 0.
        </p>
      </div>
      <div className="mt-4">
        <label htmlFor="blocked" className="type-label block">
          block list
        </label>
        <Textarea
          id="blocked"
          value={form.blocked}
          spellCheck={false}
          placeholder="x handles, by space or comma"
          onChange={(event) => onForm({ ...form, blocked: event.target.value })}
          className={cn(BOX, "min-h-20")}
        />
        <p className="type-small mt-1 text-chad-text-dim">
          voices from these senders never play. at most 100.
        </p>
      </div>
      {formError === null ? null : (
        <p className="type-small mt-3 text-chad-text" role="alert">
          {formError}
        </p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onSave}
        className="btn btn-primary mt-4 h-11 px-5"
      >
        save
      </button>
    </section>
  );
}
