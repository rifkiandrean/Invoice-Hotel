import { createClient, SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import { Invoice, HotelSettings, UserProfile, UserRole, BannerSlide, RoomUnit, RoomReservation } from '../types';
import { HOTEL_INFO } from '../constants';
import firebaseConfig from '../firebase-applet-config.json';

// --- Supabase Client Initialization ---
const envUrl = (import.meta as any).env?.VITE_SUPABASE_URL as string | undefined;
const envAnonKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY as string | undefined;

export const activeSupabaseUrl = (envUrl && envUrl.trim()) || HOTEL_INFO.supabaseUrl;
const activeAnonKey = (envAnonKey && envAnonKey.trim()) || HOTEL_INFO.supabaseAnonKey;

// Nonaktifkan autoRefreshToken / persistSession Supabase GoTrue karena autentikasi menggunakan Google Sign-In,
// sehingga tidak memicu error background fetch (AuthRetryableFetchError).
export const supabase: SupabaseClient = createClient(activeSupabaseUrl, activeAnonKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false
  }
});

export const getSupabaseClient = (settings?: HotelSettings): SupabaseClient => {
  if (settings?.supabaseUrl && settings?.supabaseAnonKey && settings.supabaseUrl !== activeSupabaseUrl) {
    return createClient(settings.supabaseUrl, settings.supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false
      }
    });
  }
  return supabase;
};

// --- Firebase Auth ONLY (Google Sign-In; ZERO Firestore database reads/writes) ---
const firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(firebaseApp);

// --- Local Cache Helpers (Cadangan Lokal Otomatis & Migrasi Cache Sebelumnya) ---
const CACHE_KEYS = {
  invoices: 'hotelflow_supabase_cache_invoices_v1',
  profiles: 'hotelflow_supabase_cache_profiles_v1',
  profilePrefix: 'hotelflow_supabase_cache_profile_v1_',
  settingsPrefix: 'hotelflow_supabase_cache_settings_v1_',
  banners: 'hotelflow_supabase_cache_banners_v1',
  rooms: 'hotelflow_supabase_cache_rooms_v1',
  reservations: 'hotelflow_supabase_cache_reservations_v1',
  userMeta: 'hotelflow_supabase_cache_user_meta_v1'
};

const LEGACY_CACHE_KEYS = {
  invoices: 'hotelflow_cache_invoices_v1',
  profiles: 'hotelflow_cache_profiles_v1',
  profilePrefix: 'hotelflow_cache_profile_v1_',
  settingsPrefix: 'hotelflow_cache_settings_v1_'
};

const READ_TTL_MS = 60 * 1000;
const NETWORK_COOLDOWN_MS = 60 * 1000;
const USER_META_SETTINGS_ID = 'user_profiles_meta';
const DASHBOARD_BANNERS_SETTINGS_ID = 'dashboard_banners';
const ROOMS_INVENTORY_SETTINGS_ID = 'hotel_rooms_inventory';
const RESERVATIONS_SETTINGS_ID = 'hotel_reservations';

export const SUPABASE_SETUP_SQL = `CREATE TABLE IF NOT EXISTS public.akun (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'receptionist',
  "fullName" TEXT,
  "photoURL" TEXT,
  subscription_status TEXT DEFAULT 'active',
  payment_status TEXT DEFAULT 'paid',
  subscription_end_date TEXT,
  grace_period_days INTEGER DEFAULT 3,
  billing_cycle TEXT,
  session_duration_hours INTEGER DEFAULT 24,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.settings (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.invoices (
  id TEXT PRIMARY KEY,
  invoice_number TEXT NOT NULL,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.kamar (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'hotel',
  room_number TEXT NOT NULL,
  room_type TEXT,
  default_rate NUMERIC DEFAULT 0,
  status TEXT DEFAULT 'available',
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_updated_at ON public.invoices (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_number ON public.invoices (invoice_number);
CREATE INDEX IF NOT EXISTS idx_kamar_category_number ON public.kamar (category, room_number);

ALTER TABLE public.akun ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kamar ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow app access akun" ON public.akun;
CREATE POLICY "Allow app access akun" ON public.akun FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow app access settings" ON public.settings;
CREATE POLICY "Allow app access settings" ON public.settings FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow app access invoices" ON public.invoices;
CREATE POLICY "Allow app access invoices" ON public.invoices FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow app access kamar" ON public.kamar;
CREATE POLICY "Allow app access kamar" ON public.kamar FOR ALL USING (true) WITH CHECK (true);`;

let memoryInvoices: { data: Invoice[]; fetchedAt: number } | null = null;
let memoryProfiles: { data: UserProfile[]; fetchedAt: number } | null = null;
let memoryBanners: { data: BannerSlide[]; fetchedAt: number } | null = null;
let memoryRooms: { data: RoomUnit[]; fetchedAt: number } | null = null;
let memoryReservations: { data: RoomReservation[]; fetchedAt: number } | null = null;
const memorySettings = new Map<string, { data: HotelSettings; fetchedAt: number }>();
const memoryUserProfiles = new Map<string, { data: UserProfile; fetchedAt: number }>();

let inFlightInvoices: Promise<Invoice[]> | null = null;
let inFlightProfiles: Promise<UserProfile[]> | null = null;

let lastNetworkFailureAt = 0;
let networkNoticeSent = false;
const dbErrorListeners = new Set<(message: string) => void>();

export type RealtimeSyncTopic =
  | 'invoices'
  | 'hotel_settings'
  | 'villa_settings'
  | 'banners'
  | 'rooms'
  | 'reservations'
  | 'profiles';

export interface SupabaseRealtimeCallbacks {
  onInvoicesChanged: () => void;
  onSettingsChanged: (category: 'hotel' | 'villa') => void;
  onBannersChanged: () => void;
  onRoomsChanged: () => void;
  onReservationsChanged: () => void;
  onProfilesChanged: () => void;
}

const REALTIME_CLIENT_ID = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
const lastLocalWriteAt: Partial<Record<RealtimeSyncTopic, number>> = {};
let activeRealtimeChannel: RealtimeChannel | null = null;
let isRealtimeSubscribed = false;

const markLocalWrite = (topic: RealtimeSyncTopic) => {
  lastLocalWriteAt[topic] = Date.now();
};

const isRecentLocalWrite = (topic: RealtimeSyncTopic, windowMs = 2500): boolean => {
  const ts = lastLocalWriteAt[topic];
  return typeof ts === 'number' && Date.now() - ts < windowMs;
};

const broadcastRealtimeSync = (topic: RealtimeSyncTopic) => {
  markLocalWrite(topic);
  if (!activeRealtimeChannel || !isRealtimeSubscribed) return;
  try {
    void activeRealtimeChannel.send({
      type: 'broadcast',
      event: 'entity_sync',
      payload: {
        topic,
        clientId: REALTIME_CLIENT_ID,
        ts: Date.now()
      }
    });
  } catch {
    // Abaikan jika kanal sedang reconnect
  }
};

const invalidateMemoryByTopic = (topic: RealtimeSyncTopic) => {
  switch (topic) {
    case 'invoices':
      memoryInvoices = null;
      break;
    case 'hotel_settings':
      memorySettings.delete('hotel_profile');
      break;
    case 'villa_settings':
      memorySettings.delete('villa_profile');
      break;
    case 'banners':
      memoryBanners = null;
      break;
    case 'rooms':
      memoryRooms = null;
      break;
    case 'reservations':
      memoryReservations = null;
      break;
    case 'profiles':
      memoryProfiles = null;
      memoryUserProfiles.clear();
      break;
  }
};

