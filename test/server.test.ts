import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createApp } from "../src/server.js";
import { Tables } from "../src/tables.js";

const server = createApp();

before(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
after(() => new Promise((resolve) => server.close(resolve)));

interface Reply {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

// http.request sends the path as is; fetch would normalise "..".
function get(path: string, method = "GET", headers: OutgoingHttpHeaders = {}, app: Server = server): Promise<Reply> {
  const { port } = app.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    })
      .on("error", reject)
      .end();
  });
}

test("GET /health returns 200", async () => {
  const reply = await get("/health?probe=1");
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body), { status: "ok" });
});

test("GET / serves the Polish index page", async () => {
  const reply = await get("/");
  assert.equal(reply.status, 200);
  assert.equal(reply.headers["content-type"], "text/html; charset=utf-8");
  assert.match(reply.body, /<html lang="pl">/);
});

test("HEAD sends headers without a body", async () => {
  const reply = await get("/index.html", "HEAD");
  assert.equal(reply.status, 200);
  assert.equal(reply.body, "");
});

test("files outside web/ are not served", async () => {
  const paths = ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json", "//etc/passwd", "/%", "/%00", "/missing"];
  for (const path of paths) {
    assert.equal((await get(path)).status, 404, path);
  }
});

test("other methods are rejected", async () => {
  const reply = await get("/", "POST");
  assert.equal(reply.status, 405);
  assert.equal(reply.headers.allow, "GET, HEAD");
});

test("static files and presentations must be revalidated, and answer 304", async () => {
  for (const path of ["/", "/style.css", "/app.js", "/present/gems.json", "/assets/gems/patron.svg"]) {
    const reply = await get(path);
    assert.equal(reply.status, 200, path);
    assert.equal(reply.headers["cache-control"], "no-cache", path);
    const etag = reply.headers.etag!;
    assert.match(etag, /^"[\w-]+"$/, path);
    for (const tag of [etag, `W/${etag}`, `"old", ${etag}`]) {
      const again = await get(path, "GET", { "if-none-match": tag });
      assert.equal(again.status, 304, `${path} ${tag}`);
      assert.equal(again.body, "");
      assert.equal(again.headers.etag, etag);
      assert.equal(again.headers["cache-control"], "no-cache");
    }
    assert.equal((await get(path, "GET", { "if-none-match": '"old"' })).status, 200, path);
  }
});

test("the API and missing files are never stored", async () => {
  for (const path of ["/api/games", "/api/missing", "/missing"]) {
    assert.equal((await get(path)).headers["cache-control"], "no-store", path);
  }
});

test("asset references carry a version that follows the file contents", async () => {
  const dir = mkdtempSync(join(tmpdir(), "web-"));
  mkdirSync(join(dir, "assets"));
  const page = '<link href="/style.css"><a href="/design.html"></a><script src="/app.js"></script>';
  const script = 'import { a } from "./render.js";\nconst src = `/assets/${a}.svg`;\n';
  writeFileSync(join(dir, "index.html"), page);
  writeFileSync(join(dir, "app.js"), script);
  writeFileSync(join(dir, "assets", "a.svg"), "<svg/>");

  // A deploy restarts the server, so each version gets a new one.
  const read = async (): Promise<{ version: string; html: string; js: string; etag: string }> => {
    const app = createApp(dir);
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    try {
      const html = await get("/", "GET", {}, app);
      const js = await get("/app.js", "GET", {}, app);
      const version = /style\.css\?v=([\w-]+)/.exec(html.body)![1]!;
      return { version, html: html.body, js: js.body, etag: html.headers.etag! };
    } finally {
      await new Promise((resolve) => app.close(resolve));
    }
  };

  try {
    const first = await read();
    const v = `?v=${first.version}`;
    assert.equal(first.html, page.replace("/style.css", `/style.css${v}`).replace("/app.js", `/app.js${v}`));
    assert.equal(first.js, script.replace("./render.js", `./render.js${v}`).replace(".svg", `.svg${v}`));
    assert.deepEqual(await read(), first);

    writeFileSync(join(dir, "assets", "a.svg"), "<svg></svg>");
    const second = await read();
    assert.notEqual(second.version, first.version);
    assert.notEqual(second.etag, first.etag);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("with a delay bots answer one move at a time", async () => {
  const tables = new Tables({ botDelayMs: 20 });
  const [human] = await tables.create("example", [false, true, true]);
  const before = (await tables.view(human!.token))!;
  assert.equal(before.toMove, 0);
  const after = await tables.move(human!.token, before.version, 0);
  assert.equal(after.version, before.version + 1); // only the player's own move so far
  assert.equal(after.toMove, 1);
  let seen = after;
  for (let i = 0; i < 200 && seen.toMove !== 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    seen = (await tables.view(human!.token))!;
  }
  assert.equal(seen.toMove, 0);
  assert.ok(seen.version > after.version);
});
