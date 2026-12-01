import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Locale, PromptsBatteryData } from "../../core/types.js";
import type { WebStrings } from "../i18n/webI18n.js";
import type { PointCloudMap, ThemePreference } from "../types.js";
import { formatCellLabel, rgb100ToHex } from "../utils/color.js";

type CameraPreset = "iso" | "rg" | "bg" | "rb";

interface ProjectedPoint {
  layer: "ref" | "q" | "top";
  cellKey: string;
  probeName: string;
  pt: [number, number, number];
  hex: string;
  x: number;
  y: number;
  z: number;
  f: number;
}

interface HoveredCanvasPoint {
  hex: string;
  rgb100: string;
  label: string;
  clientX: number;
  clientY: number;
}

interface RgbCubeCanvasProps {
  referencePointsByCell: PointCloudMap;
  queryPointsByCell?: PointCloudMap;
  candidatePointsByCell?: PointCloudMap;
  refLabel?: string;
  queryLabel?: string;
  candidateLabel?: string;
  selectedCell: string | null;
  onSelectCell?: (cellKey: string | null) => void;
  prompts: PromptsBatteryData | null;
  locale: Locale;
  theme?: ThemePreference;
  strings: WebStrings;
  compact?: boolean;
}

const PRESET_ANGLES: Record<CameraPreset, { yaw: number; pitch: number }> = {
  iso: { yaw: -0.75, pitch: 0.42 },
  rg: { yaw: 0, pitch: 0 },
  bg: { yaw: Math.PI / 2, pitch: 0 },
  rb: { yaw: 0, pitch: Math.PI / 2 - 0.01 },
};

