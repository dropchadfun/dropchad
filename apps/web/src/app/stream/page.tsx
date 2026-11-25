import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { StreamPage } from "@/components/profile/StreamPage";
import { overlaySwitchOn } from "@/components/profile/stream-page";
import { apiOrigin } from "@/lib/api-origin";

export const dynamic = "force-dynamic";

/** Personal: the streamer's own page. Never in a search engine. */
export const metadata: Metadata = {
  title: "stream",
  robots: { index: false, follow: false },
};

/**
 * The status of `GET /api/stream/overlay` without a session: `404` while `STREAM_OVERLAY` is
 * off, `401` while it is on. `null` when the api did not answer.
 */
async function overlayStatus(): Promise<number | null> {
  try {
    const response = await fetch(`${apiOrigin()}/api/stream/overlay`, { cache: "no-store" });
    return response.status;
  } catch {
    return null;
  }
}

/**
 * `/stream`. With the switch off, the route answers as if
 * it did not exist. The rest comes from the browser, which carries the session cookie.
 */
export default async function Page() {
  if (!overlaySwitchOn(await overlayStatus())) notFound();
  return <StreamPage />;
}
