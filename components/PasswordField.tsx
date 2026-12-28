"use client";
import { useState } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";

/** Password box with a lock icon and a show/hide button (sign-in page). */
export default function PasswordField() {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Lock className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-slate-400" aria-hidden />
      <input
        className="input h-12 rounded-xl pl-11 pr-12 text-[15px]"
        id="password" name="password" type={show ? "text" : "password"}
        autoComplete="current-password" required placeholder="Your password"
      />
      <button
        type="button" onClick={() => setShow((s) => !s)}
        className="absolute right-1.5 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700"
        aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}
      >
        {show ? <EyeOff className="size-[18px]" aria-hidden /> : <Eye className="size-[18px]" aria-hidden />}
      </button>
    </div>
  );
}
