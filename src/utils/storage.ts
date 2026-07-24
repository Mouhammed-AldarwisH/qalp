import { compressDataUrl } from './image';

const DB_NAME = 'QalebAppDB';
const DB_VERSION = 1;
const STORE_NAME = 'states';

// In-Memory Fallback Store for Incognito / Restricted Storage environments
const inMemoryStore = new Map<string, any>();

// ─── Singleton DB Connection Cache ────────────────────────────────────────────
// Reusing a single IDBDatabase instance avoids repeated open() calls, version
// conflicts and the overhead of renegotiating the connection on every operation.
let _dbPromise: Promise<IDBDatabase> | null = null;

const resetDBCache = () => { _dbPromise = null; };

// Helper to test if an error is a Quota Exceeded error across browsers
const isQuotaExceededError = (err: any): boolean => {
  if (!err) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    err.number === -2147024882 ||
    (typeof err.message === 'string' && err.message.toLowerCase().includes('quota'))
  );
};

// Safely Initialize IndexedDB — returns a cached singleton connection.
// Handles Incognito / Security restrictions both synchronously and asynchronously.
export const initDB = (): Promise<IDBDatabase> => {
  if (_dbPromise) return _dbPromise;

  _dbPromise = new Promise((resolve, reject) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resetDBCache(); // don't cache an environment-level failure permanently
        reject(new Error('IndexedDB is not supported in this environment'));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        try {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        } catch (upgradeErr) {
          console.warn('[Storage] Object store creation failed:', upgradeErr);
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        // Invalidate the singleton if the browser closes the connection
        // (e.g., version change from another tab or browser GC)
        db.onclose = () => resetDBCache();
        db.onversionchange = () => {
          db.close();
          resetDBCache();
        };
        resolve(db);
      };

      request.onerror = () => {
        // CRITICAL: reset cache so the NEXT caller can retry instead of
        // receiving this same cached rejection forever (Safari ITP, etc.)
        resetDBCache();
        reject(request.error || new Error('IndexedDB request error'));
      };

      request.onblocked = () => {
        resetDBCache();
        reject(new Error('IndexedDB database open request blocked'));
      };
    } catch (syncErr) {
      // Handles synchronous exceptions in Incognito / Private mode or restricted iframe contexts
      resetDBCache();
      reject(syncErr);
    }
  });

  return _dbPromise;
};

// Calculate maximum allowed age in ms based on retention setting.
// Returns Infinity  → item never expires (keep always).
// Returns 0         → item expired the moment it was written (session, first load — delete it).
const getMaxAgeForRetention = (retention: string, isFirstLoadInSession: boolean): number => {
  if (retention === '1_day')    return 24 * 60 * 60 * 1000;
  if (retention === '1_week')   return 7  * 24 * 60 * 60 * 1000;
  if (retention === '1_month')  return 30 * 24 * 60 * 60 * 1000;
  if (retention === '4_months') return 4  * 30 * 24 * 60 * 60 * 1000;
  if (retention === '6_months') return 6  * 30 * 24 * 60 * 60 * 1000;
  if (retention === 'session') {
    // On first load of a new session the previous session's data is stale → expire immediately (maxAge 0).
    // Within the same session the data is still valid → never expire (Infinity).
    return isFirstLoadInSession ? 0 : Infinity;
  }
  return 4 * 30 * 24 * 60 * 60 * 1000; // safe default
};

// Central expiry check — handles Infinity explicitly to avoid IEEE-754 edge cases.
const isExpired = (age: number, maxAge: number): boolean => {
  if (maxAge === Infinity) return false; // never expires
  if (maxAge === 0) return true;         // always expired (session boundary)
  return age >= maxAge;
};

