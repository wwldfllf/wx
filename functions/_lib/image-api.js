import { IMAGE26_MODEL, selectImageModel } from "./image-profile.js";

const DEFAULT_UPSTREAM_TIMEOUT_MS = 600000;
const MAX_SOCKET_RESPONSE_BYTES = 50 * 1024 * 1024;

export const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store"
};

export function json(data, init = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      ...jsonHeaders,
      ...(init.headers || {})
    }
  });
}

export function getConfig(env) {
  const apiBaseUrl = normalizeBaseUrl(env.IMAGE_API_BASE_URL);
  return {
    apiBaseUrl,
    apiKey: env.IMAGE_API_KEY || "",
    defaultModel: selectImageModel(apiBaseUrl, env.IMAGE_MODEL),
    configuredModel: env.IMAGE_MODEL || "",
    configuredUpstreamTimeoutMs: env.IMAGE_UPSTREAM_TIMEOUT_MS || "",
    upstreamTimeoutMs: parseTimeoutMs(env.IMAGE_UPSTREAM_TIMEOUT_MS),
    configuredTransport: env.IMAGE_API_TRANSPORT || "",
    apiTransport: resolveApiTransport(apiBaseUrl, env.IMAGE_API_TRANSPORT)
  };
}

export function assertConfigured(config) {
  if (!config.apiBaseUrl || !config.apiKey) {
    return json(
      {
        error: "Cloudflare environment variables IMAGE_API_BASE_URL or IMAGE_API_KEY are not configured."
      },
      { status: 500 }
    );
  }

  return null;
}

export async function createImage(config, { model, prompt, size, quality, outputFormat }) {
  const payload = { model, prompt, size };
  if (model === IMAGE26_MODEL) Object.assign(payload, { quality, output_format: outputFormat });

  const response = await apiFetch(config, "/v1/images/generations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  const body = await readJson(response);
  if (!response.ok) {
    throw createApiError(response, body, "Text-to-image request failed.");
  }

  return body;
}

export async function createImageEdit(config, { references, model, prompt, size, quality, outputFormat }) {
  const form = new FormData();
  form.append("model", model);
  form.append("prompt", prompt);
  form.append("size", size);
  if (model === IMAGE26_MODEL) {
    form.append("quality", quality);
    form.append("output_format", outputFormat);
  }
  for (const image of references) form.append("image[]", image, image.name || "reference.png");

  const response = await apiFetch(config, "/v1/images/edits", {
    method: "POST",
    body: form
  });

  const body = await readJson(response);
  if (!response.ok) {
    const error = createApiError(response, body, "图加文请求失败。");
    if (references.length > 1 && [400, 413, 422].includes(error.status)) {
      error.message = `供应商未接受这次 ${references.length} 张参考图的请求。${error.message}`;
    }
    throw error;
  }

  return body;
}

export function normalizeImageResults(result) {
  const items = Array.isArray(result?.data) ? [...result.data] : [];
  if (result?.b64_json || result?.url) items.push(result);
  return items.flatMap((item) => {
    const revisedPrompt = item?.revised_prompt || "";
    const value = typeof item === "string" ? item : item?.b64_json;
    if (typeof value === "string" && value) {
      const encoded = value.replace(/^data:image\/(?:png|jpeg|webp);base64,/i, "");
      if (!/^[A-Za-z0-9+/]/.test(encoded)) return [];
      let mimeType;
      try {
        const bytes = atob(encoded.slice(0, 16));
        if (bytes.startsWith("\x89PNG\r\n\x1a\n")) mimeType = "image/png";
        else if (bytes.startsWith("\xff\xd8\xff")) mimeType = "image/jpeg";
        else if (bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP") mimeType = "image/webp";
      } catch { return []; }
      return mimeType ? [{ src: `data:${mimeType};base64,${encoded}`, mimeType, revisedPrompt }] : [];
    }
    if (typeof item?.url === "string" && /^https:\/\//i.test(item.url)) {
      return [{ src: item.url, mimeType: "", revisedPrompt }];
    }
    return [];
  });
}

function normalizeBaseUrl(value) {
  if (!value) return "";
  const trimmed = value.replace(/\/+$/, "");
  return trimmed.replace(/\/v1$/i, "");
}

function resolveApiTransport(apiBaseUrl, configuredTransport) {
  const configured = String(configuredTransport || "").trim().toLowerCase();
  if (configured === "socket" || configured === "tcp-socket") return "socket";
  if (configured === "fetch") return "fetch";

  try {
    return new URL(apiBaseUrl).hostname === "api.codeyu.shop" ? "socket" : "fetch";
  } catch {
    return "fetch";
  }
}

function parseTimeoutMs(value) {
  const parsed = Number(value || DEFAULT_UPSTREAM_TIMEOUT_MS);
  if (!Number.isFinite(parsed) || parsed < DEFAULT_UPSTREAM_TIMEOUT_MS) {
    return DEFAULT_UPSTREAM_TIMEOUT_MS;
  }

  return Math.min(parsed, 900000);
}

function compactObject(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([_key, value]) => value !== undefined && value !== null && value !== "")
  );
}

