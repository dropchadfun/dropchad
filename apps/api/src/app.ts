/**
 * The Hono app.
 *
 * Everything the routes need is passed in as `deps`, never imported as a module singleton. That
 * is what lets a test build a whole api over an in-memory database and a stubbed X endpoint, and
 * run the real route code rather than a copy of it.
 *
 * Every route lives under `/api`, because in dev `apps/web` owns port 3000 and rewrites `/api`
 * to this process on 4000, and in production both sit behind one origin. One origin is not a style choice: the PKCE
 * cookie and the session cookie are host scoped, and a split origin breaks the login.
 */
import { Hono } from "hono";

import type { XClient } from "./auth/x-client.js";
import type { ChainAdapters } from "./chain/adapter.js";
import type { SvmReader } from "./chain/svm/reader.js";
import type { EvmTokenChecker } from "./chain/evm/token-check.js";
import type { TokenChecker } from "./chain/svm/token-check.js";
import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import type { IndexerClient } from "./indexer/client.js";
import type { DropEventBus, ReceiverEventBus } from "./worker/events.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createBoardRoutes } from "./routes/boards.js";
import { createTrendingRoutes } from "./routes/trending.js";
import { createClaimRoutes } from "./routes/claims.js";
import { createPauseReader } from "./drops/creates-switch.js";
import { createChainRoutes } from "./routes/chains.js";
import { createDevRoutes } from "./routes/dev.js";
import { createDropRoutes, createStatsRoutes } from "./routes/drops.js";
import { createHandleRoutes } from "./routes/handles.js";
import { createHealthRoutes } from "./routes/health.js";
import { createMeRoutes } from "./routes/me.js";
import { createMyMultisendRoutes } from "./routes/my-multisends.js";
import { securityHeaders } from "./security-headers.js";
import { createStreamAuthRoutes } from "./routes/stream-auth.js";
import { createTokenRoutes } from "./routes/tokens.js";
import { createUserRoutes } from "./routes/users.js";
import { createVoiceRoutes } from "./routes/voices.js";
import { createVoiceCheckRoutes } from "./routes/voice.js";
import { createVoiceAdminRoutes } from "./routes/voice-admin.js";
import { createStreamOverlayRoutes } from "./routes/stream-overlay.js";
import { createOverlayFeedRoutes } from "./routes/overlay.js";
import { createReportRoutes } from "./routes/report.js";
import { createOverlayHub, type OverlayHub } from "./stream-overlay.js";
import type { VoiceChecker } from "./voice-check.js";
import type { WordList } from "./voice-text.js";
import type { PriceService } from "./prices/service.js";
import type { Binders } from "./binder/binders.js";
import { createBindRoutes } from "./routes/bind.js";

/**
 * Why Solana drops cannot be created right now, when they cannot. Shown by the write routes and
 * `/api/health` so the reason is one `curl` away.
 */
export interface SolanaStatus {
  readonly kind: "off" | "config_missing" | "on";
  readonly chainKey: string;
  readonly detail: string;
}