// Emergency LRU Eviction: Remove oldest items when database quota is exceeded.
// Uses a SINGLE readwrite transaction — collect all keys via cursor, then bulk-delete.
const evictOldestDBItems = (db: IDBDatabase, itemsToEvictCount = 2): Promise<void> => {
  return new Promise<void>((resolve) => {
    try {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const items: { key: IDBValidKey; timestamp: number }[] = [];

      const cursorRequest = store.openCursor();

      cursorRequest.onsuccess = (event: any) => {
        const cursor: IDBCursorWithValue | null = event.target.result;
        if (cursor) {
          const val = cursor.value;
          const ts =
            typeof val?.timestamp === 'number' && !isNaN(val.timestamp)
              ? val.timestamp
              : 0;
          items.push({ key: cursor.key, timestamp: ts });
          cursor.continue();
        } else {
          // All records collected — now delete the oldest N inside the same transaction
          items.sort((a, b) => a.timestamp - b.timestamp);
          const toDelete = items.slice(0, itemsToEvictCount);
          for (const item of toDelete) {
            const delReq = store.delete(item.key);
            delReq.onerror = () =>
              console.warn(`[Storage] LRU eviction delete failed for key: ${String(item.key)}`);
            console.log(`[Storage] Emergency LRU evicted key: ${String(item.key)}`);
          }
          // transaction.oncomplete fires after all deletes are flushed to disk
        }
      };

      cursorRequest.onerror = () => resolve();
      transaction.oncomplete = () => resolve();
      transaction.onerror  = () => {
        console.warn('[Storage] LRU eviction transaction error:', transaction.error);
        resolve();
      };
    } catch (e) {
      console.warn('[Storage] Emergency LRU Eviction error:', e);
      resolve();
    }
  });
};

// Background Garbage Collector (Münaththef) for IndexedDB with robust error handling
export const runStorageGarbageCollector = async (): Promise<void> => {
  let isFirstLoadInSession = true;
  try {
    isFirstLoadInSession = !sessionStorage.getItem('qaleb_session_active');
  } catch (e) {}

  let retention = '4_months';
  try {
    retention = localStorage.getItem('qaleb_retention_period') || '4_months';
  } catch (e) {}

  try {
    const db = await initDB();

    await new Promise<void>((resolve) => {
      const transaction = db.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const cursorRequest = store.openCursor();
      const now = Date.now();
      const maxAge = getMaxAgeForRetention(retention, isFirstLoadInSession);

      cursorRequest.onsuccess = (event: any) => {
        try {
          const cursor: IDBCursorWithValue | null = event.target.result;
          if (cursor) {
            const stored = cursor.value;
            const timestamp = stored?.timestamp;
            const isInvalidTimestamp = typeof timestamp !== 'number' || isNaN(timestamp);

            if (isInvalidTimestamp) {
              cursor.delete();
              console.log(`[GarbageCollector] Deleted corrupted record missing timestamp: ${String(cursor.key)}`);
            } else {
              const age = now - timestamp;
              // Use the centralised isExpired helper to handle Infinity / 0 edge cases
              if (isExpired(age, maxAge)) {
                cursor.delete();
                console.log(`[GarbageCollector] Cleaned expired storage key: ${String(cursor.key)}`);
              }
            }
            cursor.continue();
          }
          // When cursor is null the transaction's oncomplete will fire and resolve the promise
        } catch (err) {
          console.warn('[GarbageCollector] Cursor step warning:', err);
          // Do not call resolve() here — let the transaction's own handlers do it
        }
      };

      cursorRequest.onerror = () => resolve();
      transaction.oncomplete = () => resolve();
      transaction.onerror  = () => {
        console.warn('[GarbageCollector] Transaction error:', transaction.error);
        resolve();
      };
    });

    if (isFirstLoadInSession) {
      try {
        sessionStorage.setItem('qaleb_session_active', 'true');
      } catch (e) {}
    }
  } catch (e) {
    console.warn('[GarbageCollector] Silent background cleanup warning:', e);
  }
};

// Retrieve item from IndexedDB with expiration check & fallbacks
export const getStoredItemDB = async (key: string): Promise<any> => {
  let isFirstLoadInSession = true;
  try {
    isFirstLoadInSession = !sessionStorage.getItem('qaleb_session_active');
  } catch (e) {}

  let retention = '4_months';
  try {
    retention = localStorage.getItem('qaleb_retention_period') || '4_months';
  } catch (e) {}

  try {
    const db = await initDB();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(key);

      request.onsuccess = () => {
        const stored = request.result;

        if (isFirstLoadInSession) {
          try { sessionStorage.setItem('qaleb_session_active', 'true'); } catch (e) {}
        }

        if (!stored) {
          resolve(null);
          return;
        }

        const timestamp = stored.timestamp;
        const isInvalidTimestamp = typeof timestamp !== 'number' || isNaN(timestamp);

        // A record without a valid timestamp is treated as permanently valid
        // (legacy data written before timestamping was introduced — do NOT silently
        // discard it; surface it so the caller can decide what to do with it).
        if (isInvalidTimestamp) {
          resolve(stored);
          return;
        }

        const age = Date.now() - timestamp;
        const maxAge = getMaxAgeForRetention(retention, isFirstLoadInSession);

        if (!isExpired(age, maxAge)) {
          resolve(stored);
        } else {
          // Item is expired — delete it asynchronously on its own transaction
          // so it does not block the read result being returned to the caller.
          try {
            const delTx = db.transaction(STORE_NAME, 'readwrite');
            const delReq = delTx.objectStore(STORE_NAME).delete(key);
            delReq.onerror = () => {}; // silent — best-effort cleanup
          } catch (e) {}
          resolve(null);
        }
      };

      request.onerror = () => reject(request.error);
    });
  } catch (e) {
    console.warn('IndexedDB getStoredItemDB failed, falling back to Web Storage / Memory:', e);
    try {
      const stored = localStorage.getItem(key) || sessionStorage.getItem(key);
      if (stored) {
        return JSON.parse(stored);
      }
    } catch (err) {}
    
    // In-memory fallback for Incognito / disabled storage
    if (inMemoryStore.has(key)) {
      return inMemoryStore.get(key);
    }
    return null;
  }
};

