import { X_LOGIN_NOTE } from "@/lib/x-login";

/**
 * The small line under the sign in with X button, in the look of
 * the other safety lines (`NO_SEED_LINE` on `/claim`).
 */
export function XLoginNote({ className = "" }: { className?: string }) {
  return (
    <p data-x-login-note="" className={`type-small text-chad-accent ${className}`.trim()}>
      {X_LOGIN_NOTE}
    </p>
  );
}
