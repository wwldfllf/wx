import { MAX_REFERENCE_TOTAL_BYTES } from "./reference-limits.js";

export function referenceBytes(files) {
  return files.reduce((total, file) => total + file.size, 0);
}

export async function prepareReferenceFiles(files) {
  if (referenceBytes(files) <= MAX_REFERENCE_TOTAL_BYTES) return files;
  // Reserve an equal share per slot. Images under their share are kept byte-for-byte.
  const share = Math.floor(MAX_REFERENCE_TOTAL_BYTES / files.length);
  const prepared = [];
  for (const file of files) {
    prepared.push(file.size <= share ? file : await createUploadCopy(file, share));
  }
  return prepared;
}

async function createUploadCopy(file, budget) {
  let image;
  try {
    image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    for (let attempt = 0; attempt < 6; attempt++) {
      const factor = scale * 0.75 ** attempt;
      canvas.width = Math.max(1, Math.round(image.width * factor));
      canvas.height = Math.max(1, Math.round(image.height * factor));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.92, 0.8]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", quality));
        if (blob?.size && blob.size <= budget && ["image/webp", "image/png"].includes(blob.type)) {
          const stem = file.name.replace(/\.[^.]+$/, "") || "reference";
          return new File([blob], `${stem}.${blob.type === "image/webp" ? "webp" : "png"}`, { type: blob.type });
        }
      }
    }
  } catch {
    // The user sees a named file error, and no partial batch is uploaded.
  } finally {
    image?.close();
  }
  throw new Error(`无法压缩「${file.name || "参考图"}」。请替换这张图片或在本地压缩后重试。`);
}
