import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  Firestore,
  doc, 
  getDoc, 
  getDocs, 
  setDoc, 
  deleteDoc, 
  collection, 
  query, 
  orderBy,
  limit,
  writeBatch,
  getDocFromServer
} from 'firebase/firestore';
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signInWithPopup,
  GoogleAuthProvider,
  signOut as firebaseSignOut, 
  onAuthStateChanged,
  User
} from 'firebase/auth';
import { 
  getStorage, 
  ref, 
  uploadBytes, 
  getDownloadURL 
} from 'firebase/storage';
import { Invoice, HotelSettings, UserProfile, UserRole } from '../types';
import firebaseConfig from '../firebase-applet-config.json';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

const createFirestoreInstance = (): Firestore => {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager()
        })
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
};

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const storage = getStorage(app);

// --- Quota & Cache Helpers ---
const CACHE_KEYS = {
  invoices: 'hotelflow_cache_invoices_v1',
  profiles: 'hotelflow_cache_profiles_v1',
  profilePrefix: 'hotelflow_cache_profile_v1_',
  settingsPrefix: 'hotelflow_cache_settings_v1_'
};

const READ_TTL_MS = 2 * 60 * 1000; // 2 menit deduplikasi otomatis agar tidak membakar kuota read

let memoryInvoices: { data: Invoice[]; fetchedAt: number } | null = null;
let memoryProfiles: { data: UserProfile[]; fetchedAt: number } | null = null;
const memorySettings = new Map<string, { data: HotelSettings; fetchedAt: number }>();
const memoryUserProfiles = new Map<string, { data: UserProfile; fetchedAt: number }>();

let inFlightInvoices: Promise<Invoice[]> | null = null;
let inFlightProfiles: Promise<UserProfile[]> | null = null;
let quotaExceededNotified = false;
const quotaListeners = new Set<(message: string) => void>();

export const FIRESTORE_QUOTA_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

export const isQuotaExceededError = (err: unknown): boolean => {
  const code = (err as any)?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'resource-exhausted' ||
    msg.includes('Quota limit exceeded') ||
    msg.includes('Quota exceeded') ||
    msg.includes('RESOURCE_EXHAUSTED')
  );
};

const notifyQuotaExceeded = (err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err || 'Quota limit exceeded.');
  if (!quotaExceededNotified) {
    quotaExceededNotified = true;
    console.warn('Firestore daily read quota exceeded. Switching to local cache until quota resets.', msg);
  }
  quotaListeners.forEach((cb) => cb(msg));
};

export const onFirestoreQuotaExceeded = (callback: (message: string) => void) => {
  quotaListeners.add(callback);
  return () => {
    quotaListeners.delete(callback);
  };
};

const readLocalCache = <T>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

const writeLocalCache = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Abaikan jika localStorage penuh
  }
};

// Connection check on boot (lewatkan jika offline / kuota terlampaui agar tidak spam error)
export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (isQuotaExceededError(error)) {
      notifyQuotaExceeded(error);
    } else if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn("Firebase client is currently offline or connecting...");
    }
  }
}

// --- Auth Functions ---
export const signInWithGoogle = async () => {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider);
    const user = result.user;
    
    if (user) {
      // Check if profile exists, if not initialize profile
      const { profile, quotaExceeded } = await getCurrentUserProfileWithStatus(user.uid);
      if (!profile && !quotaExceeded) {
        const isMaster = user.email?.toLowerCase() === 'rifkiandrean@gmail.com';
        await upsertProfile({
          id: user.uid,
          email: user.email || '',
          fullName: user.displayName || '',
          role: isMaster ? 'super-admin' : 'receptionist',
          subscription_status: 'active',
          updated_at: new Date().toISOString()
        });
      }
    }
    return { data: { user }, error: null };
  } catch (err: any) {
    console.error("Google Sign-In Error:", err);
    return { data: null, error: err };
  }
};

export const signIn = async (email: string, pass: string) => {
  try {
    const cred = await signInWithEmailAndPassword(auth, email, pass);
    return { data: { user: cred.user }, error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
};

export const signUpNewUser = async (email: string, pass: string, role: UserRole) => {
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, pass);
    if (cred.user) {
      await upsertProfile({
        id: cred.user.uid,
        email: email,
        role: role,
        updated_at: new Date().toISOString()
      });
    }
    return { data: { user: cred.user }, error: null };
  } catch (err: any) {
    return { data: null, error: err };
  }
};

