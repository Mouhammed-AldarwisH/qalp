import React, { useState, useRef, useEffect } from 'react';
import { QalebTemplate, TemplateField } from '../types';
import { compressImage } from '../utils/image';
import { exportQaleb } from '../utils/qaleb';
import { Upload, Plus, Save, Move, Trash2, ChevronDown, ChevronUp, Settings } from 'lucide-react';
import { getStoredItemDB, saveStoredItemDB, saveStoredItemDBDebounced, removeStoredItemDB } from '../utils/storage';
import { applyArabicCanvasTextStyle, ensureFontsLoaded } from '../utils/fonts';

export default function TemplateBuilder({ visible = true }: { visible?: boolean }) {
  const [baseImage, setBaseImage] = useState<string | null>(null);
  const [imageSize, setImageSize] = useState<{ width: number; height: number }>({ width: 800, height: 600 });
  const [fields, setFields] = useState<TemplateField[]>([]);
  const [isStateLoaded, setIsStateLoaded] = useState(false);

  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeTab, setActiveTab] = useState<'controls' | 'preview'>('controls');
  const containerRef = useRef<HTMLDivElement>(null);
  const hasDraggedRef = useRef(false);
  const lastSelectedTimeRef = useRef<number>(0);
  // rAF throttle for drag — limits state updates to one per frame on 60fps displays.
  // Without this, every raw pointer/touch event fires setFields, causing ~20 re-renders/sec
  // on 2–4 GB Android devices and visible stutter during field dragging.
  const rafPendingRef = useRef(false);

  // Load creator state from IndexedDB on mount
  useEffect(() => {
    const loadState = async () => {
      try {
        const stored = await getStoredItemDB('qaleb_creator_state');
        if (stored) {
          if (stored.baseImage) setBaseImage(stored.baseImage);
          if (stored.imageSize) setImageSize(stored.imageSize);
          if (stored.fields) setFields(stored.fields);
        }
      } catch (err) {
        console.error('Failed to load creator state:', err);
      } finally {
        setIsStateLoaded(true);
      }
    };
    loadState();
  }, []);

  // Save creator state with debouncing to prevent IndexedDB flooding during touch drag
  useEffect(() => {
    if (!isStateLoaded) return; // Wait until initial state is fully loaded to prevent overwrite

    const saveState = async () => {
      try {
        if (baseImage || fields.length > 0) {
          await saveStoredItemDBDebounced('qaleb_creator_state', {
            baseImage,
            imageSize,
            fields,
          }, 500);
        } else {
          await removeStoredItemDB('qaleb_creator_state');
        }
      } catch (err) {
        console.error('Failed to save creator state:', err);
      }
    };
    saveState();
  }, [baseImage, imageSize, fields, isStateLoaded]);

  useEffect(() => {
    if (visible) {
      setSelectedFieldId(null);
    }
  }, [visible]);

  // Preload all fonts referenced by the current template whenever fields change,
  // so the DOM preview overlays switch to the correct Arabic font immediately
  // (same guarantee as Canvas export — no FOUT in the designer view).
  useEffect(() => {
    if (fields.length === 0) return;
    const families = fields.map((f) => f.fontFamily);
    ensureFontsLoaded(families).catch(() => {/* silent — UI still works with fallback */});
  }, [fields]);

  useEffect(() => {
    if (!containerRef.current) return;
    
    const observer = new ResizeObserver((entries) => {
      for (let entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          setPreviewSize({
            width: entry.contentRect.width,
            height: entry.contentRect.height
          });
        }
      }
    });
    
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [baseImage, activeTab, visible]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // BUG-5 guard: Reject oversized files BEFORE allocating any GPU or RAM resources.
    // A raw PNG photo at 20 MB produces a GPU texture of ~80 MB when decoded,
    // which immediately crashes the tab on 2 GB Android devices.
    const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
    if (file.size > MAX_UPLOAD_BYTES) {
      alert(`حجم الصورة كبير جداً (${(file.size / 1024 / 1024).toFixed(1)} ميجابايت). الحد الأقصى المسموح به 10 ميجابايت لضمان عمل التطبيق على جميع الهواتف.`);
      if (e.target) e.target.value = '';
      return;
    }

    setIsProcessing(true);
    try {
      const result = await compressImage(file);
      setBaseImage(result.dataUrl);
      setImageSize({ width: Math.max(1, result.width), height: Math.max(1, result.height) });
    } catch (err) {
      console.warn('Compression failed, trying direct load fallback...', err);
      try {
        const reader = new FileReader();
        reader.onload = (e) => {
          const dataUrl = e.target?.result as string;
          const img = new Image();
          img.onload = () => {
            setBaseImage(dataUrl);
            setImageSize({ width: Math.max(1, img.width), height: Math.max(1, img.height) });
            img.onload = null;
            img.onerror = null;
          };
          img.onerror = () => {
            alert('تعذر تحميل الصورة. يرجى التأكد من أن الملف هو صورة صالحة.');
            img.onload = null;
            img.onerror = null;
          };
          img.src = dataUrl;
        };
        reader.onerror = () => {
          alert('حدث خطأ أثناء قراءة الملف.');
        };
        reader.readAsDataURL(file);
      } catch (fallbackErr) {
        console.error('Fallback failed too:', fallbackErr);
        alert('حدث خطأ أثناء تحميل الصورة');
      }
    } finally {
      setIsProcessing(false);
      if (e.target) e.target.value = '';
    }
  };

  const addField = () => {
    const newField: TemplateField = {
      id: Date.now().toString(),
      name: 'حقل جديد',
      x: 50,
      y: 50,
      color: '#000000',
      fontSize: 5, // 5% of height
      align: 'center',
      fontFamily: 'Cairo',
      isDate: false,
    };
    setFields([...fields, newField]);
    setSelectedFieldId(newField.id);
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (hasDraggedRef.current) {
      hasDraggedRef.current = false;
      return;
    }
    if (Date.now() - lastSelectedTimeRef.current < 400) {
      return;
    }
    if (!containerRef.current) return;
    
    const rect = containerRef.current.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const xPercent = (clickX / rect.width) * 100;
    const yPercent = (clickY / rect.height) * 100;

    const newField: TemplateField = {
      id: Date.now().toString(),
      name: `حقل جديد ${fields.length + 1}`,
      x: parseFloat(xPercent.toFixed(2)),
      y: parseFloat(yPercent.toFixed(2)),
      color: '#000000',
      fontSize: 5, // 5% of height
      align: 'center',
      fontFamily: 'Cairo',
      isDate: false,
    };

    setFields([...fields, newField]);
    setSelectedFieldId(newField.id);
  };

  const updateField = (id: string, updates: Partial<TemplateField>) => {
    setFields(prev => prev.map(f => f.id === id ? { ...f, ...updates } : f));
  };

  const removeField = (id: string) => {
    setFields(fields.filter(f => f.id !== id));
    if (selectedFieldId === id) setSelectedFieldId(null);
  };

  const moveField = (id: string, direction: 'up' | 'down') => {
    setFields(prev => {
      const idx = prev.findIndex(f => f.id === id);
      if (idx === -1) return prev;
      if (direction === 'up' && idx === 0) return prev;
      if (direction === 'down' && idx === prev.length - 1) return prev;
      const next = [...prev];
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
      return next;
    });
  };

  const handleExport = () => {
    if (!baseImage) return;
    const template: QalebTemplate = {
      version: '1.0',
      baseImage,
      width: imageSize.width,
      height: imageSize.height,
      fields,
    };
    exportQaleb(template, 'template');
  };

  // Drag logic
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [fieldStart, setFieldStart] = useState({ x: 0, y: 0 });

  const handleDragStart = (e: React.MouseEvent | React.TouchEvent, field: TemplateField) => {
    e.stopPropagation();
    setSelectedFieldId(field.id);
    lastSelectedTimeRef.current = Date.now();
    setIsDragging(true);
    hasDraggedRef.current = false;
    
    let clientX = 0;
    let clientY = 0;
    
    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
      // Prevent scrolling when dragging
      if (e.cancelable) e.preventDefault();
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }
    
    setDragStart({ x: clientX, y: clientY });
    setFieldStart({ x: field.x, y: field.y });
  };

  const handleDragMove = (e: React.MouseEvent | React.TouchEvent) => {
    if (!isDragging || !selectedFieldId || !containerRef.current) return;

    // WARN-3 fix: throttle to one state update per animation frame.
    // On low-end Snapdragon CPUs, coalescing pointer events to 60fps prevents
    // React from queueing dozens of setFields calls per second during drag.
    if (rafPendingRef.current) return;
    rafPendingRef.current = true;
    requestAnimationFrame(() => {
      rafPendingRef.current = false;
    });

    let clientX = 0;
    let clientY = 0;
    
    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    const dx = clientX - dragStart.x;
    const dy = clientY - dragStart.y;
    
    // Only drag if moved more than 5 pixels to prevent accidental micro-drags during click/double-click
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;

    hasDraggedRef.current = true;

    const container = containerRef.current.getBoundingClientRect();
    const dxPercent = (dx / container.width) * 100;
    const dyPercent = (dy / container.height) * 100;

    let newX = fieldStart.x + dxPercent;
    let newY = fieldStart.y + dyPercent;

    newX = Math.max(0, Math.min(100, newX));
    newY = Math.max(0, Math.min(100, newY));

    updateField(selectedFieldId, { x: newX, y: newY });
  };

  const handleDragEnd = () => {
    setIsDragging(false);
  };

  const selectedField = fields.find(f => f.id === selectedFieldId);

  return (
    <div className="flex flex-col lg:flex-row h-full overflow-hidden w-full bg-slate-200" onMouseMove={handleDragMove} onMouseUp={handleDragEnd} onMouseLeave={handleDragEnd} onTouchMove={handleDragMove} onTouchEnd={handleDragEnd} onTouchCancel={handleDragEnd}>
      {/* Mobile Tab Switcher */}
      {baseImage && (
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
            إعدادات وحقول القالب ({fields.length})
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
            تصميم اللوحة والمعاينة
          </button>
        </div>
      )}

      {/* Sidebar Controls */}
      <aside className={`w-full lg:w-[380px] bg-white border-l border-slate-200 flex flex-col shadow-sm z-10 shrink-0 h-full overflow-y-auto ${baseImage && activeTab !== 'controls' ? 'hidden lg:flex' : 'flex'}`}>
        <div className="flex-1 p-6 space-y-6">
        <h2 className="text-xl font-bold mb-2 text-slate-800">إعداد القالب</h2>
        
        {!baseImage && (
          isProcessing ? (
            <div className="flex flex-col items-center justify-center h-32 border-2 border-dashed border-emerald-200 rounded-xl bg-emerald-50/50">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-600 mb-2"></div>
              <span className="text-sm font-semibold text-emerald-700">جاري معالجة الصورة...</span>
            </div>
          ) : (
            <label className="flex flex-col items-center justify-center h-32 border-2 border-dashed border-emerald-200 rounded-xl cursor-pointer hover:bg-emerald-50 transition-colors">
              <Upload className="w-8 h-8 text-emerald-500 mb-2" />
              <span className="text-sm font-semibold text-emerald-700">رفع صورة القالب الأساسية</span>
              <input type="file" className="hidden" accept="image/*,.png,.jpg,.jpeg,.webp" onChange={handleImageUpload} />
            </label>
          )
        )}

        {baseImage && (
          <div className="grid grid-cols-1 gap-3">
            <button onClick={addField} className="flex items-center justify-center gap-2 bg-slate-100 text-slate-700 p-3 rounded-xl hover:bg-slate-200 transition-colors font-bold text-sm shadow-sm">
              <Plus size={18} />
              إضافة حقل نصي
            </button>
            <button onClick={handleExport} className="flex items-center justify-center gap-2 bg-emerald-600 text-white p-3 rounded-xl hover:bg-emerald-700 transition-colors font-bold text-sm shadow-sm">
              <Save size={18} />
              تصدير القالب (.qaleb)
            </button>
          </div>
        )}

        {baseImage && (
          <div className="mt-6 space-y-4">
            <h3 className="text-slate-400 text-[10px] uppercase font-bold tracking-widest flex items-center justify-between">
              <span>الحقول المضافة ({fields.length})</span>
              <span className="text-[9px] text-slate-500 font-normal">اضغط على أي حقل لتعديله</span>
            </h3>
            
            {fields.length === 0 ? (
              <div className="text-center py-6 text-slate-400 text-xs bg-slate-50 rounded-xl border border-dashed border-slate-200">
                لا توجد حقول حالياً. اضغط على الزر أعلاه أو انقر على اللوحة لإضافة حقل جديد.
              </div>
            ) : (
              <div className="space-y-2.5">
                {fields.map((field) => {
                  const isExpanded = selectedFieldId === field.id;
                  return (
                    <div 
                      key={field.id} 
                      className={`border rounded-xl overflow-hidden transition-all duration-200 bg-white ${
                        isExpanded 
                          ? 'border-emerald-500 shadow-md ring-1 ring-emerald-500/20' 
                          : 'border-slate-200 hover:border-slate-300 shadow-sm'
                      }`}
                    >
                      {/* Accordion Header Row */}
                      <div className="flex items-center justify-between border-b border-slate-100 bg-white">
                        <button
                          type="button"
                          onClick={() => {
                            const nextVal = isExpanded ? null : field.id;
                            setSelectedFieldId(nextVal);
                          }}
                          className="flex-1 flex items-center justify-between p-3.5 text-right font-medium text-slate-800 hover:bg-slate-50 transition-colors"
                        >
                          <div className="flex items-center gap-2 text-sm">
                            <span className="w-5 h-5 rounded bg-slate-100 flex items-center justify-center text-[10px] font-bold text-slate-500">
                              {field.isDate ? '📅' : '✍️'}
                            </span>
                            <span>{field.name}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-slate-400 font-mono">X: {field.x}% Y: {field.y}%</span>
                            {isExpanded ? <ChevronUp size={16} className="text-slate-500" /> : <ChevronDown size={16} className="text-slate-400" />}
                          </div>
                        </button>
                        
                        {/* Reorder buttons */}
                        <div className="flex flex-col shrink-0 mr-1">
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); moveField(field.id, 'up'); }}
                            disabled={fields.indexOf(field) === 0}
                            className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-20 transition-colors"
                            title="تحريك لأعلى"
                          >
                            <ChevronUp size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); moveField(field.id, 'down'); }}
                            disabled={fields.indexOf(field) === fields.length - 1}
                            className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-20 transition-colors"
                            title="تحريك لأسفل"
                          >
                            <ChevronDown size={13} />
                          </button>
                        </div>

                        {/* Delete button next to each field with confirmation */}
                        <div className="px-3 shrink-0 flex items-center" dir="rtl">
                          {deleteConfirmId === field.id ? (
                            <div className="flex items-center gap-1 bg-red-50 p-1 rounded-lg border border-red-100 animate-in fade-in zoom-in-95 duration-150">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeField(field.id);
                                  setDeleteConfirmId(null);
                                }}
                                className="bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-colors"
                              >
                                حذف
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setDeleteConfirmId(null);
                                }}
                                className="bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-bold px-2 py-1 rounded transition-colors"
                              >
                                لا
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeleteConfirmId(field.id);
                              }}
                              className="p-2 text-slate-400 hover:text-red-500 rounded-lg hover:bg-red-50 transition-colors"
                              title="حذف الحقل"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Accordion Content */}
                      {isExpanded && (
                        <div className="p-4 bg-slate-50/50 border-t border-slate-100 space-y-4 animate-in fade-in duration-150">
                          <div className="space-y-1.5">
                            <label className="text-xs font-bold text-slate-600">اسم الحقل (للمعلم)</label>
                            <input 
                              type="text" 
                              value={field.name}
                              onChange={(e) => updateField(field.id, { name: e.target.value })}
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none text-slate-900 text-sm transition-all"
                            />
                          </div>

                          <div className="flex items-center gap-2">
                            <input 
                              type="checkbox" 
                              id={`isDate-${field.id}`}
                              checked={field.isDate || false}
                              onChange={(e) => updateField(field.id, { isDate: e.target.checked })}
                              className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 border-slate-300"
                            />
                            <label htmlFor={`isDate-${field.id}`} className="text-xs font-bold text-slate-700 cursor-pointer">تعبئة تلقائية بالتاريخ الحالي</label>
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                              <label className="text-xs font-bold text-slate-600">اللون</label>
                              <div className="flex gap-2 items-center">
                                <input 
                                  type="color" 
                                  value={field.color}
                                  onChange={(e) => updateField(field.id, { color: e.target.value })}
                                  className="w-8 h-8 rounded cursor-pointer border border-slate-200 shrink-0"
                                />
                                <span className="text-xs font-mono text-slate-500">{field.color}</span>
                              </div>
                            </div>
                            <div className="space-y-1.5">
                              <label className="text-xs font-bold text-slate-600">المحاذاة</label>
                              <div className="flex gap-1 bg-slate-100 p-1 rounded-lg">
                                {['right', 'center', 'left'].map(align => (
                                  <button 
                                    key={align}
                                    type="button"
                                    onClick={() => updateField(field.id, { align: align as any })}
                                    className={`flex-1 py-1 rounded-md text-[10px] font-bold transition-colors ${field.align === align ? 'bg-white shadow-sm text-emerald-700' : 'text-slate-500 hover:text-slate-700'}`}
                                  >
                                    {align === 'right' ? 'يمين' : align === 'center' ? 'وسط' : 'يسار'}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between text-xs font-bold text-slate-600">
                              <span>حجم الخط نسبياً</span>
                              <span>{field.fontSize}%</span>
                            </div>
                            <input 
                              type="range" 
                              min="1" max="20" step="0.5"
                              value={field.fontSize}
                              onChange={(e) => updateField(field.id, { fontSize: parseFloat(e.target.value) })}
                              className="w-full accent-emerald-600"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <label className="text-xs font-bold text-slate-600">نوع الخط</label>
                            <select 
                              value={field.fontFamily}
                              onChange={(e) => updateField(field.id, { fontFamily: e.target.value })}
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none text-slate-900 text-xs transition-all font-sans"
                            >
                              <option value="Cairo">Cairo (حديث)</option>
                              <option value="Amiri">Amiri (كلاسيكي)</option>
                              <option value="Reem Kufi">Reem Kufi (كوفي)</option>
                            </select>
                          </div>

                          {deleteConfirmId === field.id ? (
                            <div className="flex items-center justify-between gap-2 p-2 bg-red-50 border border-red-100 rounded-xl w-full animate-in fade-in duration-150">
                              <span className="text-xs font-bold text-red-700">تأكيد حذف هذا الحقل؟</span>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    removeField(field.id);
                                    setDeleteConfirmId(null);
                                  }}
                                  className="bg-red-600 hover:bg-red-700 text-white text-xs font-bold px-3 py-1 rounded-lg transition-colors"
                                >
                                  حذف
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteConfirmId(null)}
                                  className="bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold px-3 py-1 rounded-lg transition-colors"
                                >
                                  تراجع
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button 
                              type="button"
                              onClick={() => setDeleteConfirmId(field.id)} 
                              className="flex items-center justify-center gap-1.5 text-red-600 hover:bg-red-50 py-2 border border-red-100 rounded-xl transition-colors text-xs font-bold w-full"
                            >
                              <Trash2 size={14} />
                              حذف هذا الحقل
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        </div>
      </aside>

      <section 
        className={`flex-1 relative flex flex-col p-4 lg:p-6 overflow-y-auto bg-slate-200 ${baseImage && activeTab !== 'preview' ? 'hidden lg:flex' : 'flex'}`} 
        onClick={() => { 
          if (hasDraggedRef.current) {
            hasDraggedRef.current = false;
            return;
          }
          if (Date.now() - lastSelectedTimeRef.current < 400) {
            return;
          }
          setSelectedFieldId(null); 
        }}
      >
        {isProcessing ? (
          <div className="text-slate-500 text-center font-medium bg-white/60 px-8 py-6 rounded-xl border border-white/80 shadow-sm flex flex-col items-center gap-3 m-auto">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-600"></div>
            <div className="text-sm">جاري جلب ومعالجة الصورة...</div>
          </div>
        ) : baseImage ? (
          <div className="relative flex flex-col items-center gap-4 w-full max-w-full m-auto">
            {/* Field Settings Bar directly above the image */}
            {selectedFieldId && (() => {
              const selectedField = fields.find(f => f.id === selectedFieldId);
              if (!selectedField) return null;
              return (
                <div 
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-2xl bg-white border border-emerald-500/40 p-3.5 rounded-xl shadow-md space-y-3.5 text-right animate-in fade-in slide-in-from-top-4 duration-200"
                  dir="rtl"
                >
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
                      <span>تعديل الحقل النشط: <span className="text-emerald-700 font-extrabold">{selectedField.name}</span></span>
                    </div>
                    <button 
                      type="button"
                      onClick={() => setSelectedFieldId(null)}
                      className="text-slate-400 hover:text-slate-600 font-extrabold text-xl p-1 transition-colors leading-none"
                    >
                      ×
                    </button>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500">اسم الحقل</label>
                      <input 
                        type="text" 
                        value={selectedField.name}
                        onChange={(e) => updateField(selectedField.id, { name: e.target.value })}
                        className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500">نوع الخط</label>
                      <select 
                        value={selectedField.fontFamily}
                        onChange={(e) => updateField(selectedField.id, { fontFamily: e.target.value })}
                        className="w-full px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                      >
                        <option value="Cairo">Cairo (حديث)</option>
                        <option value="Amiri">Amiri (كلاسيكي)</option>
                        <option value="Reem Kufi">Reem Kufi (كوفي)</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500">اللون</label>
                      <div className="flex items-center gap-1.5">
                        <input 
                          type="color" 
                          value={selectedField.color}
                          onChange={(e) => updateField(selectedField.id, { color: e.target.value })}
                          className="w-8 h-8 rounded cursor-pointer border border-slate-200 shrink-0"
                        />
                        <span className="text-[10px] font-mono text-slate-500">{selectedField.color}</span>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-500">المحاذاة</label>
                      <div className="flex gap-1 bg-slate-100 p-0.5 rounded-md">
                        {['right', 'center', 'left'].map(align => (
                          <button 
                            key={align}
                            type="button"
                            onClick={() => updateField(selectedField.id, { align: align as any })}
                            className={`flex-1 py-1 rounded text-[10px] font-bold transition-all ${selectedField.align === align ? 'bg-white shadow-sm text-emerald-700' : 'text-slate-500 hover:text-slate-700'}`}
                          >
                            {align === 'right' ? 'يمين' : align === 'center' ? 'وسط' : 'يسار'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 items-center">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] font-bold text-slate-500 font-sans">
                        <span>حجم الخط نسبياً ({selectedField.fontSize}%)</span>
                      </div>
                      <input 
                        type="range" 
                        min="1" max="20" step="0.5"
                        value={selectedField.fontSize}
                        onChange={(e) => updateField(selectedField.id, { fontSize: parseFloat(e.target.value) })}
                        className="w-full accent-emerald-600 cursor-pointer"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <input 
                          type="checkbox" 
                          id={`isDate-bar-${selectedField.id}`}
                          checked={selectedField.isDate || false}
                          onChange={(e) => updateField(selectedField.id, { isDate: e.target.checked })}
                          className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 border-slate-300 cursor-pointer"
                        />
                        <label htmlFor={`isDate-bar-${selectedField.id}`} className="text-[10px] font-bold text-slate-600 cursor-pointer select-none">تعبئة تلقائية بالتاريخ</label>
                      </div>
                      {deleteConfirmId === selectedField.id ? (
                        <div className="flex items-center gap-1.5 animate-in fade-in duration-100">
                          <span className="text-[10px] font-bold text-red-600">تأكيد؟</span>
                          <button
                            type="button"
                            onClick={() => {
                              removeField(selectedField.id);
                              setDeleteConfirmId(null);
                            }}
                            className="bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-colors"
                          >
                            حذف
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmId(null)}
                            className="bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-bold px-2 py-1 rounded transition-colors"
                          >
                            لا
                          </button>
                        </div>
                      ) : (
                        <button 
                          type="button"
                          onClick={() => setDeleteConfirmId(selectedField.id)}
                          className="px-3 py-1.5 text-xs text-red-600 bg-red-50 hover:bg-red-100 rounded-lg font-bold transition-colors"
                        >
                          حذف الحقل
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            <div 
              ref={containerRef}
              className="relative shadow-[0_35px_60px_-15px_rgba(0,0,0,0.3)] select-none border-4 border-white rounded-sm cursor-crosshair"
              onClick={handleCanvasClick}
            >
              <img 
                src={baseImage} 
                alt="Template" 
                className="pointer-events-none block max-w-full object-contain" 
                style={{ maxHeight: selectedFieldId ? 'calc(100dvh - 320px)' : 'calc(100dvh - 180px)' }} 
              />
              
              {fields.map(field => {
                const heightScale = previewSize.height > 0 ? previewSize.height / 100 : 4;
                // translateX must mirror the Canvas textAlign anchor:
                //   'right'  → right edge at xPos → shift left by full width  → -translate-x-full
                //   'left'   → left  edge at xPos → no shift                  → translate-x-0
                //   'center' → centre at xPos      → shift left by half width  → -translate-x-1/2
                const translateXClass =
                  field.align === 'right'
                    ? '-translate-x-full'
                    : field.align === 'left'
                    ? 'translate-x-0'
                    : '-translate-x-1/2';

                // Compute font size identically to drawTemplate() in FillerMode
                // so the preview overlay matches the exported certificate pixel-for-pixel.
                const computedFontSize = Math.max(8, Math.round(field.fontSize * heightScale));

                // Multi-word font names MUST be quoted in CSS font-family values.
                // Without quotes, "Reem Kufi" is parsed as family "Reem" (ignored).
                const fontStack = `"${field.fontFamily}", "Cairo", "Amiri", "Reem Kufi", sans-serif`;

                return (
                  <div
                    key={field.id}
                    onMouseDown={(e) => handleDragStart(e, field)}
                    onTouchStart={(e) => handleDragStart(e, field)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className={`absolute cursor-move border-2 px-2 whitespace-nowrap transform -translate-y-1/2 ${translateXClass} ${
                      selectedFieldId === field.id ? 'border-emerald-500 bg-emerald-500/10 z-10' : 'border-dashed border-slate-400/50 hover:border-slate-400 bg-white/20 hover:bg-white/40'
                    }`}
                    style={{
                      left: `${field.x}%`,
                      top: `${field.y}%`,
                      color: field.color || '#000000',
                      fontSize: `${computedFontSize}px`,
                      fontFamily: fontStack,
                      textAlign: field.align,
                      direction: 'rtl',
                      unicodeBidi: 'embed',
                      touchAction: 'none',
                    }}
                  >
                    {field.name}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="text-slate-400 text-center font-medium bg-white/40 px-6 py-4 rounded-xl border border-white/60">
            <div className="text-sm">قم برفع صورة قالب لتبدأ</div>
          </div>
        )}
      </section>
    </div>
  );
}
