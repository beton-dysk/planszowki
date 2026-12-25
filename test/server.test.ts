import assert from "node:assert/strict";
import { request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createApp } from "../src/server.js";

const server = createApp();

before(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
after(() => new Promise((resolve) => server.close(resolve)));

interface Reply {
  status: number | undefined;
  headers: IncomingHttpHeaders;
  body: string;
}

// http.request sends the path as is; fetch would normalise "..".
function get(path: string, method = "GET"): Promise<Reply> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path, method }, (res) => {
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
