import { FitLine } from "@/components/site/FitLine";

/**
 * The QR page card: the QR code of the chat link and the line
 * `dropchad.com/@<handle>` under it, nothing else. A dark, nearly solid card on a clear page, so
 * it reads on any game; the streamer moves and resizes it in OBS.
 */
export function QrCard({ handle, qrDataUrl }: { handle: string; qrDataUrl: string }) {
  return (
    <main className="flex w-full p-6">
      <div className="qr-card inline-flex flex-col items-center gap-3 rounded-3xl p-5">
        {/* eslint-disable-next-line @next/next/no-img-element -- an svg data url made on the server */}
        <img
          src={qrDataUrl}
          alt={`qr code for dropchad.com/@${handle}`}
          width={320}
          height={320}
          className="size-80 rounded-xl"
        />
        {/* One line, as wide as the QR at most, shrinking to fit. */}
        <div className="w-80">
          <FitLine
            text={`dropchad.com/@${handle}`}
            maxPx={24}
            minPx={10}
            className="qr-line text-center"
          />
        </div>
      </div>
    </main>
  );
}
