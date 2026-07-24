/**
 * Utility functions for memory-optimized image handling, compression, and canvas resource cleanup.
 */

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
 * Compress an uploaded File object using canvas without base64 intermediate allocations.
 * Uses URL.createObjectURL for memory efficiency and explicitly cleans up GPU canvas backing store.
 */
export const compressImage = (
  file: File,
  maxWidth = 1200,
  quality = 0.8
): Promise<{ dataUrl: string; width: number; height: number }> => {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      URL.revokeObjectURL(objectUrl);
    };

    img.onload = () => {
      const canvas = document.createElement('canvas');
      try {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          reject(new Error('تعذر الوصول لتسريع الرسومات (Canvas Context)'));
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);

        cleanup();
        // Clear canvas dimensions to release GPU backing texture immediately
        canvas.width = 0;
        canvas.height = 0;

        resolve({ dataUrl, width, height });
      } catch (err) {
        cleanup();
        canvas.width = 0;
        canvas.height = 0;
        reject(err);
      }
    };

    img.onerror = (error) => {
      cleanup();
      reject(error);
    };

    img.src = objectUrl;
  });
};

/**
 * Compress an existing Data URL image string.
 * Ensures canvas GPU memory cleanup after extraction.
 */
export const compressDataUrl = (
  dataUrl: string,
  maxWidth = 1200,
  quality = 0.8
): Promise<{ dataUrl: string; width: number; height: number }> => {
  return new Promise((resolve) => {
    if (!dataUrl || !dataUrl.startsWith('data:image')) {
      resolve({ dataUrl, width: 800, height: 600 });
      return;
    }

    const img = new Image();

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
    };

    img.onload = () => {
      const canvas = document.createElement('canvas');
      try {
        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          resolve({ dataUrl, width: img.width, height: img.height });
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', quality);

        cleanup();
        canvas.width = 0;
        canvas.height = 0;

        resolve({ dataUrl: compressed, width, height });
      } catch (e) {
        cleanup();
        canvas.width = 0;
        canvas.height = 0;
        resolve({ dataUrl, width: img.width, height: img.height });
      }
    };

    img.onerror = () => {
      cleanup();
      resolve({ dataUrl, width: 800, height: 600 });
    };

    img.src = dataUrl;
  });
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
