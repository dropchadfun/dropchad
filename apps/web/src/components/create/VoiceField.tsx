"use client";

import { Play, Square } from "lucide-react";
import { useEffect, useState } from "react";

import { firstVoiceDraft, type CreateMode, type VoiceDraft } from "@/components/create/form";
import { VoiceWords, useVoicePlayback } from "@/components/drops/VoicePlayer";
import { Input } from "@/components/ui/input";
import {
  checkVoice,
  getVoiceSample,
  hasVoiceSample,
  voiceSampleAudioPath,
  type VoiceInput,
  type VoiceItem,
} from "@/lib/api";
import { readCsrfToken } from "@/lib/csrf";
import { cn } from "@/lib/utils";
import {
  VOICE_LINES,
  VOICE_TEXT_MAX,
  VOICE_WARNING,
  clampVoiceText,
  voiceCheckLine,
  voiceTextCount,
  type VoiceLine,
} from "@/lib/voice";

const link = "type-small interactive text-chad-text-dim hover:text-chad-text";

/** The check: signed in with the CSRF pair, then one line. */
async function runCheck(input: VoiceInput): Promise<VoiceLine> {
  const token = readCsrfToken();
  if (token === null) return { text: VOICE_LINES.signIn, tone: "error" };
  try {
    await checkVoice(input, token);
    return voiceCheckLine("ok");
  } catch (error) {
    return voiceCheckLine(error);
  }
}

/**
 * One voice: one pill, the round play circle on the left,
 * then the name. The name picks; the picked pill has a 1px `--chad-text` border. The circle plays
 * the sample; while it plays it shows a stop icon with a soft white pulse ring. A voice without a
 * sample is the name only.
 */
export function VoicePill({
  voice,
  picked,
  sample,
  playing,
  onPick,
  onPlay,
}: {
  voice: VoiceItem;
  picked: boolean;
  sample: boolean;
  playing: boolean;
  onPick: () => void;
  onPlay: () => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center rounded-full border bg-chad-surface transition",
        picked ? "border-chad-text" : "border-transparent hover:brightness-110",
      )}
    >
      {sample ? (
        <button
          type="button"
          aria-label={`${playing ? "stop" : "play"} ${voice.name} sample`}
          onClick={onPlay}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-chad-text-dim transition-colors hover:text-chad-text focus-visible:rounded-full active:translate-y-px motion-reduce:active:translate-y-0 md:h-8 md:w-8"
        >
          <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-chad-surface-2 md:h-6 md:w-6">
            {playing ? <span className="voice-pulse" aria-hidden="true" /> : null}
            {playing ? (
              <Square aria-hidden="true" className="size-3" fill="currentColor" />
            ) : (
              <Play aria-hidden="true" className="size-3" fill="currentColor" />
            )}
          </span>
        </button>
      ) : null}
      <button
        type="button"
        aria-pressed={picked}
        onClick={onPick}
        className={cn(
          "type-body flex h-11 items-center rounded-full font-medium whitespace-nowrap transition-colors focus-visible:rounded-full active:translate-y-px motion-reduce:active:translate-y-0 md:h-8",
          sample ? "pr-3 pl-1" : "px-3",
          picked ? "text-chad-text" : "text-chad-text-dim hover:text-chad-text",
        )}
      >
        {voice.name}
      </button>
    </div>
  );
}

/**
 * The voice field on `/create`, right under the GIF field. Drop
 * mode only, and only with at least one voice: otherwise nothing, and the page is as before.
 * `add a voice` opens it: the voice pills with a sample play circle for a voice with a sample,
 * the text box with its counter to 150, `check`, the line under the box, the
 * warning and `remove`. The check is a help: the create does not wait for it.
 */
