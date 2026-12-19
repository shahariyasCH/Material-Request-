// Secure front door for phones: https://<this PC>:3443 → the app on http://127.0.0.1:3000.
// Phones only share GPS (and the camera, in some browsers) with an https address.
// Certificates live in data/certs (made once with openssl; see README). The CA certificate can be
// installed on phones from https://<this PC>:3443/install-certificate so the browser stops warning.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "certs");
const PORT = Number(process.env.HTTPS_PORT || 3443);
const TARGET = Number(process.env.PORT || 3000);

const server = https.createServer({ key: fs.readFileSync(path.join(dir, "server.key")), cert: fs.readFileSync(path.join(dir, "server.crt")) }, (req, res) => {
  if (req.url === "/install-certificate") {
    res.writeHead(200, { "Content-Type": "application/x-x509-ca-cert", "Content-Disposition": 'attachment; filename="material-requests-ca.crt"' });
    return res.end(fs.readFileSync(path.join(dir, "ca.crt")));
  }
  const up = http.request({ host: "127.0.0.1", port: TARGET, method: req.method, path: req.url,
    headers: { ...req.headers, "x-forwarded-proto": "https", "x-forwarded-for": req.socket.remoteAddress || "" } }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/html; charset=utf-8", "Retry-After": "3" });
    res.end("<meta http-equiv=refresh content=3><p style='font:16px sans-serif'>Material Requests is restarting. This page reloads by itself.</p>");
  });
  req.pipe(up);
});
server.listen(PORT, "0.0.0.0", () => console.log(`${new Date().toISOString()} HTTPS on :${PORT} → http://127.0.0.1:${TARGET}`));
