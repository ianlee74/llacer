// The orb: the logo's stitched loop and clock hands, brought to life. Each state looks
// different (listening breathes, thinking spins teal, speaking pulses), so you can tell what's
// happening without reading. With reduced motion, states change color and dashes only.
import { useEffect, useRef, type CSSProperties, type PointerEvent } from "react";

export type OrbState = "idle" | "listening" | "thinking" | "speaking" | "muted";

const LABELS: Record<OrbState, string> = {
  idle: "Talk to llacer", listening: "Listening. Tap to send", thinking: "llacer is thinking", speaking: "Speaking. Tap to stop", muted: "Voice unavailable",
};

/**
 * The composer's orb. Tap to start and stop listening; hold to talk (push-to-talk) and
 * release to send.
 */
export function Orb(props: {
  state: OrbState; disabled?: boolean; title?: string;
  onTap(): void; onHoldStart(): void; onHoldEnd(): void;
}) {
  // `held`: this press became a hold, so the click that follows it isn't a tap.
  const hold = useRef<{ timer?: number; held: boolean; holding: boolean }>({ held: false, holding: false });
  const down = (e: PointerEvent) => {
    if (props.disabled || e.button !== 0) return;
    hold.current.held = false;
    hold.current.timer = window.setTimeout(() => {
      hold.current.held = hold.current.holding = true;
      props.onHoldStart();
    }, 350);
  };
  const up = () => {
    clearTimeout(hold.current.timer);
    if (hold.current.holding) {
      hold.current.holding = false;
      props.onHoldEnd();
    }
  };
  return (
    <button type="button" className="orb" data-state={props.state} disabled={props.disabled}
      aria-label={props.title ?? LABELS[props.state]} title={props.title ?? LABELS[props.state]}
      onPointerDown={down} onPointerUp={up} onPointerLeave={up} onPointerCancel={up}
      onClick={() => {
        if (hold.current.held) hold.current.held = false;
        else props.onTap();
      }}
      onContextMenu={(e) => e.preventDefault()}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="halo" cx="50" cy="50" r="48" />
        <g className="ring"><circle cx="50" cy="50" r="42" fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray="9 6" /></g>
        <circle className="core" cx="50" cy="50" r="26" />
        <path className="hand" d="M50 50 V36 M50 50 L41 56" strokeWidth="3.5" strokeLinecap="round" fill="none" />
        <circle className="now" cx="50" cy="50" r="3" />
      </svg>
    </button>
  );
}

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Voice mode's big orb: 40 stitches running counter-clockwise, like the logo, whose radius
 * follows the voice. `energy` is bumped (to 1) on each word heard or spoken and decays.
 */
export function LoopOrb({ state, energy, ring }: {
  state: OrbState; energy: { current: number };
  /** A thin ring that drains (silence confirms a save): `--from` (0–100 drained) and `--left` (its duration); a new `key` restarts it. */
  ring?: { style: CSSProperties; key: number };
}) {
  const loop = useRef<SVGPathElement>(null);
  const hands = useRef<SVGPathElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    let angle = 0, handAngle = 0, last = performance.now(), raf = 0;
    const N = 40, R = 92, C = 120;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = stateRef.current;
      const still = reducedMotion();
      const spin = { idle: 0.12, listening: 0.35, thinking: 2.4, speaking: 0.45, muted: 0 }[s];
      if (!still) {
        angle -= spin * dt;
        if (s === "thinking") handAngle -= 220 * dt;
      }
      energy.current *= Math.pow(0.02, dt);
      const gain = { listening: 13, speaking: 18, thinking: 2, idle: 1.5, muted: 0 }[s];
      const t = now / 1000;
      const step = (Math.PI * 2) / N, len = step * (s === "thinking" ? 0.3 : 0.58);
      let d = "";
      for (let i = 0; i < N; i++) {
        const a0 = angle + i * step, a1 = a0 + len;
        const wob = Math.abs(Math.sin(i * 1.7 + t * 6.3)) * 0.6 + Math.abs(Math.sin(i * 0.63 - t * 3.1)) * 0.4;
        const r = R + (still ? 0 : gain * (s === "idle" ? (Math.sin(t * 1.6) + 1) / 2 : (0.25 + energy.current) * wob));
        const x0 = C + r * Math.cos(-a0), y0 = C + r * Math.sin(-a0), x1 = C + r * Math.cos(-a1), y1 = C + r * Math.sin(-a1);
        d += `M${x0.toFixed(1)} ${y0.toFixed(1)}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 0 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
      }
      loop.current?.setAttribute("d", d);
      if (hands.current) hands.current.style.transform = `rotate(${handAngle}deg)`;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [energy]);

  return (
    <div className="vorb">
      <svg viewBox="0 0 240 240" aria-hidden="true">
        <path className="loop" ref={loop} d="" />
        <circle className="face" cx="120" cy="120" r="54" />
        <path className="hands" ref={hands} d="M120 120 V88 M120 120 L98 134" />
        <circle className="nowdot" cx="120" cy="120" r="6" />
        {ring && <circle key={ring.key} className="confirm" cx="120" cy="120" r="116" pathLength={100} style={ring.style} />}
      </svg>
    </div>
  );
}
