"use client";

/** The last resort, when even the page frame failed: no styles or menus to rely on. */
export default function GlobalError() {
  const b = { display: "block", width: "100%", boxSizing: "border-box" as const, padding: 16, marginTop: 12, borderRadius: 16, border: 0, fontSize: 17, fontWeight: 600, textAlign: "center" as const, textDecoration: "none", cursor: "pointer" };
  return (
    <html lang="en">
      <body style={{ margin: 0, background: "#eef0f6", color: "#0f172a", fontFamily: "system-ui, sans-serif" }}>
        <title>Procurement</title>
        <main style={{ maxWidth: 420, margin: "0 auto", padding: "20vh 20px 20px", textAlign: "center" }}>
          <h1 style={{ fontSize: 24 }}>The app did not open</h1>
          <p style={{ fontSize: 16, color: "#475569" }}>Wait a few seconds, then tap Try again.</p>
          <button type="button" onClick={() => window.location.reload()} style={{ ...b, background: "#0f172a", color: "#fff" }}>Try again</button>
          <a href="/home" style={{ ...b, background: "#fff", color: "#0f172a" }}>Go to Home</a>
        </main>
      </body>
    </html>
  );
}