export const subscribeToSupabaseRealtime = (
  callbacks: SupabaseRealtimeCallbacks
): (() => void) => {
  if (activeRealtimeChannel) {
    try {
      void supabase.removeChannel(activeRealtimeChannel);
    } catch {
      // Abaikan
    }
    activeRealtimeChannel = null;
    isRealtimeSubscribed = false;
  }

  const dispatchTopic = (topic: RealtimeSyncTopic, checkLocalWindow: boolean) => {
    if (checkLocalWindow && isRecentLocalWrite(topic)) return;
    invalidateMemoryByTopic(topic);
    switch (topic) {
      case 'invoices':
        callbacks.onInvoicesChanged();
        break;
      case 'hotel_settings':
        callbacks.onSettingsChanged('hotel');
        break;
      case 'villa_settings':
        callbacks.onSettingsChanged('villa');
        break;
      case 'banners':
        callbacks.onBannersChanged();
        break;
      case 'rooms':
        callbacks.onRoomsChanged();
        break;
      case 'reservations':
        callbacks.onReservationsChanged();
        break;
      case 'profiles':
        callbacks.onProfilesChanged();
        break;
    }
  };

  const channel = supabase
    .channel('hotelflow-realtime-sync', {
      config: { broadcast: { self: false } }
    })
    .on('broadcast', { event: 'entity_sync' }, ({ payload }) => {
      if (!payload || payload.clientId === REALTIME_CLIENT_ID) return;
      const topic = payload.topic as RealtimeSyncTopic | undefined;
      if (topic) dispatchTopic(topic, false);
    })
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'invoices' },
      () => dispatchTopic('invoices', true)
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'settings' },
      (payload) => {
        const recordId = String((payload.new as any)?.id || (payload.old as any)?.id || '');
        if (recordId === 'hotel_profile') dispatchTopic('hotel_settings', true);
        else if (recordId === 'villa_profile') dispatchTopic('villa_settings', true);
        else if (recordId === DASHBOARD_BANNERS_SETTINGS_ID) dispatchTopic('banners', true);
        else if (recordId === ROOMS_INVENTORY_SETTINGS_ID || recordId.startsWith('kamar_')) dispatchTopic('rooms', true);
        else if (recordId === RESERVATIONS_SETTINGS_ID) dispatchTopic('reservations', true);
        else if (recordId === USER_META_SETTINGS_ID) dispatchTopic('profiles', true);
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'kamar' },
      () => dispatchTopic('rooms', true)
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'akun' },
      () => dispatchTopic('profiles', true)
    )
    .subscribe((status) => {
      isRealtimeSubscribed = status === 'SUBSCRIBED';
    });

  activeRealtimeChannel = channel;

  return () => {
    isRealtimeSubscribed = false;
    if (activeRealtimeChannel === channel) {
      activeRealtimeChannel = null;
    }
    try {
      void supabase.removeChannel(channel);
    } catch {
      // Abaikan saat unmount
    }
  };
};

export const onDatabaseError = (callback: (message: string) => void) => {
  dbErrorListeners.add(callback);
  return () => {
    dbErrorListeners.delete(callback);
  };
};

const isNetworkFetchError = (err: unknown): boolean => {
  const msg = String((err as any)?.message || err || '');
  return (
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError') ||
    msg.includes('fetch failed') ||
    msg.includes('ERR_NAME_NOT_RESOLVED') ||
    msg.includes('Load failed')
  );
};

const isWithinNetworkCooldown = (): boolean =>
  lastNetworkFailureAt > 0 && Date.now() - lastNetworkFailureAt < NETWORK_COOLDOWN_MS;

const markSupabaseSuccess = () => {
  lastNetworkFailureAt = 0;
  networkNoticeSent = false;
};

export const resetSupabaseCooldown = () => {
  lastNetworkFailureAt = 0;
  networkNoticeSent = false;
  memoryInvoices = null;
  memoryProfiles = null;
  memoryBanners = null;
  memoryRooms = null;
  memoryReservations = null;
  memorySettings.clear();
  memoryUserProfiles.clear();
};

const isMissingSchemaError = (err: unknown): boolean => {
  const code = String((err as any)?.code || '');
  const msg = String((err as any)?.message || err || '');
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  );
};

const handleSupabaseFailure = (context: string, err: unknown) => {
  if (isNetworkFetchError(err)) {
    lastNetworkFailureAt = Date.now();
    if (!networkNoticeSent) {
      networkNoticeSent = true;
      console.warn(
        `Supabase host (${activeSupabaseUrl}) tidak dapat dijangkau. Aplikasi beralih ke penyimpanan lokal sementara.`
      );
      dbErrorListeners.forEach((cb) =>
        cb(
          `Server Supabase (${activeSupabaseUrl}) tidak dapat dijangkau. Data sementara disimpan di browser lokal.`
        )
      );
    }
    return;
  }

  if (isMissingSchemaError(err)) {
    lastNetworkFailureAt = Date.now();
    if (!networkNoticeSent) {
      networkNoticeSent = true;
      console.warn('Tabel Supabase (akun, settings, invoices) belum dibuat di proyek baru.');
      dbErrorListeners.forEach((cb) =>
        cb(
          'Tabel database (akun, settings, invoices) belum dibuat di Supabase baru Anda. Klik "Salin SQL Tabel" lalu jalankan di Supabase SQL Editor, setelah itu klik "Coba Hubungkan Ulang".'
        )
      );
    }
    return;
  }

  console.error(`${context}:`, err);
  const msg = err instanceof Error ? err.message : String((err as any)?.message || err || 'Database error');
  dbErrorListeners.forEach((cb) => cb(msg));
};

const readLocalCache = <T>(key: string, legacyKey?: string): T | null => {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
    if (legacyKey) {
      const legacyRaw = localStorage.getItem(legacyKey);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as T;
        localStorage.setItem(key, legacyRaw);
        return parsed;
      }
    }
    return null;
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

const isValidUuid = (val: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

const toDeterministicUuid = (input: string): string => {
  if (isValidUuid(input)) return input;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (ch + 17), 0x27d4eb2f) >>> 0;
  }
  const hex =
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

// --- Metadata Tambahan Akun ---
type UserMetaMap = Record<string, Partial<UserProfile>>;

const fetchUserMetaMap = async (): Promise<UserMetaMap> => {
  const localMeta = readLocalCache<UserMetaMap>(CACHE_KEYS.userMeta) || {};
  if (isWithinNetworkCooldown()) return localMeta;

  try {
    const { data, error } = await supabase
      .from('settings')
      .select('data')
      .eq('id', USER_META_SETTINGS_ID)
      .maybeSingle();

    if (error) {
      if (isNetworkFetchError(error) || isMissingSchemaError(error)) {
        handleSupabaseFailure('Fetch User Meta', error);
      }
      return localMeta;
    }
    markSupabaseSuccess();
    const map = (data?.data as UserMetaMap) || localMeta;
    writeLocalCache(CACHE_KEYS.userMeta, map);
    return map;
  } catch (err) {
    if (isNetworkFetchError(err) || isMissingSchemaError(err)) {
      handleSupabaseFailure('Fetch User Meta', err);
    }
    return localMeta;
  }
};

