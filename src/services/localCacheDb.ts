import type { StaffUserDoc, WorkspaceData, WorkspaceDoc } from '../types/inventory';

const DB_NAME = 'neelas_inventory_idb_v1';
const DB_VERSION = 1;
const STORE_NAME = 'workspaces';
const IDB_TIMEOUT_MS = 6000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, IDB_TIMEOUT_MS);

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'workspaceId' });
        }
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        clearTimeout(timer);
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        resolve(null);
      };
    } catch {
      clearTimeout(timer);
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function idbSaveWorkspace(workspaceId: string, data: WorkspaceData): Promise<void> {
  // Always persist tiny boot header synchronously so Stage 3 login & outlet title render in 0ms
  saveBootMetaSync(workspaceId, data.workspace, data.staffUsers);
  // Evict legacy oversized localStorage full-workspace blob so localStorage quota is never exhausted
  try {
    localStorage.removeItem(`sp_ws_cache_${workspaceId}`);
  } catch {
    // ignore
  }

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, IDB_TIMEOUT_MS);
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ workspaceId, data, savedAt: Date.now() });
      tx.oncomplete = () => {
        clearTimeout(timer);
        resolve();
      };
      tx.onerror = () => {
        clearTimeout(timer);
        resolve();
      };
      tx.onabort = () => {
        clearTimeout(timer);
        resolve();
      };
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

export async function idbLoadWorkspace(workspaceId: string): Promise<WorkspaceData | null> {
  const db = await openCacheDb();
  if (db) {
    const fromIdb = await new Promise<WorkspaceData | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), IDB_TIMEOUT_MS);
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(workspaceId);
        req.onsuccess = () => {
          clearTimeout(timer);
          const rec = req.result as { data?: WorkspaceData } | undefined;
          resolve(rec?.data ?? null);
        };
        req.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
      } catch {
        clearTimeout(timer);
        resolve(null);
      }
    });
    if (fromIdb) return fromIdb;
  }

  // Seamless one-time migration fallback from legacy localStorage cache
  try {
    const raw = localStorage.getItem(`sp_ws_cache_${workspaceId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as WorkspaceData;
      if (parsed?.workspace?.workspaceId === workspaceId) {
        void idbSaveWorkspace(workspaceId, parsed);
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveBootMetaSync(
  workspaceId: string,
  workspace: WorkspaceDoc,
  staffUsers: StaffUserDoc[]
): void {
  try {
    const minimalStaff = staffUsers.map((u) => ({
      id: u.id,
      workspaceId: u.workspaceId,
      username: u.username,
      pwHash: u.pwHash,
      role: u.role,
      location: u.location,
      allowedTabs: u.allowedTabs || [],
      canEditGrnPaymentMode: u.canEditGrnPaymentMode,
      active: u.active,
    }));
    localStorage.setItem(
      `sp_ws_boot_${workspaceId}`,
      JSON.stringify({ workspace, staffUsers: minimalStaff })
    );
  } catch {
    // ignore quota limits
  }
}

export function loadBootMetaSync(
  workspaceId: string
): { workspace: WorkspaceDoc; staffUsers: StaffUserDoc[] } | null {
  try {
    const raw = localStorage.getItem(`sp_ws_boot_${workspaceId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        workspace?: WorkspaceDoc;
        staffUsers?: StaffUserDoc[];
      };
      if (parsed?.workspace?.workspaceId === workspaceId && Array.isArray(parsed.staffUsers)) {
        return { workspace: parsed.workspace, staffUsers: parsed.staffUsers };
      }
    }
    // Fallback to legacy full cache if present
    const legacy = localStorage.getItem(`sp_ws_cache_${workspaceId}`);
    if (legacy) {
      const parsed = JSON.parse(legacy) as WorkspaceData;
      if (parsed?.workspace?.workspaceId === workspaceId) {
        return { workspace: parsed.workspace, staffUsers: parsed.staffUsers || [] };
      }
    }
  } catch {
    // ignore
  }
  return null;
}
