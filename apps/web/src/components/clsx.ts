/** Tiny classnames joiner — avoids a dep for a one-liner. */
export function clsx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