export function VoiceField({
  mode,
  voices,
  value,
  onChange,
  samples,
}: {
  mode: CreateMode;
  voices: readonly VoiceItem[];
  value: VoiceDraft | null;
  onChange: (value: VoiceDraft | null) => void;
  /** Which voices have a sample. Absent: read from the sample route when the field opens. */
  samples?: Readonly<Record<string, boolean>>;
}) {
  const [found, setFound] = useState<Readonly<Record<string, boolean>>>(samples ?? {});
  const [line, setLine] = useState<{ for: string; line: VoiceLine } | null>(null);
  const [checking, setChecking] = useState(false);
  // The sample plays with the voice player, its words under the voices.
  const playback = useVoicePlayback();
  const [sampleKey, setSampleKey] = useState<string | null>(null);
  const open = value !== null;
  const shown = mode === "drop" && voices.length > 0;

  useEffect(() => {
    if (!open || samples !== undefined) return;
    let gone = false;
    void Promise.all(voices.map(async (v) => [v.key, await hasVoiceSample(v.key)] as const)).then(
      (pairs) => {
        if (!gone) setFound(Object.fromEntries(pairs));
      },
    );
    return () => {
      gone = true;
    };
  }, [open, samples, voices]);

  if (!shown) return null;

  const playingKey = playback.playing ? sampleKey : null;

  const play = (key: string) => {
    if (playingKey === key) {
      playback.stop();
      return;
    }
    setSampleKey(key);
    void getVoiceSample(key).then((sample) => {
      if (sample === null || sample.state !== "made") {
        setFound((was) => ({ ...was, [key]: false }));
        return;
      }
      playback.play(voiceSampleAudioPath(key), sample.words);
    });
  };

  // A line belongs to one voice and one text; a change clears it.
  const draftId = value === null ? "" : `${value.key}\n${value.text}`;
  const shownLine = line !== null && line.for === draftId ? line.line : null;
  const canCheck = value !== null && voiceTextCount(value.text) > 0 && !checking;

  return (
    <div>
      <span className="type-label">voice</span>
      {value === null ? (
        <button
          type="button"
          onClick={() => onChange(firstVoiceDraft(voices))}
          className="card type-body interactive mt-2 flex h-10 w-full items-center rounded-lg px-3 text-chad-text-dim hover:text-chad-text"
        >
          add a voice
        </button>
      ) : (
        <div className="card mt-2 rounded-lg p-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="voices">
            {voices.map((voice) => (
              <VoicePill
                key={voice.key}
                voice={voice}
                picked={value.key === voice.key}
                sample={found[voice.key] === true}
                playing={playingKey === voice.key}
                onPick={() => onChange({ ...value, key: voice.key })}
                onPlay={() => play(voice.key)}
              />
            ))}
          </div>
          {/* The sample's words: under the voice list. */}
          <VoiceWords words={playback.words} shown={playback.shown} />
          <div className="mt-3 flex items-center gap-2">
            <Input
              aria-label="voice text"
              value={value.text}
              maxLength={VOICE_TEXT_MAX * 2}
              onChange={(event) =>
                onChange({
                  ...value,
                  text: clampVoiceText(event.target.value.replace(/[\r\n]/g, " ")),
                })
              }
              placeholder="what the voice says"
              className="type-body h-10 rounded-lg border-chad-border bg-chad-surface"
            />
            <span className="type-small shrink-0 text-chad-text-dim">
              {voiceTextCount(value.text)}/{VOICE_TEXT_MAX}
            </span>
            <button
              type="button"
              disabled={!canCheck}
              onClick={() => {
                const id = draftId;
                setChecking(true);
                void runCheck({ key: value.key, text: value.text.trim() }).then((result) => {
                  setChecking(false);
                  setLine({ for: id, line: result });
                });
              }}
              className={cn(link, "shrink-0 disabled:opacity-50")}
            >
              check
            </button>
          </div>
          {shownLine ? (
            <p
              className={cn(
                "type-small mt-2",
                shownLine.tone === "error" ? "text-chad-error" : "text-chad-text-dim",
              )}
            >
              {shownLine.text}
            </p>
          ) : null}
          <p className="type-small mt-2 text-chad-text-dim">{VOICE_WARNING}</p>
          <button
            type="button"
            onClick={() => {
              playback.stop();
              onChange(null);
            }}
            className={cn(link, "mt-2")}
          >
            remove
          </button>
        </div>
      )}
    </div>
  );
}