function appendOptionalFormValue(form, key, value) {
  if (value) {
    form.append(key, value);
  }
}

async function apiFetch(config, endpoint, options) {
  const timeoutMs = config.upstreamTimeoutMs || DEFAULT_UPSTREAM_TIMEOUT_MS;
  const startedAt = Date.now();
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${config.apiKey}`);
  const requestOptions = {
    ...options,
    headers
  };

  if (config.apiTransport === "socket") {
    return apiSocketFetch(config, endpoint, requestOptions, startedAt, timeoutMs);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${config.apiBaseUrl}${endpoint}`, {
      ...requestOptions,
      // Workers supports manual redirects; never forward the upstream API key to another URL.
      redirect: "manual",
      signal: controller.signal,
      headers
    });
    response.image2Studio = {
      endpoint,
      elapsedMs: Date.now() - startedAt,
      timeoutMs,
      transport: "fetch"
    };
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw Object.assign(new Error("上游图片接口返回重定向，服务器未跟随该请求。"), {
        status: 502,
        details: { ...response.image2Studio, upstreamStatus: response.status }
      });
    }
    return response;
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("网站后端已按 10 分钟等待，但上游图片接口仍未返回结果。");
      timeoutError.status = 504;
      timeoutError.details = {
        endpoint,
        elapsedMs: Date.now() - startedAt,
        timeoutMs,
        transport: "fetch"
      };
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function apiSocketFetch(config, endpoint, options, startedAt, timeoutMs) {
  const url = new URL(`${config.apiBaseUrl}${endpoint}`);
  if (url.protocol !== "https:") {
    throw new Error("TCP socket image transport requires an HTTPS API endpoint.");
  }

  let socket;
  let timeoutId;
  const operation = (async () => {
    const headers = new Headers(options.headers || {});
    const body = await serializeSocketBody(options.body, headers);
    const request = buildHttpRequest(url, options.method || "GET", headers, body);

    const { connect } = await import("cloudflare:sockets");
    socket = connect(
      {
        hostname: url.hostname,
        port: Number(url.port || 443)
      },
      {
        secureTransport: "on",
        allowHalfOpen: true
      }
    );

    await socket.opened;
    const writer = socket.writable.getWriter();
    await writer.write(request);
    writer.releaseLock();

    const responseBytes = await readSocketBytes(socket.readable);
    return parseHttpResponse(responseBytes);
  })();

  const timeout = new Promise((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      socket?.close().catch(() => {});
      const error = new Error("网站后端已按 10 分钟等待，但直连图片接口仍未返回结果。");
      error.name = "SocketTimeoutError";
      reject(error);
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([operation, timeout]);
    response.image2Studio = {
      endpoint,
      elapsedMs: Date.now() - startedAt,
      timeoutMs,
      transport: "tcp-socket"
    };
    return response;
  } catch (error) {
    if (error.name === "SocketTimeoutError") {
      error.status = 504;
      error.details = {
        endpoint,
        elapsedMs: Date.now() - startedAt,
        timeoutMs,
        transport: "tcp-socket"
      };
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    await socket?.close().catch(() => {});
  }
}

async function serializeSocketBody(body, headers) {
  if (body === undefined || body === null) {
    return new Uint8Array();
  }

  if (typeof body === "string") {
    return new TextEncoder().encode(body);
  }

  if (body instanceof FormData) {
    const serialized = new Response(body);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", serialized.headers.get("Content-Type"));
    }
    return new Uint8Array(await serialized.arrayBuffer());
  }

  if (body instanceof Blob) {
    return new Uint8Array(await body.arrayBuffer());
  }

  if (body instanceof ArrayBuffer) {
    return new Uint8Array(body);
  }

  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }

  throw new TypeError("Unsupported request body for TCP socket image transport.");
}

