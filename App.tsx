
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Invoice, ViewMode, InvoiceItem, Payment, HotelSettings, UserProfile, BannerSlide, RoomUnit, RoomReservation } from './types';
import { InvoicePreview } from './components/InvoicePreview';
import { SettingsPage } from './components/SettingsPage';
import { Auth } from './components/Auth';
import { SubscriptionBlock } from './components/SubscriptionBlock';
import { SubscriptionBillingModal, InvoiceStatsSummary } from './components/SubscriptionBillingModal';
import { PaymentBillingPage } from './components/PaymentBillingPage';
import { RoomCalendarReservationPage } from './components/RoomCalendarReservationPage';
import { MobileDashboardList } from './components/mobile/MobileDashboardList';
import { DesktopDashboardTable } from './components/desktop/DesktopDashboardTable';
import { MobileInvoiceForm } from './components/mobile/MobileInvoiceForm';
import { DesktopInvoiceForm } from './components/desktop/DesktopInvoiceForm';
import { HotelStatisticsPage } from './components/HotelStatisticsPage';
import {
  ROOM_TYPES,
  VILLA_ROOM_TYPES,
  GUEST_TYPES,
  HOTEL_INFO,
  VILLA_INFO,
  TAX_RATE,
  DEFAULT_DASHBOARD_BANNERS,
  DEFAULT_ROOMS
} from './constants';
import { 
  fetchInvoicesFromSupabase, 
  upsertInvoiceToSupabase, 
  deleteInvoiceFromSupabase,
  saveSettingsToSupabaseWithStatus,
  SaveSettingsResult,
  fetchSettingsFromSupabase,
  fetchDashboardBannersFromSupabase,
  saveDashboardBannersToSupabaseWithStatus,
  fetchRoomsFromSupabase,
  upsertRoomToSupabaseWithStatus,
  deleteRoomFromSupabaseWithStatus,
  saveRoomsOneByOneToSupabaseWithStatus,
  saveRoomsToSupabaseWithStatus,
  fetchReservationsFromSupabase,
  saveReservationsToSupabaseWithStatus,
  onAuthStateChange,
  signOut,
  getCurrentUserProfileWithStatus,
  upsertProfile,
  fetchProfiles,
  onDatabaseError,
  resetSupabaseCooldown,
  subscribeToSupabaseRealtime,
  SUPABASE_SETUP_SQL
} from './services/supabaseService';
import { generatePersonalizedNote } from './services/geminiService';

declare var html2pdf: any;

const INITIAL_GUEST = { name: '', company: '', email: '', phone: '', address: '' };
const INITIAL_STAY = { roomNumber: '', roomType: '', guestType: GUEST_TYPES[0], checkIn: '', checkOut: '', guestsCount: 1 };

// Updated: Super Admin restricted strictly to rifkiandrean@gmail.com
const SUPER_ADMIN_EMAILS = ['rifkiandrean@gmail.com'];
const MASTER_ADMIN = 'rifkiandrean@gmail.com';

const isProfilePaymentUnpaid = (p: UserProfile): boolean => {
  if (!p || p.email?.toLowerCase() === MASTER_ADMIN || p.role === 'super-admin') return false;
  if (p.payment_status === 'unpaid') return true;
  if (p.subscription_status !== 'active') return true;
  if (p.subscription_end_date) {
    return new Date() > new Date(p.subscription_end_date);
  }
  return false;
};