const saveUserMetaEntry = async (profile: UserProfile): Promise<void> => {
  const emailKey = (profile.email || '').trim().toLowerCase();
  if (!emailKey) return;
  try {
    const current = readLocalCache<UserMetaMap>(CACHE_KEYS.userMeta) || {};
    const updated: UserMetaMap = {
      ...current,
      [emailKey]: {
        ...(current[emailKey] || {}),
        role: profile.role,
        fullName: profile.fullName,
        photoURL: profile.photoURL,
        subscription_status: profile.subscription_status,
        payment_status: profile.payment_status,
        subscription_end_date: profile.subscription_end_date,
        grace_period_days: profile.grace_period_days,
        billing_cycle: profile.billing_cycle,
        session_duration_hours: profile.session_duration_hours,
        updated_at: profile.updated_at || new Date().toISOString()
      }
    };
    writeLocalCache(CACHE_KEYS.userMeta, updated);

    await supabase.from('settings').upsert(
      {
        id: USER_META_SETTINGS_ID,
        data: updated,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'id' }
    );
  } catch {
    // Abaikan jika gagal
  }
};

const removeUserMetaEntry = async (email?: string): Promise<void> => {
  const emailKey = (email || '').trim().toLowerCase();
  if (!emailKey) return;
  try {
    const current = readLocalCache<UserMetaMap>(CACHE_KEYS.userMeta) || {};
    if (emailKey in current) {
      delete current[emailKey];
      writeLocalCache(CACHE_KEYS.userMeta, current);

      await supabase.from('settings').upsert(
        {
          id: USER_META_SETTINGS_ID,
          data: current,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'id' }
      );
    }
  } catch {
    // Abaikan
  }
};

const mergeProfileWithMeta = (row: any, metaMap: UserMetaMap): UserProfile => {
  const emailKey = String(row?.email || '').trim().toLowerCase();
  const meta = metaMap[emailKey] || {};
  return {
    ...meta,
    ...row,
    id: String(row.id),
    email: String(row.email || ''),
    role: (row.role || meta.role || 'receptionist') as UserRole,
    session_duration_hours: row.session_duration_hours ?? meta.session_duration_hours ?? 24,
    subscription_status: row.subscription_status || meta.subscription_status || 'active',
    payment_status: row.payment_status || meta.payment_status || 'paid',
    subscription_end_date: row.subscription_end_date || meta.subscription_end_date,
    grace_period_days: row.grace_period_days ?? meta.grace_period_days,
    billing_cycle: row.billing_cycle || meta.billing_cycle,
    fullName: row.fullName || meta.fullName,
    photoURL: row.photoURL || meta.photoURL
  };
};

// --- Auth Functions (Google Login via Firebase Auth) ---
export const signInWithGoogle = async () => {
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await signInWithPopup(auth, provider);
    const user = result.user;

    if (user) {
      const { profile } = await getCurrentUserProfileWithStatus(user.uid, false, user.email);
      if (!profile) {
        const isMaster = user.email?.toLowerCase() === 'rifkiandrean@gmail.com';
        await upsertProfile({
          id: user.uid,
          email: user.email || '',
          fullName: user.displayName || '',
          photoURL: user.photoURL || undefined,
          role: isMaster ? 'super-admin' : 'receptionist',
          subscription_status: 'active',
          session_duration_hours: 24,
          updated_at: new Date().toISOString()
        });
      }
    }
    return { data: { user }, error: null };
  } catch (err: any) {
    console.error('Google Sign-In Error:', err);
    return { data: null, error: err };
  }
};

export const signUpNewUser = async (email: string, _pass: string, role: UserRole) => {
  const emailLower = email.trim().toLowerCase();
  const tempId = `google_${emailLower.replace(/[^a-zA-Z0-9]/g, '_')}`;
  return await upsertProfile({
    id: tempId,
    email: emailLower,
    role,
    subscription_status: 'active',
    session_duration_hours: 24,
    updated_at: new Date().toISOString()
  });
};

export const signOut = async () => {
  memoryInvoices = null;
  memoryProfiles = null;
  memoryBanners = null;
  memoryRooms = null;
  memoryReservations = null;
  memorySettings.clear();
  memoryUserProfiles.clear();
  return await firebaseSignOut(auth);
};

export const onAuthStateChange = (
  callback: (
    session: {
      user: { id: string; email?: string | null; displayName?: string | null; photoURL?: string | null };
    } | null
  ) => void
) => {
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

// --- User Profile Functions (Tabel `akun` Supabase + Fallback Lokal) ---
export const fetchProfiles = async (forceRefresh = false): Promise<UserProfile[]> => {
  if (!forceRefresh && memoryProfiles && Date.now() - memoryProfiles.fetchedAt < READ_TTL_MS) {
    return memoryProfiles.data;
  }
  if (!forceRefresh && isWithinNetworkCooldown()) {
    return (
      memoryProfiles?.data ||
      readLocalCache<UserProfile[]>(CACHE_KEYS.profiles, LEGACY_CACHE_KEYS.profiles) ||
      []
    );
  }
  if (!forceRefresh && inFlightProfiles) {
    return inFlightProfiles;
  }

  inFlightProfiles = (async () => {
    try {
      const [{ data, error }, metaMap] = await Promise.all([
        supabase.from('akun').select('*').order('updated_at', { ascending: false }),
        fetchUserMetaMap()
      ]);

      if (error) throw error;

      markSupabaseSuccess();
      const list: UserProfile[] = (data || []).map((row) => mergeProfileWithMeta(row, metaMap));
      memoryProfiles = { data: list, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.profiles, list);
      return list;
    } catch (err) {
      handleSupabaseFailure('Fetch Profiles (Supabase) Error', err);
      const cached =
        memoryProfiles?.data ||
        readLocalCache<UserProfile[]>(CACHE_KEYS.profiles, LEGACY_CACHE_KEYS.profiles);
      return cached || [];
    } finally {
      inFlightProfiles = null;
    }
  })();

  return inFlightProfiles;
};

const updateLocalProfileCaches = (merged: UserProfile, lookupId?: string) => {
  memoryUserProfiles.set(merged.id, { data: merged, fetchedAt: Date.now() });
  writeLocalCache(`${CACHE_KEYS.profilePrefix}${merged.id}`, merged);
  if (lookupId && lookupId !== merged.id) {
    memoryUserProfiles.set(lookupId, { data: merged, fetchedAt: Date.now() });
    writeLocalCache(`${CACHE_KEYS.profilePrefix}${lookupId}`, merged);
  }

  const existingProfiles =
    memoryProfiles?.data ||
    readLocalCache<UserProfile[]>(CACHE_KEYS.profiles, LEGACY_CACHE_KEYS.profiles) ||
    [];
  const idx = existingProfiles.findIndex(
    (p) => p.id === merged.id || p.email.toLowerCase() === merged.email.toLowerCase()
  );
  const next =
    idx >= 0
      ? existingProfiles.map((p, i) => (i === idx ? merged : p))
      : [...existingProfiles, merged];
  memoryProfiles = { data: next, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.profiles, next);
};

export const upsertProfile = async (profile: UserProfile) => {
  const nowIso = new Date().toISOString();
  const fullPayload: UserProfile = {
    ...profile,
    email: (profile.email || '').trim().toLowerCase(),
    updated_at: nowIso
  };

  await saveUserMetaEntry(fullPayload);
  updateLocalProfileCaches(fullPayload, profile.id);

  let dbPayload: Record<string, any> = { ...fullPayload };
  let lastError: any = null;

  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const { data, error } = await supabase
        .from('akun')
        .upsert(dbPayload, { onConflict: 'id' })
        .select()
        .maybeSingle();

      if (!error) {
        markSupabaseSuccess();
        const merged = mergeProfileWithMeta(data || dbPayload, {
          [fullPayload.email]: fullPayload
        });
        updateLocalProfileCaches(merged, profile.id);
        broadcastRealtimeSync('profiles');
        return { data: merged, error: null };
      }

      lastError = error;
      const msg = String(error.message || '');

      if (isNetworkFetchError(error)) {
        handleSupabaseFailure('Supabase upsertProfile Error', error);
        return { data: fullPayload, error: null };
      }

      if (error.code === '22P02' || msg.includes('invalid input syntax for type uuid')) {
        dbPayload.id = toDeterministicUuid(String(dbPayload.id));
        continue;
      }

      const missingColMatch =
        msg.match(/Could not find the '([^']+)' column/i) ||
        msg.match(/column "([^"]+)" of relation/i);
      if (missingColMatch && missingColMatch[1] && missingColMatch[1] in dbPayload) {
        const missingCol = missingColMatch[1];
        if (!['id', 'email', 'role'].includes(missingCol)) {
          delete dbPayload[missingCol];
          continue;
        }
      }

      break;
    } catch (err: any) {
      lastError = err;
      if (isNetworkFetchError(err)) {
        handleSupabaseFailure('Supabase upsertProfile Error', err);
        return { data: fullPayload, error: null };
      }
      break;
    }
  }

  handleSupabaseFailure('Supabase upsertProfile Error', lastError);
  return { data: null, error: lastError };
};

