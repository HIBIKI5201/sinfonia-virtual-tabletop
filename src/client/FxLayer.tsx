import { useCallback, useEffect, useRef, useState } from "react";
import type { Cutin, FxSequence } from "../shared/types";

interface ActiveCutin {
  key: string;
  cutin: Cutin;
}

/** 演出の時刻表を、この端末の時計に合わせて再生する */
export function useFxPlayer(toLocal: (serverMs: number) => number) {
  const [cutins, setCutins] = useState<ActiveCutin[]>([]);
  const [shaking, setShaking] = useState(false);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const later = useCallback((localMs: number, run: () => void) => {
    const timer = setTimeout(
      () => {
        timers.current.delete(timer);
        run();
      },
      Math.max(0, localMs - Date.now())
    );
    timers.current.add(timer);
  }, []);

  const play = useCallback(
    (fx: FxSequence) => {
      const start = toLocal(fx.startAt);
      fx.steps.forEach((step, index) => {
        if (step.kind === "cutin") {
          const key = `${fx.id}:${index}`;
          later(start + step.at, () => setCutins((list) => [...list, { key, cutin: step.cutin }]));
          later(start + step.at + step.cutin.ms, () => setCutins((list) => list.filter((c) => c.key !== key)));
        } else if (step.kind === "shake") {
          later(start + step.at, () => setShaking(true));
          later(start + step.at + step.ms, () => setShaking(false));
        }
      });
    },
    [later, toLocal]
  );

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  return { cutins, shaking, play };
}

function Waveform() {
  const bars = Array.from({ length: 48 }, (_, i) => i);
  return (
    <div className="waveform" aria-hidden="true">
      {bars.map((i) => (
        <i key={i} style={{ animationDelay: `${-((i * 137) % 900)}ms`, height: `${24 + ((i * 53) % 76)}%` }} />
      ))}
    </div>
  );
}

function CutinView({ cutin, calm }: { cutin: Cutin; calm: boolean }) {
  const style = { animationDuration: `${cutin.ms}ms` };
  switch (cutin.kind) {
    case "title":
      return (
        <div className="cutin cutin-title" style={style}>
          <svg viewBox="0 0 1600 200" preserveAspectRatio="none" aria-hidden="true">
            {[40, 70, 100, 130, 160].map((y) => (
              <path key={y} d={`M0 ${y}H1600`} />
            ))}
          </svg>
          <h1>{cutin.title}</h1>
          <p>{cutin.subtitle}</p>
        </div>
      );
    case "radio":
      return (
        <div className="cutin cutin-radio" style={style}>
          <div className="radio-plate">
            <span className="radio-freq">{cutin.subtitle}</span>
            <Waveform />
            <p>{cutin.title}</p>
          </div>
        </div>
      );
    case "glitch":
      return <div className={`cutin cutin-glitch ${calm ? "calm" : ""}`} style={style} aria-hidden="true" />;
    case "apparition":
      return (
        <div className="cutin cutin-apparition" style={style} aria-hidden="true">
          <svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
            <defs>
              <radialGradient id="mist">
                <stop offset="0" stopColor="#7d868a" />
                <stop offset="1" stopColor="#d9dddd" />
              </radialGradient>
              <filter id="blur">
                <feGaussianBlur stdDeviation="14" />
              </filter>
              <filter id="glow" x="-200%" y="-200%" width="500%" height="500%">
                <feGaussianBlur stdDeviation="7" />
              </filter>
            </defs>
            <rect width="1600" height="900" fill="url(#mist)" />
            <g filter="url(#blur)">
              <path d="M800 290c70 0 100 60 98 130 22 130 40 260 34 480H668c-6-220 12-350 34-480-2-70 28-130 98-130z" fill="#22272a" />
              <path d="M800 276c84 0 112 70 108 150 12 90 18 150 8 220-20-60-40-130-44-200-40-30-104-30-144 0-4 70-24 140-44 200-10-70-4-130 8-220-4-80 24-150 108-150z" fill="#cfd4d5" opacity=".75" />
            </g>
            <g fill="#b31b1b">
              <g filter="url(#glow)">
                <ellipse cx="768" cy="404" rx="17" ry="8" />
                <ellipse cx="832" cy="404" rx="17" ry="8" />
              </g>
              <ellipse cx="768" cy="404" rx="9" ry="4.5" />
              <ellipse cx="832" cy="404" rx="9" ry="4.5" />
            </g>
          </svg>
        </div>
      );
    case "flash":
      return <div className={`cutin cutin-flash ${calm ? "calm" : ""}`} style={style} aria-hidden="true" />;
    case "ending":
      return (
        <div className="cutin cutin-ending" style={style}>
          <h1>{cutin.title}</h1>
          <p>{cutin.subtitle}</p>
        </div>
      );
  }
}

export function FxLayer({ cutins, calm }: { cutins: ActiveCutin[]; calm: boolean }) {
  return (
    <div className="fx-layer">
      {cutins.map((c) => (
        <CutinView key={c.key} cutin={c.cutin} calm={calm} />
      ))}
    </div>
  );
}