export const signOut = async () => {
  memoryInvoices = null;
  memoryProfiles = null;
  memorySettings.clear();
  memoryUserProfiles.clear();
  return await firebaseSignOut(auth);
};

export const onAuthStateChange = (callback: (session: { user: { id: string; email?: string | null; displayName?: string | null; photoURL?: string | null } } | null) => void) => {
  const unsubscribe = onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      callback({
        user: {
          id: user.uid,
          email: user.email,
          displayName: user.displayName,
          photoURL: user.photoURL
        }
      });
    } else {
      callback(null);
    }
  });

  return {
    data: {
      subscription: {
        unsubscribe
      }
    }
  };
};

// --- User Profile Functions ---
export const fetchProfiles = async (forceRefresh = false): Promise<UserProfile[]> => {
  if (!forceRefresh && memoryProfiles && Date.now() - memoryProfiles.fetchedAt < READ_TTL_MS) {
    return memoryProfiles.data;
  }
  if (!forceRefresh && inFlightProfiles) {
    return inFlightProfiles;
  }

  inFlightProfiles = (async () => {
    try {
      const usersCol = collection(db, 'users');
      const snapshot = await getDocs(query(usersCol, limit(200)));
      const list: UserProfile[] = [];
      snapshot.forEach(docSnap => {
        list.push(docSnap.data() as UserProfile);
      });
      memoryProfiles = { data: list, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.profiles, list);
      return list;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        notifyQuotaExceeded(err);
      } else {
        console.error("Fetch Profiles Error:", err);
      }
      const cached = memoryProfiles?.data || readLocalCache<UserProfile[]>(CACHE_KEYS.profiles);
      return cached || [];
    } finally {
      inFlightProfiles = null;
    }
  })();

  return inFlightProfiles;
};

export const upsertProfile = async (profile: UserProfile) => {
  const payload = {
    ...profile,
    updated_at: new Date().toISOString()
  };
  try {
    const userRef = doc(db, 'users', profile.id);
    await setDoc(userRef, payload, { merge: true });
    memoryUserProfiles.set(profile.id, { data: payload, fetchedAt: Date.now() });
    writeLocalCache(`${CACHE_KEYS.profilePrefix}${profile.id}`, payload);
    if (memoryProfiles) {
      const idx = memoryProfiles.data.findIndex(p => p.id === profile.id);
      const next = idx >= 0
        ? memoryProfiles.data.map(p => (p.id === profile.id ? payload : p))
        : [...memoryProfiles.data, payload];
      memoryProfiles = { data: next, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.profiles, next);
    }
    return { data: payload, error: null };
  } catch (err: any) {
    if (isQuotaExceededError(err)) {
      notifyQuotaExceeded(err);
    } else {
      console.error("Firestore upsertProfile Error:", err);
    }
    return { data: null, error: err };
  }
};

export const getCurrentUserProfileWithStatus = async (
  userId: string,
  forceRefresh = false
): Promise<{ profile: UserProfile | null; quotaExceeded: boolean }> => {
  if (!forceRefresh) {
    const cachedMem = memoryUserProfiles.get(userId);
    if (cachedMem && Date.now() - cachedMem.fetchedAt < READ_TTL_MS) {
      return { profile: cachedMem.data, quotaExceeded: false };
    }
  }

  try {
    const userRef = doc(db, 'users', userId);
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data() as UserProfile;
      memoryUserProfiles.set(userId, { data, fetchedAt: Date.now() });
      writeLocalCache(`${CACHE_KEYS.profilePrefix}${userId}`, data);
      return { profile: data, quotaExceeded: false };
    }
    return { profile: null, quotaExceeded: false };
  } catch (err) {
    const quota = isQuotaExceededError(err);
    if (quota) {
      notifyQuotaExceeded(err);
    } else {
      console.error("getCurrentUserProfile Error:", err);
    }
    const cached =
      memoryUserProfiles.get(userId)?.data ||
      readLocalCache<UserProfile>(`${CACHE_KEYS.profilePrefix}${userId}`);
    return { profile: cached || null, quotaExceeded: quota };
  }
};

