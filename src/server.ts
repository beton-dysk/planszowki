import { createHash } from "node:crypto";
import { readdir, readFile, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { CardGames, PAGE_POLICY } from "./card-games.js";
import { DesignApi, MAX_DESIGN_BODY_BYTES } from "./design-api.js";
import { GenerateApi } from "./generate-api.js";
import { checkPresentation } from "./present/schema.js";
import { TableError, Tables } from "./tables.js";
import { MAX_ART_BODY_BYTES, WorkshopApi } from "./workshop/api.js";

// Resolved from the compiled file (dist/src/server.js).
const DEFAULT_WEB_DIR = fileURLToPath(new URL("../../web", import.meta.url));
// The browser library of the table comes from the installed package: no CDN, no copy in the repository.
const PIXI_FILE = fileURLToPath(new URL("../../node_modules/pixi.js/dist/pixi.min.mjs", import.meta.url));
const PIXI_PATH = "/vendor/pixi.js";

/** Table request bodies are a game id and a few seats, or one move. */
const MAX_BODY_BYTES = 1024;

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
  // A cached "not found" would outlive the deploy that adds the file.
  res.setHeader("cache-control", "no-store");
  send(res, status, "text/plain; charset=utf-8", text);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.setHeader("cache-control", "no-store");
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
}

const digest = (data: string | Buffer): string => createHash("sha256").update(data).digest("base64url").slice(0, 16);

/** Lets caches keep a copy, but they must ask before each use whether it is still current. */
function sendCached(req: IncomingMessage, res: ServerResponse, type: string, body: string | Buffer): void {
  const etag = `"${digest(body)}"`;
  res.setHeader("cache-control", "no-cache");
  res.setHeader("etag", etag);
  // Weak comparison: a proxy that compresses the body turns the tag into W/"...".
  const known = req.headers["if-none-match"]?.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (known?.includes(etag)) res.writeHead(304).end();
  else send(res, 200, type, body);
}

/** One hash over every file of the web directory: it changes when any of them does. */
async function buildVersion(root: string): Promise<string> {
  const hash = createHash("sha256").update(await readFile(PIXI_FILE));
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    // Directories fail to read and add only their name.
    const body = await readFile(join(root, name)).catch(() => Buffer.alloc(0));
    hash.update(`${name}\0${body.length}\0`).update(body);
  }
  return hash.digest("base64url").slice(0, 16);
}

