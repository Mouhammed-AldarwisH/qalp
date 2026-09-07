import React, { useState, useEffect } from 'react';
import CreatorMode from './components/CreatorMode';
import FillerMode from './components/FillerMode';
import { Palette, PenTool, Settings, Trash2, X, ShieldAlert } from 'lucide-react';
import { clearAllStoredData, updateRetentionPeriod, runStorageGarbageCollector, subscribeStorageWarnings } from './utils/storage';

export default function App() {
  const [mode, setMode] = useState<'filler' | 'creator'>('filler');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [retentionPeriod, setRetentionPeriod] = useState(() => {
    return localStorage.getItem('qaleb_retention_period') || '4_months';
  });
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // Run silent background garbage collection on launch
  useEffect(() => {
    runStorageGarbageCollector().catch((err) => {
      console.warn('Background garbage collection notice:', err);
    });
  }, []);

  // Surface storage-layer warnings (quota full / forced recompression) so the user
  // can export their work before anything is lost. Each type fires once per session.
  useEffect(() => {
    return subscribeStorageWarnings((w) => {
      alert(w.message);
    });
  }, []);

  const handleRetentionChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value;
    setRetentionPeriod(value);
    updateRetentionPeriod(value);
  };

  const handleClearAll = async () => {
    try {
      await clearAllStoredData();
      window.location.reload();
    } catch (err) {
      console.error('Failed to clear stored data:', err);
      alert('حدث خطأ أثناء مسح البيانات. يرجى إغلاق المتصفح وإعادة فتحه للمحاولة مجدداً.');
      setShowClearConfirm(false);
    }
  };

  return (
    <div className="h-[100dvh] bg-slate-100 flex flex-col font-sans overflow-hidden select-none" dir="rtl">
      {/* Header */}
      <header className="h-16 bg-emerald-800 text-white flex items-center justify-between px-3 sm:px-8 shadow-md shrink-0">
        <div className="flex items-center gap-2 sm:gap-4">
          <div className="w-8 h-8 sm:w-10 sm:h-10 bg-white/20 rounded-lg flex items-center justify-center font-bold text-base sm:text-xl">
            ق
          </div>
          <h1 className="text-sm sm:text-xl font-bold tracking-tight">منصة القوالب</h1>
        </div>
        
        <div className="flex gap-1.5 sm:gap-3 items-center">
          <button
            onClick={() => setMode('filler')}
            className={`px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm font-medium transition-all ${
              mode === 'filler' 
                ? 'bg-emerald-600 shadow-sm' 
                : 'bg-white/10 hover:bg-white/20 border border-white/20'
            }`}
          >
            إصدار الشهادات
          </button>
          <button
            onClick={() => setMode('creator')}
            className={`px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm font-medium transition-all ${
              mode === 'creator' 
                ? 'bg-emerald-600 shadow-sm' 
                : 'bg-white/10 hover:bg-white/20 border border-white/20'
            }`}
          >
            تصميم قالب
          </button>
          
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="p-2 rounded-md bg-white/10 hover:bg-white/20 border border-white/20 transition-all text-white flex items-center justify-center gap-1"
            title="الإعدادات والخصوصية"
          >
            <Settings className="w-4 h-4 sm:w-5 sm:h-5" />
            <span className="hidden md:inline text-xs">إعدادات الحفظ</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex overflow-hidden">
        <div className={`flex-1 h-full w-full ${mode === 'creator' ? 'block' : 'hidden'}`}>
          <CreatorMode visible={mode === 'creator'} />
        </div>
        <div className={`flex-1 h-full w-full ${mode === 'filler' ? 'block' : 'hidden'}`}>
          <FillerMode visible={mode === 'filler'} />
        </div>
      </main>

      {/* Settings Modal */}
      {isSettingsOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl border border-slate-100 flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2 text-slate-800">
                <Settings className="w-5 h-5 text-emerald-600" />
                <h3 className="font-bold text-base">إعدادات حفظ البيانات والخصوصية</h3>
              </div>
              <button 
                onClick={() => {
                  setIsSettingsOpen(false);
                  setShowClearConfirm(false);
                }}
                className="p-1 rounded-lg hover:bg-slate-200 text-slate-400 hover:text-slate-600 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-6 space-y-6 overflow-y-auto">
              {/* Retention Section */}
              <div className="space-y-2">
                <label className="block text-sm font-bold text-slate-700">
                  مدة حفظ عملك في هذا المتصفح:
                </label>
                <p className="text-xs text-slate-500 leading-relaxed">
                  تتحكم هذه الميزة في مدة بقاء القوالب المصممة، والأسماء والشهادات محفوظة تلقائياً حتى لا تفقدها إذا قمت بتحديث الصفحة أو إغلاق المتصفح بالخطأ.
                </p>
                <select
                  value={retentionPeriod}
                  onChange={handleRetentionChange}
                  className="w-full mt-2 px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-all text-slate-800 font-medium"
                >
                  <option value="session">مؤقت</option>
                  <option value="1_day">يوم واحد</option>
                  <option value="1_week">أسبوع واحد</option>
                  <option value="1_month">شهر واحد</option>
                  <option value="4_months">4 أشهر</option>
                  <option value="6_months">6 أشهر</option>
                </select>
              </div>

              <hr className="border-slate-100" />

              {/* Reset/Clear Section */}
              <div className="space-y-3">
                <div className="flex items-start gap-2">
                  <ShieldAlert className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-sm font-bold text-red-600">تسجيل الخروج ومسح كافة البيانات</h4>
                    <p className="text-xs text-slate-500 leading-relaxed mt-1">
                      إذا انتهيت من العمل على هذا الجهاز، يمكنك مسح كل شيء فوراً. سيقوم هذا الإجراء بحذف قالب التصميم وقائمة الأسماء والشهادات من المتصفح بالكامل.
                    </p>
                  </div>
                </div>

                {!showClearConfirm ? (
                  <button
                    onClick={() => setShowClearConfirm(true)}
                    className="w-full flex items-center justify-center gap-2 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl text-xs font-bold border border-red-200 transition-all"
                  >
                    <Trash2 className="w-4 h-4" />
                    مسح كافة البيانات والملفات الآن
                  </button>
                ) : (
                  <div className="bg-red-50 border border-red-200 rounded-xl p-4 space-y-3 animate-pulse">
                    <p className="text-xs font-bold text-red-700 text-center">
                      هل أنت متأكد من الحذف النهائي لجميع البيانات والقوالب المصممة؟ لا يمكن التراجع!
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={handleClearAll}
                        className="py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg transition-colors"
                      >
                        نعم، احذف كل شيء
                      </button>
                      <button
                        onClick={() => setShowClearConfirm(false)}
                        className="py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 text-xs font-bold rounded-lg transition-colors"
                      >
                        تراجع وإلغاء
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => {
                  setIsSettingsOpen(false);
                  setShowClearConfirm(false);
                }}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md hover:shadow-lg transition-all"
              >
                حفظ وإغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
