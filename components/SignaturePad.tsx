"use client";
import { useEffect, useRef, useState } from "react";

/** Finger or mouse signature; saved as a PNG in the hidden field `name`. */
export default function SignaturePad({ name, label }: { name: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState("");
  const drawing = useRef(false);

  useEffect(() => {
    const c = canvas.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const g = c.getContext("2d")!;
    g.scale(ratio, ratio); g.lineWidth = 2; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#111";
  }, []);

  const pos = (e: React.PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e: React.PointerEvent) => { drawing.current = true; canvas.current!.setPointerCapture(e.pointerId); const g = canvas.current!.getContext("2d")!; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); };
  const move = (e: React.PointerEvent) => { if (!drawing.current) return; const g = canvas.current!.getContext("2d")!; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); };
  const up = () => { if (!drawing.current) return; drawing.current = false; setData(canvas.current!.toDataURL("image/png")); };
  const clear = () => { const c = canvas.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setData(""); };

  return (
    <div>
      <div className="flex items-center justify-between"><span className="label mb-0">{label}</span>
        <button type="button" className="tap text-sm font-medium text-slate-600 hover:text-slate-800" onClick={clear}>Clear</button></div>
      <canvas ref={canvas} aria-label={label} className="mt-1 h-44 w-full sm:h-28 touch-none rounded-lg bg-white ring-1 ring-slate-300"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
      <input type="hidden" name={name} value={data} />
      <p className="hint">{data ? "Signed." : "Sign with a finger on the phone, or the mouse. Optional."}</p>
    </div>
  );
}