function buildHttpRequest(url, method, headers, body) {
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  if (!headers.has("User-Agent")) headers.set("User-Agent", "ImageStudio/2.0");

  const path = `${url.pathname || "/"}${url.search}`;
  const lines = [
    `${String(method).toUpperCase()} ${path} HTTP/1.1`,
    `Host: ${url.host}`,
    "Connection: keep-alive",
    `Content-Length: ${body.byteLength}`
  ];

  for (const [name, value] of headers.entries()) {
    const lower = name.toLowerCase();
    if (lower === "host" || lower === "connection" || lower === "content-length") continue;
    lines.push(`${name}: ${sanitizeHeaderValue(value)}`);
  }

  const head = new TextEncoder().encode(`${lines.join("\r\n")}\r\n\r\n`);
  return concatBytes([head, body]);
}

function sanitizeHeaderValue(value) {
  return String(value).replace(/[\r\n]+/g, " ").trim();
}

async function readSocketBytes(readable) {
  const reader = readable.getReader();
  let buffer = new Uint8Array(64 * 1024);
  let length = 0;
  let responseMeta = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;

    if (length + value.byteLength > MAX_SOCKET_RESPONSE_BYTES) {
      throw new Error("Direct image API response exceeded the 50 MB safety limit.");
    }

    if (length + value.byteLength > buffer.byteLength) {
      const capacity = Math.min(
        MAX_SOCKET_RESPONSE_BYTES,
        Math.max(length + value.byteLength, buffer.byteLength * 2)
      );
      const expanded = new Uint8Array(capacity);
      expanded.set(buffer.subarray(0, length));
      buffer = expanded;
    }

    buffer.set(value, length);
    length += value.byteLength;
    const received = buffer.subarray(0, length);

    if (!responseMeta) responseMeta = inspectHttpResponse(received);
    if (!responseMeta) continue;

    if (responseMeta.contentLength !== null) {
      const expected = responseMeta.bodyStart + responseMeta.contentLength;
      if (length >= expected) return received.slice(0, expected);
      continue;
    }

    if (responseMeta.chunked) {
      const messageEnd = findChunkedMessageEnd(received, responseMeta.bodyStart);
      if (messageEnd !== null) return received.slice(0, messageEnd);
    }
  }

  return buffer.slice(0, length);
}

function inspectHttpResponse(bytes) {
  const separator = new Uint8Array([13, 10, 13, 10]);
  const headerEnd = indexOfBytes(bytes, separator);
  if (headerEnd < 0) return null;

  const head = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  const contentLengthMatch = head.match(/\r\ncontent-length:\s*(\d+)/i);
  return {
    bodyStart: headerEnd + separator.byteLength,
    contentLength: contentLengthMatch ? Number(contentLengthMatch[1]) : null,
    chunked: /\r\ntransfer-encoding:\s*[^\r\n]*chunked/i.test(head)
  };
}

