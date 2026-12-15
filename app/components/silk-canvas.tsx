"use client";

import { useEffect, useRef } from "react";

type Ribbon = {
  rgb: [number, number, number]; base: number; tilt: number; amp: number; amp2: number; freq: number; freq2: number;
  speed: number; phase: number; thick: number; alpha: number; depth: number; mode: "normal" | "screen"; edge: boolean;
};

const EMERALD: [number, number, number] = [21, 59, 43];
const SAGE: [number, number, number] = [74, 119, 99];
const GOLD: [number, number, number] = [230, 207, 165];

const RIBBONS: Ribbon[] = [
  { rgb: EMERALD, base: 0.86, tilt: -0.1, amp: 0.1, amp2: 0.04, freq: 0.9, freq2: 2.1, speed: 0.18, phase: 0.4, thick: 0.62, alpha: 0.96, depth: 0.5, mode: "normal", edge: false },
  { rgb: EMERALD, base: 0.18, tilt: 0.22, amp: 0.1, amp2: 0.05, freq: 1.1, freq2: 2.4, speed: 0.14, phase: 2.2, thick: 0.5, alpha: 0.9, depth: 0.7, mode: "normal", edge: false },
  { rgb: SAGE, base: 0.62, tilt: -0.18, amp: 0.13, amp2: 0.05, freq: 1.2, freq2: 2.8, speed: 0.22, phase: 1.1, thick: 0.34, alpha: 0.7, depth: 1, mode: "normal", edge: true },
  { rgb: SAGE, base: 0.32, tilt: 0.24, amp: 0.11, amp2: 0.04, freq: 1.4, freq2: 3.1, speed: 0.2, phase: 3.4, thick: 0.28, alpha: 0.6, depth: 0.9, mode: "normal", edge: true },
  { rgb: GOLD, base: 0.5, tilt: -0.06, amp: 0.16, amp2: 0.06, freq: 1.0, freq2: 2.5, speed: 0.26, phase: 0.2, thick: 0.3, alpha: 0.75, depth: 1.3, mode: "screen", edge: true },
  { rgb: GOLD, base: 0.68, tilt: 0.1, amp: 0.12, amp2: 0.05, freq: 1.3, freq2: 2.9, speed: 0.3, phase: 2.6, thick: 0.22, alpha: 0.7, depth: 1.5, mode: "screen", edge: true },
  { rgb: [255, 247, 224], base: 0.42, tilt: 0.04, amp: 0.14, amp2: 0.05, freq: 1.15, freq2: 2.6, speed: 0.24, phase: 4.4, thick: 0.16, alpha: 0.5, depth: 1.8, mode: "screen", edge: true },
];

