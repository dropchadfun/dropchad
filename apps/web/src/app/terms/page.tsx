import type { Metadata } from "next";

import { betaSections, InLink, TrustPage } from "@/components/site/TrustPage";
import { dropCapWords } from "@/lib/beta";
import { TESTNET_ONLY, liveMainnetKeys } from "@/lib/chains";
import { readLiveChains } from "@/lib/live-chains";
import { NAME_WARNING } from "@/lib/social";

export const metadata: Metadata = {
  title: "terms",
  description: TESTNET_ONLY
    ? "the short terms for using dropchad on testnet."
    : "the short terms for using dropchad.",
};

/** `/terms`. Short and plain. */
export default async function Page() {
  // The caps of the live chains, from the api switch.
  const capWords = dropCapWords(liveMainnetKeys(undefined, await readLiveChains()));
  return (
    <TrustPage
      title="terms"
      intro="short and plain. by using dropchad you agree to this."
      sections={[
        // Mainnet: beta and caps per drop instead.
        ...(TESTNET_ONLY
          ? [
              {
                title: "testnet only",
                lines: [
                  "dropchad runs on testnets only. use test coins only. they have no value.",
                  "never send real coins to a drop.",
                ],
              },
            ]
          : betaSections(capWords)),
        {
          title: "on chain is final",
          lines: [
            "what happens on chain is final. we cannot undo a transfer, a claim or a refund.",
            "the fee is shown before you send.",
            "check every address before you send.",
          ],
        },
        {
          title: "your X account",
          lines: [
            "your X account is how you claim. if someone takes over your X account, they can claim your drops.",
            "that is your risk. keep it safe and turn on 2FA.",
          ],
        },
        {
          title: "your wallet",
          lines: [
            "you paste the wallet your claim goes to. if you paste a wrong address, the coins are gone.",
            "we cannot get them back.",
          ],
        },
        {
          title: "tokens",
          lines: [
            "on solana anyone can drop any token. we do not check tokens. a token here is not a pick by us.",
            "on robinhood chain only tokens on a list can be dropped. being on the list does not mean a token was checked or approved.",
            "claims are at your own risk.",
            "stablecoins like USDC, USDT and USDG are controlled by their issuers. they can freeze or remove balances. dropchad cannot change that.",
          ],
        },
        {
          title: "no advice",
          lines: ["dropchad is not financial advice. we never promise a price or returns."],
        },
        {
          title: "your part",
          lines: [
            "do not use dropchad for anything illegal.",
            "your wallet and your keys are yours to keep safe.",
          ],
        },
        {
          title: "voice messages",
          lines: ["the text of a voice message is sent to ElevenLabs to make the audio."],
        },
        {
          title: "no warranty",
          lines: [
            "dropchad is given as it is, with no warranty. it can have bugs.",
            "we can change or stop the service at any time.",
          ],
        },
        {
          title: "not X",
          lines: ["dropchad is not run by X. we use X login only to know who you are."],
        },
        {
          title: "our name",
          // Mint, so people read it, never a link.
          lines: [
            <span key="name" className="text-chad-accent">
              {NAME_WARNING}
            </span>,
          ],
        },
        {
          title: "questions",
          lines: [
            <>
              ask us on the <InLink href="/contact">contact page</InLink>.
            </>,
          ],
        },
      ]}
    />
  );
}
