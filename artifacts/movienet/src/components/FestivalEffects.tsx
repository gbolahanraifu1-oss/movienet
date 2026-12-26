import { useEffect, useState } from "react";

export type FestivalId = "off" | "christmas" | "eid";

export type FestivalConfig = {
  id: FestivalId;
  enabled: boolean;
  intensity?: "low" | "med";
  label?: string;
};

const DEFAULT: FestivalConfig = { id: "off", enabled: false };

/** Fetch public theme config and apply data-festival on <html>. */
export function useFestivalTheme() {
  const [cfg, setCfg] = useState<FestivalConfig>(DEFAULT);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch("/api/theme", { credentials: "include" });
        const j = await r.json().catch(() => ({}));
        const next: FestivalConfig = {
          id: (j?.id === "christmas" || j?.id === "eid" ? j.id : "off") as FestivalId,
          enabled: !!j?.enabled && j?.id !== "off",
          intensity: j?.intensity === "low" ? "low" : "med",
          label: j?.label,
        };
        if (!cancelled) setCfg(next);
      } catch {
        if (!cancelled) setCfg(DEFAULT);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (cfg.enabled && cfg.id !== "off") {
      root.setAttribute("data-festival", cfg.id);
    } else {
      root.removeAttribute("data-festival");
    }
    return () => root.removeAttribute("data-festival");
  }, [cfg]);

  return cfg;
}

/** Falling crystal snow + mounts aurora via CSS on html[data-festival]. */
export function FestivalEffects() {
  const cfg = useFestivalTheme();
  const [flakes, setFlakes] = useState<
    { id: number; left: number; delay: number; duration: number; size: number; drift: number }[]
  >([]);

  useEffect(() => {
    if (!cfg.enabled || cfg.id !== "christmas") {
      setFlakes([]);
      return;
    }
    const n = cfg.intensity === "low" ? 18 : 32;
    const list = Array.from({ length: n }, (_, i) => ({
      id: i,
      left: Math.random() * 100,
      delay: Math.random() * 12,
      duration: 10 + Math.random() * 14,
      size: 8 + Math.random() * 10,
      drift: -30 + Math.random() * 60,
    }));
    setFlakes(list);
  }, [cfg]);

  if (!cfg.enabled || cfg.id !== "christmas" || !flakes.length) return null;

  return (
    <div id="mn-festival-snow" aria-hidden="true">
      {flakes.map((f) => (
        <span
          key={f.id}
          className="mn-flake"
          style={
            {
              left: `${f.left}%`,
              fontSize: `${f.size}px`,
              animationDelay: `${f.delay}s`,
              animationDuration: `${f.duration}s`,
              ["--drift" as string]: `${f.drift}px`,
            } as React.CSSProperties
          }
        >
          ❄
        </span>
      ))}
    </div>
  );
}

export default FestivalEffects;

