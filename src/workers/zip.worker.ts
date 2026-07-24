import JSZip from 'jszip';

export interface ZipFileEntry {
  name: string;
  buffer: ArrayBuffer;
}

export type ZipWorkerInput =
  | { type: 'ADD_FILE'; file: ZipFileEntry }
  | { type: 'GENERATE' }
  | { type: 'RESET' };

export type ZipWorkerOutput =
  | { type: 'PROGRESS'; percent: number; currentFile?: string }
  | { type: 'SUCCESS'; blob: Blob }
  | { type: 'ERROR'; message: string };

let zip = new JSZip();

self.onmessage = async (e: MessageEvent<ZipWorkerInput>) => {
  try {
    const data = e.data;

    if (data.type === 'ADD_FILE' && data.file) {
      zip.file(data.file.name, data.file.buffer);
    } else if (data.type === 'RESET') {
      // Explicit reset to prevent stale file accumulation on reuse
      zip = new JSZip();
    } else if (data.type === 'GENERATE') {
      const zipBlob = await zip.generateAsync(
        { type: 'blob', compression: 'STORE' },
        (metadata) => {
          self.postMessage({
            type: 'PROGRESS',
            percent: Math.round(metadata.percent),
            currentFile: metadata.currentFile || undefined,
          } as ZipWorkerOutput);
        }
      );

      self.postMessage({ type: 'SUCCESS', blob: zipBlob } as ZipWorkerOutput);
      zip = new JSZip(); // reset after success
    }
  } catch (err: any) {
    // Reset on error to prevent stale file contamination in subsequent calls
    zip = new JSZip();
    self.postMessage({
      type: 'ERROR',
      message: err?.message || 'حدث خطأ أثناء تجميع ملف ZIP داخل الـ Web Worker',
    } as ZipWorkerOutput);
  }
};
