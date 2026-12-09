"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import { X_REVOKED_LINE, isRevokedLogin, withoutLoginMarks } from "@/lib/x-login";

/**
 * One quiet line after a login, only when the address carries
 * `login=ok&x=revoked`. Read once per page load, on the landing page only; the two marks are then
 * taken out of the address. Never in the server HTML.
 */
let landing: string | null | undefined;

function readLanding(): string | null {
  if (landing === undefined) {
    landing = isRevokedLogin(window.location.search) ? window.location.pathname : null;
  }
  return landing;
}

const noSubscribe = () => () => undefined;

export function XRevokedLine() {
  const pathname = usePathname();
  const shownOn = useSyncExternalStore(noSubscribe, readLanding, () => null);

  useEffect(() => {
    if (shownOn === null || !isRevokedLogin(window.location.search)) return;
    const { pathname: path, search, hash } = window.location;
    window.history.replaceState(window.history.state, "", path + withoutLoginMarks(search) + hash);
  }, [shownOn]);

  if (shownOn === null || shownOn !== pathname) return null;
  return (
    <p
      role="status"
      data-x-revoked=""
      className="type-small mx-auto w-full max-w-(--container-content) px-4 pt-3 text-center text-chad-text-dim"
    >
      {X_REVOKED_LINE}
    </p>
  );
}
