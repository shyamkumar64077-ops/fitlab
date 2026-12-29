/**
 * FITLAB Persona & Scanned Mannequin Store (IndexedDB, 100% private on-device).
 * Persists high-res face, hands, feet, and full-body PNG cutouts plus scanned
 * MediaPipe pose landmarks and calibrated body measurements without hitting
 * localStorage's 5 MB quota.
 */

const DB_NAME = 'fitlab_persona_v1';
const STORE_NAME = 'persona';
const KEY = 'current';

let memFallback = null;

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export const DEFAULT_PERSONA = {
  mannequinStyle: 'neutral', // 'neutral' | 'male' | 'female'
  displayMode: 'mannequin', // 'mannequin' | 'persona' | 'hidden'
  faceCutoutUrl: null,
  leftHandCutoutUrl: null,
  rightHandCutoutUrl: null,
  leftFootCutoutUrl: null,
  rightFootCutoutUrl: null,
  fullBodyCutoutUrl: null,
  composedMannequinUrl: null,
  skinToneHex: '#e4c7b4',
  landmarks: null,
  bodyStats: {
    heightCm: 170,
    estWeightKg: 66,
    weightMinKg: 61,
    weightMaxKg: 71,
    buildType: 'Balanced',
    shoulderHipRatio: 1.06,
    torsoLegRatio: 0.88,
    shoulderCm: 43,
    chestCm: 92,
    waistCm: 77,
    hipCm: 94,
    inseamCm: 79,
    postureTiltDeg: 0,
    framingOk: true,
    calibratedAt: null,
    engine: 'default',
  },
};

export async function loadPersona() {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY);
      req.onsuccess = () => {
        const val = req.result;
        if (!val) {
          resolve(structuredClone(DEFAULT_PERSONA));
          return;
        }
        resolve({
          ...structuredClone(DEFAULT_PERSONA),
          ...val,
          bodyStats: {
            ...DEFAULT_PERSONA.bodyStats,
            ...(val.bodyStats || {}),
          },
        });
      };
      req.onerror = () => resolve(structuredClone(DEFAULT_PERSONA));
    });
  } catch {
    return memFallback ? structuredClone(memFallback) : structuredClone(DEFAULT_PERSONA);
  }
}

export async function savePersona(persona) {
  memFallback = structuredClone(persona);
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(persona, KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
    });
  } catch {
    return false;
  }
}

export async function clearPersona() {
  memFallback = structuredClone(DEFAULT_PERSONA);
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}
