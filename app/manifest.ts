import type { MetadataRoute } from "next";

/** "Add to Home screen" on a phone: opens full screen with its own icon, like an app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Material Requests", short_name: "Requests", description: "Material requests, approvals, purchase orders, stock, receiving and issuing",
    start_url: "/requests", display: "standalone", background_color: "#f6f7f9", theme_color: "#0f172a",
    icons: [192, 512].map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png" })),
  };
}