// Optimize data before storing to avoid QuotaExceeded.
// IMPORTANT: We deliberately avoid JSON.parse(JSON.stringify(data)) here.
// A full deep-clone on an object that contains a base64 image (300 KB–5 MB of text)
// allocates the image string THREE times in RAM simultaneously:
//   1. The original value in `data`
//   2. The intermediate JSON string produced by JSON.stringify
//   3. The cloned object produced by JSON.parse
// On a 2–4 GB Android device this causes a 200–500 ms main-thread freeze.
// Instead we do a SHALLOW copy of the top-level object and only surgically
// re-assign the two image fields that actually need recompression.
const optimizeDataForStorage = async (data: any, maxDimension = 1400, quality = 0.8): Promise<any> => {
  // Shallow copy — safe because we only mutate the two image string fields below.
  const result: any = { ...data };

  // Compress top-level baseImage if present and oversized
  if (result.baseImage && typeof result.baseImage === 'string' && result.baseImage.length > 300000) {
    try {
      const compressed = await compressDataUrl(result.baseImage, maxDimension, quality);
      result.baseImage = compressed.dataUrl;
    } catch (e) {
      console.warn('Base image auto-compression warning:', e);
    }
  }

  // Compress template.baseImage if present and oversized
  if (result.template?.baseImage && typeof result.template.baseImage === 'string' && result.template.baseImage.length > 300000) {
    // Shallow-copy the nested template object before mutating it
    result.template = { ...result.template, baseImage: result.template.baseImage };
    try {
      const compressed = await compressDataUrl(result.template.baseImage, maxDimension, quality);
      result.template = { ...result.template, baseImage: compressed.dataUrl };
    } catch (e) {
      console.warn('Template image auto-compression warning:', e);
    }
  }

  return result;
};

// Debounce timers per key to prevent write-spamming IndexedDB during drag/type operations
const _debounceTimers = new Map<string, any>();

/**
 * Debounced wrapper for saveStoredItemDB to collapse high-frequency state updates
 * (e.g. touch drag events, keypresses) into a single disk write after delayMs.
 */
export const saveStoredItemDBDebounced = (key: string, data: any, delayMs = 500): Promise<void> => {
  return new Promise((resolve) => {
    if (_debounceTimers.has(key)) {
      clearTimeout(_debounceTimers.get(key));
    }
    const timer = setTimeout(() => {
      _debounceTimers.delete(key);
      saveStoredItemDB(key, data).then(resolve).catch(() => resolve());
    }, delayMs);
    _debounceTimers.set(key, timer);
  });
};