export interface AppDeps {
  readonly config: Config;
  readonly db: Database;
  readonly xClient: XClient;
  /** The read side. Forwards to the indexer while both run on their own PGlite. */
  readonly indexer: IndexerClient;
  /** Injectable clock. Tests move time forward to expire a session without waiting thirty days. */
  readonly now: () => Date;
  /**
   * The live bus the worker emits on and the SSE route listens to. Always present, even with no
   * relayer: a read only api still serves the stream, it just never has anything to say.
   */
  readonly events: DropEventBus & ReceiverEventBus;
  /**
   * The write side: one chain adapter per configured relayer, each able to send only its own
   * short list of calls. **Optional on purpose.** Without any relayer key the api still starts
   * and every read route works; only the write routes answer `503 relayer_not_configured`. That
   * is what lets the test suite and a read only deployment run with no key anywhere near them.
   */
  readonly writeSides?: ChainAdapters | undefined;
  /** What the Solana write side is doing, for the routes that have to say so. */
  readonly solana?: SolanaStatus | undefined;
  /**
   * The Solana read side: our rows read back from the cluster. Needs only an RPC url, never a
   * key, so it is present on a read only api too. Absent when `SOLANA_DEVNET_RPC_URL` is unset.
   */
  readonly solanaReader?: SvmReader | undefined;
  /**
   * The token check, over the same RPC url as the read side, never a key. Absent when
   * `SOLANA_DEVNET_RPC_URL` is unset; the route then answers `503 solana_unavailable`.
   */
  readonly tokenChecker?: TokenChecker | undefined;
  /**
   * The Robinhood token check, over the EVM read client. Absent until
   * `DropFactoryV3` is recorded in `packages/chains`: `?chain=robinhood` stays
   * `400 chain_not_supported` and Robinhood token drops stay off.
   */
  readonly evmTokenChecker?: EvmTokenChecker | undefined;
  /** The `fetch` the X handle lookup uses. Absent means the global one; the tests stub it. */
  readonly xFetch?: typeof fetch | undefined;
  /** The `fetch` the Kick and Twitch clients use. Absent means the global one. */
  readonly streamFetch?: typeof fetch | undefined;
  /**
   * The usd feed, the one the worker freezes prices with. The create guard reads it;
   * absent means no price, and `POST /api/drops` answers `503 price_unavailable`.
   */
  readonly prices?: PriceService | undefined;
  /** The binder keys, `src/binder`. A chain without one answers `503 binder_not_configured`. */
  readonly binders?: Binders | undefined;
  /**
   * The commitment blind of a new drop. Absent means 32 fresh random bytes, which is
   * what runs; a test fixes it only when it must know a commitment before the drop exists.
   */
  readonly randomBlind?: (() => `0x${string}`) | undefined;
  /** Absent means `WAITING_DROPS_MAX`, what runs; a test sets it to reach alone. */
  readonly waitingDropsMax?: number | undefined;
  /** alert 5: told of every unhandled error, never its message. Absent means nobody counts. */
  readonly onUnhandledError?: (() => void) | undefined;
  /**
   * The ai check model. Absent: every voice check is
   * `503 voice_check_unavailable`, fail closed.
   */
  readonly voiceChecker?: VoiceChecker | undefined;
  /** The word list of `VOICE_WORDS_FILE`, read at start. Absent: as above. */
  readonly voiceWords?: WordList | undefined;
  /** The tickets and the open overlay feeds. Absent: a fresh one. */
  readonly overlayHub?: OverlayHub | undefined;
  /**
   * sends one report to the private alert chat, plain text. `null` when sent, else a
   * status. Absent (no private chat set up): `503 report_unavailable`.
   */
  readonly report?: ((text: string) => Promise<string | null>) | undefined;
}

export interface AppEnv {
  Variables: {
    deps: AppDeps;
  };
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use("*", securityHeaders());
  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
  });

  const api = new Hono<AppEnv>();
  // one pause read for `GET /api/chains` and `POST /api/drops`.
  const pauses = createPauseReader();
  api.route("/health", createHealthRoutes());
  api.route("/chains", createChainRoutes(pauses));
  api.route("/auth", createAuthRoutes());
  api.route("/auth", createStreamAuthRoutes());
  // The sender's own multisends, before `/me`.
  api.route("/me/multisends", createMyMultisendRoutes());
  api.route("/me", createMeRoutes());
  api.route("/drops", createDropRoutes(pauses));
  api.route("/drops", createBindRoutes());
  api.route("/stats", createStatsRoutes());
  api.route("/boards", createBoardRoutes());
  api.route("/trending", createTrendingRoutes());
  api.route("/users", createUserRoutes());
  api.route("/handles", createHandleRoutes());
  api.route("/claims", createClaimRoutes());
  api.route("/tokens", createTokenRoutes());
  // The voice list, `[]` while the switch is off.
  api.route("/voices", createVoiceRoutes());
  // The voice text check, `404` while the switch is off.
  api.route("/voice", createVoiceCheckRoutes());
  // The fast delete, `404` for everyone but the one admin X id.
  api.route("/admin/voice", createVoiceAdminRoutes());
  // 5 and 7: the overlay link, its settings, the ticket and the feed, one hub
  // for both; `404` while the switch is off.
  const overlayHub = deps.overlayHub ?? createOverlayHub();
  api.route("/stream", createStreamOverlayRoutes(overlayHub));
  api.route("/overlay", createOverlayFeedRoutes(overlayHub));
  // report a bug or idea, to the private alert chat.
  api.route("/report", createReportRoutes());
  // Answers 404 unless NODE_ENV is development and the host is localhost. See the file.
  api.route("/dev", createDevRoutes());

  app.route("/api", api);

  app.notFound((c) => c.json({ error: "not_found" }, 404));

  app.onError((error, c) => {
    // The message is never sent to the client: it can carry a code, a token or a query. The
    // server log gets the real thing, the caller gets a shape it can branch on.
    console.error("unhandled error", error);
    deps.onUnhandledError?.();
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}