const App: React.FC = () => {
  const [session, setSession] = useState<any>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [activeCategory, setActiveCategory] = useState<'hotel' | 'villa'>('hotel');
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [currentInvoice, setCurrentInvoice] = useState<Invoice | null>(null);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'success' | 'error'>('idle');
  const [dbNotice, setDbNotice] = useState<string | null>(null);
  const [isGeneratingNote, setIsGeneratingNote] = useState(false);
  const [dashboardBanners, setDashboardBanners] = useState<BannerSlide[]>(DEFAULT_DASHBOARD_BANNERS);
  const [rooms, setRooms] = useState<RoomUnit[]>(DEFAULT_ROOMS);
  const [reservations, setReservations] = useState<RoomReservation[]>([]);
  const [pendingReservationInvoiceLink, setPendingReservationInvoiceLink] = useState<{ reservationId: string; invoiceId: string } | null>(null);
  const lastAutoSavedInvoiceRef = useRef<string>('');
  const lastVisibilitySyncRef = useRef<number>(0);
  const hasAutoSeededRoomsRef = useRef<boolean>(false);
  const [unpaidAccounts, setUnpaidAccounts] = useState<UserProfile[]>([]);
  const [billingNoticeProfile, setBillingNoticeProfile] = useState<UserProfile | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'profile' | 'banners' | 'accounts' | 'backup' | undefined>(undefined);
  
  const [showPinModal, setShowPinModal] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [pinError, setPinError] = useState(false);

  // Sesi Login Dinamis per Akun (Default 24 Jam jika belum diatur di Manajemen Akun)
  const DEFAULT_SESSION_HOURS = 24;
  const activeSessionHours =
    userProfile?.session_duration_hours && userProfile.session_duration_hours > 0
      ? userProfile.session_duration_hours
      : DEFAULT_SESSION_HOURS;
  const activeSessionDurationSeconds = activeSessionHours * 3600;
  const activeSessionDurationMs = activeSessionDurationSeconds * 1000;
  const [sessionRemainingSeconds, setSessionRemainingSeconds] = useState<number>(DEFAULT_SESSION_HOURS * 3600);

  // Slide Side Menu State
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Profile Popover Menu State
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  // Close profile dropdown when clicking outside & close sidebar on Escape
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setShowProfileMenu(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsSidebarOpen(false);
        setShowProfileMenu(false);
      }
    };
    if (showProfileMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showProfileMenu]);

  // Banner State
  const [currentBannerIndex, setCurrentBannerIndex] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [hotelSettings, setHotelSettings] = useState<HotelSettings>({
    ...HOTEL_INFO,
    defaultTaxRate: TAX_RATE,
    settingsPin: "1234"
  });

  const [villaSettings, setVillaSettings] = useState<HotelSettings>({
    ...VILLA_INFO,
    defaultTaxRate: TAX_RATE,
    settingsPin: "1234"
  });

  const activeSettings = activeCategory === 'villa' ? villaSettings : hotelSettings;
  const activeRoomTypes = activeCategory === 'villa' ? VILLA_ROOM_TYPES : ROOM_TYPES;

  // Banner Auto Slide Effect
  useEffect(() => {
    const slideCount = Math.max(1, dashboardBanners.length);
    const timer = setInterval(() => {
      setCurrentBannerIndex((prev) => (prev + 1) % slideCount);
    }, 5000);
    return () => clearInterval(timer);
  }, [dashboardBanners.length]);

  // Pantau error koneksi/akses database Supabase bila terjadi kendala
  useEffect(() => {
    const unsubscribe = onDatabaseError((msg) => {
      setDbNotice(msg);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const { data: { subscription } } = onAuthStateChange(async (newSession) => {
      setSession(newSession);
      if (newSession?.user) {
        const email = newSession.user.email?.toLowerCase();
        const { profile: initialProfile, quotaExceeded } = await getCurrentUserProfileWithStatus(
          newSession.user.id,
          false,
          email
        );
        let profile = initialProfile;
        
        // Hanya cari ke daftar akun jika profil tidak ditemukan DAN bukan karena kuota habis,
        // serta lewati untuk akun khusus yang role-nya sudah pasti
        if (!profile && !quotaExceeded && email && !SUPER_ADMIN_EMAILS.includes(email) && email !== 'hotelpangandaranblueorchid@gmail.com') {
          const allProfiles = await fetchProfiles();
          const matchedByEmail = allProfiles.find(p => p.email.toLowerCase() === email);
          if (matchedByEmail) {
            profile = {
              ...matchedByEmail,
              id: newSession.user.id,
              updated_at: new Date().toISOString()
            };
            await upsertProfile(profile);
          }
        }

        // Auto-create profile hanya jika memang belum ada di DB (bukan saat quotaExceeded)
        if (!profile && !quotaExceeded && email && SUPER_ADMIN_EMAILS.includes(email)) {
          const newSuperProfile: UserProfile = {
            id: newSession.user.id,
            email: newSession.user.email || email,
            role: 'super-admin',
            subscription_status: 'active',
            session_duration_hours: DEFAULT_SESSION_HOURS,
            fullName: newSession.user.displayName || 'Super Admin',
            photoURL: newSession.user.photoURL || undefined,
            updated_at: new Date().toISOString()
          };
          await upsertProfile(newSuperProfile);
          profile = newSuperProfile;
        } else if (!profile && !quotaExceeded && email === 'hotelpangandaranblueorchid@gmail.com') {
           const newProfile: UserProfile = {
             id: newSession.user.id,
             email: email,
             role: 'receptionist',
             subscription_status: 'active',
             session_duration_hours: DEFAULT_SESSION_HOURS,
             updated_at: new Date().toISOString()
           };
           await upsertProfile(newProfile);
           profile = newProfile;
        }

        // Validasi batas waktu sesi dinamis berdasarkan pengaturan masing-masing akun
        const resolvedSessionHours =
          profile?.session_duration_hours && profile.session_duration_hours > 0
            ? profile.session_duration_hours
            : DEFAULT_SESSION_HOURS;
        const resolvedDurationMs = resolvedSessionHours * 3600 * 1000;

        const storedLoginTime = localStorage.getItem('hotelflow_login_timestamp');
        const now = Date.now();
        if (!storedLoginTime) {
          localStorage.setItem('hotelflow_login_timestamp', now.toString());
        } else {
          const elapsed = now - parseInt(storedLoginTime, 10);
          if (elapsed >= resolvedDurationMs) {
            await performSignOut(`Waktu sesi login (${resolvedSessionHours} jam) telah berakhir demi alasan keamanan. Silakan login kembali.`);
            return;
          }
        }

        if (email && SUPER_ADMIN_EMAILS.includes(email)) {
          setUserProfile({ 
            id: newSession.user.id, 
            email: newSession.user.email, 
            role: 'super-admin',
            subscription_status: 'active',
            payment_status: 'paid',
            subscription_end_date: new Date(new Date().setFullYear(new Date().getFullYear() + 10)).toISOString(),
            fullName: newSession.user.displayName || 'Super Admin',
            photoURL: newSession.user.photoURL || undefined,
            session_duration_hours: resolvedSessionHours
          });
        } else if (email === 'hotelpangandaranblueorchid@gmail.com') {
          setUserProfile({ 
            id: newSession.user.id, 
            email: newSession.user.email, 
            role: 'receptionist',
            subscription_status: profile?.subscription_status || 'active', 
            payment_status: profile?.payment_status || 'paid',
            subscription_end_date: profile?.subscription_end_date,
            grace_period_days: profile?.grace_period_days,
            fullName: profile?.fullName || newSession.user.displayName || 'Hotel Pangandaran',
            photoURL: newSession.user.photoURL || profile?.photoURL || undefined,
            session_duration_hours: resolvedSessionHours
          });
        } else {
          if (profile) {
            setUserProfile({
              ...profile,
              fullName: profile.fullName || newSession.user.displayName || undefined,
              photoURL: newSession.user.photoURL || profile.photoURL || undefined,
              session_duration_hours: resolvedSessionHours
            });
          } else {
            setUserProfile(profile);
          }
        }
      } else {
        localStorage.removeItem('hotelflow_login_timestamp');
        setUserProfile(null);
        setViewMode('list');
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  // Timer Interval Pengecekan Sesi Dinamis per Akun (Setiap Detik)
  useEffect(() => {
    if (!session || !userProfile) return;

    const updateRemaining = () => {
      const storedLoginTime = localStorage.getItem('hotelflow_login_timestamp');
      if (storedLoginTime) {
        const elapsed = Date.now() - parseInt(storedLoginTime, 10);
        const remainingMs = Math.max(0, activeSessionDurationMs - elapsed);
        const remainingSec = Math.floor(remainingMs / 1000);
        setSessionRemainingSeconds(remainingSec);

        if (elapsed >= activeSessionDurationMs) {
          performSignOut(`Waktu sesi login Anda (${activeSessionHours} jam) telah habis demi keamanan. Silakan login kembali.`);
          return true;
        }
      }
      return false;
    };

    if (updateRemaining()) return;

    const checkInterval = setInterval(() => {
      if (updateRemaining()) {
        clearInterval(checkInterval);
      }
    }, 1000);

    return () => clearInterval(checkInterval);
  }, [session, userProfile, activeSessionDurationMs, activeSessionHours]);

  const loadCloudSettings = useCallback(async (category: 'hotel' | 'villa', forceRefresh = false) => {
    if (!session) return;
    setSyncStatus('syncing');
    try {
      const cloudSettings = await fetchSettingsFromSupabase(category, forceRefresh);
      if (cloudSettings) {
        const cleanLogo = (url?: string) => (!url || url === './logo.png' || url === '/logo.png' ? '' : url);
        if (category === 'hotel') {
          setHotelSettings(prev => ({ 
            ...prev, 
            ...cloudSettings,
            logo: cleanLogo(cloudSettings.logo) || cleanLogo(prev.logo)
          }));
        } else {
          setVillaSettings(prev => ({ 
            ...prev, 
            ...cloudSettings,
            logo: cleanLogo(cloudSettings.logo) || cleanLogo(prev.logo)
          }));
        }
        setSyncStatus('success');
      }
    } catch (error) {
      console.error("Failed to load cloud settings:", error);
      setSyncStatus('error');
    } finally {
      setTimeout(() => setSyncStatus('idle'), 2000);
    }
  }, [session]);

  const loadCloudBanners = useCallback(async (forceRefresh = false) => {
    if (!session) return;
    try {
      const cloudBanners = await fetchDashboardBannersFromSupabase(forceRefresh);
      if (Array.isArray(cloudBanners) && cloudBanners.length > 0) {
        setDashboardBanners(cloudBanners);
        setCurrentBannerIndex((prev) => (prev >= cloudBanners.length ? 0 : prev));
      }
    } catch (error) {
      console.error('Failed to load dashboard banners:', error);
    }
  }, [session]);

  const loadCloudRooms = useCallback(async (forceRefresh = false) => {
    if (!session) return;
    try {
      const cloudRooms = await fetchRoomsFromSupabase(forceRefresh);
      const wasInitialized = (() => {
        try {
          return localStorage.getItem('hotelflow_rooms_initialized_v1') === '1';
        } catch {
          return false;
        }
      })();

      if (Array.isArray(cloudRooms) && (cloudRooms.length > 0 || hasAutoSeededRoomsRef.current || wasInitialized)) {
        setRooms(cloudRooms);
        hasAutoSeededRoomsRef.current = true;
      } else if (!hasAutoSeededRoomsRef.current) {
        hasAutoSeededRoomsRef.current = true;
        // Simpan daftar kamar awal satu per satu ke Supabase bila tabel kamar masih kosong
        await saveRoomsOneByOneToSupabaseWithStatus(DEFAULT_ROOMS);
      }
    } catch (error) {
      console.error('Failed to load rooms:', error);
    }
  }, [session]);

  const loadCloudReservations = useCallback(async (forceRefresh = false) => {
    if (!session) return;
    try {
      const cloudReservations = await fetchReservationsFromSupabase(forceRefresh);
      setReservations(Array.isArray(cloudReservations) ? cloudReservations : []);
    } catch (error) {
      console.error('Failed to load reservations:', error);
    }
  }, [session]);

  const loadUnpaidAccountsSummary = useCallback(async (forceRefresh = false) => {
    if (!session || !userProfile) return;
    const isAdmin =
      userProfile.role === 'super-admin' ||
      userProfile.role === 'admin' ||
      userProfile.email?.toLowerCase() === MASTER_ADMIN;
    if (!isAdmin) return;
    try {
      const allProfiles = await fetchProfiles(forceRefresh);
      setUnpaidAccounts(Array.isArray(allProfiles) ? allProfiles.filter(isProfilePaymentUnpaid) : []);
    } catch (error) {
      console.error('Failed to check unpaid accounts:', error);
    }
  }, [session, userProfile]);

  useEffect(() => {
    if (session) {
      loadCloudSettings('hotel');
      loadCloudSettings('villa');
      loadCloudBanners();
      loadCloudRooms();
      loadCloudReservations();
    }
  }, [session, loadCloudSettings, loadCloudBanners, loadCloudRooms, loadCloudReservations]);

  useEffect(() => {
    if (session && userProfile) {
      loadUnpaidAccountsSummary();
    }
  }, [session, userProfile, loadUnpaidAccountsSummary]);

  const syncFromCloud = useCallback(async (forceRefresh = false) => {
    if (!session) return;
    setSyncStatus('syncing');
    try {
      const cloudInvoices = await fetchInvoicesFromSupabase(forceRefresh);
      setInvoices(Array.isArray(cloudInvoices) ? cloudInvoices : []);
      setSyncStatus('success');
    } catch (error) {
      setSyncStatus('error');
    } finally {
      setTimeout(() => setSyncStatus('idle'), 3000);
    }
  }, [session]);

  // Muat daftar invoice saat login/sesi aktif (menggunakan cache agar tidak boros kuota read saat pindah tab/kategori)
  useEffect(() => {
    if (session) {
      syncFromCloud(false);
    }
  }, [session, syncFromCloud]);

  // Refresh profil pengguna aktif ketika data akun diperbarui secara real-time di Supabase
  const refreshCurrentUserProfile = useCallback(async () => {
    if (!session?.user) return;
    try {
      const email = session.user.email?.toLowerCase();
      const { profile } = await getCurrentUserProfileWithStatus(session.user.id, true, email);
      if (profile) {
        setUserProfile((prev) =>
          prev
            ? {
                ...prev,
                ...profile,
                fullName: profile.fullName || prev.fullName,
                photoURL: profile.photoURL || prev.photoURL
              }
            : profile
        );
      }
    } catch (error) {
      console.error('Failed to refresh user profile:', error);
    }
  }, [session]);

  // Sinkronisasi Real-Time Supabase (Postgres Changes + Broadcast WebSocket) & Reconnect Sync
  useEffect(() => {
    if (!session) return;

    const debounceTimers: Record<string, ReturnType<typeof setTimeout>> = {};
    const schedule = (key: string, fn: () => void, delayMs = 200) => {
      if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
      debounceTimers[key] = setTimeout(fn, delayMs);
    };

    const unsubscribeRealtime = subscribeToSupabaseRealtime({
      onInvoicesChanged: () => schedule('invoices', () => syncFromCloud(true)),
      onSettingsChanged: (category) =>
        schedule(`settings_${category}`, () => loadCloudSettings(category, true)),
      onBannersChanged: () => schedule('banners', () => loadCloudBanners(true)),
      onRoomsChanged: () => schedule('rooms', () => loadCloudRooms(true)),
      onReservationsChanged: () => schedule('reservations', () => loadCloudReservations(true)),
      onProfilesChanged: () =>
        schedule('profiles', () => {
          loadUnpaidAccountsSummary(true);
          refreshCurrentUserProfile();
        })
    });

    const handleReconnectSync = () => {
      if (!navigator.onLine) return;
      const now = Date.now();
      if (now - lastVisibilitySyncRef.current < 10000) return;
      lastVisibilitySyncRef.current = now;
      loadCloudSettings('hotel', true);
      loadCloudSettings('villa', true);
      loadCloudBanners(true);
      loadCloudRooms(true);
      loadCloudReservations(true);
      syncFromCloud(true);
      loadUnpaidAccountsSummary(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleReconnectSync();
      }
    };

    window.addEventListener('online', handleReconnectSync);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      Object.values(debounceTimers).forEach((t) => clearTimeout(t));
      unsubscribeRealtime();
      window.removeEventListener('online', handleReconnectSync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    session,
    syncFromCloud,
    loadCloudSettings,
    loadCloudBanners,
    loadCloudRooms,
    loadCloudReservations,
    loadUnpaidAccountsSummary,
    refreshCurrentUserProfile
  ]);

  // Auto-save real-time ke Supabase saat mengedit / membuat invoice (debounce 1 detik)
  useEffect(() => {
    if (!session || viewMode !== 'create' || !currentInvoice) return;

    const currentSnapshot = JSON.stringify(currentInvoice);
    if (currentSnapshot === lastAutoSavedInvoiceRef.current) return;

    const existingInv = invoices.find((inv) => inv.id === currentInvoice.id);
    if (existingInv && JSON.stringify(existingInv) === currentSnapshot) {
      lastAutoSavedInvoiceRef.current = currentSnapshot;
      return;
    }

    const hasMeaningfulContent =
      Boolean(existingInv) ||
      (currentInvoice.guest?.name || '').trim().length > 0 ||
      (currentInvoice.stay?.roomNumber || '').trim().length > 0 ||
      (currentInvoice.payments?.length || 0) > 0 ||
      (currentInvoice.items || []).some(
        (item) => (Number(item.unitPrice) || 0) > 0 || (item.description || '').trim().length > 0
      );

    if (!hasMeaningfulContent) return;

    const isDuplicateNumber = invoices.some(
      (inv) => inv.invoiceNumber === currentInvoice.invoiceNumber && inv.id !== currentInvoice.id
    );
    if (isDuplicateNumber) return;

    const timer = setTimeout(async () => {
      const finalizedInvoice: Invoice = { ...currentInvoice, hotelSnap: activeSettings };
      const finalizedSnapshot = JSON.stringify(finalizedInvoice);
      if (finalizedSnapshot === lastAutoSavedInvoiceRef.current) return;

      lastAutoSavedInvoiceRef.current = finalizedSnapshot;
      setSyncStatus('syncing');
      const success = await upsertInvoiceToSupabase(finalizedInvoice);
      if (success) {
        setInvoices((prev) => {
          const exists = prev.some((inv) => inv.id === finalizedInvoice.id);
          return exists
            ? prev.map((inv) => (inv.id === finalizedInvoice.id ? finalizedInvoice : inv))
            : [finalizedInvoice, ...prev];
        });
        if (pendingReservationInvoiceLink && pendingReservationInvoiceLink.invoiceId === finalizedInvoice.id) {
          const linkResId = pendingReservationInvoiceLink.reservationId;
          setPendingReservationInvoiceLink(null);
          const updatedReservations = reservations.map((r) =>
            r.id === linkResId
              ? { ...r, invoiceId: finalizedInvoice.id, updatedAt: new Date().toISOString() }
              : r
          );
          await handleSaveReservations(updatedReservations);
        }
        setSyncStatus('success');
      } else {
        setSyncStatus('error');
      }
      setTimeout(() => setSyncStatus('idle'), 2000);
    }, 1000);

    return () => clearTimeout(timer);
  }, [
    session,
    viewMode,
    currentInvoice,
    invoices,
    activeSettings,
    pendingReservationInvoiceLink,
    reservations
  ]);

  const handleSaveSettings = async (newSettings: HotelSettings, silent = false): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    // Pertahankan perubahan pengguna di state agar input tidak pernah terhapus bila Supabase gagal
    if (activeCategory === 'hotel') setHotelSettings(newSettings);
    else setVillaSettings(newSettings);

    const res = await saveSettingsToSupabaseWithStatus(activeCategory, newSettings);
    if (res.success) {
      setDbNotice(null);
      setSyncStatus('success');
      if (!silent) {
        alert('Pengaturan berhasil disimpan ke Supabase!');
      }
    } else {
      setSyncStatus('error');
      if (res.error) {
        setDbNotice(res.error);
      }
      if (!silent) {
        alert(res.error || 'Gagal menyimpan ke Supabase. Perubahan disimpan sementara di browser lokal.');
      }
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleSaveBanners = async (slides: BannerSlide[]): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setDashboardBanners(slides);
    setCurrentBannerIndex(0);

    const res = await saveDashboardBannersToSupabaseWithStatus(slides);
    if (res.success) {
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) {
        setDbNotice(res.error);
      }
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleSaveRooms = async (nextRooms: RoomUnit[]): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setRooms(nextRooms);

    const res = await saveRoomsToSupabaseWithStatus(nextRooms);
    if (res.success) {
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) setDbNotice(res.error);
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleUpsertRoom = async (room: RoomUnit): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setRooms((prev) => {
      const exists = prev.some((r) => r.id === room.id);
      const next = exists ? prev.map((r) => (r.id === room.id ? room : r)) : [...prev, room];
      return next.sort((a, b) => {
        if (a.category !== b.category) return a.category.localeCompare(b.category);
        return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
      });
    });

    const res = await upsertRoomToSupabaseWithStatus(room);
    if (res.success) {
      await loadCloudRooms(true);
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) setDbNotice(res.error);
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleDeleteRoom = async (roomId: string): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setRooms((prev) => prev.filter((r) => r.id !== roomId));

    const res = await deleteRoomFromSupabaseWithStatus(roomId);
    if (res.success) {
      await loadCloudRooms(true);
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) setDbNotice(res.error);
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleSaveRoomsOneByOne = async (
    roomsList: RoomUnit[],
    onProgress?: (done: number, total: number) => void
  ): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setRooms(roomsList);

    const res = await saveRoomsOneByOneToSupabaseWithStatus(roomsList, onProgress);
    if (res.success) {
      await loadCloudRooms(true);
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) setDbNotice(res.error);
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const handleSaveReservations = async (nextReservations: RoomReservation[]): Promise<SaveSettingsResult> => {
    if (!session) {
      return { success: false, savedLocally: false, error: 'Sesi login tidak ditemukan. Silakan login kembali.' };
    }

    setSyncStatus('syncing');
    setReservations(nextReservations);

    const res = await saveReservationsToSupabaseWithStatus(nextReservations);
    if (res.success) {
      setDbNotice(null);
      setSyncStatus('success');
    } else {
      setSyncStatus('error');
      if (res.error) setDbNotice(res.error);
    }
    setTimeout(() => setSyncStatus('idle'), 3000);
    return res;
  };

  const performSignOut = async (message?: string) => {
    try {
      localStorage.removeItem('hotelflow_login_timestamp');
      await signOut();
      setSession(null);
      setUserProfile(null);
      setViewMode('list');
      if (message) {
        alert(message);
      }
    } catch (err) {
      console.error("Error during sign out:", err);
    }
  };

  const handleLogout = async () => {
    if (confirm('Apakah Anda yakin ingin keluar?')) {
      await performSignOut();
    }
  };

  const calculateSubtotal = (inv: Invoice) => inv.items.reduce((sum, item) => sum + (item.quantity * item.nights * item.unitPrice), 0);
  const calculateTotal = (inv: Invoice) => calculateSubtotal(inv) - inv.discount;
  const calculatePayments = (inv: Invoice) => inv.payments.reduce((sum, p) => sum + p.amount, 0);
  const calculateBalance = (inv: Invoice) => calculateTotal(inv) - calculatePayments(inv);
  const formatCurrency = (val: number) => val.toLocaleString('id-ID');

  const handleSaveInvoice = async () => {
    if (!currentInvoice) return;

    const isDuplicate = invoices.some(inv => 
      inv.invoiceNumber === currentInvoice.invoiceNumber && inv.id !== currentInvoice.id
    );

    if (isDuplicate) {
      alert(`Gagal menyimpan: Nomor Invoice "${currentInvoice.invoiceNumber}" sudah digunakan oleh data lain. Silakan perbarui nomor invoice.`);
      return;
    }

    const finalizedInvoice = { ...currentInvoice, hotelSnap: activeSettings };
    lastAutoSavedInvoiceRef.current = JSON.stringify(finalizedInvoice);
    
    setCurrentInvoice(finalizedInvoice);
    setViewMode('view');

    if (session) {
      setSyncStatus('syncing');
      const success = await upsertInvoiceToSupabase(finalizedInvoice);
      if (success) {
        setInvoices(prev => {
          const exists = prev.some(inv => inv.id === finalizedInvoice.id);
          return exists
            ? prev.map(inv => (inv.id === finalizedInvoice.id ? finalizedInvoice : inv))
            : [finalizedInvoice, ...prev];
        });
        setSyncStatus('success');
        if (pendingReservationInvoiceLink && pendingReservationInvoiceLink.invoiceId === finalizedInvoice.id) {
          const updatedReservations = reservations.map((r) =>
            r.id === pendingReservationInvoiceLink.reservationId
              ? { ...r, invoiceId: finalizedInvoice.id, updatedAt: new Date().toISOString() }
              : r
          );
          setPendingReservationInvoiceLink(null);
          await handleSaveReservations(updatedReservations);
        }
      } else {
        setSyncStatus('error');
        alert('Gagal menyimpan invoice ke Supabase.');
      }
      setTimeout(() => setSyncStatus('idle'), 3000);
    }
  };

  const canDeleteInvoice = userProfile?.role === 'admin' || userProfile?.role === 'super-admin' || userProfile?.email === MASTER_ADMIN;

  const handleDeleteInvoice = async (invoiceToDelete: Invoice) => {
    if (!canDeleteInvoice) {
      alert('Akses Ditolak: Hanya Admin atau Super Admin yang berhak menghapus invoice.');
      return;
    }

    const confirmMessage = `Apakah Anda yakin ingin MENGHAPUS PERMANEN invoice "${invoiceToDelete.invoiceNumber}" atas nama "${invoiceToDelete.guest.name || 'Tamu'}"?\n\nTindakan ini tidak dapat dibatalkan.`;
    if (!confirm(confirmMessage)) return;

    setSyncStatus('syncing');
    try {
      const success = await deleteInvoiceFromSupabase(invoiceToDelete.id);
      if (success) {
        setInvoices(prev => prev.filter(inv => inv.id !== invoiceToDelete.id));
        if (currentInvoice?.id === invoiceToDelete.id) {
          setCurrentInvoice(null);
          setViewMode('list');
        }
        setSyncStatus('success');
        alert(`Invoice "${invoiceToDelete.invoiceNumber}" berhasil dihapus.`);
      } else {
        setSyncStatus('error');
        alert('Gagal menghapus invoice dari database. Pastikan koneksi internet stabil.');
      }
    } catch (err: any) {
      setSyncStatus('error');
      alert('Terjadi kesalahan saat menghapus invoice: ' + (err.message || ''));
    } finally {
      setTimeout(() => setSyncStatus('idle'), 2000);
    }
  };

  const handleGenerateAINote = async () => {
    if (!currentInvoice || !currentInvoice.guest.name) return;
    setIsGeneratingNote(true);
    try {
      const aiNote = await generatePersonalizedNote(currentInvoice);
      setCurrentInvoice({ ...currentInvoice, remarks: aiNote });
    } catch (error) {
      console.error("Failed to generate AI note:", error);
    } finally {
      setIsGeneratingNote(false);
    }
  };

  const downloadPDF = () => {
    if (!currentInvoice) return;
    const element = document.getElementById('invoice-content');
    if (!element) return;
    
    const opt = {
      margin: 0,
      filename: `Invoice ${currentInvoice.invoiceNumber} - ${currentInvoice.guest.name || 'GUEST'}.pdf`,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { 
        scale: 2, 
        useCORS: true, 
        letterRendering: true, 
        backgroundColor: '#FFFFFF',
        scrollY: 0, 
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };
    
    const container = document.querySelector('.invoice-preview-container');
    if (container) container.scrollTop = 0;

    html2pdf().set(opt).from(element).save();
  };

  const handleUpdateItem = (id: string, updates: Partial<InvoiceItem>) => {
    if (!currentInvoice) return;
    setCurrentInvoice({
      ...currentInvoice,
      items: currentInvoice.items.map(item => item.id === id ? { ...item, ...updates } : item)
    });
  };

  const handleDeleteItem = (id: string) => {
    if (!currentInvoice) return;
    setCurrentInvoice({
      ...currentInvoice,
      items: currentInvoice.items.filter(i => i.id !== id)
    });
  };

  const handleUpdatePayment = (id: string, updates: Partial<Payment>) => {
    if (!currentInvoice) return;
    setCurrentInvoice({
      ...currentInvoice,
      payments: currentInvoice.payments.map(p => p.id === id ? { ...p, ...updates } : p)
    });
  };

  const handleDeletePayment = (id: string) => {
    if (!currentInvoice) return;
    setCurrentInvoice({
      ...currentInvoice,
      payments: currentInvoice.payments.filter(p => p.id !== id)
    });
  };

  const createNewInvoice = () => {
    setPendingReservationInvoiceLink(null);
    const id = Math.random().toString(36).substr(2, 9);
    const lastCashier = invoices.length > 0 ? invoices[0].cashierName : '';
    const currentYear = new Date().getFullYear();
    const today = new Date().toISOString().split('T')[0];
    const prefix = `${activeCategory === 'villa' ? 'VIL' : 'INV'}-${currentYear}-`;
    const sequenceNumbers = invoices
      .filter(inv => inv.category === activeCategory && inv.invoiceNumber.startsWith(prefix))
      .map(inv => parseInt(inv.invoiceNumber.split('-').pop() || '0', 10));
    const nextSequence = (sequenceNumbers.length > 0 ? Math.max(...sequenceNumbers) : 0) + 1;
    
    setCurrentInvoice({
      id,
      category: activeCategory,
      invoiceNumber: `${prefix}${nextSequence.toString().padStart(4, '0')}`,
      date: today,
      guest: { ...INITIAL_GUEST },
      stay: { ...INITIAL_STAY, roomType: activeRoomTypes[0] },
      items: [{ id: '1', date: today, description: '', quantity: 1, nights: 1, unitPrice: 0, total: 0 }],
      payments: [],
      taxRate: 0, discount: 0, status: 'draft', notes: '', remarks: '', hotelSnap: activeSettings,
      cashierName: lastCashier || ''
    });
    setViewMode('create');
  };

  const handleCreateInvoiceFromReservation = (res: RoomReservation) => {
    const id = Math.random().toString(36).substr(2, 9);
    const targetCategory: 'hotel' | 'villa' = res.category || 'hotel';
    const targetSettings = targetCategory === 'villa' ? villaSettings : hotelSettings;
    const targetRoomTypes = targetCategory === 'villa' ? VILLA_ROOM_TYPES : ROOM_TYPES;
    const lastCashier = invoices.length > 0 ? invoices[0].cashierName : '';
    const currentYear = new Date().getFullYear();
    const today = new Date().toISOString().split('T')[0];
    const prefix = `${targetCategory === 'villa' ? 'VIL' : 'INV'}-${currentYear}-`;
    const sequenceNumbers = invoices
      .filter(inv => inv.category === targetCategory && inv.invoiceNumber.startsWith(prefix))
      .map(inv => parseInt(inv.invoiceNumber.split('-').pop() || '0', 10));
    const nextSequence = (sequenceNumbers.length > 0 ? Math.max(...sequenceNumbers) : 0) + 1;

    let nights = 1;
    if (res.checkIn && res.checkOut) {
      const [y1, m1, d1] = res.checkIn.split('-').map(Number);
      const [y2, m2, d2] = res.checkOut.split('-').map(Number);
      if (y1 && m1 && d1 && y2 && m2 && d2) {
        const dt1 = new Date(y1, m1 - 1, d1);
        const dt2 = new Date(y2, m2 - 1, d2);
        const diff = Math.round((dt2.getTime() - dt1.getTime()) / (1000 * 60 * 60 * 24));
        if (!isNaN(diff) && diff > 0) nights = diff;
      }
    }

    const rate = res.nightlyRate || 0;
    const resolvedRoomType = res.roomType || targetRoomTypes[0];

    setActiveCategory(targetCategory);
    setPendingReservationInvoiceLink({ reservationId: res.id, invoiceId: id });
    setCurrentInvoice({
      id,
      category: targetCategory,
      invoiceNumber: `${prefix}${nextSequence.toString().padStart(4, '0')}`,
      date: today,
      guest: {
        name: res.guestName || '',
        company: '',
        email: res.guestEmail || '',
        phone: res.guestPhone || '',
        address: ''
      },
      stay: {
        roomNumber: res.roomNumber || '',
        roomType: resolvedRoomType,
        guestType: res.guestType || GUEST_TYPES[0],
        checkIn: res.checkIn || today,
        checkOut: res.checkOut || today,
        guestsCount: res.guestsCount || 1
      },
      items: [
        {
          id: '1',
          date: res.checkIn || today,
          description: `Sewa Kamar ${res.roomNumber} (${resolvedRoomType})`,
          quantity: 1,
          nights,
          unitPrice: rate,
          total: nights * rate
        }
      ],
      payments:
        res.depositAmount && res.depositAmount > 0
          ? [
              {
                id: 'dp-1',
                date: today,
                description: 'Deposit Reservasi',
                method: 'Transfer',
                amount: res.depositAmount
              }
            ]
          : [],
      taxRate: 0,
      discount: 0,
      status: 'draft',
      notes: res.notes || '',
      remarks: '',
      hotelSnap: targetSettings,
      cashierName: lastCashier || ''
    });
    setViewMode('create');
  };

  const filteredInvoices = invoices.filter(inv => {
    const matchesCategory = inv.category === activeCategory;
    const matchesSearch = 
      inv.guest.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
      inv.invoiceNumber.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (inv.guest.company || '').toLowerCase().includes(searchQuery.toLowerCase());
    
    const matchesStatus = statusFilter === 'all' || inv.status === statusFilter;
    
    const matchesStartDate = !startDate || inv.date >= startDate;
    const matchesEndDate = !endDate || inv.date <= endDate;

    return matchesCategory && matchesSearch && matchesStatus && matchesStartDate && matchesEndDate;
  });

  const handleSettingsClick = (tab?: 'profile' | 'banners' | 'accounts' | 'backup') => {
    setSettingsInitialTab(tab);
    setPinValue('');
    setPinError(false);
    setShowPinModal(true);
  };

  const handlePinSubmit = (val: string) => {
    const targetPin = activeSettings.settingsPin || "1234";
    if (val === targetPin) {
      setShowPinModal(false);
      setViewMode('settings');
    } else {
      setPinError(true);
      setPinValue('');
      setTimeout(() => setPinError(false), 500);
    }
  };

  const handlePinDigit = (digit: string) => {
    const newVal = pinValue + digit;
    if (newVal.length <= 4) {
      setPinValue(newVal);
      if (newVal.length === 4) {
        setTimeout(() => handlePinSubmit(newVal), 100);
      }
    }
  };

  if (!session) return <Auth hotelName={activeSettings.name} />;

  // --- Subscription Check Logic with Grace Period (Waktu Jatuh Tempo) ---
  const isSuperAdmin = userProfile?.role === 'super-admin' || userProfile?.email === MASTER_ADMIN;
  
  const isSubscriptionValid = (() => {
    if (!userProfile) return false;
    if (userProfile.subscription_status !== 'active') return false;
    if (!userProfile.subscription_end_date) return false;

    const endDate = new Date(userProfile.subscription_end_date);
    const graceDays = typeof userProfile.grace_period_days === 'number' ? userProfile.grace_period_days : 3;
    const finalDeadline = new Date(endDate);
    finalDeadline.setDate(finalDeadline.getDate() + graceDays);

    return new Date() <= finalDeadline;
  })();
  
  if (!isSuperAdmin && !isSubscriptionValid && userProfile) {
    return <SubscriptionBlock user={userProfile} onLogout={handleLogout} />;
  }
  // ----------------------------------------------------------------------

  const isAdminAccount =
    isSuperAdmin ||
    userProfile?.role === 'admin' ||
    userProfile?.role === 'super-admin';

  const isCurrentUserPaymentUnpaid =
    !!userProfile &&
    !isSuperAdmin &&
    (userProfile.payment_status === 'unpaid' || userProfile.subscription_status !== 'active');

  const dashboardInvoiceStats: InvoiceStatsSummary = {
    totalInvoices: invoices.length,
    totalItems: invoices.reduce((sum, inv) => sum + (inv.items?.length || 0), 0),
    hotelInvoices: invoices.filter((inv) => (inv.category || 'hotel') === 'hotel').length,
    villaInvoices: invoices.filter((inv) => inv.category === 'villa').length
  };

  const invoiceCalculations = currentInvoice ? {
    subtotal: calculateSubtotal(currentInvoice),
    total: calculateTotal(currentInvoice),
    paid: calculatePayments(currentInvoice),
    balance: calculateBalance(currentInvoice)
  } : { subtotal: 0, total: 0, paid: 0, balance: 0 };

  return (
    <div className="h-screen bg-slate-50 flex flex-col overflow-hidden">
      <header className="bg-white/95 backdrop-blur-md border-b border-slate-200/80 h-16 shrink-0 flex items-center z-50 no-print shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
        <div className="max-w-[1600px] w-full mx-auto px-3 sm:px-5 lg:px-6 flex justify-between items-center gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
            {/* Tombol Ikon Menu untuk Slide Side Menu */}
            <button
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              className="p-2 rounded-xl border border-slate-200 bg-slate-50/80 text-slate-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600 transition-all active:scale-95 shrink-0"
              title="Buka Menu Navigasi"
              aria-label="Buka Menu"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>

            {/* Logo & Judul Header: VELL HOTEL & Blue Orchid Hotel */}
            <div
              className="flex items-center gap-2.5 cursor-pointer min-w-0 group"
              onClick={() => { setViewMode('list'); setActiveCategory('hotel'); }}
            >
              <img
                src="/assets/vell-logo.png"
                alt="VELL Logo"
                className="h-5 sm:h-6 w-auto object-contain shrink-0 transition-transform duration-200 group-hover:scale-105"
              />
              <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2.5 min-w-0">
                <h1 className="text-xs sm:text-base font-black text-slate-900 tracking-tight uppercase italic leading-tight whitespace-nowrap">
                  VELL HOTEL
                </h1>
                <div className="w-px h-4 bg-slate-200 hidden sm:block shrink-0"></div>
                <h2 className="text-[10px] sm:text-xs font-bold text-indigo-600 tracking-wide leading-tight truncate">
                  Blue Orchid Hotel
                </h2>
              </div>
            </div>
          </div>
          
          <div className="flex items-center gap-2 lg:gap-3 shrink-0">
            {isCurrentUserPaymentUnpaid && userProfile && (
              <button
                type="button"
                onClick={() => setBillingNoticeProfile(userProfile)}
                className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-[10px] sm:text-xs font-extrabold flex items-center gap-1.5 animate-pulse transition-all"
                title="Klik untuk melihat tagihan subscription yang belum lunas"
              >
                <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0"></span>
                <span className="hidden sm:inline">Tagihan Belum Lunas</span>
                <span className="sm:hidden">Belum Lunas</span>
              </button>
            )}

            {syncStatus !== 'idle' && (
              <div className={`px-3 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest flex items-center gap-2 ${
                syncStatus === 'syncing' ? 'bg-slate-100 text-slate-500' :
                syncStatus === 'success' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
              }`}>
                {syncStatus === 'syncing' && <div className="w-2 h-2 border border-slate-400 border-t-transparent animate-spin rounded-full"></div>}
                {syncStatus}
              </div>
            )}

            <button
              type="button"
              onClick={() => setViewMode('reservations')}
              className={`px-3 py-2 rounded-xl text-xs lg:text-sm font-bold border transition-all flex items-center gap-1.5 ${
                viewMode === 'reservations'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700 shadow-sm'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-indigo-200 hover:text-indigo-600'
              }`}
              title="Kalender Reservasi & Ketersediaan Kamar 1 Bulan"
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="hidden md:inline">Kalender</span>
            </button>

            <button onClick={createNewInvoice} className="bg-indigo-600 text-white px-3 lg:px-4 py-2 rounded-xl text-xs lg:text-sm font-bold shadow-md hover:bg-indigo-700 active:scale-95 transition-all flex items-center gap-1.5">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" /></svg>
              <span className="hidden sm:inline">Buat Invoice</span>
              <span className="sm:hidden">Buat</span>
            </button>

            {/* Foto Profil Akun Google (Tombol Profil Login & Sesi) */}
            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                onClick={() => setShowProfileMenu(prev => !prev)}
                className={`flex items-center gap-2 p-1 pl-1.5 pr-2.5 rounded-full border transition-all duration-200 group focus:outline-none focus:ring-2 focus:ring-indigo-500/20 active:scale-95 ${
                  showProfileMenu 
                    ? 'bg-indigo-50 border-indigo-300 ring-2 ring-indigo-500/20 shadow-sm' 
                    : 'bg-white border-slate-200 hover:border-indigo-300 hover:shadow-sm'
                }`}
                title="Lihat Profil Akun Google & Sisa Waktu Sesi"
                aria-label="Profil Akun"
              >
                {/* Avatar Foto Profil Google / Fallback Inisial */}
                <div className="relative w-8 h-8 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white font-bold text-xs shadow-sm ring-2 ring-white shrink-0">
                  {session?.user?.photoURL || userProfile?.photoURL ? (
                    <img
                      src={session?.user?.photoURL || userProfile?.photoURL}
                      alt={session?.user?.displayName || 'Avatar'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        (e.target as HTMLElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <span>
                      {((session?.user?.displayName || userProfile?.fullName || session?.user?.email || 'U')[0] || 'U').toUpperCase()}
                    </span>
                  )}
                  {/* Status dot online */}
                  <span className="absolute bottom-0 right-0 w-2 h-2 bg-emerald-500 rounded-full ring-1 ring-white"></span>
                </div>

                {/* Nama Ringkas & Role di Desktop */}
                <div className="hidden md:flex flex-col items-start text-left leading-none">
                  <span className="text-[11px] font-bold text-slate-800 max-w-[110px] truncate">
                    {session?.user?.displayName || userProfile?.fullName || session?.user?.email?.split('@')[0]}
                  </span>
                  <span className="text-[9px] font-semibold text-slate-400 capitalize mt-0.5">
                    {userProfile?.role ? userProfile.role.replace('-', ' ') : 'User'}
                  </span>
                </div>

                {/* Arrow Icon */}
                <svg
                  className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
                    showProfileMenu ? 'rotate-180 text-indigo-600' : 'group-hover:text-slate-600'
                  }`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {/* Popover / Dropdown Menu Profil Login */}
              {showProfileMenu && (
                <div className="absolute right-0 top-full mt-2.5 w-80 sm:w-88 bg-white rounded-2xl shadow-2xl border border-slate-100 p-4 z-50 animate-fade-in">
                  {/* Header Profil */}
                  <div className="flex items-center gap-3 pb-3 border-b border-slate-100">
                    <div className="relative w-12 h-12 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white font-bold text-base shadow-md ring-2 ring-indigo-50 shrink-0">
                      {session?.user?.photoURL || userProfile?.photoURL ? (
                        <img
                          src={session?.user?.photoURL || userProfile?.photoURL}
                          alt={session?.user?.displayName || 'Google Avatar'}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span>
                          {((session?.user?.displayName || userProfile?.fullName || session?.user?.email || 'U')[0] || 'U').toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <h4 className="text-xs font-bold text-slate-900 truncate">
                        {session?.user?.displayName || userProfile?.fullName || 'Pengguna Akun Google'}
                      </h4>
                      <p className="text-[11px] text-slate-500 font-medium truncate mt-0.5" title={session?.user?.email}>
                        {session?.user?.email}
                      </p>
                      {userProfile?.role && (
                        <span className={`inline-block mt-1 px-2 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider ${
                          userProfile.role === 'super-admin' ? 'bg-amber-100 text-amber-700 border border-amber-200' :
                          userProfile.role === 'admin' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {userProfile.role.replace('-', ' ')}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Sisa Waktu Sesi Dinamis */}
                  <div className="mt-3 bg-slate-50 rounded-xl p-3 border border-slate-100">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-slate-700">
                        <svg className="w-4 h-4 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                        <span className="text-[11px] font-bold">Sisa Sesi Login</span>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full font-mono text-xs font-extrabold ${
                        sessionRemainingSeconds < 300 
                          ? 'bg-rose-100 text-rose-700 animate-pulse' 
                          : 'bg-indigo-100 text-indigo-700'
                      }`}>
                        {Math.floor(sessionRemainingSeconds / 3600).toString().padStart(2, '0')}:
                        {Math.floor((sessionRemainingSeconds % 3600) / 60).toString().padStart(2, '0')}:
                        {(sessionRemainingSeconds % 60).toString().padStart(2, '0')}
                      </span>
                    </div>
                    <div className="mt-2 w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                      <div 
                        className={`h-full transition-all duration-1000 ${
                          sessionRemainingSeconds < 300 ? 'bg-rose-500' : 'bg-indigo-600'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, (sessionRemainingSeconds / activeSessionDurationSeconds) * 100))}%` }}
                      ></div>
                    </div>
                    <p className="text-[9px] text-slate-400 mt-1.5 leading-snug">
                      {sessionRemainingSeconds < 300 
                        ? '⚠️ Sesi akan segera berakhir dalam beberapa menit demi keamanan.'
                        : `Batas sesi akun ini: ${activeSessionHours} jam (diatur di Manajemen Akun).`}
                    </p>
                  </div>

                  {/* Status Langganan, Pembayaran & Jatuh Tempo */}
                  <div className="mt-2.5 px-3 py-2 bg-slate-50/70 rounded-xl border border-slate-100 text-[10px] space-y-1">
                    <div className="flex justify-between items-center text-slate-500">
                      <span>Status Langganan</span>
                      <span className={`font-bold capitalize ${
                        userProfile?.subscription_status === 'active' ? 'text-emerald-600' :
                        userProfile?.subscription_status === 'trial' ? 'text-indigo-600' : 'text-amber-600'
                      }`}>
                        {userProfile?.subscription_status || 'Aktif'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-slate-500">
                      <span>Status Pembayaran</span>
                      <span className={`font-extrabold uppercase ${
                        isCurrentUserPaymentUnpaid ? 'text-rose-600' : 'text-emerald-600'
                      }`}>
                        {isCurrentUserPaymentUnpaid ? 'Belum Lunas' : 'Lunas'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-slate-500">
                      <span>Jatuh Tempo Pembayaran</span>
                      <span className="font-bold text-slate-700">
                        {isSuperAdmin
                          ? 'Permanen (Super Admin)'
                          : userProfile?.subscription_end_date
                          ? new Date(userProfile.subscription_end_date).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
                          : 'Belum diatur'}
                      </span>
                    </div>
                    {isCurrentUserPaymentUnpaid && userProfile && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowProfileMenu(false);
                          setBillingNoticeProfile(userProfile);
                        }}
                        className="mt-1.5 w-full py-1.5 px-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-[10px] transition-all"
                      >
                        Lihat &amp; Unduh Tagihan Subscription
                      </button>
                    )}
                  </div>

                  {/* Tombol Logout di Dalam Menu Profil */}
                  <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setShowProfileMenu(false);
                        handleLogout();
                      }}
                      className="w-full py-2.5 px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-xs rounded-xl flex items-center justify-center gap-2 transition-all active:scale-98 shadow-sm"
                    >
                      <svg className="w-4 h-4 text-rose-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                      </svg>
                      <span>Keluar Akun (Logout)</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Backdrop Overlay untuk Slide Side Menu */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] z-[60] no-print transition-opacity"
          onClick={() => setIsSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Slide Side Menu Drawer (Tersembunyi hingga ikon menu ditekan) */}
      <aside
        className={`fixed inset-y-0 left-0 z-[70] w-72 max-w-[85vw] bg-white shadow-2xl border-r border-slate-200 flex flex-col transform transition-transform duration-300 ease-out no-print ${
          isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
        aria-label="Menu Navigasi Samping"
      >
        {/* Drawer Header */}
        <div className="px-5 h-16 border-b border-slate-100 flex items-center justify-between bg-slate-50/60 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/assets/vell-logo.png"
              alt="VELL Logo"
              className="h-5 w-auto object-contain shrink-0"
            />
            <div className="flex flex-col min-w-0">
              <span className="text-sm font-black text-slate-900 uppercase italic tracking-tight leading-none">
                VELL HOTEL
              </span>
              <span className="text-[10px] font-bold text-indigo-600 tracking-wide mt-0.5 truncate">
                Blue Orchid Hotel
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsSidebarOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors"
            title="Tutup Menu"
            aria-label="Tutup Menu"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Drawer Menu Items */}
        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          <div>
            <p className="px-3 text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
              Menu Utama
            </p>
            <nav className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  setActiveCategory('hotel');
                  setViewMode('list');
                  setIsSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'list' && activeCategory === 'hotel'
                    ? 'bg-slate-900 text-white shadow-md'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
                <span>Hotel & Cottage</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveCategory('villa');
                  setViewMode('list');
                  setIsSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'list' && activeCategory === 'villa'
                    ? 'bg-slate-900 text-white shadow-md'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
                </svg>
                <span>Villa</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setViewMode('reservations');
                  setIsSidebarOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'reservations'
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <span className="truncate">Kalender &amp; Reservasi</span>
                </span>
                {(reservations || []).filter((r) => r.status === 'reserved' || r.status === 'checked_in').length > 0 && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[9px] font-black shrink-0 ${
                      viewMode === 'reservations'
                        ? 'bg-white/20 text-white'
                        : 'bg-indigo-100 text-indigo-700'
                    }`}
                  >
                    {(reservations || []).filter((r) => r.status === 'reserved' || r.status === 'checked_in').length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setViewMode('statistics');
                  setIsSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                  viewMode === 'statistics'
                    ? 'bg-indigo-600 text-white shadow-md'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
                <span>Statistik Data Hotel</span>
              </button>

              {!isAdminAccount && userProfile && (
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('payment');
                    setIsSidebarOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                    viewMode === 'payment'
                      ? 'bg-indigo-600 text-white shadow-md'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                    </svg>
                    <span>Pembayaran</span>
                  </span>
                  {isCurrentUserPaymentUnpaid && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase shrink-0 ${
                        viewMode === 'payment'
                          ? 'bg-white text-rose-600'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      Belum Lunas
                    </span>
                  )}
                </button>
              )}

              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setIsSidebarOpen(false);
                    handleSettingsClick();
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-bold transition-all ${
                    viewMode === 'settings'
                      ? 'bg-indigo-600 text-white shadow-md'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                  <span>Settings</span>
                </button>
              )}
            </nav>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <p className="px-3 text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
              Aksi Cepat
            </p>
            <button
              type="button"
              onClick={() => {
                setIsSidebarOpen(false);
                createNewInvoice();
              }}
              className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md transition-all active:scale-95"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M12 4v16m8-8H4" />
              </svg>
              <span>Buat Invoice Baru</span>
            </button>
          </div>
        </div>

        {/* Drawer Footer */}
        <div className="p-4 border-t border-slate-100 bg-slate-50/80 space-y-2 shrink-0">
          <div className="bg-white rounded-xl p-3 border border-slate-200/80 text-[11px]">
            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wider">Properti Aktif</p>
            <p className="font-bold text-slate-800 truncate mt-0.5">{activeSettings.name}</p>
            <p className="text-[10px] text-slate-500 truncate mt-1">{session?.user?.email}</p>
          </div>
          <p className="text-center text-[9px] font-bold text-slate-400 uppercase tracking-widest">
            VELL STUDIO • www.vellstudio.my.id
          </p>
        </div>
      </aside>

      <main className="flex-1 overflow-hidden flex flex-col relative">
        {dbNotice && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0 no-print">
            <div className="flex items-start sm:items-center gap-2">
              <span className="text-amber-600 font-black">!</span>
              <p className="leading-snug">
                <strong>Mode Penyimpanan Lokal Aktif:</strong> {dbNotice}
              </p>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
              {dbNotice.includes('Salin SQL Tabel') && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
                      alert('Script SQL tabel Supabase berhasil disalin! Tempel dan klik Run di menu SQL Editor pada dashboard Supabase Anda.');
                    } catch {
                      alert('Gagal menyalin otomatis. Anda dapat menyalin script SQL dari pesan asisten.');
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px]"
                >
                  Salin SQL Tabel
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  resetSupabaseCooldown();
                  setDbNotice(null);
                  loadCloudSettings('hotel', true);
                  loadCloudSettings('villa', true);
                  loadCloudBanners(true);
                  loadCloudRooms(true);
                  loadCloudReservations(true);
                  loadUnpaidAccountsSummary(true);
                  syncFromCloud(true);
                }}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[10px]"
              >
                Coba Hubungkan Ulang
              </button>
              <button
                type="button"
                onClick={() => setDbNotice(null)}
                className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold text-[10px]"
              >
                Tutup
              </button>
            </div>
          </div>
        )}
        {viewMode === 'list' && (
          <div className="flex-1 overflow-y-auto p-4 lg:p-6 max-w-[1600px] w-full mx-auto animate-fade-in flex flex-col h-full">
            <div className="flex-1">
              
              {/* Notifikasi Pembayaran Subscription Belum Lunas / Masa Toleransi / Jatuh Tempo */}
              {(() => {
                if (!userProfile) return null;

                // 1. Notifikasi khusus akun aktif yang status pembayarannya BELUM LUNAS atau dalam masa toleransi
                if (!isSuperAdmin) {
                  const now = new Date();
                  const endDate = userProfile.subscription_end_date ? new Date(userProfile.subscription_end_date) : null;
                  const graceDays = userProfile.grace_period_days ?? 3;
                  const finalDeadline = endDate ? new Date(endDate) : null;
                  if (finalDeadline) finalDeadline.setDate(finalDeadline.getDate() + graceDays);

                  const isPastEnd = endDate ? now > endDate : false;
                  const isWithinGrace = !!(endDate && finalDeadline && isPastEnd && now <= finalDeadline);
                  const daysUntilEnd = endDate ? Math.ceil((endDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : null;
                  const daysLeftInGrace = finalDeadline ? Math.ceil((finalDeadline.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : 0;
                  const isMarkedUnpaid = userProfile.payment_status === 'unpaid' || userProfile.subscription_status !== 'active';

                  if (isMarkedUnpaid || isWithinGrace) {
                    const waText = encodeURIComponent(
                      `Halo Admin VELL STUDIO, saya ingin konfirmasi pembayaran subscription HotelFlow (${activeSettings.name}) untuk akun ${userProfile.email}.`
                    );
                    return (
                      <div className="mb-6 bg-gradient-to-r from-rose-50 via-amber-50 to-rose-50 border-2 border-rose-300 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
                        <div className="flex items-start gap-3.5">
                          <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-sm text-lg">
                            💳
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="text-xs sm:text-sm font-black text-rose-900 uppercase tracking-wide">
                                Notifikasi Pembayaran Subscription: Belum Lunas
                              </p>
                              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black uppercase tracking-wider">
                                BELUM LUNAS
                              </span>
                            </div>
                            <p className="text-xs text-rose-800 mt-1 leading-relaxed">
                              {isWithinGrace && endDate && finalDeadline ? (
                                <>
                                  Masa aktif langganan telah jatuh tempo pada <strong>{endDate.toLocaleDateString('id-ID')}</strong>. Sisa masa toleransi: <strong>{daysLeftInGrace} hari lagi</strong> (hingga {finalDeadline.toLocaleDateString('id-ID')}). Segera lakukan pembayaran <strong>Rp 33.000</strong> (Rp 30.000/bln + Admin Rp 3.000).
                                </>
                              ) : (
                                <>
                                  Tagihan langganan bulanan untuk akun <strong>{userProfile.email}</strong> berstatus <strong>Belum Lunas</strong> (Rp 30.000/bln + Admin Rp 3.000 = <strong>Rp 33.000</strong>)
                                  {endDate ? ` — jatuh tempo ${endDate.toLocaleDateString('id-ID')}` : ''}.
                                </>
                              )}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setBillingNoticeProfile(userProfile)}
                            className="bg-white hover:bg-rose-100 text-rose-700 border border-rose-300 font-bold text-xs px-3.5 py-2 rounded-xl transition-all shadow-sm"
                          >
                            Lihat Tagihan PDF
                          </button>
                          <a
                            href={`https://wa.me/6282115123431?text=${waText}`}
                            target="_blank"
                            rel="noreferrer"
                            className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs px-4 py-2 rounded-xl text-center transition-all shadow"
                          >
                            Konfirmasi Pembayaran
                          </a>
                        </div>
                      </div>
                    );
                  } else if (daysUntilEnd !== null && daysUntilEnd <= 5 && daysUntilEnd > 0 && endDate) {
                    return (
                      <div className="mb-6 bg-indigo-50 border border-indigo-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
                        <div className="flex items-center gap-3">
                          <span className="text-xl">📅</span>
                          <div>
                            <p className="text-xs font-bold text-indigo-900">
                              Pengingat Langganan Bulanan: Jatuh tempo dalam {daysUntilEnd} hari ({endDate.toLocaleDateString('id-ID')})
                            </p>
                            <p className="text-[11px] text-indigo-600">
                              Toleransi pembayaran tersedia {graceDays} hari setelah tanggal jatuh tempo.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setBillingNoticeProfile(userProfile)}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs px-3.5 py-2 rounded-xl shrink-0 transition-all shadow-sm"
                        >
                          Lihat Billing
                        </button>
                      </div>
                    );
                  }
                }

                // 2. Ringkasan untuk Super Admin / Admin bila ada akun terdaftar yang status subscribe-nya Belum Lunas
                if ((isSuperAdmin || userProfile.role === 'admin') && unpaidAccounts.length > 0) {
                  return (
                    <div className="mb-6 bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-sm">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 text-base shadow-sm">
                          💳
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-xs font-black text-amber-900 uppercase tracking-wider">
                              Notifikasi Pembayaran: {unpaidAccounts.length} Akun Subscribe Belum Lunas
                            </p>
                            <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black uppercase">
                              BELUM LUNAS
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            {unpaidAccounts.map((acc) => (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={() => setBillingNoticeProfile(acc)}
                                className="text-[11px] font-bold bg-white hover:bg-rose-50 text-rose-700 border border-amber-300 px-2.5 py-1 rounded-lg transition-all"
                                title="Klik untuk lihat & unduh billing tagihan akun ini"
                              >
                                {acc.email} • Lihat Billing
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSettingsClick('accounts')}
                        className="bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs px-4 py-2 rounded-xl shrink-0 text-center transition-all shadow-sm self-start lg:self-center"
                      >
                        Kelola Pembayaran Akun
                      </button>
                    </div>
                  );
                }

                return null;
              })()}
              
              {/* Banner Slider */}
              {dashboardBanners.length > 0 && (() => {
                const safeBannerIndex = currentBannerIndex % dashboardBanners.length;
                return (
                  <div className="mb-8 rounded-3xl overflow-hidden relative shadow-lg shadow-indigo-100 group h-40 lg:h-48 transition-all">
                    {dashboardBanners.map((banner, index) => (
                      <div 
                        key={banner.id}
                        className={`absolute inset-0 transition-opacity duration-700 ease-in-out ${
                          index === safeBannerIndex ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        } ${banner.gradient}`}
                      >
                        <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/cubes.png')] opacity-10 mix-blend-overlay"></div>
                        <div className="relative z-20 h-full flex items-center px-6 lg:px-10 pr-24">
                          <div className="w-12 h-12 lg:w-16 lg:h-16 bg-white/20 backdrop-blur-sm rounded-2xl flex items-center justify-center text-2xl lg:text-3xl mr-4 lg:mr-6 shrink-0 shadow-inner border border-white/20">
                            {banner.icon}
                          </div>
                          <div className="text-white max-w-2xl">
                            <h3 className="text-lg lg:text-2xl font-black mb-1 lg:mb-2 tracking-tight">{banner.title}</h3>
                            <p className="text-xs lg:text-sm font-medium text-white/90 leading-relaxed max-w-xl">{banner.subtitle}</p>
                          </div>
                        </div>
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={() => handleSettingsClick('banners')}
                      className="absolute top-3 right-3 z-30 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity bg-black/25 hover:bg-black/40 backdrop-blur-sm text-white text-[10px] font-bold px-3 py-1.5 rounded-xl border border-white/20"
                      title="Ubah teks & tampilan Banner Slider"
                    >
                      Ubah Banner
                    </button>
                    
                    {/* Dots Navigation */}
                    <div className="absolute bottom-4 left-0 right-0 z-30 flex justify-center gap-2">
                      {dashboardBanners.map((b, idx) => (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setCurrentBannerIndex(idx)}
                          className={`h-2 lg:h-2.5 rounded-full transition-all duration-300 ${
                            idx === safeBannerIndex ? 'bg-white w-6 lg:w-8' : 'bg-white/40 hover:bg-white/60 w-2 lg:w-2.5'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                );
              })()}

              <div className="flex justify-between items-end mb-6">
                <div className="flex items-center gap-3">
                  <h2 className="text-xl lg:text-2xl font-bold text-slate-900">Dashboard {activeCategory === 'villa' ? 'Villa' : 'Hotel'}</h2>
                  <button
                    type="button"
                    onClick={() => {
                      resetSupabaseCooldown();
                      syncFromCloud(true);
                    }}
                    className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-full transition-all"
                    title="Muat Ulang Data"
                  >
                    <svg className={`w-4 h-4 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357-2H15" /></svg>
                  </button>
                </div>
                <div className="bg-slate-200 px-3 py-1 rounded-lg flex shadow-inner text-[9px] font-bold text-slate-500 uppercase tracking-widest">
                  {filteredInvoices.length} Items
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 mb-6 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                  <div className="md:col-span-5 relative">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block">Cari Tamu / Invoice</label>
                    <div className="relative">
                      <svg className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                      <input 
                        type="text" 
                        placeholder="Cari nama, company, atau invoice..." 
                        className="w-full pl-9 pr-4 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="md:col-span-3">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block">Filter Status</label>
                    <select 
                      className="w-full px-4 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:ring-1 focus:ring-indigo-500 transition-all bg-white"
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                    >
                      <option value="all">Semua Status</option>
                      <option value="draft">Draft</option>
                      <option value="paid">Paid (Lunas)</option>
                      <option value="cancelled">Cancelled</option>
                    </select>
                  </div>

                  <div className="md:col-span-4 flex justify-end">
                     <button 
                      onClick={() => { setSearchQuery(''); setStatusFilter('all'); setStartDate(''); setEndDate(''); }}
                      className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-4 py-2 rounded-xl hover:bg-indigo-100 transition-all flex items-center gap-2"
                     >
                       <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357-2H15" /></svg>
                       Atur Ulang Filter
                     </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-slate-50 pt-4">
                  <div className="flex flex-col sm:flex-row gap-4">
                    <div className="flex-1">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block">Dari Tanggal</label>
                      <input 
                        type="date" 
                        className="w-full px-4 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                      />
                    </div>
                    <div className="flex-1">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block">Sampai Tanggal</label>
                      <input 
                        type="date" 
                        className="w-full px-4 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:ring-1 focus:ring-indigo-500 transition-all"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              </div>
              
              <DesktopDashboardTable 
                invoices={filteredInvoices} 
                onSelect={(inv) => { setCurrentInvoice(inv); setViewMode('view'); }}
                formatCurrency={formatCurrency}
                calculateTotal={calculateTotal}
                canDelete={canDeleteInvoice}
                onDelete={handleDeleteInvoice}
              />

              <MobileDashboardList 
                invoices={filteredInvoices} 
                onSelect={(inv) => { setCurrentInvoice(inv); setViewMode('view'); }}
                formatCurrency={formatCurrency}
                calculateTotal={calculateTotal}
                canDelete={canDeleteInvoice}
                onDelete={handleDeleteInvoice}
              />
            </div>

            {/* Global Dashboard Footer */}
            <footer className="mt-8 pb-6 text-center">
              <p className="text-[10px] lg:text-xs font-bold text-slate-400 uppercase tracking-[0.2em]">
                Copyright 2026 by <a href="https://www.vellstudio.my.id" target="_blank" rel="noopener noreferrer" className="text-indigo-500 hover:text-indigo-700 transition-colors">VELL STUDIO</a>
              </p>
            </footer>
          </div>
        )}

        {viewMode === 'create' && currentInvoice && (
          <div className="flex-1 flex flex-col overflow-hidden bg-slate-50 animate-fade-in">
             <MobileInvoiceForm 
               invoice={currentInvoice}
               setInvoice={setCurrentInvoice}
               onSave={handleSaveInvoice}
               onCancel={() => setViewMode('list')}
               onUpdateItem={handleUpdateItem}
               onDeleteItem={handleDeleteItem}
               onUpdatePayment={handleUpdatePayment}
               onDeletePayment={handleDeletePayment}
               onGenerateAINote={handleGenerateAINote}
               isGeneratingNote={isGeneratingNote}
               formatCurrency={formatCurrency}
               calculations={invoiceCalculations}
               roomTypes={activeRoomTypes}
             />
             <DesktopInvoiceForm 
               invoice={currentInvoice}
               setInvoice={setCurrentInvoice}
               onSave={handleSaveInvoice}
               onCancel={() => setViewMode('list')}
               onUpdateItem={handleUpdateItem}
               onDeleteItem={handleDeleteItem}
               onUpdatePayment={handleUpdatePayment}
               onDeletePayment={handleDeletePayment}
               onGenerateAINote={handleGenerateAINote}
               isGeneratingNote={isGeneratingNote}
               formatCurrency={formatCurrency}
               calculations={invoiceCalculations}
               roomTypes={activeRoomTypes}
             />
          </div>
        )}

        {viewMode === 'view' && currentInvoice && (
          <div className="flex-1 flex flex-col overflow-hidden animate-fade-in">
            <div className="p-3 lg:p-4 bg-white border-b border-slate-200 flex flex-wrap gap-3 justify-between items-center no-print">
              <button onClick={() => setViewMode('list')} className="text-slate-500 font-bold text-xs flex items-center gap-2 hover:text-slate-900 bg-slate-100 px-3 py-2 rounded-xl">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" /></svg>
                Kembali
              </button>
              <div className="flex gap-2 flex-1 sm:flex-none justify-end">
                {canDeleteInvoice && (
                  <button 
                    onClick={() => handleDeleteInvoice(currentInvoice)} 
                    className="px-3 py-2 border border-rose-200 text-rose-600 rounded-xl text-[10px] lg:text-xs font-bold hover:bg-rose-50 flex items-center gap-1.5 transition-colors"
                    title="Hapus Invoice (Khusus Admin)"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                    Hapus
                  </button>
                )}
                <button onClick={() => setViewMode('create')} className="px-3 py-2 border border-slate-200 rounded-xl text-[10px] lg:text-xs font-bold text-slate-600 hover:bg-slate-50">Edit</button>
                <button onClick={() => window.print()} className="bg-slate-200 text-slate-700 px-3 py-2 rounded-xl text-[10px] lg:text-xs font-bold hover:bg-slate-300">Print</button>
                <button onClick={downloadPDF} className="bg-slate-900 text-white px-4 lg:px-6 py-2 rounded-xl text-[10px] lg:text-xs font-bold flex items-center gap-2 hover:bg-slate-800 transition-colors shadow-lg shadow-slate-200">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4 4m4 4V4" /></svg>
                  <span className="hidden xs:inline">Simpan PDF</span>
                  <span className="xs:hidden">PDF</span>
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto print:bg-white print:p-0 print:overflow-visible print:h-auto custom-scrollbar bg-slate-200/50">
              <div className="invoice-preview-container">
                <InvoicePreview invoice={currentInvoice} settings={activeSettings} />
              </div>
            </div>
          </div>
        )}

        {viewMode === 'settings' && (
          <div className="flex-1 overflow-y-auto p-4 lg:p-6 animate-fade-in">
            <div className="max-w-4xl mx-auto mb-4 bg-indigo-50 border border-indigo-100 p-4 rounded-2xl flex items-center justify-between">
              <h2 className="text-indigo-900 font-black text-sm uppercase tracking-widest">
                Pengaturan {activeCategory === 'villa' ? 'Villa' : 'Hotel'}
              </h2>
              <span className="text-[10px] text-indigo-400 font-bold uppercase italic">Ubah Profil & Nomor Rekening Sesuai Kategori</span>
            </div>
            <SettingsPage 
              category={activeCategory}
              settings={activeSettings} 
              allHotelSettings={{ hotel: hotelSettings, villa: villaSettings }}
              dashboardBanners={dashboardBanners}
              onSave={handleSaveSettings} 
              onSaveBanners={handleSaveBanners}
              currentUserRole={userProfile?.role}
              invoices={invoices}
              initialTab={settingsInitialTab}
              onProfilesChanged={(updatedProfiles) => {
                setUnpaidAccounts(updatedProfiles.filter(isProfilePaymentUnpaid));
              }}
              onInvoicesRestored={(restoredInvoices) => {
                setInvoices((prev) => {
                  const merged = new Map<string, Invoice>();
                  prev.forEach((inv) => merged.set(inv.id, inv));
                  restoredInvoices.forEach((inv) => merged.set(inv.id, inv));
                  return Array.from(merged.values()).sort((a, b) =>
                    (b.date || '').localeCompare(a.date || '')
                  );
                });
              }}
              onCurrentUserProfileUpdated={(updated) => {
                if (
                  updated.id === userProfile?.id ||
                  updated.email.toLowerCase() === userProfile?.email?.toLowerCase()
                ) {
                  setUserProfile(prev =>
                    prev
                      ? {
                          ...prev,
                          session_duration_hours: updated.session_duration_hours,
                          subscription_status: updated.subscription_status,
                          payment_status: updated.payment_status,
                          subscription_end_date: updated.subscription_end_date,
                          grace_period_days: updated.grace_period_days
                        }
                      : prev
                  );
                }
              }}
            />
          </div>
        )}

        {viewMode === 'statistics' && (
          <div className="flex-1 overflow-y-auto p-4 lg:p-6 animate-fade-in">
            <HotelStatisticsPage
              invoices={invoices}
              hotelSettings={hotelSettings}
              villaSettings={villaSettings}
              onSelectInvoice={(inv) => {
                setActiveCategory(inv.category || 'hotel');
                setCurrentInvoice(inv);
                setViewMode('view');
              }}
              onRefresh={() => syncFromCloud(true)}
            />
          </div>
        )}

        {viewMode === 'payment' && userProfile && (
          <div className="flex-1 overflow-y-auto p-4 lg:p-6 animate-fade-in print:overflow-visible print:p-0 print:bg-white">
            <PaymentBillingPage
              profile={userProfile}
              hotelSettings={hotelSettings}
              invoiceStats={dashboardInvoiceStats}
              onBack={() => setViewMode('list')}
            />
          </div>
        )}

        {viewMode === 'reservations' && (
          <div className="flex-1 overflow-y-auto p-4 lg:p-6 animate-fade-in">
            <RoomCalendarReservationPage
              activeCategory={activeCategory}
              rooms={rooms}
              reservations={reservations}
              invoices={invoices}
              onSaveRooms={handleSaveRooms}
              onUpsertRoom={handleUpsertRoom}
              onDeleteRoom={handleDeleteRoom}
              onSaveRoomsOneByOne={handleSaveRoomsOneByOne}
              onRefreshRooms={() => loadCloudRooms(true)}
              onSaveReservations={handleSaveReservations}
              onCreateInvoiceFromReservation={handleCreateInvoiceFromReservation}
              onOpenInvoice={(inv) => {
                setActiveCategory(inv.category || 'hotel');
                setCurrentInvoice(inv);
                setViewMode('view');
              }}
              onBack={() => setViewMode('list')}
            />
          </div>
        )}
      </main>

      {showPinModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in">
          <div className={`bg-white rounded-3xl shadow-2xl p-8 w-full max-w-xs text-center border border-white/20 transition-all ${pinError ? 'animate-shake' : 'animate-slide-up'}`}>
            <div className="w-16 h-16 bg-indigo-50 text-indigo-600 rounded-2xl flex items-center justify-center mx-auto mb-6">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
            </div>
            <h3 className="text-xl font-bold text-slate-800 mb-2">Akses Terbatas</h3>
            <p className="text-sm text-slate-500 mb-8 font-medium">Masukkan PIN untuk {activeSettings.name}</p>
            
            <div className="flex justify-center gap-4 mb-8">
              {[0, 1, 2, 3].map((i) => (
                <div 
                  key={i} 
                  className={`w-4 h-4 rounded-full border-2 transition-all duration-300 ${
                    pinValue.length > i 
                      ? 'bg-indigo-600 border-indigo-600 scale-125' 
                      : 'bg-transparent border-slate-200'
                  }`}
                />
              ))}
            </div>

            <div className="grid grid-cols-3 gap-3">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 'C', 0, '←'].map((key) => (
                <button
                  key={key}
                  onClick={() => {
                    if (key === 'C') setPinValue('');
                    else if (key === '←') setPinValue(prev => prev.slice(0, -1));
                    else handlePinDigit(key.toString());
                  }}
                  className="h-14 flex items-center justify-center rounded-2xl text-lg font-bold hover:bg-slate-50 active:bg-slate-100 transition-all text-slate-700"
                >
                  {key}
                </button>
              ))}
            </div>
            
            <button 
              onClick={() => setShowPinModal(false)}
              className="mt-6 text-xs font-bold text-slate-400 hover:text-rose-500 uppercase tracking-widest transition-colors"
            >
              Batal
            </button>
          </div>
        </div>
      )}

      <SubscriptionBillingModal
        isOpen={!!billingNoticeProfile}
        onClose={() => setBillingNoticeProfile(null)}
        profile={billingNoticeProfile}
        hotelSettings={hotelSettings}
        invoiceStats={dashboardInvoiceStats}
      />
    </div>
  );
};

export default App;
