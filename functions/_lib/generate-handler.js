import { MAX_GENERATION_BODY_BYTES } from "../../public/reference-limits.js";
import { createImage, createImageEdit, normalizeImageResults } from "./image-api.js";
import { parseImageSettings } from "./image-profile.js";

function oversized() {
  return Object.assign(new Error("上传副本合计不能超过 24 MB，请压缩后再试。"), { status: 413 });
}

export async function readGenerationForm(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_GENERATION_BODY_BYTES) throw oversized();
  const type = request.headers.get("Content-Type") || "";
  if (!/^multipart\/form-data(?:\s*;|$)/i.test(type) || !request.body) {
    throw Object.assign(new Error("无法读取生成表单。"), { status: 400 });
  }
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_GENERATION_BODY_BYTES) throw oversized();
      chunks.push(value);
    }
    // Blob.type lowercases its value, but browser multipart boundaries are case-sensitive.
    const payload = new Blob(chunks);
    chunks.length = 0;
    return await new Response(payload, { headers: { "Content-Type": type } }).formData();
  } catch (error) {
    if (error.status === 413) {
      void reader.cancel().catch(() => {});
      throw error;
    }
    throw Object.assign(new Error("无法读取生成表单。"), { status: 400 });
  } finally {
    reader.releaseLock();
  }
}

export async function generateFromRequest(request, config) {
  return generateFromFormData(await readGenerationForm(request), config);
}

export async function generateFromFormData(formData, config) {
  const settings = parseImageSettings(formData, config.defaultModel);
  const result = await (settings.references.length ? createImageEdit(config, settings) : createImage(config, settings));
  const images = normalizeImageResults(result);
  if (!images.length) {
    throw Object.assign(new Error("上游没有返回可预览的图片。"), { status: 502 });
  }
  return {
    images,
    model: settings.model,
    size: settings.size,
    requestedFormat: settings.outputFormat,
    mode: settings.references.length ? "image" : "text",
    created: result.created || Date.now()
  };
}
