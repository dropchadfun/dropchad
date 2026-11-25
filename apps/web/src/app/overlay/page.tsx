import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { OverlayStage } from "@/components/profile/OverlayStage";
import { overlaySwitchOn } from "@/components/profile/stream-page";
import { apiOrigin } from "@/lib/api-origin";

export const dynamic = "force-dynamic";

/** For an OBS browser source only: never in a search engine, never a referrer. */
export const metadata: Metadata = {
  title: "overlay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** `404` while `STREAM_OVERLAY` is off, `401` while it is on; `null` when the api did not answer. */
async function overlayStatus(): Promise<number | null> {
  try {
    const response = await fetch(`${apiOrigin()}/api/stream/overlay`, { cache: "no-store" });
    return response.status;
  } catch {
    return null;
  }
}

/**
 * `/overlay`: a clear page for OBS, no header and no footer (the
 * root layout draws it bare, `src/proxy.ts`). With the switch off, the route answers as
 * if it did not exist. The secret stays in the fragment, which never reaches this server.
 */
export default async function Page() {
  if (!overlaySwitchOn(await overlayStatus())) notFound();
  return <OverlayStage />;
}
