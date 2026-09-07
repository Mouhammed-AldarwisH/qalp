import { QalebTemplate, TemplateField } from '../types';
import { saveAs } from 'file-saver';
import { readDataUrlDimensions, MAX_SOURCE_PIXELS } from './image';

const MAX_FILE_SIZE = 30 * 1024 * 1024; // 30 MB max file size limit to prevent memory exhaustion
const MAX_FIELDS = 200;                 // A template with thousands of fields freezes the render loop
const MAX_TEMPLATE_DIMENSION = 20000;   // Sanity cap on declared width/height

// Sanitize string against XSS / HTML injection
const sanitizeString = (str: any): string => {
  if (typeof str !== 'string') return '';
  return str
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '') // Remove control characters
    .replace(/<[^>]*>?/gm, '') // Strip HTML tags
    .trim();
};

// Only embedded base64 raster images are accepted.
// The app never produces http(s)/blob sources, and a remote URL in an imported
// template would (a) ping a third-party server on every open (privacy) and
// (b) taint the canvas when CORS is missing, breaking export.
const isValidImageSource = (src: string): boolean => {
  if (!src || typeof src !== 'string') return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(src.trim());
};

export const exportQaleb = (template: QalebTemplate, filename: string) => {
  const safeFilename = sanitizeString(filename).replace(/[\\/:*?"<>|]/g, '_') || 'template';
  const jsonStr = JSON.stringify(template);
  
  const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
  // FileSaver natively handles blob downloads without object URL leaks
  saveAs(blob, `${safeFilename}.qaleb`);
};

export const importQaleb = (file: File): Promise<QalebTemplate> => {
  return new Promise((resolve, reject) => {
    // Validate file extension
    if (!file.name.toLowerCase().endsWith('.qaleb')) {
      return reject(new Error('تنسيق الملف غير مدعوم. يرجى اختيار ملف ينتهي بـ (.qaleb).'));
    }

    // Reject clearly binary/executable MIME types — valid .qaleb files are JSON-based.
    // Browsers may report 'application/json', 'text/plain', or '' for unknown extensions,
    // so we only block known-invalid prefixes rather than allowlisting.
    const mimeType = file.type.toLowerCase();
    const REJECTED_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'application/pdf', 'application/zip', 'application/octet-stream', 'application/x-'];
    if (REJECTED_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix))) {
      return reject(new Error('محتوى الملف لا يتوافق مع تنسيق القالب المتوقع (يجب أن يكون ملف نصياً).'));
    }

    // File size limit check to avoid browser freezing or OOM
    if (file.size > MAX_FILE_SIZE) {
      return reject(new Error('حجم الملف كبير جداً (يتجاوز 30 ميجابايت). يرجى تقليل حجم الصورة داخل القالب.'));
    }

    const reader = new FileReader();
    
    const cleanup = () => {
      reader.onload = null;
      reader.onerror = null;
    };

    reader.onload = (e) => {
      try {
        const rawText = e.target?.result as string;
        cleanup();

        if (!rawText || !rawText.trim()) {
          return reject(new Error('الملف فارغ أو غير مقروء.'));
        }

        const json = JSON.parse(rawText);

        // Validate root structure
        if (!json || typeof json !== 'object') {
          return reject(new Error('بنية ملف القالب غير صالحة.'));
        }

        if (!json.version) {
          return reject(new Error('إصدار ملف القالب مفقود أو غير مدعوم.'));
        }

        if (!json.baseImage || !isValidImageSource(String(json.baseImage))) {
          return reject(new Error('الصورة الأساسية في القالب مفقودة أو ليست صورة مضمّنة (PNG/JPEG/WebP).'));
        }

        // Check the real pixel dimensions from the image header before the browser decodes it.
        // The declared width/height fields are only a claim; the header is the truth.
        const imgDims = readDataUrlDimensions(String(json.baseImage));
        if (!imgDims || imgDims.width <= 0 || imgDims.height <= 0) {
          return reject(new Error('الصورة الأساسية في القالب تالفة أو بصيغة غير مدعومة.'));
        }
        if (imgDims.width * imgDims.height > MAX_SOURCE_PIXELS) {
          return reject(new Error(`أبعاد الصورة داخل القالب كبيرة جداً (${imgDims.width}×${imgDims.height}) ولا يمكن معالجتها على الهواتف.`));
        }

        const width = Number(json.width);
        const height = Number(json.height);
        if (
          !Number.isFinite(width) || width <= 0 || width > MAX_TEMPLATE_DIMENSION ||
          !Number.isFinite(height) || height <= 0 || height > MAX_TEMPLATE_DIMENSION
        ) {
          return reject(new Error('أبعاد الصورة داخل القالب غير صالحة.'));
        }

        if (!Array.isArray(json.fields)) {
          return reject(new Error('حقول القالب مفقودة أو ليست مصفوفة صالحة.'));
        }
        if (json.fields.length > MAX_FIELDS) {
          return reject(new Error(`عدد الحقول في القالب (${json.fields.length}) يتجاوز الحد المسموح (${MAX_FIELDS}).`));
        }

        // Sanitize and validate fields array
        const sanitizedFields: TemplateField[] = json.fields.map((f: any, idx: number) => {
          const align = ['left', 'center', 'right'].includes(f?.align) ? f.align : 'center';
          return {
            id: sanitizeString(f?.id) || `field_${idx}_${Date.now()}`,
            name: sanitizeString(f?.name) || `حقل ${idx + 1}`,
            x: isNaN(Number(f?.x)) ? 50 : Math.max(0, Math.min(100, Number(f.x))),
            y: isNaN(Number(f?.y)) ? 50 : Math.max(0, Math.min(100, Number(f.y))),
            color: sanitizeString(f?.color) || '#000000',
            fontSize: isNaN(Number(f?.fontSize)) ? 5 : Math.max(0.1, Math.min(100, Number(f.fontSize))),
            align: align as 'left' | 'center' | 'right',
            fontFamily: sanitizeString(f?.fontFamily) || 'Cairo',
            isDate: Boolean(f?.isDate),
          };
        });

        const validatedTemplate: QalebTemplate = {
          version: String(json.version),
          baseImage: String(json.baseImage),
          width,
          height,
          fields: sanitizedFields,
        };

        resolve(validatedTemplate);
      } catch (error) {
        cleanup();
        reject(new Error('الملف تالف أو ليس بتنسيق JSON صالح (صيغة .qaleb غير صحيحة).'));
      }
    };

    reader.onerror = () => {
      cleanup();
      reject(new Error('حدث خطأ أثناء قراءة الملف من القرص.'));
    };

    reader.readAsText(file);
  });
};
