/** App version shown in the desk chrome. Sourced from apps/web package.json via next.config. */
export const APP_VERSION =
  process.env.NEXT_PUBLIC_APP_VERSION?.trim() || "0.0.0";
