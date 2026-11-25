"use client";

import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { getDrop, type VoiceAnswer, type VoiceWord } from "@/lib/api";
import { cn } from "@/lib/utils";
import { nextReadDelay, scheduleWords, waveBars } from "@/lib/voice-player";

/**
 * Plays one clip and shows its words on time. The audio is fetched
 * only when play is pressed. `pause` keeps the place and the words said; play goes on from there.
 * `stop` ends it and shows the full text (the create page sample). At the end the full text stays
 * and play starts again from the first word; audio that does not load shows no words. `progress`
 * is the audio's own time over its length, 0 to 1. Shared by the drop page, the claim card and the
 * create page sample.
 */
export function useVoicePlayback() {
  const [shown, setShown] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [words, setWords] = useState<readonly VoiceWord[]>([]);
  const audio = useRef<HTMLAudioElement | null>(null);
  const audioUrl = useRef<string | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  const frame = useRef<number | null>(null);

  const quiet = useCallback(() => {
    cancel.current?.();
    cancel.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  const halt = useCallback(() => {
    quiet();
    audio.current?.pause();
    audio.current = null;
    audioUrl.current = null;
    setPlaying(false);
  }, [quiet]);

  useEffect(() => halt, [halt]);

  /** Runs once the audio plays: the words from its time, and the progress every frame. */
  const follow = useCallback(
    (sound: HTMLAudioElement, clipWords: readonly VoiceWord[]) => {
      quiet();
      cancel.current = scheduleWords(clipWords, setShown, sound.currentTime * 1000);
      const step = () => {
        if (audio.current !== sound) return;
        const length = sound.duration;
        if (length > 0 && Number.isFinite(length)) setProgress(sound.currentTime / length);
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [quiet],
  );

  const play = useCallback(
    (url: string, clipWords: readonly VoiceWord[]) => {
      const held = audio.current;
      if (held !== null && audioUrl.current === url) {
        // Paused: go on from the same place.
        setPlaying(true);
        held.play().then(
          () => {
            if (audio.current === held) follow(held, clipWords);
          },
          () => {
            if (audio.current !== held) return;
            halt();
            setShown(0);
            setProgress(0);
          },
        );
        return;
      }
      halt();
      setWords(clipWords);
      setShown(0);
      setProgress(0);
      setPlaying(true);
      const sound = new Audio(url);
      audio.current = sound;
      audioUrl.current = url;
      sound.onended = () => {
        quiet();
        audio.current = null;
        audioUrl.current = null;
        setShown(clipWords.length);
        setProgress(1);
        setPlaying(false);
      };
      sound.onerror = () => {
        halt();
        setShown(0);
        setProgress(0);
      };
      sound.play().then(
        () => {
          if (audio.current === sound) follow(sound, clipWords);
        },
        () => {
          if (audio.current !== sound) return;
          halt();
          setShown(0);
          setProgress(0);
        },
      );
    },
    [follow, halt, quiet],
  );

  /** A tap while playing on the player box: the audio pauses, the place and the words stay. */
  const pause = useCallback(() => {
    quiet();
    audio.current?.pause();
    setPlaying(false);
  }, [quiet]);

  /** The create page sample: the audio stops and the full text shows. */
  const stop = useCallback(() => {
    halt();
    setShown(words.length);
  }, [halt, words.length]);

  return { play, pause, stop, playing, progress, shown, words };
}

/** The words said so far, in the `h2` size, white with a white glow; each one pops in. */
export function VoiceWords({ words, shown }: { words: readonly VoiceWord[]; shown: number }) {
  if (shown <= 0) return null;
  return (
    <p className="type-h2 voice-words mt-3">
      {words.slice(0, shown).map((word, i) => (
        <span key={i}>
          <span className="voice-word">{word.w}</span>{" "}
        </span>
      ))}
    </p>
  );
}

/** The label, with its short glitch every 3 seconds. */
function VoiceLabel() {
  return (
    <span className="voice-glitch type-body shrink-0 font-medium text-chad-text">
      voice message
    </span>
  );
}

/**
 * The player box: a big round mint play button on the left, pause while
 * playing, the label, then the waveform. The bars are a fixed pattern from `seed`, the drop id;
 * grey, with a mint copy shown from the left up to `progress`. `waiting`: the same box greyed,
 * the button not pressable, `loading` in place of the waveform.
 */
export function VoiceBox({
  seed,
  state,
  playing,
  progress,
  onToggle,
}: {
  seed: string;
  state: "made" | "waiting";
  playing: boolean;
  progress: number;
  onToggle: () => void;
}) {
  const waiting = state === "waiting";
  const bars = waveBars(seed).map((height, i) => <i key={i} style={{ height: `${height}%` }} />);
  const done = Math.round(Math.min(1, Math.max(0, progress)) * 1000) / 10;
  return (
    <div
      className={cn(
        "voice-box mt-3 flex items-center gap-3 rounded-xl border border-chad-border bg-chad-surface-2 p-3 md:gap-4 md:p-4",
        waiting && "opacity-50",
      )}
    >
      <button
        type="button"
        disabled={waiting}
        aria-label={
          waiting ? "voice message loading" : `${playing ? "pause" : "play"} voice message`
        }
        onClick={onToggle}
        className="voice-play flex size-14 shrink-0 items-center justify-center rounded-full"
      >
        {playing ? (
          <Pause aria-hidden="true" className="size-6" fill="currentColor" />
        ) : (
          <Play aria-hidden="true" className="ml-0.5 size-6" fill="currentColor" />
        )}
      </button>
      <VoiceLabel />
      {waiting ? (
        <span className="type-small ml-auto text-chad-text-dim">loading</span>
      ) : (
        <span
          role="progressbar"
          aria-label="voice message progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(done)}
          className="voice-wave"
        >
          <span className="voice-bars" aria-hidden="true">
            {bars}
          </span>
          <span
            className="voice-bars-lit"
            aria-hidden="true"
            style={{ clipPath: `inset(0 ${Math.round((100 - done) * 10) / 10}% 0 0)` }}
          >
            {bars}
          </span>
        </span>
      )}
    </div>
  );
}

/**
 * The player box under the sender picture, and its words under it. `made`: play.
 * `waiting`: the same box greyed with `loading`, and the drop is read again until the clip is made
 * or gone, every 3 seconds for a minute, then every 15, for at most 10 minutes. `null`: nothing.
 */
export function VoicePlayer({
  answer,
  audioUrl,
  address,
}: {
  answer: VoiceAnswer | null | undefined;
  audioUrl: string;
  /** The drop to read again while waiting, and the seed of the waveform. Absent: no reads. */
  address?: string;
}) {
  const [current, setCurrent] = useState<VoiceAnswer | null>(answer ?? null);
  const { play, pause, playing, progress, shown, words } = useVoicePlayback();

  // A new answer from the page replaces the one read here, during render, not in an effect.
  const [given, setGiven] = useState(answer);
  if (answer !== given) {
    setGiven(answer);
    setCurrent(answer ?? null);
  }

  const waiting = current?.state === "waiting";
  useEffect(() => {
    if (!waiting || address === undefined) return;
    const opened = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const next = () => {
      const delay = nextReadDelay(Date.now() - opened);
      if (delay === null) return;
      timer = setTimeout(() => {
        getDrop(address).then(
          (fresh) => {
            if (gone) return;
            const voice = fresh.ours.data?.voice ?? null;
            setCurrent(voice);
            if (voice?.state === "waiting") next();
          },
          () => {
            if (!gone) next();
          },
        );
      }, delay);
    };
    next();
    return () => {
      gone = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [waiting, address]);

  if (current === null) return null;

  const clip = current;
  return (
    <div>
      <VoiceBox
        seed={address ?? audioUrl}
        state={clip.state}
        playing={playing}
        progress={progress}
        onToggle={() => {
          if (clip.state !== "made") return;
          if (playing) pause();
          else play(audioUrl, clip.words);
        }}
      />
      <VoiceWords words={words} shown={shown} />
    </div>
  );
}
