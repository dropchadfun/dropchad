/**
 * The X login lines. Rendered with `react-dom/server`, no browser.
 *
 * - The note under the sign in with X button: on `/claim`, `/create` and `/stream` only.
 * - The `Done.` line: only for `login=ok&x=revoked`, never in the server HTML.
 * - `/privacy` says the access is removed after one read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ClaimView } from "@/components/drops/ClaimView";
import { StreamPageView, type StreamPageViewProps } from "@/components/profile/StreamPage";
import { XLoginNote } from "@/components/site/XLoginNote";
import { XRevokedLine } from "@/components/site/XRevokedLine";
import { X_LOGIN_NOTE, X_REVOKED_LINE, isRevokedLogin, withoutLoginMarks } from "@/lib/x-login";

const SRC = join(__dirname, "..", "src");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("the words", () => {
  it("are the exact lines", () => {
    expect(X_LOGIN_NOTE).toBe(
      "We only use X to check that the drop is yours. We never read your posts.",
    );
    expect(X_REVOKED_LINE).toBe("Done. We already removed our access to your X.");
  });
});

describe("the note under the sign in with X button", () => {
  it("has the look of the other safety lines", () => {
    const html = renderToStaticMarkup(<XLoginNote className="mt-3" />);
    expect(html).toContain('class="type-small text-chad-accent mt-3"');
    expect(html).toContain(X_LOGIN_NOTE);
  });

  it("is on /claim when signed out, and not when signed in", () => {
    const out = renderToStaticMarkup(
      <ClaimView session={null} claims={null} freshLoginSecondsLeft={600} selected={null} />,
    );
    expect(out).toContain(X_LOGIN_NOTE);
    const signedIn = renderToStaticMarkup(
      <ClaimView
        session={{ handle: "alice" }}
        claims={[]}
        freshLoginSecondsLeft={600}
        selected={null}
      />,
    );
    expect(signedIn).not.toContain(X_LOGIN_NOTE);
  });

  it("is on /stream when signed out", () => {
    const html = renderToStaticMarkup(
      <StreamPageView {...({ signedIn: false } as unknown as StreamPageViewProps)} />,
    );
    expect(html).toContain(X_LOGIN_NOTE);
  });

  it("is under the /create sign in button", () => {
    const page = read("components/create/CreateDrop.tsx");
    expect(page).toMatch(
      /btn btn-x mt-6">\s*sign in with X\s*<\/a>\s*<XLoginNote className="mt-3" \/>/,
    );
  });

  it("is nowhere else", () => {
    const users = [
      "components/drops/ClaimView.tsx",
      "components/create/CreateDrop.tsx",
      "components/profile/StreamPage.tsx",
    ];
    for (const path of [
      "components/site/Header.tsx",
      "components/site/BottomBar.tsx",
      "components/site/ReportBox.tsx",
      "components/drops/MyMultisends.tsx",
    ]) {
      expect(read(path)).not.toContain("XLoginNote");
    }
    for (const path of users) {
      expect(read(path).match(/<XLoginNote /g)).toHaveLength(1);
    }
  });
});

describe("the Done. line after a login", () => {
  it("shows only for login=ok together with x=revoked", () => {
    expect(isRevokedLogin("?login=ok&x=revoked")).toBe(true);
    expect(isRevokedLogin("?drop=abc&login=ok&x=revoked")).toBe(true);
    expect(isRevokedLogin("?login=ok")).toBe(false);
    expect(isRevokedLogin("?x=revoked")).toBe(false);
    expect(isRevokedLogin("?login=cancelled&x=revoked")).toBe(false);
    expect(isRevokedLogin("")).toBe(false);
  });

  it("takes only the two marks out of the address", () => {
    expect(withoutLoginMarks("?login=ok&x=revoked")).toBe("");
    expect(withoutLoginMarks("?drop=abc&login=ok&x=revoked")).toBe("?drop=abc");
    expect(withoutLoginMarks("?from=%2Fstream&login=ok&x=revoked")).toBe("?from=%2Fstream");
    expect(withoutLoginMarks("?to=Al_ce99&voice=1&login=ok&x=revoked")).toBe("?to=Al_ce99&voice=1");
  });

  it("is never in the server HTML", () => {
    expect(renderToStaticMarkup(<XRevokedLine />)).toBe("");
  });

  it("sits under the top bar on every page", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toMatch(/<Header \/>[\s\S]*<XRevokedLine \/>[\s\S]*\{children\}/);
  });
});

describe("/privacy", () => {
  it("says the access is removed after one read", () => {
    const page = read("app/privacy/page.tsx");
    expect(page).toContain(
      "the X login token is used once to read your X id, handle, name and picture, then we remove our access at once.",
    );
  });
});
