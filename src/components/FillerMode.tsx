import React, { useState, useRef, useEffect } from 'react';
import { QalebTemplate, TemplateField } from '../types';
import { importQaleb } from '../utils/qaleb';
import { Upload, Download, FileSpreadsheet, Share2, Plus, ChevronRight, ChevronLeft } from 'lucide-react';
import * as XLSX from 'xlsx';
import { saveAs } from 'file-saver';
import { loadImage } from '../utils/image';
import { getStoredItemDB, saveStoredItemDB, saveStoredItemDBDebounced, removeStoredItemDB } from '../utils/storage';
import { ensureFontsLoaded, applyArabicCanvasTextStyle } from '../utils/fonts';
import ZipWorker from '../workers/zip.worker?worker';
import { ZipWorkerOutput } from '../workers/zip.worker';

const SAFE_SHARE_BATCH_SIZE = 8; // Max images for Android Share Intent IPC limit
const ZIP_MAX_CHUNK_SIZE = 40; // Max items per ZIP file to keep Web Worker memory under 80MB on 2GB RAM phones
// Maximum canvas dimension for export on low-end Android devices.
// A 4K image (4000×3000) would allocate ~46 MB of GPU texture memory PER certificate.
// Capping at 1600px keeps each export canvas under ~10 MB while remaining
// well above the resolution needed for WhatsApp / Telegram image quality.
const MAX_EXPORT_DIMENSION = 1600;

const sanitizeText = (text: any): string => {
  if (text === null || text === undefined) return '';
  const str = String(text);
  return str
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/<[^>]*>?/gm, '');
};

