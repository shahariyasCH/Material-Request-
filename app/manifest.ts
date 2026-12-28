import type { MetadataRoute } from "next";

/** "Install app" / "Add to Home screen": opens full screen with its own icon, like an app. */
export default function manifest(): MetadataRoute.Manifest {
  const icon = (n: number) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png" });
  return {
    id: "/", name: "Procurement", short_name: "Procurement",
    description: "Procurement: material requests, approvals, purchase orders, stock, receiving and issuing",
    start_url: "/requests", scope: "/", display: "standalone", orientation: "portrait",
    background_color: "#f6f7f9", theme_color: "#0f172a", categories: ["business", "productivity"],
    icons: [icon(192), icon(512)],
    // Long-press the app icon: straight to the daily jobs.
    shortcuts: [
      { name: "New request", short_name: "New", url: "/requests/new", icons: [icon(192)] },
      { name: "Approval queue", short_name: "Approvals", url: "/approvals", icons: [icon(192)] },
      { name: "Receiving", short_name: "Receiving", url: "/receiving", icons: [icon(192)] },
      { name: "Stock", short_name: "Stock", url: "/stock", icons: [icon(192)] },
    ],
  };
}
