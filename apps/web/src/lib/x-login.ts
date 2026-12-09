/**
 * The X login lines.
 *
 * - `X_LOGIN_NOTE`: one small line under the sign in with X button on `/claim`, `/create` and
 *   `/stream`.
 * - `X_REVOKED_LINE`: one quiet line after a login, only when the api marked the redirect
 *   `login=ok&x=revoked`, so X confirmed the revoke.
 */
export const X_LOGIN_NOTE =
  "We only use X to check that the drop is yours. We never read your posts.";

export const X_REVOKED_LINE = "Done. We already removed our access to your X.";

/** True only for `login=ok` together with `x=revoked`. */
export function isRevokedLogin(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get("login") === "ok" && params.get("x") === "revoked";
}

/** The query without the two login marks, with its `?`, or `""` when nothing is left. */
export function withoutLoginMarks(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("login");
  params.delete("x");
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}