export const getCurrentUserProfileWithStatus = async (
  userId: string,
  forceRefresh = false,
  email?: string | null
): Promise<{ profile: UserProfile | null; quotaExceeded: boolean }> => {
  if (!forceRefresh) {
    const cachedMem = memoryUserProfiles.get(userId);
    if (cachedMem && Date.now() - cachedMem.fetchedAt < READ_TTL_MS) {
      return { profile: cachedMem.data, quotaExceeded: false };
    }
  }

  const localCached =
    memoryUserProfiles.get(userId)?.data ||
    readLocalCache<UserProfile>(
      `${CACHE_KEYS.profilePrefix}${userId}`,
      `${LEGACY_CACHE_KEYS.profilePrefix}${userId}`
    );

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return { profile: localCached || null, quotaExceeded: false };
  }

  try {
    const metaMap = await fetchUserMetaMap();
    const candidateIds = Array.from(new Set([userId, toDeterministicUuid(userId)]));

    for (const candidateId of candidateIds) {
      const { data, error } = await supabase
        .from('akun')
        .select('*')
        .eq('id', candidateId)
        .maybeSingle();

      if (error && isNetworkFetchError(error)) {
        throw error;
      }

      if (!error && data) {
        markSupabaseSuccess();
        const merged = mergeProfileWithMeta(data, metaMap);
        updateLocalProfileCaches(merged, userId);
        return { profile: merged, quotaExceeded: false };
      }
    }

    if (email) {
      const { data, error } = await supabase
        .from('akun')
        .select('*')
        .ilike('email', email.trim())
        .maybeSingle();

      if (error && isNetworkFetchError(error)) {
        throw error;
      }

      if (!error && data) {
        markSupabaseSuccess();
        const merged = mergeProfileWithMeta(data, metaMap);
        updateLocalProfileCaches(merged, userId);
        return { profile: merged, quotaExceeded: false };
      }
    }

    return { profile: localCached || null, quotaExceeded: false };
  } catch (err) {
    handleSupabaseFailure('getCurrentUserProfile Error', err);
    return { profile: localCached || null, quotaExceeded: false };
  }
};

export const getCurrentUserProfile = async (userId: string): Promise<UserProfile | null> => {
  const { profile } = await getCurrentUserProfileWithStatus(userId);
  return profile;
};

export const deleteProfile = async (userId: string, email?: string): Promise<boolean> => {
  let targetEmail = email;
  if (!targetEmail && memoryProfiles) {
    targetEmail = memoryProfiles.data.find((p) => p.id === userId)?.email;
  }

  await removeUserMetaEntry(targetEmail);
  memoryUserProfiles.delete(userId);
  const currentList =
    memoryProfiles?.data ||
    readLocalCache<UserProfile[]>(CACHE_KEYS.profiles, LEGACY_CACHE_KEYS.profiles) ||
    [];
  const next = currentList.filter((p) => p.id !== userId);
  memoryProfiles = { data: next, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.profiles, next);

  try {
    const { error } = await supabase.from('akun').delete().eq('id', userId);
    if (error && isNetworkFetchError(error)) {
      handleSupabaseFailure('deleteProfile Error', error);
      return true;
    }
    if (error && error.code === '22P02') {
      const { error: uuidErr } = await supabase
        .from('akun')
        .delete()
        .eq('id', toDeterministicUuid(userId));
      if (uuidErr && !isNetworkFetchError(uuidErr)) throw uuidErr;
    } else if (error) {
      throw error;
    }
    markSupabaseSuccess();
    broadcastRealtimeSync('profiles');
    return true;
  } catch (err) {
    handleSupabaseFailure('deleteProfile Error', err);
    return isNetworkFetchError(err);
  }
};

