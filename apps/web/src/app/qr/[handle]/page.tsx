import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { QrCard } from "@/components/profile/QrCard";
import { isQrHandle, qrSvgDataUrl } from "@/components/profile/stream-page";

/** For an OBS browser source: public, nothing secret, never in a search engine. */
export const metadata: Metadata = {
  title: "qr",
  robots: { index: false, follow: false },
};

type Params = Promise<{ handle: string }>;

/**
 * `/qr/<handle>`: the QR code of `https://dropchad.com/@<handle>`
 * and the line under it, drawn bare (no header, no footer, a clear page, `src/proxy.ts`). The QR
 * is made here on the server, so the page needs no script. A handle outside the X shape is not
 * found. No api call: it works in both states of the switch, like the chat link.
 */
export default async function Page({ params }: { params: Params }) {
  const { handle } = await params;
  if (!isQrHandle(handle)) notFound();
  return <QrCard handle={handle} qrDataUrl={await qrSvgDataUrl(handle)} />;
}