const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export default function SilkCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const context = ctx;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };
    const dust = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: 0.6 + Math.random() * 1.6, s: 0.01 + Math.random() * 0.03, p: Math.random() * 6.28 }));
    let width = 0; let height = 0; let dpr = 1; let frame = 0;

    function resize() {
      const rect = canvas!.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = rect.width; height = rect.height;
      canvas!.width = Math.max(1, Math.round(width * dpr));
      canvas!.height = Math.max(1, Math.round(height * dpr));
    }

    function edges(r: Ribbon, t: number, steps: number) {
      const top: Array<[number, number]> = []; const bottom: Array<[number, number]> = [];
      const phase = r.phase + (pointer.x - 0.5) * 1.2 * r.depth;
      const lift = (pointer.y - 0.5) * height * 0.07 * r.depth;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps; const x = u * width * 1.2 - width * 0.1;
        const y = height * (r.base + r.tilt * (u - 0.5)) + lift
          + Math.sin(u * Math.PI * 2 * r.freq + phase + t * r.speed) * r.amp * height
          + Math.sin(u * Math.PI * 2 * r.freq2 + phase * 1.7 - t * r.speed * 0.8) * r.amp2 * height;
        const twist = 0.2 + 0.8 * Math.abs(Math.sin(u * Math.PI * 1.4 + phase * 0.6 + t * r.speed * 0.5));
        const half = (height * r.thick * twist) / 2;
        top.push([x, y - half]); bottom.push([x, y + half]);
      }
      return { top, bottom };
    }

    function trace(points: Array<[number, number]>) {
      points.forEach(([x, y], i) => (i === 0 ? context.moveTo(x, y) : context.lineTo(x, y)));
    }

    function draw(time: number) {
      const t = time / 1000;
      pointer.x += (pointer.tx - pointer.x) * 0.05; pointer.y += (pointer.ty - pointer.y) * 0.05;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.globalCompositeOperation = "source-over";
      context.filter = "none";
      const bg = context.createLinearGradient(0, 0, width, height);
      bg.addColorStop(0, "#fbf5e6"); bg.addColorStop(0.5, "#f1e8d3"); bg.addColorStop(1, "#e3dac3");
      context.fillStyle = bg; context.fillRect(0, 0, width, height);
      const glow = context.createRadialGradient(width * 0.2, height * 0.1, 0, width * 0.2, height * 0.1, width * 0.55);
      glow.addColorStop(0, "rgba(255,250,232,.95)"); glow.addColorStop(1, "rgba(255,250,232,0)");
      context.fillStyle = glow; context.fillRect(0, 0, width, height);

      const steps = Math.max(40, Math.round(width / 12));
      const shapes = RIBBONS.map((r) => ({ r, ...edges(r, t, steps) }));

      context.filter = "blur(8px)";
      for (const { r, top, bottom } of shapes) {
        context.globalCompositeOperation = r.mode === "screen" ? "screen" : "source-over";
        const fill = context.createLinearGradient(0, 0, width, 0);
        fill.addColorStop(0, rgba(r.rgb, r.alpha * 0.25)); fill.addColorStop(0.35, rgba(r.rgb, r.alpha));
        fill.addColorStop(0.7, rgba(r.rgb, r.alpha * 0.7)); fill.addColorStop(1, rgba(r.rgb, r.alpha * 0.95));
        context.fillStyle = fill;
        context.beginPath(); trace(top); trace([...bottom].reverse()); context.closePath(); context.fill();
      }

      context.filter = "none";
      context.globalCompositeOperation = "screen";
      for (const { r, top, bottom } of shapes) {
        if (!r.edge) continue;
        const line = context.createLinearGradient(0, 0, width, 0);
        line.addColorStop(0, "rgba(255,244,214,0)"); line.addColorStop(0.3, "rgba(255,246,222,.95)");
        line.addColorStop(0.6, "rgba(236,208,150,.85)"); line.addColorStop(1, "rgba(255,244,214,.2)");
        context.strokeStyle = line; context.shadowColor = "rgba(255,230,170,.9)"; context.shadowBlur = 12;
        context.lineWidth = 1.4; context.beginPath(); trace(top); context.stroke();
        context.lineWidth = 0.8; context.globalAlpha = 0.6; context.beginPath(); trace(bottom); context.stroke();
        context.globalAlpha = 1;
      }
      context.shadowBlur = 0;

      context.globalCompositeOperation = "source-over";
      const shade = context.createLinearGradient(0, height * 0.8, 0, height);
      shade.addColorStop(0, "rgba(21,59,43,0)"); shade.addColorStop(1, "rgba(21,59,43,.88)");
      context.fillStyle = shade; context.fillRect(0, height * 0.8, width, height * 0.2);

      context.globalCompositeOperation = "screen";
      for (const d of dust) {
        const y = (d.y - t * d.s * 0.4 + 1) % 1; const x = (d.x + Math.sin(t * 0.2 + d.p) * 0.01 + pointer.x * 0.01 + 1) % 1;
        const a = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.8 + d.p));
        context.fillStyle = `rgba(255,243,210,${a * 0.85})`; context.shadowColor = "rgba(255,236,180,.9)"; context.shadowBlur = 6;
        context.beginPath(); context.arc(x * width, y * height, d.r, 0, Math.PI * 2); context.fill();
      }
      context.shadowBlur = 0; context.globalCompositeOperation = "source-over";
    }

    function loop(time: number) { draw(time); frame = requestAnimationFrame(loop); }
    function onMove(event: PointerEvent) { pointer.tx = event.clientX / window.innerWidth; pointer.ty = event.clientY / window.innerHeight; }
    function onResize() { resize(); if (reduced) draw(4000); }

    resize();
    window.addEventListener("resize", onResize);
    if (reduced) draw(4000);
    else { window.addEventListener("pointermove", onMove); frame = requestAnimationFrame(loop); }
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", onResize); window.removeEventListener("pointermove", onMove); };
  }, []);

  return <canvas ref={ref} className="fd-signin-waves" aria-hidden="true" />;
}