// --- Asset Upload (Auto-transparan TTD & kompresi aman JSONB) ---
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

  let transparentCount = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 245) transparentCount++;
  }
  const alreadyTransparent = transparentCount > totalPixels * 0.02;

  if (!alreadyTransparent) {
    const borderLums: number[] = [];
    for (let x = 0; x < width; x++) {
      const topIdx = x * 4;
      const botIdx = ((height - 1) * width + x) * 4;
      borderLums.push(0.299 * data[topIdx] + 0.587 * data[topIdx + 1] + 0.114 * data[topIdx + 2]);
      borderLums.push(0.299 * data[botIdx] + 0.587 * data[botIdx + 1] + 0.114 * data[botIdx + 2]);
    }
    for (let y = 0; y < height; y++) {
      const leftIdx = y * width * 4;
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

      const isColoredInk = chroma >= 40 && lum < paperLum - 15;
      if (isColoredInk || lum <= opaqueCutoff) {
        data[i + 3] = 255;
      } else if (lum >= transparentCutoff && chroma < 40) {
        data[i + 3] = 0;
      } else {
        const ratio = Math.max(0, Math.min(1, (transparentCutoff - lum) / (transparentCutoff - opaqueCutoff)));
        const newAlpha = Math.round(ratio * 255);
        data[i + 3] = newAlpha;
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

        let dataUrl = canvas.toDataURL('image/png');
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
            dataUrl =
              options.makeTransparent || smallerPng.length <= 220000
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

export const uploadAsset = async (
  file: File,
  _settings: HotelSettings,
  folder: string
): Promise<string | null> => {
  if (!file.type.startsWith('image/')) {
    throw new Error('File harus berupa gambar (PNG, JPG, WEBP, dll).');
  }
  const isSignature = folder === 'signature';
  const maxDim = isSignature ? 520 : 420;
  return await compressImageFile(file, maxDim, { makeTransparent: isSignature });
};

// --- Settings Functions (Tabel `settings` Supabase + Fallback Lokal) ---
export interface SaveSettingsResult {
  success: boolean;
  savedLocally: boolean;
  error?: string;
  missingTable?: boolean;
}

const stripSupabaseCredentials = (settings: HotelSettings): HotelSettings => {
  const { supabaseUrl: _u, supabaseAnonKey: _k, ...rest } = settings;
  return rest as HotelSettings;
};

const formatSettingsSaveError = (err: unknown): string => {
  if (isMissingSchemaError(err)) {
    return 'Tabel "settings" belum dibuat di Supabase Anda. Klik "Salin SQL Tabel" lalu jalankan di Supabase SQL Editor.';
  }
  const code = String((err as any)?.code || '');
  const msg = String((err as any)?.message || err || '');
  if (code === '42501' || msg.toLowerCase().includes('row-level security') || msg.toLowerCase().includes('permission denied')) {
    return 'Izin akses tabel "settings" (RLS Policy) ditolak oleh Supabase. Jalankan ulang script SQL Policy di Supabase SQL Editor.';
  }
  if (isNetworkFetchError(err)) {
    return `Koneksi ke server Supabase (${activeSupabaseUrl}) gagal. Pengaturan baru tersimpan di browser lokal, silakan coba simpan ulang saat online.`;
  }
  return msg || 'Gagal menyimpan pengaturan ke Supabase.';
};

export const fetchSettingsFromSupabase = async (
  category: string,
  forceRefresh = false
): Promise<HotelSettings | null> => {
  const profileId = category === 'villa' ? 'villa_profile' : 'hotel_profile';
  const cachedMem = memorySettings.get(profileId);
  if (!forceRefresh && cachedMem && Date.now() - cachedMem.fetchedAt < READ_TTL_MS) {
    return cachedMem.data;
  }

  const rawLocalCached =
    cachedMem?.data ||
    readLocalCache<HotelSettings>(
      `${CACHE_KEYS.settingsPrefix}${profileId}`,
      `${LEGACY_CACHE_KEYS.settingsPrefix}${profileId}`
    );
  const localCached = rawLocalCached ? stripSupabaseCredentials(rawLocalCached) : null;

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return localCached;
  }

  try {
    const { data, error } = await supabase
      .from('settings')
      .select('data')
      .eq('id', profileId)
      .maybeSingle();

    if (error) throw error;

    markSupabaseSuccess();
    if (data?.data) {
      const parsed = stripSupabaseCredentials(data.data as HotelSettings);
      memorySettings.set(profileId, { data: parsed, fetchedAt: Date.now() });
      writeLocalCache(`${CACHE_KEYS.settingsPrefix}${profileId}`, parsed);
      return parsed;
    }

    return localCached;
  } catch (err) {
    handleSupabaseFailure('Fetch Settings (Supabase) Error', err);
    return localCached;
  }
};

export const saveSettingsToSupabaseWithStatus = async (
  category: string,
  hotelSettings: HotelSettings
): Promise<SaveSettingsResult> => {
  const profileId = category === 'villa' ? 'villa_profile' : 'hotel_profile';
  const nowIso = new Date().toISOString();
  const cleanSettings = stripSupabaseCredentials(hotelSettings);
  const payload = {
    ...cleanSettings,
    bankInfo: cleanSettings.bankInfo ?? '',
    updated_at: nowIso
  };

  // Selalu simpan ke cache lokal agar input pengguna (termasuk Nomor Rekening) tidak pernah hilang
  memorySettings.set(profileId, { data: cleanSettings, fetchedAt: Date.now() });
  writeLocalCache(`${CACHE_KEYS.settingsPrefix}${profileId}`, cleanSettings);

  try {
    let { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: profileId,
          data: payload,
          updated_at: nowIso
        },
        { onConflict: 'id' }
      )
      .select('id')
      .maybeSingle();

    // Fallback jika tabel `settings` dibuat tanpa kolom `updated_at`
    if (
      error &&
      (String(error.message || '').includes("Could not find the 'updated_at' column") ||
        String(error.message || '').includes('column "updated_at"'))
    ) {
      const retry = await supabase
        .from('settings')
        .upsert(
          {
            id: profileId,
            data: payload
          },
          { onConflict: 'id' }
        )
        .select('id')
        .maybeSingle();
      error = retry.error;
    }

    if (error) throw error;

    markSupabaseSuccess();
    memorySettings.set(profileId, { data: cleanSettings, fetchedAt: Date.now() });
    writeLocalCache(`${CACHE_KEYS.settingsPrefix}${profileId}`, cleanSettings);
    broadcastRealtimeSync(category === 'villa' ? 'villa_settings' : 'hotel_settings');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Save Settings (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

export const saveSettingsToSupabase = async (
  category: string,
  hotelSettings: HotelSettings
): Promise<boolean> => {
  const res = await saveSettingsToSupabaseWithStatus(category, hotelSettings);
  return res.success;
};

// --- Dashboard Banner Slider Functions (Tabel `settings` id = 'dashboard_banners') ---
const normalizeBannerSlides = (raw: unknown): BannerSlide[] | null => {
  const candidate = Array.isArray(raw) ? raw : (raw as any)?.slides;
  if (!Array.isArray(candidate) || candidate.length === 0) return null;
  const cleaned = candidate
    .filter((item) => item && typeof item === 'object')
    .map((item: any, idx: number) => ({
      id: String(item.id || idx + 1),
      title: String(item.title || '').trim(),
      subtitle: String(item.subtitle || '').trim(),
      gradient: String(item.gradient || 'bg-gradient-to-r from-indigo-600 to-violet-600'),
      icon: String(item.icon || '🏨').trim() || '🏨'
    }))
    .filter((item) => item.title.length > 0 || item.subtitle.length > 0);
  return cleaned.length > 0 ? cleaned : null;
};

export const fetchDashboardBannersFromSupabase = async (
  forceRefresh = false
): Promise<BannerSlide[] | null> => {
  if (!forceRefresh && memoryBanners && Date.now() - memoryBanners.fetchedAt < READ_TTL_MS) {
    return memoryBanners.data;
  }

  const localCached =
    memoryBanners?.data ||
    normalizeBannerSlides(readLocalCache<unknown>(CACHE_KEYS.banners));

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return localCached;
  }

  try {
    const { data, error } = await supabase
      .from('settings')
      .select('data')
      .eq('id', DASHBOARD_BANNERS_SETTINGS_ID)
      .maybeSingle();

    if (error) throw error;

    markSupabaseSuccess();
    const parsed = normalizeBannerSlides(data?.data);
    if (parsed) {
      memoryBanners = { data: parsed, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.banners, parsed);
      return parsed;
    }

    return localCached;
  } catch (err) {
    handleSupabaseFailure('Fetch Dashboard Banners (Supabase) Error', err);
    return localCached;
  }
};

export const saveDashboardBannersToSupabaseWithStatus = async (
  slides: BannerSlide[]
): Promise<SaveSettingsResult> => {
  const nowIso = new Date().toISOString();
  const normalized = normalizeBannerSlides(slides) || [];

  memoryBanners = { data: normalized, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.banners, normalized);

  const payload = {
    slides: normalized,
    updated_at: nowIso
  };

  try {
    let { error } = await supabase
      .from('settings')
      .upsert(
        {
          id: DASHBOARD_BANNERS_SETTINGS_ID,
          data: payload,
          updated_at: nowIso
        },
        { onConflict: 'id' }
      )
      .select('id')
      .maybeSingle();

    if (
      error &&
      (String(error.message || '').includes("Could not find the 'updated_at' column") ||
        String(error.message || '').includes('column "updated_at"'))
    ) {
      const retry = await supabase
        .from('settings')
        .upsert(
          {
            id: DASHBOARD_BANNERS_SETTINGS_ID,
            data: payload
          },
          { onConflict: 'id' }
        )
        .select('id')
        .maybeSingle();
      error = retry.error;
    }

    if (error) throw error;

    markSupabaseSuccess();
    memoryBanners = { data: normalized, fetchedAt: Date.now() };
    writeLocalCache(CACHE_KEYS.banners, normalized);
    broadcastRealtimeSync('banners');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Save Dashboard Banners (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

// --- Room Inventory & Reservations Functions (Tabel `settings` Supabase + Fallback Lokal) ---
const upsertSettingsRecordWithFallback = async (
  recordId: string,
  payload: Record<string, unknown>,
  nowIso: string
) => {
  let { error } = await supabase
    .from('settings')
    .upsert(
      {
        id: recordId,
        data: payload,
        updated_at: nowIso
      },
      { onConflict: 'id' }
    )
    .select('id')
    .maybeSingle();

  if (
    error &&
    (String(error.message || '').includes("Could not find the 'updated_at' column") ||
      String(error.message || '').includes('column "updated_at"'))
  ) {
    const retry = await supabase
      .from('settings')
      .upsert(
        {
          id: recordId,
          data: payload
        },
        { onConflict: 'id' }
      )
      .select('id')
      .maybeSingle();
    error = retry.error;
  }

  if (error) throw error;
};

const ROOM_SETTINGS_ROW_PREFIX = 'kamar_';

const normalizeRoomUnit = (r: any, fallbackId?: string): RoomUnit => {
  const src = r?.data && typeof r.data === 'object' ? r.data : r || {};
  return {
    id: String(r?.id && !String(r.id).startsWith(ROOM_SETTINGS_ROW_PREFIX) ? r.id : src.id || fallbackId || `room-${Date.now()}`),
    category: (src.category || r?.category) === 'villa' ? 'villa' : 'hotel',
    roomNumber: String(src.roomNumber ?? r?.room_number ?? ''),
    roomType: String(src.roomType ?? r?.room_type ?? 'Standar'),
    defaultRate: Number(src.defaultRate ?? r?.default_rate ?? 0) || 0,
    status: (src.status || r?.status) === 'maintenance' ? 'maintenance' : 'available',
    notes: src.notes ? String(src.notes) : ''
  };
};

const sortRoomsList = (list: RoomUnit[]): RoomUnit[] =>
  [...list].sort((a, b) => {
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
  });

const upsertRoomRowInSettings = async (room: RoomUnit, nowIso: string) => {
  await upsertSettingsRecordWithFallback(
    `${ROOM_SETTINGS_ROW_PREFIX}${room.id}`,
    { ...room, updated_at: nowIso },
    nowIso
  );
};

const upsertRoomRowInKamarOrFallback = async (room: RoomUnit, nowIso: string): Promise<'kamar' | 'settings'> => {
  let dbPayload: Record<string, any> = {
    id: room.id,
    category: room.category,
    room_number: room.roomNumber,
    room_type: room.roomType,
    default_rate: room.defaultRate,
    status: room.status,
    data: room,
    updated_at: nowIso
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    const { error } = await supabase
      .from('kamar')
      .upsert(dbPayload, { onConflict: 'id' })
      .select('id')
      .maybeSingle();

    if (!error) return 'kamar';

    if (isMissingSchemaError(error)) {
      await upsertRoomRowInSettings(room, nowIso);
      return 'settings';
    }

    const msg = String(error.message || '');
    const missingColMatch =
      msg.match(/Could not find the '([^']+)' column/i) ||
      msg.match(/column "([^"]+)" of relation/i);
    if (missingColMatch && missingColMatch[1] && missingColMatch[1] in dbPayload && missingColMatch[1] !== 'id') {
      delete dbPayload[missingColMatch[1]];
      continue;
    }

    throw error;
  }

  return 'kamar';
};

export const upsertRoomToSupabaseWithStatus = async (
  room: RoomUnit
): Promise<SaveSettingsResult> => {
  const normalized = normalizeRoomUnit(room, room.id);
  const nowIso = new Date().toISOString();

  const existingList =
    memoryRooms?.data ||
    readLocalCache<RoomUnit[]>(CACHE_KEYS.rooms) ||
    [];
  const idx = existingList.findIndex((r) => r.id === normalized.id);
  const nextList = sortRoomsList(
    idx >= 0
      ? existingList.map((r) => (r.id === normalized.id ? normalized : r))
      : [...existingList, normalized]
  );
  memoryRooms = { data: nextList, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.rooms, nextList);

  try {
    await upsertRoomRowInKamarOrFallback(normalized, nowIso);
    markSupabaseSuccess();
    broadcastRealtimeSync('rooms');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Upsert Room (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

export const deleteRoomFromSupabaseWithStatus = async (
  roomId: string
): Promise<SaveSettingsResult> => {
  const existingList =
    memoryRooms?.data ||
    readLocalCache<RoomUnit[]>(CACHE_KEYS.rooms) ||
    [];
  const nextList = existingList.filter((r) => r.id !== roomId);
  memoryRooms = null;
  writeLocalCache(CACHE_KEYS.rooms, nextList);
  try {
    localStorage.setItem('hotelflow_rooms_initialized_v1', '1');
  } catch {
    // Abaikan
  }

  try {
    const { error } = await supabase.from('kamar').delete().eq('id', roomId);
    if (error && !isMissingSchemaError(error)) {
      throw error;
    }

    // Hapus juga baris cadangan di tabel `settings` bila ada
    const { error: settingsDelErr } = await supabase
      .from('settings')
      .delete()
      .eq('id', `${ROOM_SETTINGS_ROW_PREFIX}${roomId}`);
    if (settingsDelErr && !isMissingSchemaError(settingsDelErr)) {
      throw settingsDelErr;
    }

    // Pastikan data legacy `hotel_rooms_inventory` tidak memunculkan ulang kamar yang sudah dihapus
    const { data: legacyData, error: legacyReadErr } = await supabase
      .from('settings')
      .select('data')
      .eq('id', ROOMS_INVENTORY_SETTINGS_ID)
      .maybeSingle();

    if (!legacyReadErr && legacyData?.data) {
      const rawLegacy = Array.isArray(legacyData.data)
        ? legacyData.data
        : (legacyData.data as any)?.rooms;
      if (Array.isArray(rawLegacy)) {
        const filteredLegacy = rawLegacy.filter((r: any) => String(r?.id || '') !== roomId);
        if (filteredLegacy.length !== rawLegacy.length) {
          if (filteredLegacy.length === 0) {
            await supabase.from('settings').delete().eq('id', ROOMS_INVENTORY_SETTINGS_ID);
          } else {
            await upsertSettingsRecordWithFallback(
              ROOMS_INVENTORY_SETTINGS_ID,
              { rooms: filteredLegacy, updated_at: new Date().toISOString() },
              new Date().toISOString()
            );
          }
        }
      }
    }

    markSupabaseSuccess();
    broadcastRealtimeSync('rooms');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Delete Room (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

export const saveRoomsOneByOneToSupabaseWithStatus = async (
  rooms: RoomUnit[],
  onProgress?: (done: number, total: number) => void
): Promise<SaveSettingsResult> => {
  const safeRooms = sortRoomsList(
    (Array.isArray(rooms) ? rooms : []).map((r, idx) => normalizeRoomUnit(r, `room-${idx + 1}`))
  );
  memoryRooms = { data: safeRooms, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.rooms, safeRooms);
  try {
    localStorage.setItem('hotelflow_rooms_initialized_v1', '1');
  } catch {
    // Abaikan
  }

  const nowIso = new Date().toISOString();
  try {
    for (let i = 0; i < safeRooms.length; i++) {
      await upsertRoomRowInKamarOrFallback(safeRooms[i], nowIso);
      onProgress?.(i + 1, safeRooms.length);
    }
    markSupabaseSuccess();
    broadcastRealtimeSync('rooms');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Save Rooms One-by-One (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

export const fetchRoomsFromSupabase = async (forceRefresh = false): Promise<RoomUnit[] | null> => {
  if (!forceRefresh && memoryRooms && Date.now() - memoryRooms.fetchedAt < READ_TTL_MS) {
    return Array.isArray(memoryRooms.data) ? memoryRooms.data : null;
  }

  const rawCachedRooms =
    memoryRooms?.data ||
    readLocalCache<RoomUnit[]>(CACHE_KEYS.rooms);
  const localCached = Array.isArray(rawCachedRooms) ? rawCachedRooms : null;

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return localCached;
  }

  try {
    // 1. Prioritas: baca baris kamar satu per satu dari tabel `public.kamar`
    const { data: kamarRows, error: kamarError } = await supabase
      .from('kamar')
      .select('id, category, room_number, room_type, default_rate, status, data')
      .limit(500);

    if (!kamarError && Array.isArray(kamarRows) && kamarRows.length > 0) {
      markSupabaseSuccess();
      const normalized = sortRoomsList(
        kamarRows.map((row: any, idx: number) => normalizeRoomUnit(row, `room-${idx + 1}`))
      );
      memoryRooms = { data: normalized, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.rooms, normalized);
      try {
        localStorage.setItem('hotelflow_rooms_initialized_v1', '1');
      } catch {
        // Abaikan
      }
      return normalized;
    }

    const kamarTableExists = !kamarError;
    if (kamarError && !isMissingSchemaError(kamarError)) {
      throw kamarError;
    }

    // 2. Fallback / Migrasi: baca baris per kamar (`kamar_<id>`) dari tabel `settings`
    const { data: perRowSettings, error: perRowError } = await supabase
      .from('settings')
      .select('id, data')
      .like('id', `${ROOM_SETTINGS_ROW_PREFIX}%`)
      .limit(500);

    if (perRowError) throw perRowError;
    markSupabaseSuccess();

    if (Array.isArray(perRowSettings) && perRowSettings.length > 0) {
      const normalized = sortRoomsList(
        perRowSettings.map((row: any, idx: number) =>
          normalizeRoomUnit(row.data, String(row.id || '').replace(ROOM_SETTINGS_ROW_PREFIX, '') || `room-${idx + 1}`)
        )
      );
      if (kamarTableExists) {
        const nowIso = new Date().toISOString();
        for (const rm of normalized) {
          await upsertRoomRowInKamarOrFallback(rm, nowIso);
        }
      }
      memoryRooms = { data: normalized, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.rooms, normalized);
      return normalized;
    }

    // 3. Migrasi otomatis dari format lama (`hotel_rooms_inventory`) ke baris satu per satu
    const { data: legacyData, error: legacyErr } = await supabase
      .from('settings')
      .select('data')
      .eq('id', ROOMS_INVENTORY_SETTINGS_ID)
      .maybeSingle();

    if (!legacyErr && legacyData?.data) {
      const rawRooms = Array.isArray(legacyData.data)
        ? legacyData.data
        : (legacyData.data as any)?.rooms;
      if (Array.isArray(rawRooms) && rawRooms.length > 0) {
        const normalized = sortRoomsList(
          rawRooms.map((r: any, idx: number) => normalizeRoomUnit(r, `room-${idx + 1}`))
        );
        const nowIso = new Date().toISOString();
        for (const rm of normalized) {
          await upsertRoomRowInKamarOrFallback(rm, nowIso);
        }
        // Bersihkan format lama setelah migrasi agar penghapusan selanjutnya tidak memunculkan data lama
        await supabase.from('settings').delete().eq('id', ROOMS_INVENTORY_SETTINGS_ID);
        memoryRooms = { data: normalized, fetchedAt: Date.now() };
        writeLocalCache(CACHE_KEYS.rooms, normalized);
        return normalized;
      }
    }

    // Jika proyek sudah pernah diinisialisasi namun semua kamar telah dihapus di Supabase, kembalikan []
    const wasInitialized =
      (() => {
        try {
          return localStorage.getItem('hotelflow_rooms_initialized_v1') === '1';
        } catch {
          return false;
        }
      })();
    if (wasInitialized) {
      memoryRooms = { data: [], fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.rooms, []);
      return [];
    }

    return localCached && localCached.length > 0 ? localCached : null;
  } catch (err) {
    handleSupabaseFailure('Fetch Rooms (Supabase) Error', err);
    return localCached;
  }
};

export const saveRoomsToSupabaseWithStatus = async (
  rooms: RoomUnit[]
): Promise<SaveSettingsResult> => saveRoomsOneByOneToSupabaseWithStatus(rooms);

export const fetchReservationsFromSupabase = async (
  forceRefresh = false
): Promise<RoomReservation[]> => {
  if (!forceRefresh && memoryReservations && Date.now() - memoryReservations.fetchedAt < READ_TTL_MS) {
    return Array.isArray(memoryReservations.data) ? memoryReservations.data : [];
  }

  const rawCached =
    memoryReservations?.data ||
    readLocalCache<RoomReservation[]>(CACHE_KEYS.reservations);
  const localCached = Array.isArray(rawCached) ? rawCached : [];

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return localCached;
  }

  try {
    const { data, error } = await supabase
      .from('settings')
      .select('data')
      .eq('id', RESERVATIONS_SETTINGS_ID)
      .maybeSingle();

    if (error) throw error;

    markSupabaseSuccess();
    const rawRes = Array.isArray(data?.data) ? data?.data : (data?.data as any)?.reservations;
    if (Array.isArray(rawRes)) {
      const normalized: RoomReservation[] = rawRes.map((r: any, idx: number) => ({
        id: String(r.id || `res-${idx + 1}`),
        category: r.category === 'villa' ? 'villa' : 'hotel',
        roomId: String(r.roomId || ''),
        roomNumber: String(r.roomNumber || ''),
        roomType: String(r.roomType || 'Standar'),
        guestName: String(r.guestName || ''),
        guestPhone: r.guestPhone ? String(r.guestPhone) : '',
        guestEmail: r.guestEmail ? String(r.guestEmail) : '',
        guestType: r.guestType ? String(r.guestType) : 'FIT',
        guestsCount: Number(r.guestsCount) || 1,
        checkIn: String(r.checkIn || ''),
        checkOut: String(r.checkOut || ''),
        status: r.status || 'reserved',
        nightlyRate: Number(r.nightlyRate) || 0,
        depositAmount: Number(r.depositAmount) || 0,
        notes: r.notes ? String(r.notes) : '',
        invoiceId: r.invoiceId ? String(r.invoiceId) : undefined,
        updatedAt: r.updatedAt ? String(r.updatedAt) : undefined
      }));
      memoryReservations = { data: normalized, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.reservations, normalized);
      return normalized;
    }

    return localCached;
  } catch (err) {
    handleSupabaseFailure('Fetch Reservations (Supabase) Error', err);
    return localCached;
  }
};

export const saveReservationsToSupabaseWithStatus = async (
  reservations: RoomReservation[]
): Promise<SaveSettingsResult> => {
  const nowIso = new Date().toISOString();
  memoryReservations = { data: reservations, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.reservations, reservations);

  try {
    await upsertSettingsRecordWithFallback(
      RESERVATIONS_SETTINGS_ID,
      { reservations, updated_at: nowIso },
      nowIso
    );
    markSupabaseSuccess();
    broadcastRealtimeSync('reservations');
    return { success: true, savedLocally: true };
  } catch (err) {
    handleSupabaseFailure('Save Reservations (Supabase) Error', err);
    return {
      success: false,
      savedLocally: true,
      missingTable: isMissingSchemaError(err),
      error: formatSettingsSaveError(err)
    };
  }
};

// --- Invoices Functions (Tabel `invoices` Supabase + Fallback Lokal) ---
export const fetchInvoicesFromSupabase = async (forceRefresh = false): Promise<Invoice[]> => {
  if (!forceRefresh && memoryInvoices && Date.now() - memoryInvoices.fetchedAt < READ_TTL_MS) {
    return memoryInvoices.data;
  }

  const localCached =
    memoryInvoices?.data ||
    readLocalCache<Invoice[]>(CACHE_KEYS.invoices, LEGACY_CACHE_KEYS.invoices) ||
    [];

  if (!forceRefresh && isWithinNetworkCooldown()) {
    return localCached;
  }
  if (!forceRefresh && inFlightInvoices) {
    return inFlightInvoices;
  }

  inFlightInvoices = (async () => {
    try {
      const { data, error } = await supabase
        .from('invoices')
        .select('id, invoice_number, data, updated_at')
        .order('updated_at', { ascending: false })
        .limit(1000);

      if (error) throw error;

      markSupabaseSuccess();
      const list: Invoice[] = (data || [])
        .filter((row: any) => row?.data)
        .map((row: any) => {
          const inv = row.data as Invoice;
          return {
            ...inv,
            id: String(row.id || inv.id),
            invoiceNumber: inv.invoiceNumber || row.invoice_number || '',
            category: inv.category || 'hotel'
          };
        })
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

      memoryInvoices = { data: list, fetchedAt: Date.now() };
      writeLocalCache(CACHE_KEYS.invoices, list);
      return list;
    } catch (err) {
      handleSupabaseFailure('Fetch Invoices (Supabase) Error', err);
      return localCached;
    } finally {
      inFlightInvoices = null;
    }
  })();

  return inFlightInvoices;
};

export const upsertInvoiceToSupabase = async (invoice: Invoice): Promise<boolean> => {
  const nowIso = new Date().toISOString();

  const existingList =
    memoryInvoices?.data ||
    readLocalCache<Invoice[]>(CACHE_KEYS.invoices, LEGACY_CACHE_KEYS.invoices) ||
    [];
  const idx = existingList.findIndex((inv) => inv.id === invoice.id);
  const next =
    idx >= 0
      ? existingList.map((inv) => (inv.id === invoice.id ? invoice : inv))
      : [invoice, ...existingList];
  memoryInvoices = { data: next, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.invoices, next);

  try {
    const { error } = await supabase.from('invoices').upsert(
      {
        id: invoice.id,
        invoice_number: invoice.invoiceNumber,
        data: invoice,
        updated_at: nowIso
      },
      { onConflict: 'id' }
    );

    if (error) throw error;
    markSupabaseSuccess();
    broadcastRealtimeSync('invoices');
    return true;
  } catch (err) {
    handleSupabaseFailure('Upsert Invoice (Supabase) Error', err);
    return isNetworkFetchError(err);
  }
};

export const batchUpsertInvoicesToSupabase = async (
  invoicesToSave: Invoice[],
  onProgress?: (done: number, total: number) => void
): Promise<{ successCount: number; failedCount: number; quotaExceeded: boolean }> => {
  const total = invoicesToSave.length;
  if (total === 0) return { successCount: 0, failedCount: 0, quotaExceeded: false };

  // Selalu simpan ke cache lokal terlebih dahulu agar data terpulihkan secara instan
  const existingList =
    memoryInvoices?.data ||
    readLocalCache<Invoice[]>(CACHE_KEYS.invoices, LEGACY_CACHE_KEYS.invoices) ||
    [];
  const mergedMap = new Map<string, Invoice>();
  existingList.forEach((inv) => mergedMap.set(inv.id, inv));
  invoicesToSave.forEach((inv) => mergedMap.set(inv.id, inv));
  const mergedList = Array.from(mergedMap.values()).sort((a, b) =>
    (b.date || '').localeCompare(a.date || '')
  );
  memoryInvoices = { data: mergedList, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.invoices, mergedList);

  let successCount = 0;
  let failedCount = 0;
  const nowIso = new Date().toISOString();
  const CHUNK_SIZE = 200;

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = invoicesToSave.slice(i, i + CHUNK_SIZE);
    try {
      const rows = chunk.map((inv) => ({
        id: inv.id,
        invoice_number: inv.invoiceNumber,
        data: inv,
        updated_at: nowIso
      }));

      const { error } = await supabase.from('invoices').upsert(rows, { onConflict: 'id' });

      if (error) throw error;

      markSupabaseSuccess();
      successCount += chunk.length;
      onProgress?.(Math.min(total, successCount), total);
    } catch (err) {
      handleSupabaseFailure('Batch Upsert Invoices (Supabase) Error', err);
      if (isNetworkFetchError(err)) {
        // Tersimpan di penyimpanan lokal browser
        successCount = total;
        failedCount = 0;
        onProgress?.(total, total);
        break;
      }
      failedCount += chunk.length;
      break;
    }
  }

  if (successCount > 0) {
    broadcastRealtimeSync('invoices');
  }
  return { successCount, failedCount, quotaExceeded: false };
};

export const deleteInvoiceFromSupabase = async (invoiceId: string): Promise<boolean> => {
  const existingList =
    memoryInvoices?.data ||
    readLocalCache<Invoice[]>(CACHE_KEYS.invoices, LEGACY_CACHE_KEYS.invoices) ||
    [];
  const next = existingList.filter((inv) => inv.id !== invoiceId);
  memoryInvoices = { data: next, fetchedAt: Date.now() };
  writeLocalCache(CACHE_KEYS.invoices, next);

  try {
    const { error } = await supabase.from('invoices').delete().eq('id', invoiceId);
    if (error) throw error;
    markSupabaseSuccess();
    broadcastRealtimeSync('invoices');
    return true;
  } catch (err) {
    handleSupabaseFailure('Delete Invoice (Supabase) Error', err);
    return isNetworkFetchError(err);
  }
};
