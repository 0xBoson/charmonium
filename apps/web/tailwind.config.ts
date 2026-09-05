import type { Config } from "tailwindcss";

/**
 * Charmonium design tokens. The name is the J/ψ "charmonium" meson — a charm
 * quark bound to its antiquark, a neutral two-sided bound state. The palette
 * encodes that duality: bid/long = cyan (particle), ask/short = magenta
 * (antiparticle), with a single warm resonance-gold accent for primary action.
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // detector void — not pure black
        void: {
          DEFAULT: "#0A0E1A",
          800: "#0E1424",
          700: "#141B30",
          600: "#1C2440",
        },
        line: "#232C48",
        ink: {
          DEFAULT: "#EAF0FF",
          dim: "#8C97B8",
          faint: "#5A6688",
        },
        // the two sides
        bid: { DEFAULT: "#3DE1C5", glow: "#3DE1C5" },
        ask: { DEFAULT: "#FB6A9E", glow: "#FB6A9E" },
        // resonance accent — primary action + headline readout
        gold: { DEFAULT: "#F6C453", deep: "#D9A62E" },
        warn: "#F6C453",
        danger: "#FB6A9E",
      },
      fontFamily: {
        display: ["var(--font-display)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem", letterSpacing: "0.04em" }],
      },
      boxShadow: {
        "glow-bid": "0 0 24px -6px rgba(61,225,197,0.5)",
        "glow-ask": "0 0 24px -6px rgba(251,106,158,0.5)",
        "glow-gold": "0 0 32px -8px rgba(246,196,83,0.55)",
        panel: "0 1px 0 0 rgba(255,255,255,0.04) inset, 0 8px 40px -12px rgba(0,0,0,0.6)",
      },
      keyframes: {
        "pulse-soft": {
          "0%,100%": { opacity: "1" },
          "50%": { opacity: "0.55" },
        },
        "rise": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "pulse-soft": "pulse-soft 2s ease-in-out infinite",
        rise: "rise 0.4s cubic-bezier(0.16,1,0.3,1) both",
      },
    },
  },
  plugins: [],
};

export default config;
