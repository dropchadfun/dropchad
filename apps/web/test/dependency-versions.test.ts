/**
 * The dependency upgrade. `next` 16.3.8 closes the audit alerts of
 * 16.3.5: GHSA-vcvr (next/og), GHSA-cjq9 (image optimization), GHSA-4jqv and GHSA-mcj8 (SSG and
 * ISR cache poisoning), GHSA-3w37 and GHSA-h694 (`use cache`), GHSA-f87g (metadata image routes),
 * GHSA-39w2 (dev server). `eslint-config-next` moves with it. Both pinned exact, no `^`.
 * `next` 16.4.6 closes GHSA-2464 (image optimization with SVG, fixed by sharp 0.35.5 or later),
 * GHSA-673q (`use cache`) and GHSA-p3m5 (Server Actions). `eslint-config-next` follows to
 * 16.4.6 and `shadcn` (the component generator, a dev tool) to 4.23.0, which drops the audit
 * alerts of its own dependencies. `shadcn` 4.24.1 moves its `systeminformation` and `ts-morph`
 * past their audit alerts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "..");
const ROOT = join(WEB, "..", "..");

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

const declared = {
  ...(json(join(WEB, "package.json")).dependencies as Record<string, string>),
  ...(json(join(WEB, "package.json")).devDependencies as Record<string, string>),
};

function installed(name: string): string {
  return json(join(ROOT, "node_modules", name, "package.json")).version as string;
}

describe("the web dependencies", () => {
  it("declares next and eslint-config-next exactly 16.4.6", () => {
    expect(declared.next).toBe("16.4.6");
    expect(declared["eslint-config-next"]).toBe("16.4.6");
  });

  it("has next and eslint-config-next 16.4.6 installed", () => {
    expect(installed("next")).toBe("16.4.6");
    expect(installed("eslint-config-next")).toBe("16.4.6");
  });

  it("declares and has shadcn exactly 4.24.1", () => {
    expect(declared.shadcn).toBe("4.24.1");
    expect(installed("shadcn")).toBe("4.24.1");
  });

  it("has sharp 0.35.5 or later installed, the fix for the image optimizer with SVG", () => {
    const [major, minor, patch] = installed("sharp").split(".").map(Number);
    expect(major).toBe(0);
    expect(minor! > 35 || (minor === 35 && patch! >= 5)).toBe(true);
  });
});
