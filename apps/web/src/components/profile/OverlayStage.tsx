"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { VoiceWords } from "@/components/drops/VoicePlayer";
import { FitLine } from "@/components/site/FitLine";
import {
  ApiError,
  dropVoiceAudioPath,
  getOverlayTicket,
  markOverlayPlayed,
  overlayLivePath,
} from "@/lib/api";
import {
  clipEndDelayMs,
  coinLogoOf,
  initialOverlay,
  overlayReducer,
  playedDropOf,
  reconnectDelayMs,
  secretFromHash,
  type OverlayEvent,
  type OverlayState,
} from "@/lib/overlay";
import { scheduleWords } from "@/lib/voice-player";

/** A link that is not valid any more: asked again once a minute, quietly. */
const BAD_LINK_RETRY_MS = 60_000;

type Problem = "no_key" | "bad_link";

/**
 * The overlay for an OBS browser source. The secret is read from
 * the url fragment only, kept in memory, and sent only in a request body: the ticket and
 * `played`. The feed url holds the one use ticket. When the feed drops, a new ticket and a new
 * feed, after 1, 2, 5, 10, then every 30 seconds.
 */
export function OverlayStage() {
  const [state, dispatch] = useReducer(overlayReducer, initialOverlay);
  const [problem, setProblem] = useState<Problem | null>(null);
  // The words said of the clip `id`; a new clip starts at none without a reset.
  const [said, setSaid] = useState({ id: 0, count: 0 });
  const secret = useRef<string | null>(null);
  const current = useRef<OverlayState>(initialOverlay);

  useEffect(() => {
    current.current = state;
  }, [state]);

  /** Every event goes through here: a drop clip that ends or is skipped is marked played. */
  const send = useCallback((event: OverlayEvent) => {
    const drop = playedDropOf(current.current, event);
    const key = secret.current;
    if (drop !== null && key !== null) void markOverlayPlayed(key, drop).catch(() => undefined);
    current.current = overlayReducer(current.current, event);
    dispatch(event);
  }, []);

  // The ticket, then the feed; again with a new ticket when it drops.
  useEffect(() => {
    const key = secretFromHash(window.location.hash);
    if (key === null) {
      queueMicrotask(() => setProblem("no_key"));
      return;
    }
    secret.current = key;
    let stopped = false;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;

    const retry = (ms: number) => {
      timer = setTimeout(() => void connect(), ms);
    };

    async function connect(): Promise<void> {
      if (stopped) return;
      let ticket: string;
      try {
        ticket = (await getOverlayTicket(key as string)).ticket;
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status === 404) {
          setProblem("bad_link");
          retry(BAD_LINK_RETRY_MS);
        } else {
          retry(reconnectDelayMs(tries++));
        }
        return;
      }
      if (stopped) return;
      setProblem(null);
      const feed = new EventSource(overlayLivePath(ticket));
      source = feed;
      const on = (name: string, take: (data: unknown) => void) =>
        feed.addEventListener(name, (message) => {
          try {
            take(JSON.parse((message as MessageEvent<string>).data) as unknown);
          } catch {
            // A frame that does not read is left out.
          }
        });
      on("snapshot", (data) => {
        tries = 0;
        send({
          type: "snapshot",
          ...(data as Omit<Extract<OverlayEvent, { type: "snapshot" }>, "type">),
        });
      });
      on("voice", (data) =>
        send({ type: "voice", clip: data as Extract<OverlayEvent, { type: "voice" }>["clip"] }),
      );
      on("control", (data) =>
        send({
          type: "control",
          control: data as Extract<OverlayEvent, { type: "control" }>["control"],
        }),
      );
      feed.onerror = () => {
        feed.close();
        if (source === feed) source = null;
        if (!stopped) retry(reconnectDelayMs(tries++));
      };
    }

    void connect();
    return () => {
      stopped = true;
      source?.close();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [send]);

  // The clip playing: the audio fetched when it starts, the words on time, then 4 seconds.
  const clip = state.current;
  const id = state.playing;
  useEffect(() => {
    if (clip === null) return;
    let over = false;
    let stopWords: (() => void) | undefined;
    let end: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (over) return;
      over = true;
      send({ type: "done" });
    };
    const url =
      clip.test === true
        ? (clip.audioUrl ?? null)
        : clip.drop === null
          ? null
          : dropVoiceAudioPath(clip.drop);
    if (url === null) {
      queueMicrotask(finish);
      return;
    }
    const sound = new Audio(url);
    // Audio that does not load: the clip is skipped, and marked played.
    sound.onerror = finish;
    sound.play().then(() => {
      if (over) return;
      stopWords = scheduleWords(clip.words, (count) => setSaid({ id, count }));
      end = setTimeout(finish, clipEndDelayMs(clip.words));
    }, finish);
    return () => {
      over = true;
      sound.onerror = null;
      sound.pause();
      stopWords?.();
      if (end !== undefined) clearTimeout(end);
    };
  }, [clip, id, send]);

  return <OverlayView state={state} shown={said.id === id ? said.count : 0} problem={problem} />;
}

const PROBLEM_LINE: Record<Problem, string> = {
  no_key: "this overlay link has no key. copy it again from dropchad.com/stream.",
  bad_link: "this overlay link is not valid. make a new one on dropchad.com/stream.",
};

/** The overlay itself, no state: the clip card, and a line for a bad link. No QR. */
export function OverlayView({
  state,
  shown,
  problem = null,
}: {
  state: OverlayState;
  shown: number;
  problem?: Problem | null;
}) {
  const clip = state.current;
  const logo = clip === null ? null : coinLogoOf(clip);
  return (
    <main className="relative h-dvh w-full overflow-hidden">
      {problem === null ? null : (
        <p className="type-small absolute top-6 left-6 rounded-lg bg-chad-surface px-3 py-2 text-chad-text">
          {PROBLEM_LINE[problem]}
        </p>
      )}

      {clip === null ? null : (
        <div className="absolute inset-x-0 bottom-10 flex justify-center px-6">
          <div
            key={state.playing}
            className="overlay-pop overlay-card card w-full max-w-240 rounded-3xl p-7"
          >
            <div className="flex items-center gap-3">
              {clip.senderImageUrl === null ? (
                <span className="overlay-name flex size-18 shrink-0 items-center justify-center rounded-full bg-chad-surface-2">
                  {clip.sender.slice(0, 1)}
                </span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- an X picture, fixed size
                <img
                  src={clip.senderImageUrl}
                  alt=""
                  width={72}
                  height={72}
                  referrerPolicy="no-referrer"
                  className="size-18 shrink-0 rounded-full"
                />
              )}
              <div className="min-w-0 flex-1">
                {/* One line, shrinking to fit the card. */}
                <FitLine text={`@${clip.sender}`} maxPx={32} minPx={14} className="overlay-name" />
                {clip.amount === null || clip.coin === null ? null : (
                  <p className="overlay-amount mt-1 flex items-center gap-2 text-chad-accent">
                    {logo === null ? null : (
                      // eslint-disable-next-line @next/next/no-img-element -- a coin logo, fixed size
                      <img
                        src={logo}
                        alt=""
                        width={36}
                        height={36}
                        referrerPolicy="no-referrer"
                        className="size-9 shrink-0 rounded-full"
                      />
                    )}
                    <span>{`${clip.amount} ${clip.coin}`}</span>
                  </p>
                )}
              </div>
              {clip.test === true ? (
                <span className="pill type-small shrink-0 text-chad-text-dim">test</span>
              ) : null}
            </div>
            <VoiceWords words={clip.words} shown={shown} />
          </div>
        </div>
      )}
    </main>
  );
}