export default function FillerMode({ visible = true }: { visible?: boolean }) {
  const [template, setTemplate] = useState<QalebTemplate | null>(null);
  const [records, setRecords] = useState<Record<string, string>[]>([{}]);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [isMultiMode, setIsMultiMode] = useState<boolean>(false);
  const [isStateLoaded, setIsStateLoaded] = useState(false);

  const [isGeneratingBatch, setIsGeneratingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState(0);
  const [batchTotal, setBatchTotal] = useState(0);
  const [batchStatusText, setBatchStatusText] = useState('');
  const [activeTab, setActiveTab] = useState<'controls' | 'preview'>('controls');
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
    confirmText?: string;
    cancelText?: string;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const cancelBatchRef = useRef<boolean>(false);
  const cachedImageRef = useRef<{ src: string; img: HTMLImageElement } | null>(null);

  // Clear cached HTMLImageElement when template is changed or removed to prevent memory leaks
  useEffect(() => {
    if (!template) {
      cachedImageRef.current = null;
    }
  }, [template]);

  // Helper to load or fetch cached template image element
  const getTemplateImage = async (src: string): Promise<HTMLImageElement> => {
    if (cachedImageRef.current && cachedImageRef.current.src === src) {
      return cachedImageRef.current.img;
    }
    // Explicitly dereference old HTMLImageElement before replacement
    // to free the memory reference immediately without waiting for GC
    if (cachedImageRef.current) {
      cachedImageRef.current.img.src = '';
      cachedImageRef.current = null;
    }
    const loaded = await loadImage(src);
    cachedImageRef.current = { src, img: loaded };
    return loaded;
  };

  // Convert canvas to binary blob directly
  const renderToBlob = (canvas: HTMLCanvasElement, quality = 0.9): Promise<Blob | null> => {
    return new Promise((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
    });
  };

  // Yield to UI thread — double-frame ensures browser has two full paint cycles
  // before resuming heavy batch work (critical for 50+ certificates)
  const yieldToUI = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))
    );

  // Load filler state from IndexedDB on mount
  useEffect(() => {
    const loadState = async () => {
      try {
        let stored = await getStoredItemDB('qaleb_filler_state');

        if (!stored || !stored.template) {
          const fallbackRaw =
            localStorage.getItem('qaleb_filler_draft_backup') ||
            sessionStorage.getItem('qaleb_filler_draft_backup');
          if (fallbackRaw) {
            try {
              stored = JSON.parse(fallbackRaw);
            } catch (e) {
              console.warn('Failed to parse draft fallback:', e);
            }
          }
        }

        if (stored) {
          if (stored.template) setTemplate(stored.template);
          if (stored.records) setRecords(stored.records);
          if (typeof stored.activeIndex === 'number') setActiveIndex(stored.activeIndex);
          if (typeof stored.isMultiMode === 'boolean') setIsMultiMode(stored.isMultiMode);
        }
      } catch (err) {
        console.error('Failed to load filler state:', err);
      } finally {
        setIsStateLoaded(true);
      }
    };
    loadState();
  }, []);

  // Save filler state with debouncing to prevent IndexedDB flooding during typing
  useEffect(() => {
    if (!isStateLoaded) return;

    const saveState = async () => {
      try {
        if (template) {
          const stateData = {
            template,
            records,
            activeIndex,
            isMultiMode,
          };

          // Save lightweight draft backup without base64 image overhead in Web Storage
          try {
            const lightBackup = {
              records,
              activeIndex,
              isMultiMode,
            };
            sessionStorage.setItem('qaleb_filler_draft_backup', JSON.stringify(lightBackup));
          } catch (e) {}

          await saveStoredItemDBDebounced('qaleb_filler_state', stateData, 500);
        } else {
          localStorage.removeItem('qaleb_filler_draft_backup');
          sessionStorage.removeItem('qaleb_filler_draft_backup');
          await removeStoredItemDB('qaleb_filler_state');
        }
      } catch (err) {
        console.error('Failed to save filler state:', err);
      }
    };
    saveState();
  }, [template, records, activeIndex, isMultiMode, isStateLoaded]);

  // Load template from file
  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const qaleb = await importQaleb(file);

      const initialValues: Record<string, string> = {};
      qaleb.fields.forEach((f) => {
        if (f.isDate) {
          const today = new Date();
          initialValues[f.id] = today.toLocaleDateString('ar-SA');
        } else {
          const cached = localStorage.getItem(`qaleb_cache_${f.name}`);
          initialValues[f.id] = cached || '';
        }
      });

      const newRecords = [initialValues];
      const newActiveIndex = 0;
      const newIsMultiMode = false;

      const newDraftState = {
        template: qaleb,
        records: newRecords,
        activeIndex: newActiveIndex,
        isMultiMode: newIsMultiMode,
      };

      try {
        localStorage.setItem('qaleb_filler_draft_backup', JSON.stringify(newDraftState));
      } catch (e) {
        try {
          sessionStorage.setItem('qaleb_filler_draft_backup', JSON.stringify(newDraftState));
        } catch (err) {}
      }

      cachedImageRef.current = null;
      setTemplate(qaleb);
      setRecords(newRecords);
      setActiveIndex(newActiveIndex);
      setIsMultiMode(newIsMultiMode);

      await saveStoredItemDB('qaleb_filler_state', newDraftState);
    } catch (err: any) {
      console.error('Qaleb template import error:', err);
      alert(err?.message || 'عذراً، يبدو أن هذا الملف ليس قالباً صالحاً (.qaleb).');
    } finally {
      if (e.target) e.target.value = '';
    }
  };

  // Handle form changes
  const handleInputChange = (field: TemplateField, value: string) => {
    const sanitizedValue = sanitizeText(value);
    setRecords((prev) => {
      const updated = [...prev];
      updated[activeIndex] = {
        ...updated[activeIndex],
        [field.id]: sanitizedValue,
      };
      return updated;
    });

    if (field.name.includes('معلم') || field.name.includes('حلقة') || field.name.includes('مسجد')) {
      localStorage.setItem(`qaleb_cache_${field.name}`, sanitizedValue);
    }
  };

  // Draw on canvas for preview and export with font guarantees & Arabic alignment
  const drawTemplate = async (
    values: Record<string, string>,
    canvas: HTMLCanvasElement | null,
    forExport = false
  ) => {
    if (!template || !canvas) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    try {
      // 1. Preload all custom fonts declared in template fields
      const fontFamilies = template.fields.map((f) => f.fontFamily);
      await ensureFontsLoaded(fontFamilies);

      const img = await getTemplateImage(template.baseImage);

      let targetWidth = template.width;
      let targetHeight = template.height;

      if (forExport) {
        // Cap export canvas to MAX_EXPORT_DIMENSION to prevent GPU texture OOM
        // on low-end Android devices when processing high-resolution templates.
        const exportScale = template.width > MAX_EXPORT_DIMENSION
          ? MAX_EXPORT_DIMENSION / template.width
          : 1;
        canvas.width  = Math.round(template.width  * exportScale);
        canvas.height = Math.round(template.height * exportScale);
        targetWidth   = canvas.width;
        targetHeight  = canvas.height;
      } else {
        const containerWidth = canvas.parentElement?.clientWidth || 800;
        const scale = containerWidth / template.width;
        targetWidth = containerWidth;
        targetHeight = template.height * scale;

        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(targetWidth * dpr);
        canvas.height = Math.round(targetHeight * dpr);
        canvas.style.width = `${targetWidth}px`;
        canvas.style.height = `${targetHeight}px`;
        ctx.scale(dpr, dpr);
      }

      ctx.clearRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      template.fields.forEach((field) => {
        const text = values[field.id] || '';
        if (!text) return;

        const xPos = (field.x / 100) * targetWidth;
        const yPos = (field.y / 100) * targetHeight;
        const fontSize = (field.fontSize / 100) * targetHeight;

        applyArabicCanvasTextStyle(ctx, fontSize, field.fontFamily, field.align || 'center', field.color);

        ctx.fillText(text, xPos, yPos);
      });

      return canvas;
    } catch (err) {
      console.error('Error drawing template', err);
      return null;
    }
  };

  // Live preview effect with 100ms debouncing to prevent main-thread lag during fast typing
  useEffect(() => {
    let isCancelled = false;
    const timer = setTimeout(() => {
      if (template && records[activeIndex]) {
        const fontFamilies = template.fields.map((f) => f.fontFamily);
        ensureFontsLoaded(fontFamilies).then(() => {
          if (!isCancelled && records[activeIndex]) {
            drawTemplate(records[activeIndex], previewCanvasRef.current, false);
          }
        });
      }
    }, 100);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [template, records, activeIndex, activeTab, visible]);

  // Export Single Image using FileSaver (native blob save without Object URL memory leak)
  const handleExportSingle = async () => {
    if (!canvasRef.current || !template) return;
    await drawTemplate(records[activeIndex], canvasRef.current, true);
    const blob = await renderToBlob(canvasRef.current, 0.9);
    if (blob) {
      const name = records[activeIndex][template?.fields[0]?.id || ''] || 'شهادة';
      const fileName = `${name}.jpg`;
      const file = new File([blob], fileName, { type: 'image/jpeg' });

      // Attempt share directly — skip canShare guard for iOS Safari compatibility
      if (navigator.share) {
        try {
          await navigator.share({
            files: [file],
            title: fileName,
          });
          return;
        } catch (err: any) {
          if (err.name === 'AbortError') return; // user dismissed
          console.error('Error sharing', err);
        }
      }

      saveAs(blob, fileName);
    }
  };

  // Share via Web Share API
  const handleShare = async () => {
    if (!canvasRef.current || !template) return;
    await drawTemplate(records[activeIndex], canvasRef.current, true);
    const blob = await renderToBlob(canvasRef.current, 0.9);
    if (!blob) return;

    const studentName = records[activeIndex][template.fields[0]?.id] || 'certificate';
    const file = new File([blob], `${studentName}.jpg`, { type: 'image/jpeg' });
    // Attempt share directly — iOS Safari can return false for canShare({files})
    // even though navigator.share works fine, so we skip the canShare guard.
    if (navigator.share) {
      try {
        await navigator.share({
          files: [file],
          title: 'الشهادة',
        });
        return;
      } catch (err: any) {
        if (err.name === 'AbortError') return; // user dismissed, nothing to do
        console.warn('Share failed, falling back', err);
      }
    }
    await fallbackCopyShare(blob);
  };

  const fallbackCopyShare = async (blob: Blob) => {
    try {
      if (navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            [blob.type]: blob,
          }),
        ]);
        alert(
          'تم نسخ صورة الشهادة بنجاح إلى الحافظة! يمكنك الآن الذهاب إلى أي تطبيق (واتساب، تليجرام، إلخ) ولصقها مباشرة لمشاركتها فورياً دون الحاجة لحفظها.'
        );
      } else {
        alert('تعذر نسخ الصورة تلقائياً. يرجى استخدام زر "تحميل" لحفظ الشهادة على جهازك ثم مشاركتها.');
      }
    } catch (err) {
      console.error('Clipboard copy failed', err);
      alert('تعذر نسخ الصورة تلقائياً. يرجى استخدام زر "تحميل" لحفظ الشهادة على جهازك ثم مشاركتها يدوياً.');
    }
  };

  // Share batch of students' images safely within Android Intent Binder limits
  const handleShareBatch = async (batchIndex: number) => {
    if (!canvasRef.current || !template) return;

    const startIndex = batchIndex * SAFE_SHARE_BATCH_SIZE;
    const endIndex = Math.min(startIndex + SAFE_SHARE_BATCH_SIZE, records.length);
    const batchRecords = records.slice(startIndex, endIndex);

    setIsGeneratingBatch(true);
    setBatchTotal(batchRecords.length);
    setBatchProgress(0);
    setBatchStatusText(`جاري تحضير دفعة الطلاب (${startIndex + 1} - ${endIndex})...`);
    cancelBatchRef.current = false;

    try {
      const files: File[] = [];
      for (let i = 0; i < batchRecords.length; i++) {
        if (cancelBatchRef.current) {
          setBatchStatusText('تم إلغاء العملية');
          break;
        }

        const rec = batchRecords[i];
        const studentName = rec[template.fields[0]?.id || ''] || `student_${startIndex + i + 1}`;
        setBatchStatusText(`جاري معالجة شهادة: ${studentName}`);

        await drawTemplate(rec, canvasRef.current, true);
        const blob = await renderToBlob(canvasRef.current, 0.9);
        if (blob) {
          const safeName =
            studentName.replace(/[\\/:*?"<>|]/g, '_').trim() || `student_${startIndex + i + 1}`;
          const file = new File([blob], `${safeName}.jpg`, { type: 'image/jpeg' });
          files.push(file);
        }

        setBatchProgress(i + 1);
        await yieldToUI();
      }

      if (!cancelBatchRef.current && files.length > 0) {
        setBatchStatusText('جاري فتح قائمة المشاركة بالمستندات...');
        // Try Web Share API directly — iOS Safari may return false for canShare({files})
        // even though share() actually works, so we attempt first then fall back.
        const canTryShare = navigator.share != null;
        let shared = false;
        if (canTryShare) {
          try {
            await navigator.share({
              files,
              title: `شهادات الطلاب ${startIndex + 1} - ${endIndex}`,
            });
            shared = true;
          } catch (err: any) {
            if (err.name === 'AbortError') {
              shared = true; // user dismissed — not a failure
            } else {
              console.warn('Multishare failed, falling back to individual downloads', err);
            }
          }
        }
        if (!shared) {
          // Fallback: download each file individually
          for (const f of files) {
            const url = URL.createObjectURL(f);
            const a = document.createElement('a');
            a.href = url;
            a.download = f.name;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      }
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء معالجة المشاركة لهذه الدفعة');
    } finally {
      setIsGeneratingBatch(false);
      setBatchProgress(0);
      setBatchTotal(0);
      setBatchStatusText('');
    }
  };

  const handleShareAll = async () => {
    if (!canvasRef.current || !template) return;

    if (records.length > SAFE_SHARE_BATCH_SIZE) {
      alert(
        `العدد الإجمالي كبير (${records.length} شهادة). لتجنب تعليق الهاتف أو التطبيقات، تم توفير أزرار "مشاركة مجزأة آمنة" بالأسفل (${SAFE_SHARE_BATCH_SIZE} شهادات لكل دفعة).`
      );
      return;
    }

    await handleShareBatch(0);
  };

  // Memory-safe direct ZIP export using Web Worker and optional chunking for large lists
  const handleExportAllDirectly = async (chunkIndex = 0) => {
    if (!canvasRef.current || !template) return;

    const totalChunks = Math.ceil(records.length / ZIP_MAX_CHUNK_SIZE);
    const startIndex = chunkIndex * ZIP_MAX_CHUNK_SIZE;
    const endIndex = Math.min(startIndex + ZIP_MAX_CHUNK_SIZE, records.length);
    const chunkRecords = records.slice(startIndex, endIndex);

    const startDownload = async () => {
      setIsGeneratingBatch(true);
      setBatchTotal(chunkRecords.length);
      setBatchProgress(0);
      setBatchStatusText(
        totalChunks > 1
          ? `جاري توليد الشهادات (الجزء ${chunkIndex + 1} من ${totalChunks})...`
          : 'جاري توليد صور الشهادات وتوفير الذاكرة...'
      );
      cancelBatchRef.current = false;

      let worker: Worker | null = null;

      try {
        worker = new ZipWorker();

        let zipPromise = new Promise<Blob>((resolve, reject) => {
          if (!worker) return reject(new Error('تعذر تشغيل الـ Web Worker'));

          worker.onmessage = (e: MessageEvent<ZipWorkerOutput>) => {
            const data = e.data;
            if (data.type === 'PROGRESS') {
              setBatchStatusText(
                totalChunks > 1
                  ? `جاري تحزيم الجزء ${chunkIndex + 1}: ${data.percent}%`
                  : `جاري تجميع الملف المضغوط بالخلفية: ${data.percent}%`
              );
            } else if (data.type === 'SUCCESS') {
              resolve(data.blob);
            } else if (data.type === 'ERROR') {
              reject(new Error(data.message || 'خطأ غير معروف داخل الـ Web Worker'));
            }
          };

          worker.onerror = (err) => {
            const msg =
              err instanceof ErrorEvent && err.message
                ? err.message
                : 'تعذر تشغيل الـ Web Worker — قد تكون الذاكرة غير كافية';
            reject(new Error(msg));
          };
        });

        for (let i = 0; i < chunkRecords.length; i++) {
          if (cancelBatchRef.current) {
            setBatchStatusText('تم إلغاء التنزيل');
            break;
          }

          const rec = chunkRecords[i];
          const studentName = rec[template.fields[0]?.id || ''] || `student_${startIndex + i + 1}`;
          setBatchStatusText(
            `جاري توليد صورة الطالب: ${studentName} (${i + 1} من ${chunkRecords.length})`
          );

          await drawTemplate(rec, canvasRef.current, true);
          const blob = await renderToBlob(canvasRef.current, 0.9);

          if (blob) {
            const buffer = await blob.arrayBuffer();
            const safeName =
              studentName.replace(/[\\/:*?"<>|]/g, '_').trim() || `student_${startIndex + i + 1}`;

            worker.postMessage(
              { type: 'ADD_FILE', file: { name: `${safeName}.jpg`, buffer } },
              [buffer]
            );
          }

          setBatchProgress(i + 1);
          await yieldToUI();
        }

        if (cancelBatchRef.current) {
          if (worker) {
            worker.terminate();
            worker = null;
          }
          setIsGeneratingBatch(false);
          setBatchStatusText('');
          setBatchProgress(0);
          setBatchTotal(0);
          return;
        }

        setBatchStatusText('جاري تحزيم ملف ZIP النهائي (Off-Main-Thread)...');
        worker.postMessage({ type: 'GENERATE' });

        const zipBlob = await zipPromise;

        const fileName =
          totalChunks > 1
            ? `الشهادات_جزء_${chunkIndex + 1}_من_${totalChunks}.zip`
            : 'الشهادات.zip';
        saveAs(zipBlob, fileName);
        setBatchStatusText('تم تحميل الملف المضغوط بنجاح!');
      } catch (err: any) {
        console.error('ZIP generation error:', err);
        alert(err?.message || 'حدث خطأ أثناء ضغط ملف الشهادات.');
      } finally {
        if (worker) {
          worker.terminate();
        }
        setIsGeneratingBatch(false);
        setBatchProgress(0);
        setBatchTotal(0);
        setBatchStatusText('');
      }
    };

    if (records.length > ZIP_MAX_CHUNK_SIZE && totalChunks > 1) {
      setConfirmModal({
        title: `تنزيل الشهادات - الجزء ${chunkIndex + 1} من ${totalChunks}`,
        message: `العدد الإجمالي (${records.length} شهادة) كبير. لتوفير ذاكرة الهاتف وضمان سرعة التنزيل على الهواتف المنخفضة، تم تقسيم التنزيل إلى ${totalChunks} أجزاء آمنة (كل جزء يحتوي حتى ${ZIP_MAX_CHUNK_SIZE} شهادة).\n\nهل تريد تنزيل الجزء ${chunkIndex + 1} (الطلاب ${startIndex + 1} إلى ${endIndex})؟`,
        confirmText: `بدء تنزيل الجزء ${chunkIndex + 1}`,
        cancelText: 'إلغاء التنزيل',
        onConfirm: startDownload,
      });
    } else if (records.length > 15) {
      setConfirmModal({
        title: 'تنزيل جميع الشهادات',
        message: `سيتم إنشاء ملف مضغوط (ZIP) يحتوي على ${records.length} شهادة عبر مسار معالجة آمن ومستقل (Web Worker).\n\nهل تريد الاستمرار؟`,
        confirmText: 'بدء التنزيل (ZIP)',
        cancelText: 'إلغاء التنزيل',
        onConfirm: startDownload,
      });
    } else {
      await startDownload();
    }
  };

  // Batch Import via Excel
  const handleBatchExport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !template || !canvasRef.current) return;

    const fileName = file.name.toLowerCase();
    const isXlsx = fileName.endsWith('.xlsx');
    const isCsv = fileName.endsWith('.csv');

    if (!isXlsx && !isCsv) {
      alert('عذراً، نوع الملف غير مدعوم! يرجى رفع ملف بصيغة (.xlsx) أو (.csv) فقط.');
      if (e.target) e.target.value = '';
      return;
    }

    setIsGeneratingBatch(true);
    setBatchStatusText('جاري قراءة ملف الطلاب...');
    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data);
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][];

      if (rows.length < 2) throw new Error('الملف فارغ أو لا يحتوي على صفوف بيانات');

      const headers = rows[0].map((h) => sanitizeText(h));
      const dataRows = rows.slice(1);

      setBatchTotal(dataRows.length);
      setBatchProgress(0);

      const loadedRecords: Record<string, string>[] = [];

      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i];
        if (!row || row.length === 0) continue;

        const currentValues = { ...records[activeIndex] };

        template.fields.forEach((field) => {
          const colIndex = headers.findIndex((h) => h && h.trim() === field.name.trim());
          if (colIndex !== -1 && row[colIndex] !== undefined && row[colIndex] !== null) {
            currentValues[field.id] = sanitizeText(row[colIndex]);
          }
        });

        loadedRecords.push(currentValues);
        setBatchProgress(i + 1);
        setBatchStatusText(`جاري استيراد وتطهير بيانات السطر رقم ${i + 1}...`);
        // Yield to UI every 50 rows instead of a fixed 5ms delay per row.
        // This eliminates 5s of artificial wait on 1000-row imports.
        if (i % 50 === 0) {
          await new Promise<void>((r) => setTimeout(r, 0));
        }
      }

      if (loadedRecords.length > 0) {
        setRecords(loadedRecords);
        setActiveIndex(0);
        setIsMultiMode(true);
        alert(`تم استيراد وتعقيم بيانات ${loadedRecords.length} طالب بنجاح!`);
      }
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء معالجة ملف الإكسل. يرجى التأكد من أن أسماء عناوين الأعمدة تطابق أسماء الحقول.');
    } finally {
      setIsGeneratingBatch(false);
      setBatchProgress(0);
      setBatchTotal(0);
      setBatchStatusText('');
      if (e.target) e.target.value = '';
    }
  };

  return (
    <div className="flex flex-col lg:flex-row h-full overflow-hidden w-full bg-slate-200">
      {/* Hidden canvas for high-res exports */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Mobile Tab Switcher */}
      {template && (
        <div className="flex bg-white border-b border-slate-200 lg:hidden shrink-0 w-full">
          <button
            type="button"
            onClick={() => setActiveTab('controls')}
            className={`flex-1 py-3 text-center text-sm font-bold border-b-2 transition-all ${
              activeTab === 'controls'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/20'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            تعبئة البيانات
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`flex-1 py-3 text-center text-sm font-bold border-b-2 transition-all ${
              activeTab === 'preview'
                ? 'border-emerald-600 text-emerald-700 bg-emerald-50/20'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            عرض ومعاينة الشهادة
          </button>
        </div>
      )}

      {/* Input Section */}
      <aside
        className={`w-full lg:w-[380px] bg-white border-l border-slate-200 flex flex-col shadow-sm z-10 shrink-0 flex-1 lg:h-full overflow-hidden ${
          template && activeTab !== 'controls' ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="flex-1 p-6 space-y-6 overflow-y-auto">
          {!template && (
            <div className="bg-slate-50 p-8 rounded-xl border border-slate-100 text-center">
              <h2 className="text-xl font-bold mb-4 text-slate-800">أهلاً بك يا مُعلم</h2>
              <p className="text-slate-500 mb-6 text-sm leading-relaxed">
                قم باستيراد ملف القالب للبدء بإصدار الشهادات.
              </p>
              <label className="flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white p-3 rounded-lg cursor-pointer transition-all shadow-sm font-bold text-sm">
                <Upload size={18} />
                استيراد قالب (.qaleb)
                <input type="file" className="hidden" accept=".qaleb" onChange={handleImport} />
              </label>
            </div>
          )}

          {template && (
            <>
              <div className="space-y-4">
                <div className="flex justify-between items-center border-b border-slate-100 pb-2">
                  <h2 className="text-slate-400 text-[10px] uppercase font-bold tracking-widest">
                    بيانات الشهادة
                  </h2>
                  <button
                    onClick={() => {
                      cachedImageRef.current = null;
                      setTemplate(null);
                    }}
                    className="text-[10px] font-bold text-slate-400 hover:text-red-500 transition-colors"
                  >
                    إلغاء القالب
                  </button>
                </div>

                {/* Multi-Student Toggle and Navigation Header */}
                <div className="space-y-3 bg-slate-50 p-3 rounded-xl border border-slate-200/60" dir="rtl">
                  {!isMultiMode ? (
                    <button
                      type="button"
                      onClick={() => setIsMultiMode(true)}
                      className="w-full py-2.5 px-4 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-xl font-extrabold text-xs transition-all flex items-center justify-center gap-2"
                    >
                      <Plus size={14} />
                      إنشاء لأكثر من طالب
                    </button>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-700">إنشاء متعدد النشط</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (records.length === 1) {
                              setIsMultiMode(false);
                              setRecords([records[0]]);
                              setActiveIndex(0);
                            } else {
                              setConfirmModal({
                                title: 'إلغاء وضع التعدد والعودة للوضع الفردي',
                                message:
                                  'هل أنت متأكد من العودة لوضع الطالب الواحد؟ سيتم الاحتفاظ ببيانات الطالب الأول فقط وحذف باقي قائمة الطلاب المستوردة.',
                                confirmText: 'نعم، عودة للوضع الفردي',
                                cancelText: 'إلغاء',
                                onConfirm: () => {
                                  setIsMultiMode(false);
                                  setRecords([records[0]]);
                                  setActiveIndex(0);
                                },
                              });
                            }
                          }}
                          className="text-[10px] font-extrabold text-red-500 hover:text-red-600 transition-colors"
                        >
                          إلغاء وضع التعدد
                        </button>
                      </div>

                      {/* Navigation with Arrows */}
                      <div className="flex items-center justify-between gap-2 bg-white border border-slate-200 p-2 rounded-lg">
                        <button
                          type="button"
                          onClick={() => {
                            if (activeIndex > 0) setActiveIndex(activeIndex - 1);
                          }}
                          disabled={activeIndex === 0}
                          className="p-1.5 rounded bg-slate-50 hover:bg-slate-100 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-all font-bold text-sm flex items-center justify-center border border-slate-200"
                          title="الطالب السابق"
                        >
                          <ChevronRight size={16} />
                        </button>

                        <div className="text-center">
                          <div className="text-xs font-black text-emerald-700">
                            طالب {activeIndex + 1} من {records.length}
                          </div>
                          <div className="text-[10px] text-slate-500 font-bold truncate max-w-[140px] mt-0.5">
                            {records[activeIndex]?.[template.fields[0]?.id] || 'اسم فارغ'}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (activeIndex < records.length - 1) setActiveIndex(activeIndex + 1);
                          }}
                          disabled={activeIndex === records.length - 1}
                          className="p-1.5 rounded bg-slate-50 hover:bg-slate-100 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-all font-bold text-sm flex items-center justify-center border border-slate-200"
                          title="الطالب التالي"
                        >
                          <ChevronLeft size={16} />
                        </button>
                      </div>

                      {/* Add and Delete Current Buttons */}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const newRecord = { ...records[activeIndex] };
                            if (template.fields[0]) {
                              newRecord[template.fields[0].id] = '';
                            }
                            setRecords([...records, newRecord]);
                            setActiveIndex(records.length);
                          }}
                          className="flex-1 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5"
                        >
                          <Plus size={13} />
                          طالب جديد
                        </button>

                        {records.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmModal({
                                title: 'تأكيد حذف الطالب',
                                message: `هل أنت متأكد من حذف هذا الطالب من القائمة؟ لا يمكن التراجع عن هذا الإجراء بعد الحذف.`,
                                confirmText: 'حذف الآن',
                                cancelText: 'إلغاء',
                                onConfirm: () => {
                                  const updated = records.filter((_, idx) => idx !== activeIndex);
                                  setRecords(updated);
                                  setActiveIndex(Math.max(0, activeIndex - 1));
                                },
                              });
                            }}
                            className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-100 rounded-lg text-xs font-bold transition-all"
                          >
                            حذف
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-4">
                  {template.fields.map((field) => (
                    <div key={field.id} className="space-y-1.5">
                      <label className="text-sm font-semibold text-slate-700">{field.name}</label>
                      <input
                        type="text"
                        value={records[activeIndex]?.[field.id] || ''}
                        onChange={(e) => handleInputChange(field, e.target.value)}
                        className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none text-slate-900 transition-all text-sm"
                        placeholder={`أدخل ${field.name}...`}
                      />
                    </div>
                  ))}
                </div>
              </div>

              {isGeneratingBatch && (
                <div className="mt-3 space-y-2 bg-white p-3 rounded-xl border border-emerald-100 shadow-sm animate-pulse">
                  <div className="flex justify-between text-[11px] font-bold text-emerald-800">
                    <span className="truncate max-w-[200px]">
                      {batchStatusText || 'جاري المعالجة...'}
                    </span>
                    <span>
                      {batchProgress} / {batchTotal}
                    </span>
                  </div>
                  <div className="w-full bg-emerald-100/50 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-emerald-600 h-full transition-all duration-300 rounded-full"
                      style={{
                        width: `${batchTotal > 0 ? (batchProgress / batchTotal) * 100 : 0}%`,
                      }}
                    ></div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      cancelBatchRef.current = true;
                      setBatchStatusText('جاري إلغاء العملية...');
                    }}
                    className="w-full mt-1 py-1 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-lg text-[10px] font-bold transition-all text-center"
                  >
                    إلغاء التصدير الحالي
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Actions Bottom Bar */}
        {template && (
          <div className="p-4 border-t border-slate-100 bg-slate-50 shrink-0 space-y-2.5">
            {isMultiMode ? (
              <>
                {records.length > SAFE_SHARE_BATCH_SIZE ? (
                  <div className="bg-emerald-50/50 border border-emerald-100 rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-1.5 text-slate-700">
                      <Share2 size={15} className="text-emerald-600" />
                      <span className="text-xs font-bold text-emerald-800">
                        مشاركة مجزأة آمنة ({SAFE_SHARE_BATCH_SIZE} طلاب/دفعة):
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 max-h-[140px] overflow-y-auto pr-1">
                      {Array.from({ length: Math.ceil(records.length / SAFE_SHARE_BATCH_SIZE) }).map((_, i) => {
                        const start = i * SAFE_SHARE_BATCH_SIZE + 1;
                        const end = Math.min((i + 1) * SAFE_SHARE_BATCH_SIZE, records.length);
                        return (
                          <button
                            key={i}
                            onClick={() => handleShareBatch(i)}
                            disabled={isGeneratingBatch}
                            className="py-1.5 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition-all text-center disabled:opacity-50 shadow-sm"
                          >
                            الطلاب {start} - {end}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={handleShareAll}
                    disabled={isGeneratingBatch}
                    className="w-full flex items-center justify-center gap-2 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-all shadow-md text-sm cursor-pointer disabled:opacity-50"
                  >
                    <Share2 size={18} />
                    مشاركة جميع الصور ({records.length})
                  </button>
                )}

                <button
                  onClick={handleShare}
                  disabled={isGeneratingBatch}
                  className="w-full flex items-center justify-center gap-2 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-xl font-bold transition-all border border-emerald-200 text-xs cursor-pointer"
                >
                  <Share2 size={15} />
                  مشاركة الطالب الحالي فقط
                </button>

                {records.length > ZIP_MAX_CHUNK_SIZE ? (
                  <div className="bg-slate-800/5 border border-slate-200 rounded-xl p-3 space-y-2">
                    <div className="flex items-center gap-1.5 text-slate-700">
                      <Download size={15} className="text-slate-700" />
                      <span className="text-xs font-bold text-slate-800">
                        تنزيل مجزأ آمن (ZIP):
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 max-h-[140px] overflow-y-auto pr-1">
                      {Array.from({ length: Math.ceil(records.length / ZIP_MAX_CHUNK_SIZE) }).map((_, i) => {
                        const start = i * ZIP_MAX_CHUNK_SIZE + 1;
                        const end = Math.min((i + 1) * ZIP_MAX_CHUNK_SIZE, records.length);
                        return (
                          <button
                            key={i}
                            onClick={() => handleExportAllDirectly(i)}
                            disabled={isGeneratingBatch}
                            className="py-1.5 px-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-[11px] font-bold transition-all text-center disabled:opacity-50 shadow-sm"
                          >
                            جزء {i + 1} ({start} - {end})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      onClick={() => handleExportAllDirectly(0)}
                      disabled={isGeneratingBatch}
                      className="flex items-center justify-center gap-1.5 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold transition-all shadow-sm text-xs disabled:opacity-50"
                    >
                      <Download size={14} />
                      تنزيل الجميع (ZIP)
                    </button>
                    <button
                      onClick={handleExportSingle}
                      disabled={isGeneratingBatch}
                      className="flex items-center justify-center gap-1.5 py-2.5 bg-white border border-slate-300 rounded-xl font-bold text-slate-700 hover:bg-slate-50 transition-all shadow-sm text-xs"
                    >
                      <Download size={14} />
                      تحميل الحالي
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <button
                  onClick={handleShare}
                  className="w-full flex items-center justify-center gap-2 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold transition-all shadow-md text-sm cursor-pointer"
                >
                  <Share2 size={18} />
                  مشاركة فورية دون حفظ
                </button>
                <button
                  onClick={handleExportSingle}
                  className="w-full flex items-center justify-center gap-2 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-bold transition-all shadow-sm text-xs cursor-pointer"
                >
                  <Download size={16} />
                  تحميل للجهاز
                </button>
              </>
            )}
          </div>
        )}
      </aside>

      {/* Preview Section */}
      <section
        className={`flex-1 relative flex flex-col p-4 lg:p-6 overflow-y-auto bg-slate-200 ${
          template && activeTab !== 'preview' ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="absolute top-6 right-6 bg-white/80 backdrop-blur-md px-4 py-2 rounded-full border border-white text-xs font-bold text-slate-600 flex items-center gap-2 shadow-sm z-10 hidden md:flex">
          <div className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse"></div>
          معاينة مباشرة فورية
        </div>

        {template ? (
          <div className="relative flex items-center justify-center drop-shadow-[0_20px_30px_rgba(0,0,0,0.15)] m-auto max-w-full">
            <canvas
              ref={previewCanvasRef}
              className="max-w-full max-h-[calc(100dvh-160px)] shadow-lg rounded-sm object-contain block"
            />
          </div>
        ) : (
          <div className="text-slate-400 text-center font-medium bg-white/40 px-6 py-4 rounded-xl border border-white/60 m-auto">
            <div className="text-sm">لم يتم تحديد قالب بعد</div>
          </div>
        )}
      </section>

      {/* Custom Confirmation Modal */}
      {confirmModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          dir="rtl"
        >
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-2xl border border-slate-100 animate-in fade-in zoom-in duration-200">
            <h3 className="text-sm font-black text-slate-800 mb-2">{confirmModal.title}</h3>
            <p className="text-xs text-slate-500 leading-relaxed mb-6 whitespace-pre-line">
              {confirmModal.message}
            </p>
            <div className="flex gap-3 justify-end">
              <button
                type="button"
                onClick={() => {
                  setConfirmModal(null);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                {confirmModal.cancelText || 'إلغاء'}
              </button>
              <button
                type="button"
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal(null);
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer"
              >
                {confirmModal.confirmText || 'تأكيد'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
