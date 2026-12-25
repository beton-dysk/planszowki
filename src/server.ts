import { readFile, realpath } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Resolved from the compiled file (dist/src/server.js).
const DEFAULT_WEB_DIR = fileURLToPath(new URL("../../web", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    "content-type": type,
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
  });
  // Node drops the body of HEAD responses on its own.
  res.end(body);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  send(res, status, "text/plain; charset=utf-8", text);
}

/** Maps a request path to a file inside `root`, or null when it must not be served. */
async function readStatic(root: string, path: string): Promise<{ file: string; body: Buffer } | null> {
  try {
    const segments = decodeURIComponent(path).split("/").filter(Boolean);
    // Rejects "..", dotfiles and encoded separators in one go.
    if (segments.some((s) => s.startsWith(".") || s.includes("\\"))) return null;
    if (path.endsWith("/")) segments.push("index.html");
    // realpath keeps symlinks from escaping the web root.
    const base = await realpath(root);
    const file = await realpath(join(base, ...segments));
    if (!file.startsWith(base + sep)) return null;
    return { file, body: await readFile(file) };
  } catch {
    return null; // malformed encoding, missing file or a directory
  }
}

export function createApp(webDir: string = DEFAULT_WEB_DIR): Server {
  return createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      return sendText(res, 405, "Method Not Allowed");
    }
    const path = (req.url ?? "/").split("?", 1)[0] ?? "/";
    if (path === "/health") {
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ status: "ok" }));
    }
    const found = await readStatic(webDir, path);
    if (!found) return sendText(res, 404, "Nie znaleziono");
    send(res, 200, CONTENT_TYPES[extname(found.file)] ?? "application/octet-stream", found.body);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.APP_PORT || 3000);
  const server = createApp();
  server.listen(port, () => console.log(`Listening on port ${port}`));
  // Node runs as PID 1 in the container: without handlers `docker stop` waits for the kill timeout.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
