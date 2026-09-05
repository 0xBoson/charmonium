"use client";

import { useMemo } from "react";
import type { ExecutionMode, DirectionalBias } from "@charmonium/shared";

interface Props {
  /** 0..1 magnitude — drives peak height (log-scaled expected volume). */
  magnitude: number;
  mode: ExecutionMode;
  bias: DirectionalBias;
  active: boolean;
}

/**
 * Signature element: the charmonium (J/ψ) resonance peak. A Breit–Wigner curve
 * whose height tracks expected volume, whose width narrows with execution
 * aggressiveness (a sharper resonance = more concentrated quoting), and whose
 * center shifts with directional bias. It's the live readout of the setup —
 * the page's one memorable, subject-true moment.
 */
export function ResonancePeak({ magnitude, mode, bias, active }: Props) {
  const W = 520;
  const H = 150;

  // Width (Γ) of the resonance: aggressive = narrow/sharp, passive = broad.
  const gamma = mode === "aggressive" ? 0.9 : mode === "normal" ? 1.5 : 2.4;
  // Center shift: long leans cyan/left, short leans magenta/right.
  const center = bias === "long" ? -1.1 : bias === "short" ? 1.1 : 0;
  const peakH = Math.max(0.04, Math.min(1, magnitude)) * (H - 26);

  const path = useMemo(() => {
    const pts: string[] = [];
    const N = 120;
    for (let i = 0; i <= N; i++) {
      const x = (i / N) * 8 - 4; // energy axis, -4..4 GeV-ish
      // Breit–Wigner line shape
      const bw =
        (gamma * gamma) /
        ((x - center) * (x - center) + gamma * gamma);
      const px = (i / N) * W;
      const py = H - 6 - bw * peakH;
      pts.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [gamma, center, peakH]);

  const areaPath = `${path} L${W},${H} L0,${H} Z`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full"
      role="img"
      aria-label="Expected volume resonance"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id="peakFill" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#3DE1C5" stopOpacity="0.32" />
          <stop offset="50%" stopColor="#F6C453" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#FB6A9E" stopOpacity="0.32" />
        </linearGradient>
        <linearGradient id="peakStroke" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#3DE1C5" />
          <stop offset="50%" stopColor="#F6C453" />
          <stop offset="100%" stopColor="#FB6A9E" />
        </linearGradient>
      </defs>

      {/* baseline */}
      <line
        x1="0"
        y1={H - 6}
        x2={W}
        y2={H - 6}
        stroke="#232C48"
        strokeWidth="1"
      />
      {/* center energy marker */}
      <line
        x1={W / 2 + (center / 8) * W}
        y1="6"
        x2={W / 2 + (center / 8) * W}
        y2={H - 6}
        stroke="#5A6688"
        strokeDasharray="2 4"
        strokeWidth="1"
      />

      <path
        d={areaPath}
        fill="url(#peakFill)"
        className="transition-all duration-500 ease-out"
        opacity={active ? 1 : 0.4}
      />
      <path
        d={path}
        fill="none"
        stroke="url(#peakStroke)"
        strokeWidth="2"
        className="transition-all duration-500 ease-out"
        style={{ filter: active ? "drop-shadow(0 0 8px rgba(246,196,83,0.35))" : "none" }}
      />
    </svg>
  );
}