function findChunkedMessageEnd(bytes, bodyStart) {
  const crlf = new Uint8Array([13, 10]);
  const trailerEnd = new Uint8Array([13, 10, 13, 10]);
  let offset = bodyStart;

  while (offset < bytes.byteLength) {
    const lineEnd = indexOfBytes(bytes, crlf, offset);
    if (lineEnd < 0) return null;

    const sizeText = new TextDecoder()
      .decode(bytes.subarray(offset, lineEnd))
      .split(";", 1)[0]
      .trim();
    const size = Number.parseInt(sizeText, 16);
    if (!Number.isFinite(size)) return null;

    const dataStart = lineEnd + crlf.byteLength;
    if (size === 0) {
      if (bytes.byteLength >= dataStart + crlf.byteLength && bytes[dataStart] === 13 && bytes[dataStart + 1] === 10) {
        return dataStart + crlf.byteLength;
      }
      const end = indexOfBytes(bytes, trailerEnd, dataStart);
      return end < 0 ? null : end + trailerEnd.byteLength;
    }

    const next = dataStart + size + crlf.byteLength;
    if (bytes.byteLength < next) return null;
    offset = next;
  }

  return null;
}

function parseHttpResponse(bytes) {
  const separator = new Uint8Array([13, 10, 13, 10]);
  const headerEnd = indexOfBytes(bytes, separator);
  if (headerEnd < 0) {
    throw new Error("Direct image API returned an invalid HTTP response.");
  }

  const head = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  const lines = head.split("\r\n");
  const statusMatch = lines.shift()?.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/i);
  if (!statusMatch) {
    throw new Error("Direct image API returned an invalid HTTP status line.");
  }

  const headers = new Headers();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }

  let body = bytes.subarray(headerEnd + separator.byteLength);
  if (headers.get("Transfer-Encoding")?.toLowerCase().includes("chunked")) {
    body = decodeChunkedBody(body);
    headers.delete("Transfer-Encoding");
    headers.set("Content-Length", String(body.byteLength));
  } else {
    const contentLength = Number(headers.get("Content-Length"));
    if (Number.isFinite(contentLength) && contentLength >= 0 && body.byteLength > contentLength) {
      body = body.subarray(0, contentLength);
    }
  }

  return new Response(body, {
    status: Number(statusMatch[1]),
    statusText: statusMatch[2] || "",
    headers
  });
}

function decodeChunkedBody(bytes) {
  const chunks = [];
  let total = 0;
  let offset = 0;

  while (offset < bytes.byteLength) {
    const lineEnd = indexOfBytes(bytes, new Uint8Array([13, 10]), offset);
    if (lineEnd < 0) throw new Error("Invalid chunked HTTP response.");

    const sizeText = new TextDecoder()
      .decode(bytes.subarray(offset, lineEnd))
      .split(";", 1)[0]
      .trim();
    const size = Number.parseInt(sizeText, 16);
    if (!Number.isFinite(size)) throw new Error("Invalid HTTP chunk size.");
    if (size === 0) break;

    const start = lineEnd + 2;
    const end = start + size;
    if (end > bytes.byteLength) throw new Error("Incomplete chunked HTTP response.");

    chunks.push(bytes.subarray(start, end));
    total += size;
    offset = end + 2;
  }

  return concatBytes(chunks, total);
}

function concatBytes(chunks, knownTotal) {
  const total = knownTotal ?? chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
}

function indexOfBytes(haystack, needle, from = 0) {
  outer: for (let index = from; index <= haystack.byteLength - needle.byteLength; index += 1) {
    for (let offset = 0; offset < needle.byteLength; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

function createApiError(response, body, fallbackMessage) {
  const message =
    response.status === 502
      ? "上游图片接口返回 502，通常是 API 网关或模型服务暂时不可用。"
      : response.status === 504
        ? "上游图片接口返回 504，生成请求被上游提前结束。"
        : body?.error?.message ||
          body?.message ||
          body?.error ||
          body?.text ||
          fallbackMessage;

  const error = new Error(String(message));
  error.status = response.status >= 400 && response.status < 600 ? response.status : 500;
  error.details = {
    ...summarizeErrorDetails(body),
    ...(response.image2Studio || {})
  };
  return error;
}

function summarizeErrorDetails(body) {
  if (!body) return undefined;

  if (typeof body.text === "string") {
    return {
      text: body.text.replace(/\s+/g, " ").trim().slice(0, 240)
    };
  }

  return body;
}