/** A quoted local path of a script, style or picture, in an attribute, an import or a template. */
const ASSET_REFERENCE = /(["'`])((?:\.{0,2}\/)[^"'`?#\n]*\.(?:css|js|svg|png|ico))\1/g;

/**
 * Adds the build version to asset references, so that a new deploy never reuses a copy
 * that a browser or Cloudflare cached under the old address.
 */
function versioned(body: Buffer, version: string): string {
  return body.toString("utf8").replace(ASSET_REFERENCE, `$1$2?v=${version}$1`);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new TableError(415, "Oczekiwano JSON.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    // The rest is read and thrown away, so that the client gets the reply.
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new TableError(413, "Za duże żądanie.");
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw new TableError(400, "Błędne żądanie.");
}

/**
 * The seat secret travels in the Authorization header, so it stays out of access logs.
 * Returns false when there is no such route.
 */
async function api(tables: Tables, path: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const route = `${req.method} ${path}`;
  const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
  if (route === "GET /api/games") {
    sendJson(res, 200, await tables.games());
  } else if (route === "POST /api/tables") {
    const body = await readJson(req);
    sendJson(res, 201, { seats: await tables.create(body.game, body.bots) });
  } else if (route === "GET /api/seat") {
    const since = new URL(req.url!, "http://localhost").searchParams.get("since");
    const view = await tables.view(token, since === null ? undefined : Number(since));
    if (view) sendJson(res, 200, view);
    else res.writeHead(204).end();
  } else if (route === "POST /api/seat/move") {
    const body = await readJson(req);
    sendJson(res, 200, await tables.move(token, body.version, body.index));
  } else {
    return false;
  }
  return true;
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

/** A presentation file reaches the page only when it passes the schema. */
function validPresentation({ file, body }: { file: string; body: Buffer }): boolean {
  let errors: string[];
  try {
    errors = checkPresentation(JSON.parse(body.toString("utf8")));
  } catch {
    errors = ["not JSON"];
  }
  if (errors.length) console.error(`${file}: ${errors.join("; ")}`);
  return !errors.length;
}

export function createApp(
  webDir: string = DEFAULT_WEB_DIR,
  tables?: Tables,
  designs = new DesignApi(),
  generator = new GenerateApi(designs),
  cardGames = new CardGames(designs.dataDir),
  workshop = new WorkshopApi(designs),
): Server {
  // By default the lobby also offers the published generated games.
  const lobby = tables ?? new Tables({}, generator.games);
  // The files are part of the image, so one hash per process is enough.
  let version: Promise<string> | undefined;
  return createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?", 1)[0] ?? "/";
    if (path.startsWith("/api/")) {
      // Also covers the replies without a body.
      res.setHeader("cache-control", "no-store");
      try {
        if (path === "/api/designs" || path.startsWith("/api/designs/")) {
          const reply = await designs.handle(path, req, () => readJson(req, MAX_DESIGN_BODY_BYTES));
          if (reply) return sendJson(res, reply.status, reply.body);
        } else if (path === "/api/generated" || path.startsWith("/api/generated/")) {
          const reply = await generator.handle(path, req, () => readJson(req));
          if (reply) return sendJson(res, reply.status, reply.body);
        } else if (path === "/api/warsztat" || path.startsWith("/api/warsztat/")) {
          const reply = await workshop.handle(path, req, () => readJson(req, path.includes("/grafika/") ? MAX_ART_BODY_BYTES : MAX_DESIGN_BODY_BYTES));
          if (reply) return sendJson(res, reply.status, reply.body);
        } else if (path === "/api/stoly" && req.method === "GET") {
          return sendJson(res, 200, cardGames.list());
        } else if (await api(lobby, path, req, res)) return;
        sendJson(res, 404, { error: "Nie znaleziono" });
      } catch (error) {
        if (error instanceof TableError) return sendJson(res, error.status, { error: error.message });
        // Details of a broken game could reveal hidden data: log them, do not send them.
        console.error(error);
        if (!res.headersSent) sendJson(res, 500, { error: "Błąd serwera." });
      }
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("allow", "GET, HEAD");
      return sendText(res, 405, "Method Not Allowed");
    }
    if (path === "/health") {
      return send(res, 200, "application/json; charset=utf-8", JSON.stringify({ status: "ok" }));
    }
    const table = /^\/stol\/([^/]+)$/.exec(path)?.[1];
    if (table) {
      try {
        const html = await cardGames.page(table);
        if (html === null) return sendText(res, 404, "Nie znaleziono");
        res.setHeader("content-security-policy", PAGE_POLICY);
        res.setHeader("cache-control", "no-store");
        return send(res, 200, "text/html; charset=utf-8", html);
      } catch (error) {
        console.error(error);
        return sendText(res, 500, "Błąd serwera.");
      }
    }
    // Generated games keep their presentation with the game, not in the web directory.
    const generated = /^\/present\/(g-[0-9a-f-]+)\.json$/.exec(path)?.[1];
    if (generated) {
      const presentation = generator.games.presentation(generated);
      if (!presentation) return sendJson(res, 404, { error: "Nie znaleziono" });
      return sendCached(req, res, "application/json; charset=utf-8", JSON.stringify(presentation));
    }
    // Served as it is: rewriting references inside a minified library could break it.
    if (path === PIXI_PATH) {
      try {
        return sendCached(req, res, CONTENT_TYPES[".js"]!, await readFile(PIXI_FILE));
      } catch (error) {
        console.error(error);
        return sendText(res, 404, "Nie znaleziono");
      }
    }
    const found = await readStatic(webDir, path);
    if (!found || (found.file.includes(`${sep}present${sep}`) && !validPresentation(found))) {
      return sendText(res, 404, "Nie znaleziono");
    }
    const extension = extname(found.file);
    let body: string | Buffer = found.body;
    if (extension === ".html" || extension === ".js") {
      try {
        body = versioned(body, await (version ??= buildVersion(webDir)));
      } catch (error) {
        version = undefined; // try again on the next request
        console.error(error);
        return sendText(res, 500, "Błąd serwera.");
      }
    }
    sendCached(req, res, CONTENT_TYPES[extension] ?? "application/octet-stream", body);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.APP_PORT || 3000);
  // Bots move one at a time, at a pace a person can follow.
  const botDelayMs = Number(process.env.BOT_DELAY_MS ?? 1500);
  const designs = new DesignApi();
  const generator = new GenerateApi(designs);
  const server = createApp(DEFAULT_WEB_DIR, new Tables({ botDelayMs }, generator.games), designs, generator);
  server.listen(port, () => console.log(`Listening on port ${port}`));
  // Node runs as PID 1 in the container: without handlers `docker stop` waits for the kill timeout.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
    });
  }
}
