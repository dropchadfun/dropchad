/**
 * Fakes for the ai check. No key, no network.
 *
 * - `createFakeVoiceChecker`: the `VoiceChecker` interface, for the routes. It blocks a text with
 *   `fakebadtopic`, is unavailable for a text with `fakecheckdown`, and allows the rest.
 * - `fakeMessagesApi`: a stand in for the Messages API, for the real client. It answers like the
 *   model: `block` when the sender text inside the tags holds `fakebadtopic`.
 */
import type { VoiceChecker, VoiceCheckResult } from "../src/voice-check.js";

export function createFakeVoiceChecker(): VoiceChecker & { readonly seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    check(text: string): Promise<VoiceCheckResult> {
      seen.push(text);
      if (text.includes("fakecheckdown")) {
        return Promise.resolve({ kind: "unavailable" });
      }
      if (text.includes("fakebadtopic")) {
        return Promise.resolve({ kind: "block", category: "violence" });
      }
      return Promise.resolve({ kind: "allow" });
    },
  };
}

export interface FakeCall {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: {
    model: string;
    max_tokens: number;
    system: string;
    messages: { role: string; content: string }[];
    output_config: { effort: string; format: { type: string; schema: unknown } };
    [key: string]: unknown;
  };
}

/** A Messages API answer with one text block. */
export function messagesAnswer(text: string, stopReason = "end_turn"): Response {
  return new Response(
    JSON.stringify({
      id: "msg_fake",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      stop_reason: stopReason,
      content: [
        { type: "thinking", thinking: "", signature: "fake" },
        { type: "text", text },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** A fake `fetch` that records each call and answers like the model would. */
export function fakeMessagesApi(answer?: (call: FakeCall) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: FakeCall[];
} {
  const calls: FakeCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const raw = typeof init?.body === "string" ? init.body : "";
    const body = JSON.parse(raw) as FakeCall["body"];
    const call: FakeCall = { url, init: init ?? {}, body };
    calls.push(call);
    if (answer !== undefined) {
      return answer(call);
    }
    const data = body.messages[0]?.content ?? "";
    return messagesAnswer(
      data.includes("fakebadtopic")
        ? '{"verdict":"block","category":"violence"}'
        : '{"verdict":"allow","category":"none"}',
    );
  };
  return { fetch: fakeFetch, calls };
}
