/**
 * Utility functions for memory-optimized image handling, compression, and canvas resource cleanup.
 */

// ─── Limits ───────────────────────────────────────────────────────────────────
// Byte size alone does not bound memory: an 8 MB JPEG can decode to 100+ megapixels
// (~400 MB RAM). Decoding is what crashes the tab on low-RAM phones, so we read the
// dimensions from the file header BEFORE letting the browser decode anything.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_SOURCE_PIXELS = 25_000_000;      // ~6000×4000 — covers phone cameras, rejects posters/scans
// Canvas budget for compressed output. Safari iOS refuses canvases above ~16.7M px;
// 4M px (e.g. 2000×2000 or 1200×3300) keeps GPU memory small on 2 GB devices.
export const MAX_CANVAS_PIXELS = 4_000_000;
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

const HEADER_BYTES = 256 * 1024; // JPEG SOF may sit after a large EXIF block; 256 KB is a safe window

// ─── Header parsing (no decode) ───────────────────────────────────────────────

/**
 * Parse width/height from the raw bytes of a PNG / JPEG / WebP / GIF file.
 * Returns null when the format is unknown or the header is truncated/corrupt.
 */
export const parseImageDimensions = (bytes: Uint8Array): { width: number; height: number } | null => {
  const n = bytes.length;
  if (n < 12) return null;

  // PNG: 8-byte signature, then IHDR chunk with BE32 width @16 and height @20
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (n < 24) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: dv.getUint32(16), height: dv.getUint32(20) };
  }

  // GIF: "GIF8", LE16 width @6, height @8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) };
  }

  // WebP: "RIFF"...."WEBP" then a VP8 / VP8L / VP8X chunk
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    if (n < 30) return null;
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8 ') {
      return {
        width: (bytes[26] | (bytes[27] << 8)) & 0x3fff,
        height: (bytes[28] | (bytes[29] << 8)) & 0x3fff,
      };
    }
    if (chunk === 'VP8L') {
      const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
      return {
        width: 1 + (b0 | ((b1 & 0x3f) << 8)),
        height: 1 + ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)),
      };
    }
    if (chunk === 'VP8X') {
      return {
        width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
        height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
      };
    }
    return null;
  }

  // JPEG: FF D8, then walk segments until a SOFn marker (frame header)
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < n) {
      if (bytes[i] !== 0xff) { i++; continue; }      // resync on stray bytes
      const marker = bytes[i + 1];
      if (marker === 0xff) { i++; continue; }        // fill byte
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; } // standalone markers
      const isSOF =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSOF) {
        return {
          height: (bytes[i + 5] << 8) | bytes[i + 6],
          width: (bytes[i + 7] << 8) | bytes[i + 8],
        };
      }
      if (marker === 0xd9 || marker === 0xda) return null; // EOI / SOS before SOF → corrupt
      const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
      if (segLen < 2) return null;
      i += 2 + segLen;
    }
    return null;
  }

  return null;
};

/**
 * Read dimensions of an image File by parsing only its header bytes.
 * Never decodes pixels, so it is safe to call on arbitrarily large files.
 */
export const readImageDimensions = async (file: Blob): Promise<{ width: number; height: number } | null> => {
  const buf = await file.slice(0, HEADER_BYTES).arrayBuffer();
  return parseImageDimensions(new Uint8Array(buf));
};

/**
 * Read dimensions from a `data:image/...;base64,...` string by decoding only the header prefix.
 */
export const readDataUrlDimensions = (dataUrl: string): { width: number; height: number } | null => {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const meta = dataUrl.slice(0, comma);
  if (!/^data:image\/[a-z0-9.+-]+;base64$/i.test(meta)) return null;
  // base64 → 4 chars per 3 bytes; take a prefix aligned to 4 chars
  const prefixChars = Math.min(dataUrl.length - comma - 1, Math.ceil(HEADER_BYTES / 3) * 4);
  const b64 = dataUrl.slice(comma + 1, comma + 1 + prefixChars - (prefixChars % 4));
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return parseImageDimensions(bytes);
  } catch {
    return null;
  }
};

/**
 * Full pre-decode validation for an uploaded image. Returns an Arabic error message,
 * or null when the file is safe to decode.
 */
