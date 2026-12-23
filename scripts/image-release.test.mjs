import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { Server } from "node:net";
import { test } from "node:test";
import { readGenerationForm } from "../functions/_lib/generate-handler.js";

const captured = [];
const fixture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=";
const address = (server) => `http://127.0.0.1:${server.address().port}`;
const form = (fields) => {
  const body = new FormData();
  for (const [name, value] of Object.entries({ prompt: "A glass sculpture", ...fields })) {
    body.set(name, value);
  }
  return body;
};

for (const count of [0, 10]) {
  test(`browser multipart preserves a mixed-case boundary with ${count} references`, async () => {
    const boundary = "----WebKitFormBoundaryY5g0Kj4UT9vB3Qax";
    const parts = [`--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\n纸上花园\r\n`];
    for (let i = 0; i < count; i++) {
      parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${i}.png"\r\n`,
        "Content-Type: image/png\r\n\r\n", Buffer.from(fixture, "base64"), "\r\n");
    }
    parts.push(`--${boundary}--\r\n`);
    const data = await readGenerationForm(new Request("https://studio.example/api/generate-stream", {
      method: "POST", headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` }, body: new Blob(parts)
    }));
    assert.equal(data.get("prompt"), "纸上花园");
    const files = data.getAll("image");
    assert.equal(files.length, count);
    for (const [index, file] of files.entries()) {
      assert.equal(file.name, `${index}.png`);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(fixture, "base64"));
    }
  });
}

test("image release preserves parameters and preview formats, and keeps video closed", async () => {
  const upstream = http.createServer(async (req, res) => {
    const request = new Request(address(upstream) + req.url, {
      method: req.method, headers: req.headers, body: req, duplex: "half"
    });
    const multipart = req.url.endsWith("/edits") ? await request.formData() : null;
    const body = multipart ? Object.fromEntries(multipart) : await request.json();
    const files = await Promise.all((multipart?.getAll("image[]") || []).map(async (file) => ({
      name: file.name, type: file.type, content: Buffer.from(await file.arrayBuffer()).toString("base64")
    })));
    captured.push({ path: req.url, body, files, authorization: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ b64_json: fixture }] }));
  });
  await once(upstream.listen(0, "127.0.0.1"), "listening");
  Object.assign(process.env, {
    IMAGE_API_BASE_URL: address(upstream), IMAGE_API_KEY: "local-test-token",
    IMAGE_API_TRANSPORT: "fetch", IMAGE_MODEL: "gpt-image-2.6", ARK_API_KEY: "not-enabled"
  });
  const originalListen = Server.prototype.listen;
  let studio;
  let ready;
  Server.prototype.listen = function (_port, callback) {
    studio = this;
    ready = once(studio, "listening");
    return originalListen.call(this, 0, "127.0.0.1", callback);
  };
  try {
    await import("../server.js");
    await ready;
    const base = address(studio);
    const caps = await (await fetch(base + "/api/capabilities")).json();
    assert.equal(caps.defaultModel, "gpt-image-2.6");
    assert.ok(caps.models[0].customSize);
    assert.ok(caps.models[0].qualities.includes("medium"));
    assert.ok(caps.models[0].formats.includes("webp"));
    for (const [path, method] of [["capabilities", "GET"], ["generate", "POST"], ["tasks/123", "GET"]]) {
      assert.equal((await fetch(base + "/api/video/" + path, { method })).status, 404);
    }
    const rejected = await fetch(base + "/api/generate", { method: "POST", body: form({ size: "123x456" }) });
    assert.equal(rejected.status, 400);
    assert.equal(captured.length, 0);

    const chosen = { size: "1024x768", quality: "medium", output_format: "webp" };
    const generated = await fetch(base + "/api/generate", { method: "POST", body: form(chosen) });
    assert.equal(generated.status, 200);
    const result = await generated.json();
    assert.equal(result.model, caps.defaultModel);
    assert.equal(result.size, chosen.size);
    assert.equal(result.images[0].mimeType, "image/png");
    assert.match(result.images[0].src, /^data:image\/png;base64,/);
    assert.equal(captured[0].path, "/v1/images/generations");
    assert.equal(captured[0].authorization, "Bearer local-test-token");
    for (const [key, val] of Object.entries(chosen)) assert.equal(captured[0].body[key], val);
    const references = Array.from({ length: 10 }, (_, index) => new File(
      [Buffer.from(fixture, "base64"), Uint8Array.of(index)], `${index + 1}.png`, { type: "image/png" }
    ));
    const withReferences = (files) => {
      const payload = form(chosen);
      for (const file of files) payload.append("image", file);
      return payload;
    };
    for (const path of ["/api/generate-stream", "/api/generate"]) {
      const edited = await fetch(base + path, { method: "POST", body: withReferences(references) });
      assert.equal(edited.status, 200);
      const result = path.endsWith("-stream")
        ? (await edited.text()).trim().split("\n").map(JSON.parse).at(-1).result
        : await edited.json();
      assert.equal(result.mode, "image");
      const request = captured.at(-1);
      assert.equal(request.path, "/v1/images/edits");
      assert.deepEqual(request.files, await Promise.all(references.map(async file => ({
        name: file.name, type: file.type, content: Buffer.from(await file.arrayBuffer()).toString("base64")
      }))));
      for (const [key, val] of Object.entries(chosen)) assert.equal(request.body[key], val);
    }
    const mib = 1024 * 1024;
    const paddedReference = (size) => new File([new Uint8Array(size)], "large.png", { type: "image/png" });
    const single = await fetch(base + "/api/generate", { method: "POST", body: withReferences([paddedReference(20 * mib)]) });
    assert.equal(single.status, 200);
    assert.equal((await single.json()).mode, "image");
    const requestCount = captured.length;
    for (const [files, status, message] of [
      [[...references, references[0]], 400, /10 张/],
      [[paddedReference(20 * mib + 1)], 400, /20 MB/],
      [[new File(["text"], "bad.gif", {type:"image/gif"})], 400, /PNG/],
      [[new File([], "empty.png", {type:"image/png"})], 400, /空/],
      [[paddedReference(13 * mib), paddedReference(12 * mib)], 413, /24 MB/]
    ]) {
      const invalid = await fetch(base + "/api/generate", { method: "POST", body: withReferences(files) });
      assert.equal(invalid.status, status);
      assert.match((await invalid.json()).error, message);
    }
    assert.equal(captured.length, requestCount, "Invalid references must not reach the gateway");
  } finally {
    Server.prototype.listen = originalListen;
    await Promise.all([studio, upstream].filter(Boolean).map((server) => new Promise((resolve) => server.close(resolve))));
  }
});