export const getCurrentUserProfile = async (userId: string): Promise<UserProfile | null> => {
  const { profile } = await getCurrentUserProfileWithStatus(userId);
  return profile;
};

export const deleteProfile = async (userId: string): Promise<boolean> => {
  try {
    const userRef = doc(db, 'users', userId);
    await deleteDoc(userRef);
    memoryUserProfiles.delete(userId);
    if (memoryProfiles) {
      const next = memoryProfiles.data.filter(p => p.id !== userId);
      memoryProfiles = { data: next, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.profiles, next);
    }
    return true;
  } catch (err: any) {
    console.error("deleteProfile Error:", err);
    return false;
  }
};

// --- Asset Upload (Client-side compressed Data URL stored reliably in Firestore) ---
const readFileAsDataUrl = (file: File): Promise<string | null> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });

const makeSignatureTransparent = (sourceCanvas: HTMLCanvasElement): HTMLCanvasElement => {
  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return sourceCanvas;

  const { width, height } = sourceCanvas;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const totalPixels = width * height;

  // 1. Cek apakah gambar sudah memiliki transparansi
  let transparentCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 245) transparentCount++;
  }
  const alreadyTransparent = transparentCount > totalPixels * 0.02;

  if (!alreadyTransparent) {
    // 2. Hitung estimasi kecerahan kertas dari piksel tepi gambar
    const borderLums: number[] = [];
    for (let x = 0; x < width; x++) {
      const topIdx = x * 4;
      const botIdx = ((height - 1) * width + x) * 4;
      borderLums.push(0.299 * data[topIdx] + 0.587 * data[topIdx + 1] + 0.114 * data[topIdx + 2]);
      borderLums.push(0.299 * data[botIdx] + 0.587 * data[botIdx + 1] + 0.114 * data[botIdx + 2]);
    }
    for (let y = 0; y < height; y++) {
      const leftIdx = (y * width) * 4;
      const rightIdx = (y * width + (width - 1)) * 4;
      borderLums.push(0.299 * data[leftIdx] + 0.587 * data[leftIdx + 1] + 0.114 * data[leftIdx + 2]);
      borderLums.push(0.299 * data[rightIdx] + 0.587 * data[rightIdx + 1] + 0.114 * data[rightIdx + 2]);
    }
    borderLums.sort((a, b) => a - b);
    const samplePaperLum = borderLums[Math.floor(borderLums.length * 0.65)] ?? 240;
    const paperLum = Math.max(155, Math.min(255, samplePaperLum));

    const transparentCutoff = Math.max(130, paperLum - 22);
    const opaqueCutoff = Math.max(60, transparentCutoff - 60);

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      // Pertahankan tinta berwarna (misal pulpen biru) meskipun agak terang
      const isColoredInk = chroma >= 40 && lum < paperLum - 15;
      if (isColoredInk || lum <= opaqueCutoff) {
        data[i + 3] = 255;
      } else if (lum >= transparentCutoff && chroma < 40) {
        data[i + 3] = 0;
      } else {
        const ratio = Math.max(0, Math.min(1, (transparentCutoff - lum) / (transparentCutoff - opaqueCutoff)));
        const newAlpha = Math.round(ratio * 255);
        data[i + 3] = newAlpha;
        // Kurangi sisa warna kertas putih pada tepi anti-alias
        if (newAlpha > 0 && newAlpha < 255) {
          const factor = 0.72 + 0.28 * ratio;
          data[i] = Math.round(r * factor);
          data[i + 1] = Math.round(g * factor);
          data[i + 2] = Math.round(b * factor);
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  }

  // 3. Auto-crop area transparan berlebih agar tanda tangan rapi & proporsional
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 15) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX >= minX && maxY >= minY) {
    const pad = 6;
    const cropX = Math.max(0, minX - pad);
    const cropY = Math.max(0, minY - pad);
    const cropW = Math.min(width - cropX, maxX - minX + 1 + pad * 2);
    const cropH = Math.min(height - cropY, maxY - minY + 1 + pad * 2);

    const croppedCanvas = document.createElement('canvas');
    croppedCanvas.width = cropW;
    croppedCanvas.height = cropH;
    const croppedCtx = croppedCanvas.getContext('2d');
    if (croppedCtx) {
      croppedCtx.drawImage(sourceCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
      return croppedCanvas;
    }
  }

  return sourceCanvas;
};