export const validateImageFile = async (file: File): Promise<string | null> => {
  if (file.size > MAX_UPLOAD_BYTES) {
    return `حجم الصورة كبير جداً (${(file.size / 1024 / 1024).toFixed(1)} ميجابايت). الحد الأقصى ${MAX_UPLOAD_BYTES / 1024 / 1024} ميجابايت لضمان عمل التطبيق على جميع الهواتف.`;
  }
  if (file.type && !(ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return 'نوع الصورة غير مدعوم. المسموح: PNG أو JPEG أو WebP.';
  }
  const dims = await readImageDimensions(file);
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    return 'تعذر قراءة الصورة. تأكد أن الملف صورة PNG أو JPEG أو WebP صالحة.';
  }
  if (dims.width * dims.height > MAX_SOURCE_PIXELS) {
    return `أبعاد الصورة كبيرة جداً (${dims.width}×${dims.height}). الحد الأقصى ${Math.round(MAX_SOURCE_PIXELS / 1_000_000)} ميجابكسل. صغّر الصورة ثم أعد رفعها.`;
  }
  return null;
};

// ─── Scaling ──────────────────────────────────────────────────────────────────

/**
 * Target size that respects BOTH the longest-side cap and the total pixel budget.
 */
export const fitDimensions = (
  width: number,
  height: number,
  maxDimension: number,
  maxPixels = MAX_CANVAS_PIXELS
): { width: number; height: number } => {
  const bySide = maxDimension / Math.max(width, height);
  const byArea = Math.sqrt(maxPixels / (width * height));
  const scale = Math.min(1, bySide, byArea);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

// ─── Canvas helpers ───────────────────────────────────────────────────────────

// Safely execute callback with Object URL to guarantee revocation in all execution paths
export const withObjectURL = async <T>(blobOrFile: Blob | File, fn: (url: string) => Promise<T>): Promise<T> => {
  const url = URL.createObjectURL(blobOrFile);
  try {
    return await fn(url);
  } finally {
    URL.revokeObjectURL(url);
  }
};

/**
 * Draw a decoded image onto a bounded canvas and return a JPEG data URL.
 * Throws when the browser silently produces an empty result (Safari over-budget canvas).
 */
const drawToJpeg = (
  img: HTMLImageElement,
  maxDimension: number,
  quality: number
): { dataUrl: string; width: number; height: number } => {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) throw new Error('الصورة بلا أبعاد صالحة.');

  const { width, height } = fitDimensions(srcW, srcH, maxDimension);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('تعذر الوصول لتسريع الرسومات (Canvas Context)');
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    // Safari returns "data:," (and Chrome a tiny stub) when the canvas is over budget or tainted.
    if (!dataUrl.startsWith('data:image/jpeg') || dataUrl.length < 64) {
      throw new Error('فشل ضغط الصورة على هذا الجهاز.');
    }
    return { dataUrl, width, height };
  } finally {
    // Clear canvas dimensions to release GPU backing texture immediately
    canvas.width = 0;
    canvas.height = 0;
  }
};

/**
 * Decode `src` into an HTMLImageElement, then hand it to `drawToJpeg`.
 */
const compressFromSrc = (
  src: string,
  maxDimension: number,
  quality: number
): Promise<{ dataUrl: string; width: number; height: number }> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
    };
    img.onload = () => {
      try {
        const out = drawToJpeg(img, maxDimension, quality);
        cleanup();
        resolve(out);
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
    img.onerror = () => {
      cleanup();
      reject(new Error('تعذر تحميل الصورة. تأكد أن الملف صورة صالحة.'));
    };
    img.src = src;
  });
};

/**
 * Compress an uploaded File. Caller must run `validateImageFile` first so that the
 * decode step never sees an over-budget image. Rejects on any failure — there is
 * deliberately no "raw fallback": if compression fails, the device cannot handle
 * the image, and storing it uncompressed would only crash later.
 */
export const compressImage = (
  file: File,
  maxWidth = 1200,
  quality = 0.8
): Promise<{ dataUrl: string; width: number; height: number }> => {
  return withObjectURL(file, (url) => compressFromSrc(url, maxWidth, quality));
};

/**
 * Compress an existing Data URL image string (used when persisting state).
 * Rejects on failure instead of returning the oversized original.
 */
export const compressDataUrl = (
  dataUrl: string,
  maxWidth = 1200,
  quality = 0.8
): Promise<{ dataUrl: string; width: number; height: number }> => {
  if (!dataUrl || !dataUrl.startsWith('data:image')) {
    return Promise.reject(new Error('ليست صورة data URL صالحة.'));
  }
  const dims = readDataUrlDimensions(dataUrl);
  if (dims && dims.width * dims.height > MAX_SOURCE_PIXELS) {
    return Promise.reject(new Error(`أبعاد الصورة (${dims.width}×${dims.height}) تتجاوز الحد المسموح.`));
  }
  return compressFromSrc(dataUrl, maxWidth, quality);
};

/**
 * Load HTMLImageElement with cleanup guarantees.
 */
export const loadImage = (src: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }

    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      resolve(img);
    };

    img.onerror = (e) => {
      img.onload = null;
      img.onerror = null;
      reject(e);
    };

    img.src = src;
  });
};
