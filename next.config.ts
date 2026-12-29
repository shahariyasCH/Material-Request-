import type { NextConfig } from "next";

// This is an internal, fully dynamic app (every page reads the signed-in user and the database),
// so Cache Components / prerendering are turned off: every request renders fresh.
const nextConfig: NextConfig = {
  // Updates build into a separate folder (NEXT_DIST_DIR) while the live app keeps running, then swap: see update-server.cmd
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // The app is built without the tests folder, so a half-written test can never stop an update.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  cacheComponents: false,
  poweredByHeader: false,
  serverExternalPackages: ["nodemailer", "playwright-core", "pdfkit"],
  // The LPO PDF is drawn on the server: its fonts must be packed with the app (lib/lpo-pdf.ts).
  outputFileTracingIncludes: { "/**": ["./assets/fonts/*", "./node_modules/pdfkit/js/**/*"] },
  // The app never asks for the phone's location: delivery and issue places are typed text.
  // Tools have their own page now: old links and bookmarks still open.
  async redirects() {
    return [
      { source: "/issue", has: [{ type: "query" as const, key: "view", value: "out" }], destination: "/tools?view=out", permanent: false },
      { source: "/issue", has: [{ type: "query" as const, key: "view", value: "direct" }], destination: "/tools?view=all", permanent: false },
      { source: "/issue/direct", destination: "/tools?view=all", permanent: false },
      { source: "/issue/direct/:id", destination: "/tools/:id", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Permissions-Policy", value: "geolocation=(), camera=(self), microphone=(self)" },
          // Basic hardening: no framing by other sites, no MIME sniffing, no full URLs leaked to other sites, HTTPS only.
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ],
      },
      // The installed app picks up a new service worker on the next visit.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
  experimental: {
    serverActions: { bodySizeLimit: "20mb" },
    // Hosting build sandboxes (e.g. Hostinger) block the loopback sockets that loader child processes use.
    turbopackPluginRuntimeStrategy: "workerThreads",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