const compressImageFile = (
  file: File,
  maxDim: number,
  options: { makeTransparent?: boolean } = {}
): Promise<string | null> =>
  new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }

        let canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          readFileAsDataUrl(file).then(resolve);
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(objectUrl);

        if (options.makeTransparent) {
          canvas = makeSignatureTransparent(canvas);
        }

        // Gunakan PNG untuk menjaga transparansi logo/tanda tangan/cap
        let dataUrl = canvas.toDataURL('image/png');

        // Jika masih melebihi ~220KB (agar aman di batas 1MB dokumen Firestore), perkecil dimensi
        if (dataUrl.length > 220000) {
          const smallerCanvas = document.createElement('canvas');
          const targetMax = options.makeTransparent ? 340 : 300;
          const scale = Math.min(1, targetMax / Math.max(canvas.width, canvas.height));
          smallerCanvas.width = Math.max(1, Math.round(canvas.width * scale));
          smallerCanvas.height = Math.max(1, Math.round(canvas.height * scale));
          const sCtx = smallerCanvas.getContext('2d');
          if (sCtx) {
            sCtx.drawImage(canvas, 0, 0, smallerCanvas.width, smallerCanvas.height);
            const smallerPng = smallerCanvas.toDataURL('image/png');
            // Untuk tanda tangan, selalu pertahankan format PNG agar tetap transparan
            dataUrl = options.makeTransparent || smallerPng.length <= 220000
              ? smallerPng
              : smallerCanvas.toDataURL('image/jpeg', 0.82);
          }
        }

        resolve(dataUrl);
      } catch (err) {
        console.warn('Canvas compress error, falling back to FileReader:', err);
        URL.revokeObjectURL(objectUrl);
        readFileAsDataUrl(file).then(resolve);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      readFileAsDataUrl(file).then(resolve);
    };

    img.src = objectUrl;
  });

export const uploadAsset = async (file: File, _settings: HotelSettings, folder: string): Promise<string | null> => {
  if (!file.type.startsWith('image/')) {
    throw new Error('File harus berupa gambar (PNG, JPG, WEBP, dll).');
  }
  const isSignature = folder === 'signature';
  const maxDim = isSignature ? 520 : 420;
  return await compressImageFile(file, maxDim, { makeTransparent: isSignature });
};

// --- Settings Functions ---
export const fetchSettingsFromFirebase = async (
  category: string,
  forceRefresh = false
): Promise<HotelSettings | null> => {
  const profileId = category === 'villa' ? 'villa_profile' : 'hotel_profile';
  const cachedMem = memorySettings.get(profileId);
  if (!forceRefresh && cachedMem && Date.now() - cachedMem.fetchedAt < READ_TTL_MS) {
    return cachedMem.data;
  }

  try {
    const settingsRef = doc(db, 'settings', profileId);
    const snap = await getDoc(settingsRef);

    if (snap.exists()) {
      const data = snap.data() as HotelSettings;
      memorySettings.set(profileId, { data, fetchedAt: Date.now() });
      writeLocalCache(`${CACHE_KEYS.settingsPrefix}${profileId}`, data);
      return data;
    }
    return readLocalCache<HotelSettings>(`${CACHE_KEYS.settingsPrefix}${profileId}`);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      notifyQuotaExceeded(err);
    } else {
      console.error("Fetch Settings from Firebase Error:", err);
    }
    return cachedMem?.data || readLocalCache<HotelSettings>(`${CACHE_KEYS.settingsPrefix}${profileId}`);
  }
};

export const saveSettingsToFirebase = async (category: string, hotelSettings: HotelSettings): Promise<boolean> => {
  const profileId = category === 'villa' ? 'villa_profile' : 'hotel_profile';
  const payload = {
    ...hotelSettings,
    updated_at: new Date().toISOString()
  };
  try {
    const settingsRef = doc(db, 'settings', profileId);
    await setDoc(settingsRef, payload, { merge: true });
    memorySettings.set(profileId, { data: hotelSettings, fetchedAt: Date.now() });
    writeLocalCache(`${CACHE_KEYS.settingsPrefix}${profileId}`, hotelSettings);
    return true;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      notifyQuotaExceeded(err);
    } else {
      console.error("Save Settings to Firebase Error:", err);
    }
    return false;
  }
};