export const RgbCubeCanvas: React.FC<RgbCubeCanvasProps> = ({
  referencePointsByCell,
  queryPointsByCell = {},
  candidatePointsByCell = {},
  refLabel,
  queryLabel,
  candidateLabel,
  selectedCell,
  onSelectCell,
  prompts,
  locale,
  theme = "system",
  strings,
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const projectedRef = useRef<ProjectedPoint[]>([]);
  const anglesRef = useRef<{ yaw: number; pitch: number }>({ ...PRESET_ANGLES.iso });
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  const [preset, setPreset] = useState<CameraPreset | null>("iso");
  const [autoRotate, setAutoRotate] = useState<boolean>(() =>
    typeof window !== "undefined" && window.matchMedia
      ? !window.matchMedia("(prefers-reduced-motion: reduce)").matches && !compact
      : false
  );
  const [layers, setLayers] = useState<{ ref: boolean; q: boolean; top: boolean }>({
    ref: true,
    q: true,
    top: true,
  });
  const [hovered, setHovered] = useState<HoveredCanvasPoint | null>(null);
  const [themeTick, setThemeTick] = useState(0);

  const hasQuery = useMemo(
    () => Object.values(queryPointsByCell).some((arr) => arr.length > 0),
    [queryPointsByCell]
  );
  const hasCandidate = useMemo(
    () => Object.values(candidatePointsByCell).some((arr) => arr.length > 0),
    [candidatePointsByCell]
  );

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = () => setThemeTick((t) => t + 1);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const availableCells = useMemo(() => {
    return Array.from(
      new Set([
        ...Object.keys(referencePointsByCell),
        ...Object.keys(queryPointsByCell),
        ...Object.keys(candidatePointsByCell),
      ])
    )
      .filter(
        (ck) =>
          (referencePointsByCell[ck]?.length ?? 0) > 0 ||
          (queryPointsByCell[ck]?.length ?? 0) > 0 ||
          (candidatePointsByCell[ck]?.length ?? 0) > 0
      )
      .sort();
  }, [referencePointsByCell, queryPointsByCell, candidatePointsByCell]);

  const rawPoints = useMemo(() => {
    const out: Array<{
      layer: "ref" | "q" | "top";
      cellKey: string;
      probeName: string;
      pt: [number, number, number];
      hex: string;
    }> = [];

    const pushFromMap = (map: PointCloudMap, layer: "ref" | "q" | "top") => {
      const keys = selectedCell ? [selectedCell] : Object.keys(map);
      for (const ck of keys) {
        const pts = map[ck];
        if (!pts || pts.length === 0) continue;
        const { cleanName, rawLang, lang } = formatCellLabel(ck, prompts, locale);
        const probeName = rawLang !== "en" ? `${cleanName} ${lang}` : cleanName;
        for (const pt of pts) {
          out.push({
            layer,
            cellKey: ck,
            probeName,
            pt,
            hex: rgb100ToHex(pt),
          });
        }
      }
    };

    if (layers.ref) pushFromMap(referencePointsByCell, "ref");
    if (layers.top && hasCandidate) pushFromMap(candidatePointsByCell, "top");
    if (layers.q && hasQuery) pushFromMap(queryPointsByCell, "q");

    return out;
  }, [
    referencePointsByCell,
    queryPointsByCell,
    candidatePointsByCell,
    selectedCell,
    layers,
    hasQuery,
    hasCandidate,
    prompts,
    locale,
  ]);

  const drawScene = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const w = cv.clientWidth;
    const h = cv.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cs = getComputedStyle(document.documentElement);
    const lineCol = cs.getPropertyValue("--line").trim() || "#555";
    const inkCol = cs.getPropertyValue("--ink").trim() || "#eee";
    const ink3Col = cs.getPropertyValue("--ink-3").trim() || "#888";

    const S = Math.min(w, h) / 172;
    const { yaw, pitch } = anglesRef.current;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const project = (r: number, g: number, b: number): [number, number, number, number] => {
      const X = r - 50;
      const Y = g - 50;
      const Z = b - 50;
      const x1 = X * cy - Z * sy;
      const z1 = X * sy + Z * cy;
      const y1 = Y * cp - z1 * sp;
      const z2 = Y * sp + z1 * cp;
      const f = 300 / (300 + z2);
      return [w / 2 + x1 * S * f, h / 2 - y1 * S * f, z2, f];
    };

    const verts: Array<[number, number, number]> = [
      [0, 0, 0],
      [100, 0, 0],
      [0, 100, 0],
      [0, 0, 100],
      [100, 100, 0],
      [100, 0, 100],
      [0, 100, 100],
      [100, 100, 100],
    ];
    const V = verts.map(([r, g, b]) => project(r, g, b));
    const edges: Array<[number, number]> = [
      [0, 1],
      [0, 2],
      [0, 3],
      [1, 4],
      [1, 5],
      [2, 4],
      [2, 6],
      [3, 5],
      [3, 6],
      [4, 7],
      [5, 7],
      [6, 7],
    ];

    ctx.lineWidth = 1;
    ctx.strokeStyle = lineCol;
    for (const [a, b] of edges) {
      ctx.beginPath();
      ctx.moveTo(V[a][0], V[a][1]);
      ctx.lineTo(V[b][0], V[b][1]);
      ctx.stroke();
    }

    ctx.strokeStyle = ink3Col;
    ctx.lineWidth = 1.25;
    for (const axisIdx of [1, 2, 3]) {
      ctx.beginPath();
      ctx.moveTo(V[0][0], V[0][1]);
      ctx.lineTo(V[axisIdx][0], V[axisIdx][1]);
      ctx.stroke();
    }

    ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = ink3Col;
    ctx.textAlign = "center";
    const axisLabels: Array<[number, string]> = [
      [1, "R 100"],
      [2, "G 100"],
      [3, "B 100"],
      [0, "0"],
    ];
    for (const [idx, text] of axisLabels) {
      const [vx, vy] = V[idx];
      const dx = vx - w / 2;
      const dy = vy - h / 2;
      const len = Math.hypot(dx, dy) || 1;
      ctx.fillText(text, vx + (dx / len) * 18, vy + (dy / len) * 18 + 4);
    }

    const projected: ProjectedPoint[] = rawPoints
      .map((p) => {
        const [x, y, z, f] = project(p.pt[0], p.pt[1], p.pt[2]);
        return { ...p, x, y, z, f };
      })
      .sort((a, b) => b.z - a.z);

    for (const p of projected) {
      const s = p.f;
      if (p.layer === "ref") {
        // ○ Hollow ring for Claimed Reference / Endpoint A
        ctx.beginPath();
        ctx.arc(p.x, p.y, 5.2 * s, 0, Math.PI * 2);
        ctx.lineWidth = 1.7;
        ctx.strokeStyle = p.hex;
        ctx.stroke();
      } else if (p.layer === "top") {
        // · Solid dot for Closest Candidate
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.7 * s, 0, Math.PI * 2);
        ctx.fillStyle = p.hex;
        ctx.fill();
      } else {
        // ■ Ink-framed square for Measured Endpoint / Endpoint B
        const r = 5.4 * s;
        ctx.fillStyle = p.hex;
        ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = inkCol;
        ctx.strokeRect(p.x - r - 1.5, p.y - r - 1.5, r * 2 + 3, r * 2 + 3);
      }
    }

    projectedRef.current = projected;
  }, [rawPoints, theme, themeTick]);

  useEffect(() => {
    drawScene();
  }, [drawScene]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => drawScene());
    obs.observe(cv);
    return () => obs.disconnect();
  }, [drawScene]);

  useEffect(() => {
    if (!autoRotate) return;
    let raf = 0;
    const step = () => {
      if (!dragRef.current && !document.hidden) {
        anglesRef.current.yaw += 0.0035;
        drawScene();
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [autoRotate, drawScene]);

  const handleSelectPreset = (next: CameraPreset) => {
    setPreset(next);
    setAutoRotate(false);
    anglesRef.current = { ...PRESET_ANGLES[next] };
    drawScene();
  };

  return (
    <div className="cube-wrap">
      <canvas
        ref={canvasRef}
        className={`cube-canvas ${compact ? "is-compact" : ""}`.trim()}
        tabIndex={0}
        aria-label={strings.results.cubeTitle}
        onPointerDown={(e) => {
          dragRef.current = {
            x: e.clientX,
            y: e.clientY,
            yaw: anglesRef.current.yaw,
            pitch: anglesRef.current.pitch,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (dragRef.current) {
            setPreset(null);
            anglesRef.current.yaw = dragRef.current.yaw + (e.clientX - dragRef.current.x) * 0.008;
            anglesRef.current.pitch = Math.max(
              -1.3,
              Math.min(1.3, dragRef.current.pitch + (e.clientY - dragRef.current.y) * 0.008)
            );
            setHovered(null);
            drawScene();
            return;
          }
          const rect = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - rect.left;
          const my = e.clientY - rect.top;
          let best: ProjectedPoint | null = null;
          let bestDist = 11;
          for (let i = projectedRef.current.length - 1; i >= 0; i--) {
            const p = projectedRef.current[i];
            const dist = Math.hypot(p.x - mx, p.y - my);
            if (dist < bestDist) {
              bestDist = dist;
              best = p;
            }
          }
          if (best) {
            const layerWord =
              best.layer === "ref"
                ? refLabel ?? strings.results.cubeLegendRef
                : best.layer === "q"
                  ? queryLabel ?? strings.results.cubeLegendQuery
                  : candidateLabel ?? (locale === "zh-CN" ? "最近候选" : "Top-1");
            setHovered({
              hex: best.hex,
              rgb100: `RGB100 ${best.pt.map((v) => v.toFixed(1)).join(", ")}`,
              label: `${layerWord}  ${best.probeName}`,
              clientX: e.clientX,
              clientY: e.clientY,
            });
          } else {
            setHovered(null);
          }
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
        onPointerLeave={() => {
          setHovered(null);
        }}
        onKeyDown={(e) => {
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [-0.1, 0],
            ArrowRight: [0.1, 0],
            ArrowUp: [0, -0.1],
            ArrowDown: [0, 0.1],
          };
          const move = delta[e.key];
          if (!move) return;
          e.preventDefault();
          setPreset(null);
          anglesRef.current.yaw += move[0];
          anglesRef.current.pitch = Math.max(-1.3, Math.min(1.3, anglesRef.current.pitch + move[1]));
          drawScene();
        }}
      />

      <div className="cube-side">
        <div>
          <h4>{locale === "zh-CN" ? "图层" : "Layers"}</h4>
          <label className="chk">
            <input
              type="checkbox"
              checked={layers.ref}
              onChange={(e) => setLayers((s) => ({ ...s, ref: e.target.checked }))}
            />
            <i className="glyph ring" />
            <span>{refLabel ?? strings.results.cubeLegendRef}</span>
          </label>

          {hasQuery && (
            <label className="chk">
              <input
                type="checkbox"
                checked={layers.q}
                onChange={(e) => setLayers((s) => ({ ...s, q: e.target.checked }))}
              />
              <i className="glyph sq" />
              <span>{queryLabel ?? strings.results.cubeLegendQuery}</span>
            </label>
          )}

          {hasCandidate && (
            <label className="chk">
              <input
                type="checkbox"
                checked={layers.top}
                onChange={(e) => setLayers((s) => ({ ...s, top: e.target.checked }))}
              />
              <i className="glyph dot" />
              <span>{candidateLabel ?? (locale === "zh-CN" ? "最近候选" : "Top-1")}</span>
            </label>
          )}
        </div>

        {onSelectCell && availableCells.length > 0 && (
          <div>
            <h4>{locale === "zh-CN" ? "探针筛选" : "Probe"}</h4>
            <select
              className="in"
              value={selectedCell ?? "all"}
              aria-label={locale === "zh-CN" ? "探针筛选" : "Filter probe"}
              onChange={(e) => onSelectCell(e.target.value === "all" ? null : e.target.value)}
            >
              <option value="all">{strings.results.cubeAllProbes}</option>
              {availableCells.map((ck) => {
                const { title, rawLang, lang } = formatCellLabel(ck, prompts, locale);
                return (
                  <option key={ck} value={ck}>
                    {title}
                    {rawLang !== "en" ? ` (${lang})` : ""}
                  </option>
                );
              })}
            </select>
          </div>
        )}

        <div>
          <h4>{locale === "zh-CN" ? "视角" : "View"}</h4>
          <div className="seg" role="group" aria-label={locale === "zh-CN" ? "视角预设" : "Camera presets"}>
            {(["iso", "rg", "bg", "rb"] as CameraPreset[]).map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={preset === p}
                onClick={() => handleSelectPreset(p)}
              >
                {p === "iso"
                  ? locale === "zh-CN"
                    ? "等轴"
                    : "ISO"
                  : p.toUpperCase()}
              </button>
            ))}
          </div>

          <label className="chk" style={{ marginTop: "8px" }}>
            <input
              type="checkbox"
              checked={autoRotate}
              onChange={(e) => setAutoRotate(e.target.checked)}
            />
            <span>{locale === "zh-CN" ? "自动旋转" : "Auto-rotate"}</span>
          </label>
        </div>
      </div>

      {hovered && (
        <div
          className="tip on"
          style={{
            left: `${Math.min(window.innerWidth - 260, hovered.clientX + 14)}px`,
            top: `${Math.min(window.innerHeight - 64, hovered.clientY + 16)}px`,
          }}
        >
          <i style={{ backgroundColor: hovered.hex }} />
          <div>
            <b>{hovered.hex}</b>
            <span>
              {hovered.rgb100}  {hovered.label}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
