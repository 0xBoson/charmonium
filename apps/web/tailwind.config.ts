import type { Config } from "tailwindcss";

/**
 * Charmonium ops desk — dark navy/black + restrained electric blue.
 * Bid/ask stay mint/rose for readability; primary CTA is blue (not gold).
 */
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        charcoal: {
          DEFAULT: "#06080F",
          900: "#0A0E18",
          800: "#101624",
          700: "#171E2E",
          600: "#1E2740",
        },
        line: "#243052",
        ink: {
          DEFAULT: "#E6ECF8",
          dim: "#8B97B2",
          faint: "#5A6785",
        },
        blue: { DEFAULT: "#3B82F6", deep: "#2563EB", glow: "#3B82F6" },
        mint: { DEFAULT: "#34D399", dim: "#10B981", glow: "#34D399" },
        amber: { DEFAULT: "#F59E0B", deep: "#D97706", glow: "#F59E0B" },
        rose: { DEFAULT: "#FB7185", glow: "#FB7185" },
        bid: { DEFAULT: "#34D399", glow: "#34D399" },
        ask: { DEFAULT: "#FB7185", glow: "#FB7185" },
        warn: "#F59E0B",
        danger: "#FB7185",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        display: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "monospace"],
      },
      fontSize: {
        "2xs": ["0.6875rem", { lineHeight: "1rem", letterSpacing: "0.04em" }],
      },
      boxShadow: {
        "glow-blue": "0 0 22px -8px rgba(59,130,246,0.55)",
        "glow-mint": "0 0 18px -6px rgba(52,211,153,0.45)",
        "glow-amber": "0 0 18px -6px rgba(245,158,11,0.45)",
        "glow-rose": "0 0 18px -6px rgba(251,113,133,0.45)",
        panel: "0 1px 0 0 rgba(255,255,255,0.03) inset, 0 8px 32px -16px rgba(0,0,0,0.75)",
      },
      keyframes: {
        "pulse-soft": {
          "0%,100%": { opacity: "1" },
          "50%": { opacity: "0.55" },
        },
        rise: {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        "pulse-soft": "pulse-soft 2s ease-in-out infinite",
        rise: "rise 0.35s cubic-bezier(0.16,1,0.3,1) both",
      },
    },
  },
  plugins: [],
};

export default config;