// --- Invoices Functions ---
export const fetchInvoicesFromFirebase = async (forceRefresh = false): Promise<Invoice[]> => {
  if (!forceRefresh && memoryInvoices && Date.now() - memoryInvoices.fetchedAt < READ_TTL_MS) {
    return memoryInvoices.data;
  }
  if (!forceRefresh && inFlightInvoices) {
    return inFlightInvoices;
  }

  inFlightInvoices = (async () => {
    try {
      const invoicesCol = collection(db, 'invoices');
      const q = query(invoicesCol, orderBy('date', 'desc'), limit(500));
      const snap = await getDocs(q);
      const list: Invoice[] = [];
      snap.forEach(docSnap => {
        const data = docSnap.data() as Invoice;
        list.push({
          ...data,
          id: docSnap.id,
          category: data.category || 'hotel'
        });
      });
      memoryInvoices = { data: list, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.invoices, list);
      return list;
    } catch (err: any) {
      if (isQuotaExceededError(err)) {
        notifyQuotaExceeded(err);
        const cached = memoryInvoices?.data || readLocalCache<Invoice[]>(CACHE_KEYS.invoices);
        return cached || [];
      }

      console.error("Fetch Invoices from Firebase Error:", err);
      // Fallback hanya jika error bukan kuota / permission (mis. index belum ada)
      if (err?.code === 'failed-precondition') {
        try {
          const invoicesCol = collection(db, 'invoices');
          const snap = await getDocs(query(invoicesCol, limit(500)));
          const list: Invoice[] = [];
          snap.forEach(docSnap => {
            const data = docSnap.data() as Invoice;
            list.push({
              ...data,
              id: docSnap.id,
              category: data.category || 'hotel'
            });
          });
          list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          memoryInvoices = { data: list, fetchedAt: Date.now() };
          writeLocalCache(CACHE_KEYS.invoices, list);
          return list;
        } catch (fallbackErr) {
          if (isQuotaExceededError(fallbackErr)) {
            notifyQuotaExceeded(fallbackErr);
          } else {
            console.error("Fetch Invoices Fallback Error:", fallbackErr);
          }
        }
      }

      const cached = memoryInvoices?.data || readLocalCache<Invoice[]>(CACHE_KEYS.invoices);
      return cached || [];
    } finally {
      inFlightInvoices = null;
    }
  })();

  return inFlightInvoices;
};

export const upsertInvoiceToFirebase = async (invoice: Invoice): Promise<boolean> => {
  try {
    const invoiceRef = doc(db, 'invoices', invoice.id);
    await setDoc(invoiceRef, {
      ...invoice,
      updated_at: new Date().toISOString()
    }, { merge: true });

    if (memoryInvoices) {
      const idx = memoryInvoices.data.findIndex(inv => inv.id === invoice.id);
      const next = idx >= 0
        ? memoryInvoices.data.map(inv => (inv.id === invoice.id ? invoice : inv))
        : [invoice, ...memoryInvoices.data];
      memoryInvoices = { data: next, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.invoices, next);
    }
    return true;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      notifyQuotaExceeded(err);
    } else {
      console.error("Upsert Invoice to Firebase Error:", err);
    }
    return false;
  }
};

export const batchUpsertInvoicesToFirebase = async (
  invoicesToSave: Invoice[],
  onProgress?: (done: number, total: number) => void
): Promise<{ successCount: number; failedCount: number; quotaExceeded: boolean }> => {
  const total = invoicesToSave.length;
  if (total === 0) return { successCount: 0, failedCount: 0, quotaExceeded: false };

  let successCount = 0;
  let failedCount = 0;
  let quotaExceeded = false;
  const nowIso = new Date().toISOString();
  const CHUNK_SIZE = 400;

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = invoicesToSave.slice(i, i + CHUNK_SIZE);
    try {
      const batch = writeBatch(db);
      chunk.forEach((inv) => {
        const invoiceRef = doc(db, 'invoices', inv.id);
        batch.set(
          invoiceRef,
          {
            ...inv,
            updated_at: nowIso,
          },
          { merge: true }
        );
      });
      await batch.commit();
      successCount += chunk.length;
      onProgress?.(Math.min(total, successCount), total);
    } catch (err) {
      if (isQuotaExceededError(err)) {
        notifyQuotaExceeded(err);
        quotaExceeded = true;
      } else {
        console.error('Batch Upsert Invoices Error:', err);
      }
      failedCount += chunk.length;
      break;
    }
  }

  if (successCount > 0) {
    const existingList = memoryInvoices?.data || readLocalCache<Invoice[]>(CACHE_KEYS.invoices) || [];
    const mergedMap = new Map<string, Invoice>();
    existingList.forEach((inv) => mergedMap.set(inv.id, inv));
    invoicesToSave.slice(0, successCount).forEach((inv) => mergedMap.set(inv.id, inv));
    const mergedList = Array.from(mergedMap.values()).sort((a, b) =>
      (b.date || '').localeCompare(a.date || '')
    );
    memoryInvoices = { data: mergedList, fetchedAt: Date.now() };
    writeLocalCache(CACHE_KEYS.invoices, mergedList);
  }

  return { successCount, failedCount, quotaExceeded };
};