// Save item to IndexedDB with quota safeguard, emergency eviction & auto-compression
export const saveStoredItemDB = async (key: string, data: any): Promise<void> => {
  let retention = '4_months';
  try {
    retention = localStorage.getItem('qaleb_retention_period') || '4_months';
  } catch (e) {}

  // Standard compression pass
  let optimizedData = await optimizeDataForStorage(data, 1400, 0.8);

  let stateToSave = {
    timestamp: Date.now(),
    ...optimizedData,
  };

  try {
    const db = await initDB();

    // putData resolves only after the transaction is FULLY committed to disk
    // (transaction.oncomplete), not merely after the IDBRequest succeeds.
    // This prevents silent data loss where the JS side thinks the write
    // succeeded but the browser rolled back the transaction.
    const putData = (dataObj: any): Promise<void> => {
      return new Promise((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(STORE_NAME, 'readwrite');
        } catch (txErr) {
          reject(txErr);
          return;
        }

        const store = transaction.objectStore(STORE_NAME);
        const request = store.put(dataObj, key);

        // request.onerror fires for put-level errors (e.g. DataError)
        request.onerror = () => reject(request.error || new Error('IndexedDB put error'));

        // transaction.oncomplete is the authoritative signal that data is on disk
        transaction.oncomplete = () => resolve();
        transaction.onerror   = () => reject(transaction.error || new Error('IndexedDB transaction error'));
        transaction.onabort   = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
      });
    };

    // Inline GC for QuotaExceeded recovery — reuses the SAME db instance
    // instead of calling runStorageGarbageCollector() which would open its
    // own initDB() and could trigger a versionchange race.
    const inlineGarbageCollect = (targetDb: IDBDatabase): Promise<void> => {
      let isFirstLoad = true;
      try { isFirstLoad = !sessionStorage.getItem('qaleb_session_active'); } catch (e) {}
      let gcRetention = '4_months';
      try { gcRetention = localStorage.getItem('qaleb_retention_period') || '4_months'; } catch (e) {}

      return new Promise<void>((resolve) => {
        try {
          const tx = targetDb.transaction(STORE_NAME, 'readwrite');
          const st = tx.objectStore(STORE_NAME);
          const now = Date.now();
          const maxAge = getMaxAgeForRetention(gcRetention, isFirstLoad);
          const cursor = st.openCursor();

          cursor.onsuccess = (event: any) => {
            const cur: IDBCursorWithValue | null = event.target.result;
            if (cur) {
              const ts = cur.value?.timestamp;
              if (typeof ts !== 'number' || isNaN(ts) || isExpired(now - ts, maxAge)) {
                cur.delete();
              }
              cur.continue();
            }
          };

          cursor.onerror = () => resolve();
          tx.oncomplete = () => resolve();
          tx.onerror    = () => resolve();
        } catch (e) {
          resolve();
        }
      });
    };

    try {
      await putData(stateToSave);
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        console.warn('[Storage] QuotaExceededError detected! Triggering Emergency Eviction & Higher Compression...');

        // 1. Run Emergency LRU Eviction to free space from older items
        await evictOldestDBItems(db, 2);

        // 2. Run inline GC on the SAME db connection (avoids transaction conflicts)
        await inlineGarbageCollect(db);

        // 3. Aggressively compress images further (800px max, quality 0.6)
        //    Re-compress only the original `optimizedData`, not `stateToSave`
        //    which already has a timestamp field embedded.
        const recompressed = await optimizeDataForStorage(optimizedData, 800, 0.6);
        stateToSave = { timestamp: Date.now(), ...recompressed };

        // Retry put operation
        await putData(stateToSave);
      } else {
        throw err;
      }
    }
  } catch (e) {
    console.warn('IndexedDB saveStoredItemDB failed, falling back to Web Storage / Memory:', e);
    
    // Always keep in-memory backup as ultimate fallback
    inMemoryStore.set(key, stateToSave);

    try {
      if (retention === 'session') {
        sessionStorage.setItem(key, JSON.stringify(stateToSave));
        try { localStorage.removeItem(key); } catch (r) {}
      } else {
        localStorage.setItem(key, JSON.stringify(stateToSave));
        try { sessionStorage.removeItem(key); } catch (r) {}
      }
    } catch (err: any) {
      console.warn('Storage fallback error:', err);
      // Selective cache eviction on LocalStorage QuotaExceeded
      if (isQuotaExceededError(err)) {
        console.warn('[Storage] LocalStorage QuotaExceeded! Evicting temporary caches and retrying...');
        try {
          const keys = Object.keys(localStorage);
          let evicted = false;
          keys.forEach((k) => {
            if (k.startsWith('qaleb_cache_')) {
              localStorage.removeItem(k);
              evicted = true;
            }
          });
          
          if (evicted) {
            if (retention === 'session') {
              sessionStorage.setItem(key, JSON.stringify(stateToSave));
            } else {
              localStorage.setItem(key, JSON.stringify(stateToSave));
            }
            console.log('[Storage] Successfully saved to LocalStorage after cache eviction.');
          }
        } catch (retryErr) {
          console.warn('[Storage] Retry failed after eviction, data kept in memory only.', retryErr);
        }
      }
    }
  }
};

