/**
 * Build piece: the stream overlay switch in config.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { loadConfig, redactedConfig } from "../src/config.js";
import { TEST_ENV } from "./harness.js";

const base: NodeJS.ProcessEnv = { ...TEST_ENV };

describe("the stream overlay switch", () => {
  it("is off by default", () => {
    expect(loadConfig(base).STREAM_OVERLAY).toBe("off");
  });

  it("takes on and off only", () => {
    expect(loadConfig({ ...base, STREAM_OVERLAY: "on" }).STREAM_OVERLAY).toBe("on");
    expect(loadConfig({ ...base, STREAM_OVERLAY: "off" }).STREAM_OVERLAY).toBe("off");
    for (const bad of ["yes", "ON", "1", "true"]) {
      expect(() => loadConfig({ ...base, STREAM_OVERLAY: bad }), bad).toThrow(/STREAM_OVERLAY/);
    }
  });

  it("is printed in the redacted config", () => {
    expect(redactedConfig(loadConfig({ ...base, STREAM_OVERLAY: "on" })).STREAM_OVERLAY).toBe("on");
  });

  it("is named in .env.example, off, with no value to hide", () => {
    const example = readFileSync(join(import.meta.dirname, "..", ".env.example"), "utf8");
    expect(example).toMatch(/^STREAM_OVERLAY=off$/m);
  });
});