export const deleteInvoiceFromFirebase = async (invoiceId: string): Promise<boolean> => {
  try {
    const invoiceRef = doc(db, 'invoices', invoiceId);
    await deleteDoc(invoiceRef);

    if (memoryInvoices) {
      const next = memoryInvoices.data.filter(inv => inv.id !== invoiceId);
      memoryInvoices = { data: next, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.invoices, next);
    }
    return true;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      notifyQuotaExceeded(err);
    } else {
      console.error("Delete Invoice from Firebase Error:", err);
    }
    return false;
  }
};

// --- Migration Tool: Clone from Supabase to Firebase ---
export const cloneSupabaseToFirebase = async (
  supabaseUrl: string, 
  supabaseAnonKey: string,
  onProgress?: (status: string) => void
): Promise<{ success: boolean; message: string; count: { invoices: number; profiles: number } }> => {
  try {
    onProgress?.("Menghubungkan ke Supabase...");
    const { createClient } = await import('@supabase/supabase-js');
    const supabaseClient = createClient(supabaseUrl, supabaseAnonKey);

    // 1. Clone Settings
    onProgress?.("Menyalin pengaturan Hotel & Villa...");
    const { data: settingsData } = await supabaseClient.from('settings').select('*');
    if (settingsData && settingsData.length > 0) {
      for (const item of settingsData) {
        if (item.id && item.data) {
          const docRef = doc(db, 'settings', item.id);
          await setDoc(docRef, item.data, { merge: true });
        }
      }
    }

    // 2. Clone Invoices
    onProgress?.("Mengambil data tagihan/invoices dari Supabase...");
    const { data: invoicesData, error: invErr } = await supabaseClient.from('invoices').select('*');
    if (invErr) {
      console.warn("Supabase fetch invoices warning:", invErr);
    }
    let invoiceCount = 0;
    if (invoicesData && invoicesData.length > 0) {
      for (const row of invoicesData) {
        const inv = row.data as Invoice;
        const targetId = row.id || inv?.id;
        if (targetId && inv) {
          const docRef = doc(db, 'invoices', targetId);
          await setDoc(docRef, {
            ...inv,
            id: targetId,
            category: inv.category || 'hotel',
            updated_at: row.updated_at || new Date().toISOString()
          }, { merge: true });
          invoiceCount++;
        }
      }
    }

    // 3. Clone Akun / Profiles
    onProgress?.("Menyalin data akun pengguna...");
    const { data: akunData, error: akunErr } = await supabaseClient.from('akun').select('*');
    if (akunErr) {
      console.warn("Supabase fetch akun warning:", akunErr);
    }
    let profileCount = 0;
    if (akunData && akunData.length > 0) {
      for (const user of akunData) {
        if (user.id) {
          const docRef = doc(db, 'users', user.id);
          await setDoc(docRef, user, { merge: true });
          profileCount++;
        }
      }
    }

    onProgress?.("Migrasi selesai!");
    return {
      success: true,
      message: `Berhasil migrasi ${invoiceCount} invoices dan ${profileCount} akun ke Firebase!`,
      count: { invoices: invoiceCount, profiles: profileCount }
    };
  } catch (err: any) {
    console.error("Migration error:", err);
    return {
      success: false,
      message: `Gagal migrasi: ${err.message || 'Terjadi kesalahan'}`,
      count: { invoices: 0, profiles: 0 }
    };
  }
};