// Remove item from IndexedDB
export const removeStoredItemDB = async (key: string): Promise<void> => {
  inMemoryStore.delete(key);
  try {
    const db = await initDB();
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite');
      } catch (txErr) {
        reject(txErr);
        return;
      }
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(key);
      // Resolve on transaction.oncomplete (disk-flush guarantee), not request.onsuccess.
      // On Safari iOS, onsuccess fires before the transaction is durable —
      // the transaction can still abort and silently undo the deletion.
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror   = () => reject(transaction.error || new Error('IndexedDB delete transaction error'));
      transaction.onabort   = () => reject(transaction.error || new Error('IndexedDB delete transaction aborted'));
    });
  } catch (e) {
    console.warn('IndexedDB removeStoredItemDB failed, falling back:', e);
    try { localStorage.removeItem(key); } catch (err) {}
    try { sessionStorage.removeItem(key); } catch (err) {}
  }
};

// Clear all IndexedDB store contents
export const clearAllDBData = async (): Promise<void> => {
  inMemoryStore.clear();
  try {
    const db = await initDB();
    return new Promise((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite');
      } catch (txErr) {
        reject(txErr);
        return;
      }
      const store = transaction.objectStore(STORE_NAME);
      const request = store.clear();
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror   = () => reject(transaction.error || new Error('IndexedDB clear transaction error'));
      transaction.onabort   = () => reject(transaction.error || new Error('IndexedDB clear transaction aborted'));
    });
  } catch (e) {
    console.warn('IndexedDB clearAllDBData failed:', e);
  }
};

// Clear both localStorage, sessionStorage, and IndexedDB safely
export const clearAllStoredData = async () => {
  inMemoryStore.clear();
  
  try { localStorage.removeItem('qaleb_creator_state'); } catch (e) {}
  try { localStorage.removeItem('qaleb_filler_state'); } catch (e) {}
  try { localStorage.removeItem('qaleb_filler_draft_backup'); } catch (e) {}
  try { sessionStorage.removeItem('qaleb_creator_state'); } catch (e) {}
  try { sessionStorage.removeItem('qaleb_filler_state'); } catch (e) {}
  try { sessionStorage.removeItem('qaleb_filler_draft_backup'); } catch (e) {}
  try { localStorage.removeItem('qaleb_retention_period'); } catch (e) {}
  try { sessionStorage.removeItem('qaleb_session_active'); } catch (e) {}

  try {
    const keys = Object.keys(localStorage);
    keys.forEach((k) => {
      if (k.startsWith('qaleb_cache_')) {
        localStorage.removeItem(k);
      }
    });
  } catch (e) {}

  try {
    await clearAllDBData();
  } catch (e) {
    console.error('Failed to clear database data:', e);
  }
};

// Update retention period and migrate/renew states
export const updateRetentionPeriod = async (newPeriod: string) => {
  let oldPeriod = '4_months';
  try {
    oldPeriod = localStorage.getItem('qaleb_retention_period') || '4_months';
  } catch (e) {}

  if (oldPeriod === newPeriod) return;

  try {
    localStorage.setItem('qaleb_retention_period', newPeriod);
  } catch (e) {}

  if (newPeriod === 'session') {
    try { sessionStorage.setItem('qaleb_session_active', 'true'); } catch (e) {}
  } else {
    try { sessionStorage.removeItem('qaleb_session_active'); } catch (e) {}
  }

  // Migrate state timestamps in IndexedDB so they don't expire prematurely
  const keys = ['qaleb_creator_state', 'qaleb_filler_state'];
  for (const key of keys) {
    try {
      const stored = await getStoredItemDB(key);
      if (stored) {
        stored.timestamp = Date.now();
        await saveStoredItemDB(key, stored);
      }
    } catch (e) {
      console.warn('Migration failed for key: ' + key, e);
    }
  }
};

// Legacy synchronous backups for backward compatibility
export const getStoredState = (key: string) => {
  try {
    const stored = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (stored) return JSON.parse(stored);
  } catch (e) {}
  return inMemoryStore.get(key) || null;
};

export const saveStoredState = (key: string, data: any) => {
  inMemoryStore.set(key, { timestamp: Date.now(), ...data });
  try {
    localStorage.setItem(key, JSON.stringify({ timestamp: Date.now(), ...data }));
  } catch (e) {}
};
