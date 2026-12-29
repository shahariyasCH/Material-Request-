"use client";

import { useRef } from "react";

const MAX = 1600; // pixels on the long side: enough to see the damage or read a card
const SMALL = 600_000; // already small: left as it is

/** A camera / photo box. A big phone photo is made smaller in the phone before it is sent, so it uploads fast and is never refused for its size. */
export default function PhotoInput({ onChange, ...props }: React.ComponentProps<"input">) {
  const turn = useRef(0);
  const shrink = async (el: HTMLInputElement) => {
    const mine = ++turn.current;
    el.setCustomValidity("");
    const file = el.files?.[0];
    if (!file || !file.type.startsWith("image/") || file.size <= SMALL) return;
    el.setCustomValidity("The photo is getting ready. Try again in a second."); // a tap on Save waits for it
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.85));
      if (mine === turn.current && blob && blob.size < file.size) {
        const dt = new DataTransfer();
        dt.items.add(new File([blob], "photo.jpg", { type: "image/jpeg" }));
        el.files = dt.files;
      }
    } catch { /* the photo goes as it is */ } finally {
      if (mine === turn.current) el.setCustomValidity("");
    }
  };
  return <input {...props} type="file" onChange={(e) => { void shrink(e.currentTarget); onChange?.(e); }} />;
}
