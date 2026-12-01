export const MAX_REFERENCE_IMAGES = 10;
export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
// Keep multipart parsing and the upstream request comfortably within the Pages runtime memory budget.
export const MAX_REFERENCE_TOTAL_BYTES = 24 * 1024 * 1024;
export const MAX_GENERATION_BODY_BYTES = MAX_REFERENCE_TOTAL_BYTES + 128 * 1024;
export const REFERENCE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
