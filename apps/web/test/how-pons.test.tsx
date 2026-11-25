/**
 * The `/how` Robinhood answer and the Pons coins. The
 * Robinhood line names Pons coins only while `GET /api/chains` lists `pons` in `launchpads` for
 * `robinhood`. No deploy is needed for the switch. With no api answer, an older api without the
 * field, `[]` or `null`, the line of today stays. Rendered with `react-dom/server`, no browser.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HowPage } from "@/components/how/HowPage";
import { faqFor, ponsOnOf } from "@/components/how/how";
import type { ChainInfo } from "@/lib/api";

const OFF = "on Robinhood Chain you can drop ETH and USDG";
const ON =
  "on Robinhood Chain you can drop ETH, USDG, coins launched on pons and a few listed coins";
const BOTH = ["solana", "robinhood"] as const;

/** The mainnet Robinhood chain as `GET /api/chains` sends it, trimmed to what the page reads. */
const robinhood = (launchpads?: readonly string[] | null): ChainInfo => ({
  key: "robinhood",
  chainId: 4663,
  family: "evm",
  nativeSymbol: "ETH",
  decimals: 18,
  defaultFeeBps: 100,
  minFee: "0",
  handleMode: true,
  ...(launchpads === undefined ? {} : { launchpads }),
});

const robinhoodLines = (faq: ReturnType<typeof faqFor>) =>
  (faq.find((item) => item.q === "which chains and coins")?.lines ?? []).filter((line) =>
    line.startsWith("on Robinhood Chain"),
  );

describe("ponsOnOf", () => {
  it("on only while robinhood lists pons", () => {
    expect(ponsOnOf([robinhood(["pons"])])).toBe(true);
  });

  it("the safe default: off with no api answer, [] , null, or an older api", () => {
    expect(ponsOnOf(null)).toBe(false);
    expect(ponsOnOf([robinhood([])])).toBe(false);
    expect(ponsOnOf([robinhood(null)])).toBe(false);
    expect(ponsOnOf([robinhood()])).toBe(false);
  });

  it("another chain with pons does not count", () => {
    expect(ponsOnOf([{ ...robinhood(["pons"]), key: "robinhood-testnet" }])).toBe(false);
  });
});

describe("/how, the Robinhood line", () => {
  it("off: the line of today, the default", () => {
    expect(robinhoodLines(faqFor(BOTH))).toEqual([OFF]);
    expect(robinhoodLines(faqFor(BOTH, { ponsOn: false }))).toEqual([OFF]);
  });

  it("on: the Pons line, in the same place, no other coin named", () => {
    const faq = faqFor(BOTH, { ponsOn: true });
    expect(robinhoodLines(faq)).toEqual([ON]);
    expect(faq.find((item) => item.q === "which chains and coins")?.lines).toEqual([
      "on Solana you can drop SOL, USDC, USDT and most Solana tokens, like memecoins or project tokens",
      ON,
      "risky tokens, ones that can be frozen or changed later, are refused",
    ]);
  });

  it("Robinhood not live: no Robinhood line, on or off", () => {
    expect(robinhoodLines(faqFor(["solana"], { ponsOn: true }))).toEqual([]);
  });

  it("the page: the Pons line once the api lists pons, today's line without an answer", () => {
    const live = ["solana", "robinhood"];
    const on = renderToStaticMarkup(<HowPage chains={[robinhood(["pons"])]} liveKeys={live} />);
    expect(on).toContain(ON);
    expect(on).not.toContain(OFF);
    const before = renderToStaticMarkup(<HowPage chains={[robinhood([])]} liveKeys={live} />);
    expect(before).toContain(OFF);
    expect(before).not.toContain(ON);
    const down = renderToStaticMarkup(<HowPage chains={null} liveKeys={live} />);
    expect(down).toContain(OFF);
    expect(down).not.toContain(ON);
  });
});
