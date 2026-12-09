
import React, { useState, useEffect } from 'react';
import { HotelSettings, UserProfile, UserRole, Invoice, BannerSlide } from '../types';
import { 
  uploadAsset, 
  fetchProfiles, 
  signUpNewUser, 
  upsertProfile,
  deleteProfile,
  fetchInvoicesFromSupabase,
  batchUpsertInvoicesToSupabase,
  SaveSettingsResult,
  SUPABASE_SETUP_SQL
} from '../services/supabaseService';
import { parseBackupFile, ParsedBackupResult } from '../services/backupRestoreService';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { HOTEL_INFO, DEFAULT_DASHBOARD_BANNERS, BANNER_GRADIENT_PRESETS } from '../constants';
import { SubscriptionBillingModal, InvoiceStatsSummary } from './SubscriptionBillingModal';

interface Props {
  category?: 'hotel' | 'villa';
  settings: HotelSettings;
  allHotelSettings?: { hotel: HotelSettings; villa: HotelSettings };
  dashboardBanners?: BannerSlide[];
  onSave: (settings: HotelSettings, silent?: boolean) => Promise<SaveSettingsResult | void> | void;
  onSaveBanners?: (slides: BannerSlide[]) => Promise<SaveSettingsResult | void> | void;
  currentUserRole?: UserRole;
  invoices?: Invoice[];
  onCurrentUserProfileUpdated?: (profile: UserProfile) => void;
  onProfilesChanged?: (profiles: UserProfile[]) => void;
  onInvoicesRestored?: (restoredInvoices: Invoice[]) => void;
  initialTab?: 'profile' | 'banners' | 'accounts' | 'backup';
}

// Configuration for Special Accounts
const MASTER_ADMIN = 'rifkiandrean@gmail.com';
const LOCKED_ACCOUNTS: Record<string, UserRole> = {
  'rifkiandrean@gmail.com': 'super-admin',
  'hotelpangandaranblueorchid@gmail.com': 'receptionist'
};

const SESSION_HOUR_PRESETS = [1, 2, 4, 6, 8, 12, 24, 48, 72, 168];
const BANNER_ICON_PRESETS = ['🏨', '✨', '🤖', '🌴', '💎', '📢', '🎉', '💳'];

export const SettingsPage: React.FC<Props> = ({
  category = 'hotel',
  settings,
  allHotelSettings,
  dashboardBanners,
  onSave,
  onSaveBanners,
  currentUserRole,
  invoices,
  onCurrentUserProfileUpdated,
  onProfilesChanged,
  onInvoicesRestored,
  initialTab
}) => {
  const [activeTab, setActiveTab] = useState<'profile' | 'banners' | 'accounts' | 'backup'>(initialTab || 'profile');
  const [formData, setFormData] = React.useState<HotelSettings>(settings);
  const [bannerSlidesForm, setBannerSlidesForm] = useState<BannerSlide[]>(
    dashboardBanners && dashboardBanners.length > 0 ? dashboardBanners : DEFAULT_DASHBOARD_BANNERS
  );
  const [previewBannerIdx, setPreviewBannerIdx] = useState(0);
  const [isSavingBanners, setIsSavingBanners] = useState(false);
  const [bannerSaveStatus, setBannerSaveStatus] = useState<{
    type: 'success' | 'error';
    text: string;
    missingTable?: boolean;
  } | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileSaveStatus, setProfileSaveStatus] = useState<{
    type: 'success' | 'error';
    text: string;
    missingTable?: boolean;
  } | null>(null);
  const [isUploading, setIsUploading] = useState<string | null>(null);
  const [assetStatus, setAssetStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [brokenAssets, setBrokenAssets] = useState<{ logo?: boolean; signature?: boolean; stamp?: boolean }>({});
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  // Backup Upload & Restore States
  const [parsedBackup, setParsedBackup] = useState<ParsedBackupResult | null>(null);
  const [isParsingBackup, setIsParsingBackup] = useState(false);
  const [isImportingBackup, setIsImportingBackup] = useState(false);
  const [importMode, setImportMode] = useState<'skip' | 'overwrite'>('skip');
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  
  // Account Management States
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [newUser, setNewUser] = useState({
    email: '',
    password: '',
    role: 'receptionist' as UserRole,
    session_duration_hours: 24
  });
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [customSessionEdit, setCustomSessionEdit] = useState<{ id: string; hours: string } | null>(null);

  // Billing & Invoice Stats States
  const [invoiceStats, setInvoiceStats] = useState<InvoiceStatsSummary>({
    totalInvoices: 0,
    totalItems: 0,
    hotelInvoices: 0,
    villaInvoices: 0,
  });
  const [isLoadingStats, setIsLoadingStats] = useState(false);
  const [billingProfile, setBillingProfile] = useState<UserProfile | null>(null);

  // Sync local form state when settings prop changes (e.g., after cloud sync)
  useEffect(() => {
    setFormData(settings);
    setBrokenAssets({});
  }, [settings]);

  useEffect(() => {
    setProfileSaveStatus(null);
  }, [category]);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (dashboardBanners && dashboardBanners.length > 0) {
      setBannerSlidesForm(dashboardBanners);
      setPreviewBannerIdx((prev) => (prev >= dashboardBanners.length ? 0 : prev));
    }
  }, [dashboardBanners]);

  const loadInvoiceStats = async () => {
    setIsLoadingStats(true);
    try {
      const allInvoices = invoices && invoices.length > 0 ? invoices : await fetchInvoicesFromSupabase();
      const totalInvoices = allInvoices.length;
      const totalItems = allInvoices.reduce((sum, inv) => sum + (inv.items?.length || 0), 0);
      const hotelInvoices = allInvoices.filter(inv => (inv.category || 'hotel') === 'hotel').length;
      const villaInvoices = allInvoices.filter(inv => inv.category === 'villa').length;
      setInvoiceStats({ totalInvoices, totalItems, hotelInvoices, villaInvoices });
    } catch (err) {
      console.error('Error fetching invoice stats:', err);
    } finally {
      setIsLoadingStats(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'accounts' && (currentUserRole === 'admin' || currentUserRole === 'super-admin')) {
      loadProfiles();
      loadInvoiceStats();
    }
  }, [activeTab, currentUserRole]);

  const loadProfiles = async () => {
    const data = await fetchProfiles();
    
    const processedData = data.map(p => {
      const emailLower = p.email.toLowerCase();
      
      // Enforce strict roles for specific emails based on LOCKED_ACCOUNTS config
      if (LOCKED_ACCOUNTS[emailLower]) {
        return { 
          ...p, 
          role: LOCKED_ACCOUNTS[emailLower],
          // Master admin always active
          ...(emailLower === MASTER_ADMIN ? { subscription_status: 'active' } : {})
        };
      }
      return p;
    });

    // Sort: Master Admin first, then alphabetical
    processedData.sort((a, b) => {
      if (a.email.toLowerCase() === MASTER_ADMIN) return -1;
      if (b.email.toLowerCase() === MASTER_ADMIN) return 1;
      return a.email.localeCompare(b.email);
    });

    setProfiles(processedData as UserProfile[]);
    onProfilesChanged?.(processedData as UserProfile[]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    setProfileSaveStatus(null);
    const cleanedFormData: HotelSettings = {
      ...formData,
      bankInfo: (formData.bankInfo || '').trim()
    };
    setFormData(cleanedFormData);
    try {
      const result = await onSave(cleanedFormData, true);
      const label = category === 'villa' ? 'Villa' : 'Hotel';
      if (result && !result.success) {
        setProfileSaveStatus({
          type: 'error',
          text: result.error || `Gagal menyimpan pengaturan ${label} ke Supabase. Data disimpan sementara di browser lokal.`,
          missingTable: result.missingTable
        });
      } else {
        setProfileSaveStatus({
          type: 'success',
          text: `Profil ${label} & Nomor Rekening berhasil disimpan ke Supabase!`
        });
      }
    } catch (err: any) {
      setProfileSaveStatus({
        type: 'error',
        text: err?.message || 'Terjadi kesalahan saat menyimpan pengaturan ke Supabase.'
      });
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUser.email) return;
    setIsCreatingUser(true);
    try {
      const emailLower = newUser.email.trim().toLowerCase();
      // Use email as document ID placeholder or hash if they haven't logged in yet
      const tempId = `google_${emailLower.replace(/[^a-zA-Z0-9]/g, '_')}`;
      const { error } = await upsertProfile({
        id: tempId,
        email: emailLower,
        role: newUser.role,
        subscription_status: 'active',
        session_duration_hours: newUser.session_duration_hours || 24,
        updated_at: new Date().toISOString()
      });
      if (error) throw error;
      alert(`Email ${emailLower} berhasil diotorisasi! Staf dapat langsung login dengan akun Google mereka.`);
      setNewUser({ email: '', password: '', role: 'receptionist', session_duration_hours: 24 });
      loadProfiles();
    } catch (err: any) {
      alert('Error: ' + err.message);
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleChangeRole = async (userId: string, newRole: UserRole) => {
    if (!confirm(`Ubah role pengguna ini menjadi ${newRole}?`)) return;
    const profile = profiles.find(p => p.id === userId);
    if (profile) {
      const updated = { ...profile, role: newRole };
      const { error } = await upsertProfile(updated);
      if (error) {
        alert("Gagal mengubah role: " + error.message);
      } else {
        onCurrentUserProfileUpdated?.(updated);
        loadProfiles();
      }
    }
  };

  const handleChangeSessionDuration = async (userId: string, hours: number) => {
    const clampedHours = Math.max(1, Math.min(720, Math.round(hours)));
    const profile = profiles.find(p => p.id === userId);
    if (!profile) return;

    const updated: UserProfile = {
      ...profile,
      session_duration_hours: clampedHours,
      updated_at: new Date().toISOString()
    };

    const { error } = await upsertProfile(updated);
    if (error) {
      alert("Gagal memperbarui durasi sesi: " + error.message);
    } else {
      setCustomSessionEdit(null);
      onCurrentUserProfileUpdated?.(updated);
      loadProfiles();
    }
  };

  const handleUpdateSubscription = async (
    userId: string, 
    status: 'active' | 'inactive', 
    date?: string,
    graceDays?: number,
    paymentStatus?: 'paid' | 'unpaid'
  ) => {
    const profile = profiles.find(p => p.id === userId);
    if (profile) {
      const updates: Partial<UserProfile> = { 
        subscription_status: status,
        updated_at: new Date().toISOString()
      };
      if (date !== undefined) {
        // If date is in YYYY-MM-DD format from HTML input, set to end of that day (23:59:59)
        const dateObj = date.includes('T') ? new Date(date) : new Date(`${date}T23:59:59.999Z`);
        updates.subscription_end_date = isNaN(dateObj.getTime()) ? date : dateObj.toISOString();
      }
      if (graceDays !== undefined) updates.grace_period_days = graceDays;
      if (paymentStatus !== undefined) updates.payment_status = paymentStatus;
      
      try {
        const merged = { ...profile, ...updates };
        const { error } = await upsertProfile(merged);
        if (error) {
          console.error("Error updating subscription:", error);
          alert("Gagal memperbarui subscription: " + error.message);
        } else {
          onCurrentUserProfileUpdated?.(merged);
          loadProfiles();
        }
      } catch (err) {
        console.error("Error updating subscription:", err);
        alert("Terjadi kesalahan saat memperbarui subscription.");
      }
    }
  };

  const handleUpdatePaymentStatus = async (userId: string, paymentStatus: 'paid' | 'unpaid') => {
    const profile = profiles.find(p => p.id === userId);
    if (!profile) return;
    await handleUpdateSubscription(
      userId,
      profile.subscription_status || 'active',
      profile.subscription_end_date,
      profile.grace_period_days,
      paymentStatus
    );
  };

  const handleExtendMonthly = async (userId: string, monthsToAdd: number = 1) => {
    const profile = profiles.find(p => p.id === userId);
    if (!profile) return;

    const baseDate = profile.subscription_end_date && new Date(profile.subscription_end_date) > new Date()
      ? new Date(profile.subscription_end_date)
      : new Date();
    
    const newEnd = new Date(baseDate);
    newEnd.setMonth(newEnd.getMonth() + monthsToAdd);

    await handleUpdateSubscription(userId, 'active', newEnd.toISOString(), profile.grace_period_days ?? 3, 'paid');
  };

  const handleUpdateBannerField = (index: number, field: keyof BannerSlide, value: string) => {
    setBannerSlidesForm((prev) =>
      prev.map((slide, idx) => (idx === index ? { ...slide, [field]: value } : slide))
    );
    setBannerSaveStatus(null);
  };

  const handleAddBannerSlide = () => {
    const nextIdx = bannerSlidesForm.length % BANNER_GRADIENT_PRESETS.length;
    const newSlide: BannerSlide = {
      id: `slide_${Date.now()}`,
      title: `Info Promo & Layanan #${bannerSlidesForm.length + 1}`,
      subtitle: 'Tambahkan keterangan menarik untuk tampil di Banner Slider dashboard.',
      gradient: BANNER_GRADIENT_PRESETS[nextIdx].value,
      icon: BANNER_ICON_PRESETS[bannerSlidesForm.length % BANNER_ICON_PRESETS.length]
    };
    setBannerSlidesForm((prev) => {
      const next = [...prev, newSlide];
      setPreviewBannerIdx(next.length - 1);
      return next;
    });
    setBannerSaveStatus(null);
  };

  const handleRemoveBannerSlide = (index: number) => {
    if (bannerSlidesForm.length <= 1) {
      alert('Minimal harus ada 1 slide pada Banner Slider.');
      return;
    }
    setBannerSlidesForm((prev) => {
      const next = prev.filter((_, idx) => idx !== index);
      setPreviewBannerIdx((curr) => Math.min(curr, Math.max(0, next.length - 1)));
      return next;
    });
    setBannerSaveStatus(null);
  };

  const handleMoveBannerSlide = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= bannerSlidesForm.length) return;
    setBannerSlidesForm((prev) => {
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
    setPreviewBannerIdx(target);
    setBannerSaveStatus(null);
  };

  const handleResetBannersToDefault = () => {
    setBannerSlidesForm(DEFAULT_DASHBOARD_BANNERS.map((s) => ({ ...s })));
    setPreviewBannerIdx(0);
    setBannerSaveStatus(null);
  };

  const handleSaveBannersSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validSlides = bannerSlidesForm
      .map((slide) => ({
        ...slide,
        title: slide.title.trim(),
        subtitle: slide.subtitle.trim(),
        icon: slide.icon.trim() || '🏨'
      }))
      .filter((slide) => slide.title.length > 0 || slide.subtitle.length > 0);

    if (validSlides.length === 0) {
      setBannerSaveStatus({
        type: 'error',
        text: 'Minimal 1 slide harus memiliki judul atau deskripsi sebelum disimpan.'
      });
      return;
    }

    setIsSavingBanners(true);
    setBannerSaveStatus(null);
    try {
      const res = await onSaveBanners?.(validSlides);
      if (res && !res.success) {
        setBannerSaveStatus({
          type: 'error',
          text: res.error || 'Gagal menyimpan Banner Slider ke Supabase. Disimpan sementara di browser lokal.',
          missingTable: res.missingTable
        });
      } else {
        setBannerSlidesForm(validSlides);
        setBannerSaveStatus({
          type: 'success',
          text: `Berhasil menyimpan ${validSlides.length} slide Banner Slider ke Supabase!`
        });
      }
    } catch (err: any) {
      setBannerSaveStatus({
        type: 'error',
        text: err?.message || 'Terjadi kesalahan saat menyimpan Banner Slider ke Supabase.'
      });
    } finally {
      setIsSavingBanners(false);
    }
  };

  const handleDeleteAccount = async (profile: UserProfile) => {
    const emailLower = profile.email.toLowerCase();
    if (emailLower === MASTER_ADMIN) {
      alert("Akun MASTER (" + MASTER_ADMIN + ") dilindungi dan tidak dapat dihapus!");
      return;
    }

    const confirmDelete = confirm(
      `Apakah Anda yakin ingin MENGHAPUS AKUN "${profile.email}"?\n\nPengguna ini tidak akan dapat login lagi dan hak aksesnya akan dicabut permanen.`
    );
    if (!confirmDelete) return;

    try {
      const success = await deleteProfile(profile.id);
      if (success) {
        alert(`Akun "${profile.email}" berhasil dihapus.`);
        loadProfiles();
      } else {
        alert(`Gagal menghapus akun. Pastikan Anda memiliki hak akses.`);
      }
    } catch (err: any) {
      console.error("Delete account error:", err);
      alert("Terjadi kesalahan saat menghapus akun: " + (err.message || ''));
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>, field: 'signature' | 'stamp' | 'logo') => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;

    setIsUploading(field);
    setAssetStatus(null);
    try {
      const dataUrl = await uploadAsset(file, formData, field);
      if (!dataUrl) {
        throw new Error('Gagal memproses file gambar.');
      }

      const updatedData: HotelSettings = { ...formData, [field]: dataUrl };
      if (field === 'logo' && (!formData.stamp || formData.stamp === formData.logo || brokenAssets.stamp)) {
        updatedData.stamp = dataUrl;
      }

      setFormData(updatedData);
      setBrokenAssets(prev => ({
        ...prev,
        [field]: false,
        ...(field === 'logo' && updatedData.stamp === dataUrl ? { stamp: false } : {})
      }));

      const saveRes = await onSave(updatedData, true);
      const labelMap = {
        logo: 'Logo Hotel',
        signature: 'Tanda Tangan (otomatis dibuat transparan)',
        stamp: 'Cap Hotel'
      };
      if (saveRes && !saveRes.success) {
        setAssetStatus({
          type: 'error',
          text: saveRes.error || `${labelMap[field]} gagal disimpan ke Supabase (tersimpan sementara di browser lokal).`
        });
      } else {
        setAssetStatus({
          type: 'success',
          text: `${labelMap[field]} berhasil diunggah dan disimpan ke Supabase.`
        });
      }
    } catch (error: any) {
      console.error('Upload error:', error);
      const msg = error?.message || 'Gagal mengunggah gambar. Pastikan file berupa gambar valid (PNG/JPG).';
      setAssetStatus({ type: 'error', text: msg });
      alert(msg);
    } finally {
      setIsUploading(null);
      inputEl.value = '';
    }
  };

  const handleClearAsset = async (field: 'signature' | 'stamp' | 'logo') => {
    const updatedData: HotelSettings = { ...formData, [field]: '' };
    setFormData(updatedData);
    setBrokenAssets(prev => ({ ...prev, [field]: false }));
    const saveRes = await onSave(updatedData, true);
    const labelMap = { logo: 'Logo Hotel', signature: 'Tanda Tangan', stamp: 'Cap Hotel' };
    if (saveRes && !saveRes.success) {
      setAssetStatus({
        type: 'error',
        text: saveRes.error || `${labelMap[field]} gagal dihapus dari Supabase.`
      });
    } else {
      setAssetStatus({
        type: 'success',
        text: `${labelMap[field]} telah dihapus. Silakan unggah gambar baru.`
      });
    }
  };

  const canManageAccounts = currentUserRole === 'admin' || currentUserRole === 'super-admin';
  const canManageSubscriptions = currentUserRole === 'super-admin';

  const handleExportToExcel = async () => {
    setIsExporting(true);
    setExportStatus('Mengambil data dari database...');
    try {
      // 1. Fetch Invoices from Supabase
      const invoices = await fetchInvoicesFromSupabase();
      setExportStatus(`Memproses ${invoices.length} data tagihan...`);

      // 2. Prepare Invoices Sheet Data
      const invoiceRows = invoices.map(inv => {
        const subtotal = inv.items?.reduce((sum, item) => sum + (item.quantity * item.nights * item.unitPrice), 0) || 0;
        const total = subtotal - (inv.discount || 0);
        const paymentsTotal = inv.payments?.reduce((sum, p) => sum + p.amount, 0) || 0;
        const balance = total - paymentsTotal;

        return {
          'No. Invoice': inv.invoiceNumber,
          'Kategori': inv.category === 'villa' ? 'Villa' : 'Hotel',
          'Tanggal': inv.date,
          'Status': inv.status?.toUpperCase() || 'DRAFT',
          'Nama Tamu': inv.guest?.name || '-',
          'Perusahaan': inv.guest?.company || '-',
          'Email Tamu': inv.guest?.email || '-',
          'No. HP Tamu': inv.guest?.phone || '-',
          'Alamat Tamu': inv.guest?.address || '-',
          'No. Kamar': inv.stay?.roomNumber || '-',
          'Tipe Kamar': inv.stay?.roomType || '-',
          'Tipe Tamu': inv.stay?.guestType || '-',
          'Check-In': inv.stay?.checkIn || '-',
          'Check-Out': inv.stay?.checkOut || '-',
          'Jumlah Tamu': inv.stay?.guestsCount || 1,
          'Subtotal (Rp)': subtotal,
          'Diskon (Rp)': inv.discount || 0,
          'Total Tagihan (Rp)': total,
          'Total Pembayaran (Rp)': paymentsTotal,
          'Sisa Tagihan (Rp)': balance,
          'Kasir': inv.cashierName || '-',
          'Catatan': inv.notes || '',
          'Remarks': inv.remarks || ''
        };
      });

      // 3. Prepare Item Details Sheet Data
      const itemRows: any[] = [];
      invoices.forEach(inv => {
        (inv.items || []).forEach((item, idx) => {
          itemRows.push({
            'No. Invoice': inv.invoiceNumber,
            'Kategori': inv.category === 'villa' ? 'Villa' : 'Hotel',
            'Item #': idx + 1,
            'Tanggal': item.date,
            'Deskripsi': item.description,
            'Jumlah': item.quantity,
            'Malam': item.nights,
            'Harga Satuan (Rp)': item.unitPrice,
            'Total (Rp)': item.total
          });
        });
      });

      // 4. Prepare Payment History Sheet Data
      const paymentRows: any[] = [];
      invoices.forEach(inv => {
        (inv.payments || []).forEach((pay, idx) => {
          paymentRows.push({
            'No. Invoice': inv.invoiceNumber,
            'Pembayaran #': idx + 1,
            'Tanggal': pay.date,
            'Metode': pay.method,
            'Jumlah (Rp)': pay.amount
          });
        });
      });

      // 5. Build Workbook
      setExportStatus('Menyusun file Excel (.xlsx)...');
      const workbook = XLSX.utils.book_new();

      const wsInvoices = XLSX.utils.json_to_sheet(invoiceRows);
      XLSX.utils.book_append_sheet(workbook, wsInvoices, 'Daftar Invoice');

      if (itemRows.length > 0) {
        const wsItems = XLSX.utils.json_to_sheet(itemRows);
        XLSX.utils.book_append_sheet(workbook, wsItems, 'Rincian Item');
      }

      if (paymentRows.length > 0) {
        const wsPayments = XLSX.utils.json_to_sheet(paymentRows);
        XLSX.utils.book_append_sheet(workbook, wsPayments, 'Riwayat Pembayaran');
      }

      // 6. Generate filename with timestamp and trigger download
      const dateStr = new Date().toISOString().split('T')[0];
      const fileName = `Backup_Data_HotelFlow_${dateStr}.xlsx`;
      XLSX.writeFile(workbook, fileName);

      setExportStatus(null);
      alert(`Backup berhasil diekspor! File "${fileName}" siap diunduh.`);
    } catch (e: any) {
      console.error("Export error:", e);
      alert('Gagal mengekspor file Excel: ' + (e.message || 'Terjadi kesalahan'));
    } finally {
      setIsExporting(false);
      setExportStatus(null);
    }
  };

  const handleExportToPdfFull = async () => {
    setIsExportingPdf(true);
    setExportStatus('Mengambil seluruh data invoice & item dari database...');
    try {
      const allInvoices = await fetchInvoicesFromSupabase();
      const totalItemsCount = allInvoices.reduce((sum, inv) => sum + (inv.items?.length || 0), 0);
      setExportStatus(`Menyusun dokumen PDF (${allInvoices.length} invoice, ${totalItemsCount} item)...`);

      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const marginX = 10;
      const contentWidth = pageWidth - marginX * 2;
      const fmt = (n: number) => Math.round(n || 0).toLocaleString('id-ID');

      const grandRevenue = allInvoices
        .filter((i) => i.status !== 'cancelled')
        .reduce((s, inv) => {
          const sub = (inv.items || []).reduce((x, it) => x + (it.quantity || 0) * (it.nights || 0) * (it.unitPrice || 0), 0);
          return s + (sub - (inv.discount || 0));
        }, 0);
      const grandPaid = allInvoices
        .filter((i) => i.status !== 'cancelled')
        .reduce((s, inv) => s + (inv.payments || []).reduce((x, p) => x + (p.amount || 0), 0), 0);
      const grandBalance = Math.max(0, grandRevenue - grandPaid);

      const now = new Date();
      const dateLabel = now.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
      const timeLabel = now.toLocaleTimeString('id-ID');

      // 1. Kop Laporan Backup
      let y = 12;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(67, 56, 202); // indigo
      doc.text('VELL HOTEL  |  Blue Orchid Hotel', marginX, y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(`Tanggal Ekspor: ${dateLabel}`, pageWidth - marginX, y, { align: 'right' });

      y += 5;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      doc.text('ARSIP BACKUP FULL DATA & ITEM INVOICE', marginX, y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(71, 85, 105);
      doc.text(`Waktu: ${timeLabel}  |  Penyedia: VELL STUDIO`, pageWidth - marginX, y, { align: 'right' });

      y += 4.5;
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      const hotelHeader = `${formData.name || settings.name || 'Blue Orchid Hotel'} - ${formData.address || settings.address || '-'}`;
      const hotelHeaderLines = doc.splitTextToSize(hotelHeader, contentWidth);
      doc.text(hotelHeaderLines, marginX, y);
      y += hotelHeaderLines.length * 3.8 + 1.5;

      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.5);
      doc.line(marginX, y, pageWidth - marginX, y);
      y += 4;

      // 2. Ringkasan Eksekutif
      autoTable(doc, {
        startY: y,
        margin: { left: marginX, right: marginX },
        theme: 'grid',
        head: [['Total Invoice', 'Total Item Invoice', 'Total Tagihan Aktif', 'Total Terbayar', 'Sisa Tagihan']],
        body: [[
          `${allInvoices.length} Dokumen`,
          `${totalItemsCount} Item`,
          `Rp ${fmt(grandRevenue)}`,
          `Rp ${fmt(grandPaid)}`,
          `Rp ${fmt(grandBalance)}`,
        ]],
        headStyles: {
          fillColor: [241, 245, 249],
          textColor: [51, 65, 85],
          fontSize: 7.5,
          fontStyle: 'bold',
          halign: 'center',
        },
        bodyStyles: {
          fontSize: 8.5,
          fontStyle: 'bold',
          textColor: [15, 23, 42],
          halign: 'center',
        },
        styles: {
          cellPadding: 2.2,
          lineColor: [203, 213, 225],
          lineWidth: 0.2,
        },
      });

      y = ((doc as any).lastAutoTable?.finalY ?? y + 14) + 6;

      // 3. Bagian 1: Rincian Lengkap Per Invoice & Semua Item
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(`BAGIAN 1 - RINCIAN LENGKAP SELURUH INVOICE (${allInvoices.length} Invoice)`, marginX, y);
      y += 2;
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      doc.line(marginX, y, pageWidth - marginX, y);
      y += 4;

      if (allInvoices.length === 0) {
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(9);
        doc.setTextColor(100, 116, 139);
        doc.text('Belum ada data invoice tersimpan di database.', marginX, y + 4);
        y += 10;
      }

      const flatItems: {
        invoiceNumber: string;
        category: string;
        guestName: string;
        itemDate: string;
        description: string;
        quantity: number;
        nights: number;
        unitPrice: number;
        total: number;
      }[] = [];

      allInvoices.forEach((inv, invIdx) => {
        const sub = (inv.items || []).reduce((s, it) => s + (it.quantity || 0) * (it.nights || 0) * (it.unitPrice || 0), 0);
        const total = sub - (inv.discount || 0);
        const paid = (inv.payments || []).reduce((s, p) => s + (p.amount || 0), 0);
        const balance = total - paid;

        (inv.items || []).forEach((it) => {
          flatItems.push({
            invoiceNumber: inv.invoiceNumber || '-',
            category: inv.category === 'villa' ? 'Villa' : 'Hotel',
            guestName: inv.guest?.name || '-',
            itemDate: it.date || inv.date || '-',
            description: it.description || '-',
            quantity: it.quantity || 0,
            nights: it.nights || 0,
            unitPrice: it.unitPrice || 0,
            total: (it.quantity || 0) * (it.nights || 0) * (it.unitPrice || 0),
          });
        });

        // Pastikan cukup ruang minimal untuk header invoice + info + minimal 1 baris item
        if (y > pageHeight - 52) {
          doc.addPage();
          y = 14;
        }

        const catLabel = inv.category === 'villa' ? 'VILLA' : 'HOTEL';
        const statusLabel = (inv.status || 'draft').toUpperCase();

        // Header bar invoice
        doc.setFillColor(241, 245, 249);
        doc.setDrawColor(203, 213, 225);
        doc.rect(marginX, y, contentWidth, 6.5, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(15, 23, 42);
        doc.text(`#${invIdx + 1}  ${inv.invoiceNumber || '-'}  [${catLabel}]  |  Tgl: ${inv.date || '-'}`, marginX + 2.5, y + 4.4);
        doc.setFontSize(7.5);
        doc.setTextColor(67, 56, 202);
        doc.text(`STATUS: ${statusLabel}`, pageWidth - marginX - 2.5, y + 4.4, { align: 'right' });
        y += 6.5;

        // Tabel Info Tamu & Menginap
        autoTable(doc, {
          startY: y,
          margin: { left: marginX, right: marginX },
          theme: 'grid',
          body: [[
            `Tamu: ${inv.guest?.name || '-'}\nPerusahaan: ${inv.guest?.company || '-'}\nHP/Email: ${inv.guest?.phone || '-'} / ${inv.guest?.email || '-'}`,
            `Kamar: ${inv.stay?.roomNumber || '-'} (${inv.stay?.roomType || '-'})\nTipe Tamu: ${inv.stay?.guestType || '-'} (${inv.stay?.guestsCount || 1} org)\nCheck-In/Out: ${inv.stay?.checkIn || '-'} s/d ${inv.stay?.checkOut || '-'}`,
            `Kasir: ${inv.cashierName || '-'}\nTotal: Rp ${fmt(total)}\nTerbayar: Rp ${fmt(paid)} | Sisa: Rp ${fmt(balance)}`,
          ]],
          styles: {
            fontSize: 7.5,
            cellPadding: 2,
            textColor: [30, 41, 59],
            lineColor: [203, 213, 225],
            lineWidth: 0.2,
            valign: 'top',
          },
          columnStyles: {
            0: { cellWidth: contentWidth * 0.35 },
            1: { cellWidth: contentWidth * 0.36 },
            2: { cellWidth: contentWidth * 0.29 },
          },
        });
        y = (doc as any).lastAutoTable?.finalY ?? y + 14;

        // Tabel Item Invoice
        const itemTableRows = (inv.items || []).length === 0
          ? [['-', '-', 'Tidak ada item tercatat.', '-', '-', '-', '-']]
          : (inv.items || []).map((item, idx) => [
              String(idx + 1),
              item.date || '-',
              item.description || '-',
              String(item.quantity ?? 0),
              String(item.nights ?? 0),
              `Rp ${fmt(item.unitPrice || 0)}`,
              `Rp ${fmt((item.quantity || 0) * (item.nights || 0) * (item.unitPrice || 0))}`,
            ]);

        autoTable(doc, {
          startY: y,
          margin: { left: marginX, right: marginX },
          theme: 'grid',
          head: [['No', 'Tanggal', 'Deskripsi Item', 'Qty', 'Mlm', 'Harga Satuan', 'Subtotal']],
          body: itemTableRows,
          headStyles: {
            fillColor: [248, 250, 252],
            textColor: [71, 85, 105],
            fontSize: 7.2,
            fontStyle: 'bold',
          },
          styles: {
            fontSize: 7.5,
            cellPadding: 1.7,
            textColor: [15, 23, 42],
            lineColor: [226, 232, 240],
            lineWidth: 0.2,
          },
          columnStyles: {
            0: { halign: 'center', cellWidth: 9 },
            1: { cellWidth: 21 },
            2: { cellWidth: 'auto' },
            3: { halign: 'center', cellWidth: 10 },
            4: { halign: 'center', cellWidth: 10 },
            5: { halign: 'right', cellWidth: 26 },
            6: { halign: 'right', cellWidth: 28, fontStyle: 'bold' },
          },
        });
        y = (doc as any).lastAutoTable?.finalY ?? y + 10;

        // Keterangan Diskon, Pembayaran, Catatan, Remarks
        const extraLines: string[] = [];
        if (inv.discount > 0) {
          extraLines.push(`Diskon: -Rp ${fmt(inv.discount)}`);
        }
        if (inv.payments && inv.payments.length > 0) {
          const payText = inv.payments
            .map((p) => `${p.date || '-'} (${p.method}: Rp ${fmt(p.amount)})`)
            .join(' | ');
          extraLines.push(`Riwayat Pembayaran: ${payText}`);
        }
        if (inv.notes) extraLines.push(`Catatan: ${inv.notes}`);
        if (inv.remarks) extraLines.push(`Remarks: ${inv.remarks}`);

        if (extraLines.length > 0) {
          autoTable(doc, {
            startY: y,
            margin: { left: marginX, right: marginX },
            theme: 'grid',
            body: [[extraLines.join('\n')]],
            styles: {
              fontSize: 7.2,
              cellPadding: 2,
              fillColor: [248, 250, 252],
              textColor: [71, 85, 105],
              lineColor: [203, 213, 225],
              lineWidth: 0.2,
            },
          });
          y = (doc as any).lastAutoTable?.finalY ?? y + 6;
        }

        y += 4.5;
      });

      // 4. Bagian 2: Rekapitulasi Master Semua Item Invoice (Halaman Baru)
      doc.addPage();
      y = 14;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(`BAGIAN 2 - REKAPITULASI FULL SELURUH ITEM INVOICE (${flatItems.length} Item)`, marginX, y);
      y += 2;
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.4);
      doc.line(marginX, y, pageWidth - marginX, y);
      y += 3.5;

      const grandFlatTotal = flatItems.reduce((s, r) => s + r.total, 0);

      autoTable(doc, {
        startY: y,
        margin: { left: marginX, right: marginX, bottom: 14 },
        theme: 'grid',
        showHead: 'everyPage',
        showFoot: 'lastPage',
        head: [['No', 'No. Invoice', 'Kat', 'Tamu', 'Tgl Item', 'Deskripsi Item', 'Qty', 'Mlm', 'Tarif (Rp)', 'Total (Rp)']],
        body: flatItems.length === 0
          ? [['-', '-', '-', '-', '-', 'Belum ada data item invoice.', '-', '-', '-', '-']]
          : flatItems.map((row, idx) => [
              String(idx + 1),
              row.invoiceNumber,
              row.category,
              row.guestName,
              row.itemDate,
              row.description,
              String(row.quantity),
              String(row.nights),
              fmt(row.unitPrice),
              fmt(row.total),
            ]),
        foot: [[
          '',
          '',
          '',
          '',
          '',
          `GRAND TOTAL SELURUH ITEM (${flatItems.length} ITEM)`,
          '',
          '',
          '',
          `Rp ${fmt(grandFlatTotal)}`,
        ]],
        headStyles: {
          fillColor: [15, 23, 42],
          textColor: [255, 255, 255],
          fontSize: 7.2,
          fontStyle: 'bold',
        },
        footStyles: {
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontSize: 7.8,
          fontStyle: 'bold',
          halign: 'right',
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        styles: {
          fontSize: 7,
          cellPadding: 1.6,
          textColor: [15, 23, 42],
          lineColor: [203, 213, 225],
          lineWidth: 0.15,
        },
        columnStyles: {
          0: { halign: 'center', cellWidth: 8 },
          1: { cellWidth: 26, fontStyle: 'bold' },
          2: { halign: 'center', cellWidth: 10 },
          3: { cellWidth: 24 },
          4: { cellWidth: 18 },
          5: { cellWidth: 'auto' },
          6: { halign: 'center', cellWidth: 8 },
          7: { halign: 'center', cellWidth: 8 },
          8: { halign: 'right', cellWidth: 21 },
          9: { halign: 'right', cellWidth: 23, fontStyle: 'bold' },
        },
      });

      // 5. Tambahkan nomor halaman pada setiap halaman
      const totalPages = doc.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        doc.line(marginX, pageHeight - 9, pageWidth - marginX, pageHeight - 9);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text(
          'VELL HOTEL | Blue Orchid Hotel - Arsip Backup Full Invoice (VELL STUDIO)',
          marginX,
          pageHeight - 5
        );
        doc.text(`Halaman ${i} dari ${totalPages}`, pageWidth - marginX, pageHeight - 5, { align: 'right' });
      }

      const dateStr = now.toISOString().split('T')[0];
      const fileName = `Backup_Full_Item_Invoice_${dateStr}.pdf`;
      doc.save(fileName);

      setExportStatus(null);
      alert(`Backup PDF lengkap (${allInvoices.length} invoice, ${totalItemsCount} item, ${totalPages} halaman) berhasil diunduh: "${fileName}"`);
    } catch (e: any) {
      console.error('Export PDF error:', e);
      alert('Gagal mengekspor file PDF: ' + (e?.message || 'Terjadi kesalahan'));
    } finally {
      setIsExportingPdf(false);
      setExportStatus(null);
    }
  };

  const handleExportToJson = async () => {
    setExportStatus('Menyiapkan file backup JSON lengkap...');
    try {
      const allInvoices = invoices && invoices.length > 0 ? invoices : await fetchInvoicesFromSupabase();
      const payload = {
        exportedAt: new Date().toISOString(),
        app: 'VELL HOTEL - Blue Orchid Hotel',
        totalInvoices: allInvoices.length,
        invoices: allInvoices,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().split('T')[0];
      const fileName = `Backup_Lengkap_HotelFlow_${dateStr}.json`;
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExportStatus(null);
    } catch (e: any) {
      console.error('Export JSON error:', e);
      alert('Gagal mengekspor file JSON: ' + (e?.message || 'Terjadi kesalahan'));
      setExportStatus(null);
    }
  };

  const existingInvoiceByNumber = React.useMemo(() => {
    const map = new Map<string, Invoice>();
    (invoices || []).forEach((inv) => {
      const key = (inv.invoiceNumber || '').trim().toLowerCase();
      if (key) map.set(key, inv);
    });
    return map;
  }, [invoices]);

  const restoreBreakdown = React.useMemo(() => {
    if (!parsedBackup) return { total: 0, newCount: 0, duplicateCount: 0, effectiveCount: 0 };
    let newCount = 0;
    let duplicateCount = 0;
    parsedBackup.invoices.forEach((inv) => {
      const key = (inv.invoiceNumber || '').trim().toLowerCase();
      if (existingInvoiceByNumber.has(key)) duplicateCount++;
      else newCount++;
    });
    const effectiveCount = importMode === 'overwrite' ? parsedBackup.invoices.length : newCount;
    return {
      total: parsedBackup.invoices.length,
      newCount,
      duplicateCount,
      effectiveCount,
    };
  }, [parsedBackup, existingInvoiceByNumber, importMode]);

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;

    setIsParsingBackup(true);
    setParsedBackup(null);
    setImportError(null);
    setImportSuccess(null);
    setImportProgress(null);

    try {
      const parsed = await parseBackupFile(file);
      setParsedBackup(parsed);
    } catch (err: any) {
      console.error('Parse backup file error:', err);
      setImportError(err?.message || 'Gagal membaca file backup. Pastikan format file valid.');
    } finally {
      setIsParsingBackup(false);
      inputEl.value = '';
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!parsedBackup || isImportingBackup) return;
    setImportError(null);
    setImportSuccess(null);

    // Gunakan state invoices yang sudah ada jika tersedia, atau ambil dari Supabase jika kosong
    let currentList = invoices || [];
    if (currentList.length === 0) {
      try {
        currentList = await fetchInvoicesFromSupabase();
      } catch {
        currentList = [];
      }
    }

    const currentByNumber = new Map<string, Invoice>();
    currentList.forEach((inv) => {
      const key = (inv.invoiceNumber || '').trim().toLowerCase();
      if (key) currentByNumber.set(key, inv);
    });

    const toSave: Invoice[] = [];
    let skippedCount = 0;

    parsedBackup.invoices.forEach((inv) => {
      const key = (inv.invoiceNumber || '').trim().toLowerCase();
      const existing = currentByNumber.get(key);

      if (existing && importMode === 'skip') {
        skippedCount++;
        return;
      }

      const snap =
        inv.hotelSnap ||
        (inv.category === 'villa' ? allHotelSettings?.villa : allHotelSettings?.hotel) ||
        settings;

      toSave.push({
        ...inv,
        id: existing && importMode === 'overwrite' ? existing.id : inv.id,
        hotelSnap: snap,
      });
    });

    if (toSave.length === 0) {
      setImportError(
        `Semua ${parsedBackup.invoices.length} invoice dari file ini sudah ada di database. Ubah mode ke "Timpa / Perbarui Jika Sama" jika ingin memperbarui datanya.`
      );
      return;
    }

    setIsImportingBackup(true);
    setImportProgress({ done: 0, total: toSave.length });

    try {
      const res = await batchUpsertInvoicesToSupabase(toSave, (done, total) => {
        setImportProgress({ done, total });
      });

      if (res.successCount > 0) {
        const savedSlice = toSave.slice(0, res.successCount);
        onInvoicesRestored?.(savedSlice);
        setInvoiceStats((prev) => ({
          ...prev,
          totalInvoices: prev.totalInvoices + res.successCount,
        }));
      }

      if (res.failedCount > 0) {
        setImportError(
          `Sebagian data berhasil diunggah (${res.successCount} berhasil, ${res.failedCount} gagal). Periksa koneksi atau izin akun Anda.`
        );
      } else {
        setImportSuccess(
          `Berhasil mengisi ${res.successCount} invoice ke database dari "${parsedBackup.fileName}"${
            skippedCount > 0 ? ` (${skippedCount} invoice duplikat dilewati)` : ''
          }.`
        );
        setParsedBackup(null);
      }
    } catch (err: any) {
      console.error('Restore backup error:', err);
      setImportError(err?.message || 'Terjadi kesalahan saat mengunggah data backup ke database.');
    } finally {
      setIsImportingBackup(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500 pb-12">
      <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden mb-8">
        <div className="flex flex-wrap border-b border-slate-100">
          <button 
            type="button"
            onClick={() => setActiveTab('profile')}
            className={`flex-1 min-w-[140px] py-4 sm:py-5 px-3 text-xs sm:text-sm font-bold uppercase tracking-wider transition-all ${activeTab === 'profile' ? 'bg-white text-indigo-600 border-b-2 border-indigo-600' : 'bg-slate-50 text-slate-400 hover:text-slate-600'}`}
          >
            Profil {category === 'villa' ? 'Villa' : 'Hotel'}
          </button>
          <button 
            type="button"
            onClick={() => setActiveTab('banners')}
            className={`flex-1 min-w-[140px] py-4 sm:py-5 px-3 text-xs sm:text-sm font-bold uppercase tracking-wider transition-all ${activeTab === 'banners' ? 'bg-white text-violet-600 border-b-2 border-violet-600' : 'bg-slate-50 text-slate-400 hover:text-slate-600'}`}
          >
            Banner Slider
          </button>
          {canManageAccounts && (
            <button 
              type="button"
              onClick={() => setActiveTab('accounts')}
              className={`flex-1 min-w-[140px] py-4 sm:py-5 px-3 text-xs sm:text-sm font-bold uppercase tracking-wider transition-all ${activeTab === 'accounts' ? 'bg-white text-indigo-600 border-b-2 border-indigo-600' : 'bg-slate-50 text-slate-400 hover:text-slate-600'}`}
            >
              Manajemen Akun
            </button>
          )}
          {canManageAccounts && (
            <button 
              type="button"
              onClick={() => setActiveTab('backup')}
              className={`flex-1 min-w-[160px] py-4 sm:py-5 px-3 text-xs sm:text-sm font-bold uppercase tracking-wider transition-all ${activeTab === 'backup' ? 'bg-white text-emerald-600 border-b-2 border-emerald-600' : 'bg-slate-50 text-slate-400 hover:text-slate-600'}`}
            >
              Backup Data (Excel & PDF) 📊
            </button>
          )}
        </div>

        {activeTab === 'profile' ? (
          <form onSubmit={handleSubmit} className="p-8 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="col-span-full">
                <label className="block text-sm font-semibold text-slate-700 mb-2">Nama Hotel</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({...formData, name: e.target.value})}
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all font-bold"
                  required
                />
              </div>

              <div className="col-span-full">
                <label className="block text-sm font-semibold text-slate-700 mb-2">Alamat Lengkap</label>
                <textarea
                  value={formData.address}
                  onChange={(e) => setFormData({...formData, address: e.target.value})}
                  rows={2}
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                  required
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Nomor Telepon</label>
                <input
                  type="text"
                  value={formData.phone}
                  onChange={(e) => setFormData({...formData, phone: e.target.value})}
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-2">Email Bisnis</label>
                <input
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({...formData, email: e.target.value})}
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                />
              </div>

              <div className="col-span-full">
                <label className="block text-sm font-semibold text-slate-700 mb-2">Nomor Rekening Hotel</label>
                <input
                  type="text"
                  value={formData.bankInfo || ''}
                  placeholder="Contoh: Bank BCA - 1234567890 a/n BLUE ORCHID"
                  onChange={(e) => setFormData({...formData, bankInfo: e.target.value})}
                  className="w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all"
                />
              </div>

              {canManageAccounts && (
                <div className="col-span-full border-t border-slate-100 pt-6">
                  <h3 className="text-sm font-bold text-slate-700 mb-4 flex items-center gap-2">
                    <svg className="w-4 h-4 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>
                    Keamanan Akses Settings
                  </h3>
                  <div className="max-w-xs">
                    <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1.5">PIN Akses (4 Digit)</label>
                    <input
                      type="text"
                      maxLength={4}
                      placeholder="1234"
                      value={formData.settingsPin || ''}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '');
                        setFormData({...formData, settingsPin: val});
                      }}
                      className="w-full px-4 py-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-rose-500 outline-none transition-all font-mono font-bold tracking-[0.5em]"
                    />
                    <p className="mt-2 text-[10px] text-slate-400 italic">PIN ini digunakan untuk membuka halaman Pengaturan.</p>
                  </div>
                </div>
              )}
            </div>

            <div className="pt-8 border-t border-slate-100">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
                <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                  <svg className="w-5 h-5 text-indigo-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                  Media &amp; Aset Digital
                </h3>
                <span className="text-[11px] text-slate-400">Otomatis terkompresi &amp; tersimpan langsung ke Supabase</span>
              </div>

              {assetStatus && (
                <div className={`mb-4 px-4 py-2.5 rounded-xl text-xs font-semibold border ${
                  assetStatus.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}>
                  {assetStatus.text}
                </div>
              )}
              
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                 <div className="col-span-1">
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-xs font-bold text-slate-400 uppercase">Logo Hotel</label>
                      {formData.logo && (
                        <button
                          type="button"
                          onClick={() => handleClearAsset('logo')}
                          className="text-[10px] font-bold text-rose-500 hover:text-rose-700"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                    <div className="relative group">
                      <div className="w-full h-32 border-2 border-dashed border-indigo-200 rounded-2xl flex flex-col items-center justify-center overflow-hidden bg-indigo-50/30 group-hover:border-indigo-400 transition-all p-2 text-center">
                        {isUploading === 'logo' ? (
                          <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full"></div>
                        ) : formData.logo && formData.logo !== './logo.png' && formData.logo !== '/logo.png' && !brokenAssets.logo ? (
                          <img
                            src={formData.logo}
                            onError={() => setBrokenAssets(prev => ({ ...prev, logo: true }))}
                            className="w-full h-full object-contain"
                            alt="Logo"
                          />
                        ) : (
                          <>
                            <span className="text-[10px] text-indigo-500 font-bold uppercase">
                              {brokenAssets.logo ? 'Logo lama rusak — Klik Unggah Baru' : 'Klik untuk Unggah Logo'}
                            </span>
                            <span className="text-[9px] text-slate-400 mt-1">PNG / JPG (maks. otomatis dikompresi)</span>
                          </>
                        )}
                      </div>
                      <input type="file" accept="image/*" onChange={(e) => handleFileUpload(e, 'logo')} className="absolute inset-0 opacity-0 cursor-pointer" disabled={isUploading !== null} />
                    </div>
                 </div>
                 
                 <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-xs font-bold text-slate-400 uppercase">Tanda Tangan</label>
                      {formData.signature && (
                        <button
                          type="button"
                          onClick={() => handleClearAsset('signature')}
                          className="text-[10px] font-bold text-rose-500 hover:text-rose-700"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                    <div className="relative group">
                      <div className="w-full h-32 border-2 border-dashed border-slate-200 rounded-2xl flex flex-col items-center justify-center overflow-hidden bg-slate-50 group-hover:border-indigo-300 transition-all p-2 text-center">
                        {isUploading === 'signature' ? (
                          <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full"></div>
                        ) : formData.signature && !brokenAssets.signature ? (
                          <img
                            src={formData.signature}
                            onError={() => setBrokenAssets(prev => ({ ...prev, signature: true }))}
                            className="w-full h-full object-contain"
                            alt="Signature"
                          />
                        ) : (
                          <>
                            <span className="text-[10px] text-slate-500 uppercase font-bold">
                              {brokenAssets.signature ? 'TTD lama rusak — Klik Unggah Baru' : 'Klik untuk Unggah TTD'}
                            </span>
                            <span className="text-[9px] text-slate-400 mt-1">Otomatis dijadikan PNG transparan</span>
                          </>
                        )}
                      </div>
                      <input type="file" accept="image/*" onChange={(e) => handleFileUpload(e, 'signature')} className="absolute inset-0 opacity-0 cursor-pointer" disabled={isUploading !== null} />
                    </div>
                 </div>

                 <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className="block text-xs font-bold text-slate-400 uppercase">Cap / Stempel Hotel</label>
                      {formData.stamp && (
                        <button
                          type="button"
                          onClick={() => handleClearAsset('stamp')}
                          className="text-[10px] font-bold text-rose-500 hover:text-rose-700"
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                    <div className="relative group">
                      <div className="w-full h-32 border-2 border-dashed border-slate-200 rounded-2xl flex flex-col items-center justify-center overflow-hidden bg-slate-50 group-hover:border-indigo-300 transition-all p-2 text-center">
                        {isUploading === 'stamp' ? (
                          <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full"></div>
                        ) : formData.stamp && formData.stamp !== './logo.png' && formData.stamp !== '/logo.png' && !brokenAssets.stamp ? (
                          <img
                            src={formData.stamp}
                            onError={() => setBrokenAssets(prev => ({ ...prev, stamp: true }))}
                            className="w-full h-full object-contain opacity-75 grayscale-[0.3] rotate-[-5deg]"
                            alt="Stamp"
                          />
                        ) : (
                          <>
                            <span className="text-[10px] text-slate-400 uppercase font-bold">
                              {brokenAssets.stamp ? 'Cap lama rusak — Klik Unggah Baru' : 'Unggah Cap / Otomatis dari Logo'}
                            </span>
                            <span className="text-[9px] text-slate-400 mt-1">Klik untuk unggah cap khusus</span>
                          </>
                        )}
                      </div>
                      <input type="file" accept="image/*" onChange={(e) => handleFileUpload(e, 'stamp')} className="absolute inset-0 opacity-0 cursor-pointer" disabled={isUploading !== null} />
                    </div>
                 </div>
              </div>
            </div>

            {profileSaveStatus && (
              <div
                className={`px-4 py-3 rounded-xl text-xs font-semibold border flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  profileSaveStatus.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <span>{profileSaveStatus.text}</span>
                {profileSaveStatus.missingTable && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
                        setProfileSaveStatus((prev) =>
                          prev
                            ? {
                                ...prev,
                                text: 'SQL tabel berhasil disalin! Jalankan di Supabase SQL Editor lalu klik Simpan kembali.'
                              }
                            : prev
                        );
                      } catch {
                        // ignore clipboard errors
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] shrink-0"
                  >
                    Salin SQL Tabel
                  </button>
                )}
              </div>
            )}

            <div className="pt-6 border-t border-slate-100 flex justify-end">
              <button
                type="submit"
                disabled={isSavingProfile}
                className="bg-indigo-600 disabled:bg-indigo-400 text-white px-10 py-3 rounded-xl font-bold hover:bg-indigo-700 transition-all shadow-lg active:scale-95 flex items-center gap-2"
              >
                {isSavingProfile && (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                )}
                {isSavingProfile
                  ? 'Menyimpan ke Supabase...'
                  : `Update Profil ${category === 'villa' ? 'Villa' : 'Hotel'}`}
              </button>
            </div>
          </form>
        ) : activeTab === 'banners' ? (
          <form onSubmit={handleSaveBannersSubmit} className="p-6 sm:p-8 space-y-6 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-800">Pengaturan Banner Slider Dashboard</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ubah tulisan sambutan, deskripsi, ikon, dan warna tema pada Banner Slider yang tampil di halaman Dashboard.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleResetBannersToDefault}
                  className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold transition-all"
                >
                  Reset Default
                </button>
                <button
                  type="button"
                  onClick={handleAddBannerSlide}
                  className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-md transition-all active:scale-95"
                >
                  + Tambah Slide
                </button>
              </div>
            </div>

            {/* Live Preview */}
            {bannerSlidesForm.length > 0 && (
              <div>
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">
                  Pratinjau Langsung Banner Slider (Slide {Math.min(previewBannerIdx, bannerSlidesForm.length - 1) + 1} dari {bannerSlidesForm.length})
                </p>
                <div className="rounded-3xl overflow-hidden relative shadow-lg shadow-indigo-100 h-36 sm:h-44">
                  {bannerSlidesForm.map((slide, idx) => {
                    const activeIdx = Math.min(previewBannerIdx, bannerSlidesForm.length - 1);
                    return (
                      <div
                        key={slide.id}
                        className={`absolute inset-0 transition-opacity duration-500 ${
                          idx === activeIdx ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        } ${slide.gradient || 'bg-gradient-to-r from-indigo-600 to-violet-600'}`}
                      >
                        <div className="relative z-20 h-full flex items-center px-6 sm:px-10">
                          <div className="w-12 h-12 sm:w-16 sm:h-16 bg-white/20 backdrop-blur-sm rounded-2xl flex items-center justify-center text-2xl sm:text-3xl mr-4 sm:mr-6 shrink-0 border border-white/20">
                            {slide.icon || '🏨'}
                          </div>
                          <div className="text-white max-w-2xl min-w-0">
                            <h4 className="text-base sm:text-xl font-black mb-1 tracking-tight truncate">
                              {slide.title || 'Judul Banner'}
                            </h4>
                            <p className="text-xs sm:text-sm font-medium text-white/90 leading-relaxed line-clamp-2">
                              {slide.subtitle || 'Subjudul atau keterangan banner'}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div className="absolute bottom-3 left-0 right-0 z-30 flex justify-center gap-2">
                    {bannerSlidesForm.map((s, idx) => {
                      const activeIdx = Math.min(previewBannerIdx, bannerSlidesForm.length - 1);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setPreviewBannerIdx(idx)}
                          className={`h-2 rounded-full transition-all duration-300 ${
                            idx === activeIdx ? 'bg-white w-7' : 'bg-white/40 hover:bg-white/60 w-2'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Slide Cards */}
            <div className="space-y-4">
              {bannerSlidesForm.map((slide, index) => (
                <div
                  key={slide.id}
                  onClick={() => setPreviewBannerIdx(index)}
                  className={`rounded-2xl border p-5 transition-all space-y-4 ${
                    previewBannerIdx === index
                      ? 'border-violet-300 bg-violet-50/20 shadow-sm'
                      : 'border-slate-200 bg-slate-50/50 hover:border-slate-300'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[10px] font-black uppercase tracking-wider">
                        Slide #{index + 1}
                      </span>
                      <span className="text-xs font-bold text-slate-600 truncate max-w-[260px]">
                        {slide.title || '(Tanpa Judul)'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveBannerSlide(index, -1);
                        }}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 text-[11px] font-bold hover:bg-slate-100 disabled:opacity-40"
                        title="Geser ke atas"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={index === bannerSlidesForm.length - 1}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMoveBannerSlide(index, 1);
                        }}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 text-[11px] font-bold hover:bg-slate-100 disabled:opacity-40"
                        title="Geser ke bawah"
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveBannerSlide(index);
                        }}
                        className="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 text-rose-600 text-[11px] font-bold hover:bg-rose-100"
                      >
                        Hapus
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                    <div className="md:col-span-9 space-y-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          Judul Utama Banner
                        </label>
                        <input
                          type="text"
                          value={slide.title}
                          onChange={(e) => handleUpdateBannerField(index, 'title', e.target.value)}
                          placeholder="Contoh: Selamat Datang di Hotel Invoice by VELL"
                          className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl bg-white text-sm font-bold text-slate-800 focus:ring-2 focus:ring-violet-500 outline-none"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          Subjudul / Deskripsi
                        </label>
                        <textarea
                          rows={2}
                          value={slide.subtitle}
                          onChange={(e) => handleUpdateBannerField(index, 'subtitle', e.target.value)}
                          placeholder="Deskripsi singkat di bawah judul banner..."
                          className="w-full px-3.5 py-2 border border-slate-200 rounded-xl bg-white text-sm text-slate-700 focus:ring-2 focus:ring-violet-500 outline-none"
                        />
                      </div>
                    </div>

                    <div className="md:col-span-3 space-y-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">
                          Ikon Banner
                        </label>
                        <input
                          type="text"
                          value={slide.icon}
                          onChange={(e) => handleUpdateBannerField(index, 'icon', e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-xl bg-white text-center text-xl focus:ring-2 focus:ring-violet-500 outline-none"
                          maxLength={6}
                        />
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {BANNER_ICON_PRESETS.map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => handleUpdateBannerField(index, 'icon', em)}
                              className={`w-7 h-7 rounded-lg text-sm border transition-all ${
                                slide.icon === em
                                  ? 'border-violet-500 bg-violet-100'
                                  : 'border-slate-200 bg-white hover:bg-slate-100'
                              }`}
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-2">
                      Tema Warna Latar
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {BANNER_GRADIENT_PRESETS.map((preset) => {
                        const selected = slide.gradient === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => handleUpdateBannerField(index, 'gradient', preset.value)}
                            className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition-all ${
                              selected
                                ? 'border-slate-900 bg-white text-slate-900 shadow-sm ring-2 ring-violet-500/30'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                            }`}
                          >
                            <span className={`w-4 h-4 rounded-full bg-gradient-to-r ${preset.dotClass}`}></span>
                            <span>{preset.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {bannerSaveStatus && (
              <div
                className={`px-4 py-3 rounded-xl text-xs font-semibold border flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  bannerSaveStatus.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                <span>{bannerSaveStatus.text}</span>
                {bannerSaveStatus.missingTable && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(SUPABASE_SETUP_SQL);
                        setBannerSaveStatus((prev) =>
                          prev
                            ? {
                                ...prev,
                                text: 'SQL tabel berhasil disalin! Jalankan di Supabase SQL Editor lalu klik Simpan kembali.'
                              }
                            : prev
                        );
                      } catch {
                        // ignore clipboard errors
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] shrink-0"
                  >
                    Salin SQL Tabel
                  </button>
                )}
              </div>
            )}

            <div className="pt-6 border-t border-slate-100 flex justify-end">
              <button
                type="submit"
                disabled={isSavingBanners}
                className="bg-violet-600 disabled:bg-violet-400 text-white px-8 py-3 rounded-xl font-bold hover:bg-violet-700 transition-all shadow-lg active:scale-95 flex items-center gap-2"
              >
                {isSavingBanners && (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                )}
                {isSavingBanners ? 'Menyimpan Banner ke Supabase...' : 'Simpan Banner Slider ke Supabase'}
              </button>
            </div>
          </form>
        ) : activeTab === 'accounts' ? (
          <div className="p-8 space-y-8 animate-fade-in">
            <section>
              <h3 className="text-lg font-bold text-slate-800 mb-4 flex items-center gap-2">
                <svg className="w-5 h-5 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" /></svg>
                Otorisasi Akun Google Staf Baru
              </h3>
              <form onSubmit={handleCreateUser} className="grid grid-cols-1 md:grid-cols-4 gap-4 bg-slate-50 p-6 rounded-2xl border border-slate-200">
                <div className="md:col-span-1">
                  <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Email Akun Google</label>
                  <input 
                    type="email" 
                    value={newUser.email} 
                    onChange={e => setNewUser({...newUser, email: e.target.value})}
                    placeholder="staf@gmail.com"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm outline-none focus:ring-1 focus:ring-indigo-500"
                    required
                  />
                </div>
                <div className="md:col-span-1">
                  <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Role Jabatan</label>
                  <select 
                    value={newUser.role} 
                    onChange={e => setNewUser({...newUser, role: e.target.value as UserRole})}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm outline-none focus:ring-1 focus:ring-indigo-500 bg-white"
                  >
                    <option value="receptionist">Receptionist</option>
                    <option value="manager">Manager</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="md:col-span-1">
                  <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Durasi Sesi Login</label>
                  <select
                    value={newUser.session_duration_hours}
                    onChange={e => setNewUser({...newUser, session_duration_hours: parseInt(e.target.value, 10)})}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm outline-none focus:ring-1 focus:ring-indigo-500 bg-white"
                  >
                    <option value={1}>1 Jam</option>
                    <option value={2}>2 Jam</option>
                    <option value={4}>4 Jam</option>
                    <option value={6}>6 Jam</option>
                    <option value={8}>8 Jam (1 Shift)</option>
                    <option value={12}>12 Jam</option>
                    <option value={24}>24 Jam (1 Hari)</option>
                    <option value={48}>48 Jam (2 Hari)</option>
                    <option value={72}>72 Jam (3 Hari)</option>
                    <option value={168}>168 Jam (7 Hari)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button 
                    type="submit" 
                    disabled={isCreatingUser}
                    className="w-full bg-indigo-600 text-white py-2 rounded-lg text-sm font-bold shadow-md hover:bg-indigo-700 active:scale-95 transition-all disabled:opacity-50"
                  >
                    {isCreatingUser ? 'Menyimpan...' : 'Otorisasi Akun'}
                  </button>
                </div>
              </form>
            </section>

            <section>
               <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
                 <h3 className="text-lg font-bold text-slate-800">Daftar Akun Terdaftar</h3>
                 <div className="flex flex-wrap items-center gap-2 text-[11px]">
                   <span className="px-3 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold">
                     Hotel: {formData.name || settings.name}
                   </span>
                   <span className="px-3 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-bold border border-indigo-100">
                     {isLoadingStats
                       ? 'Menghitung item invoice...'
                       : `${invoiceStats.totalInvoices} Invoice • ${invoiceStats.totalItems} Item Invoice`}
                   </span>
                   <span className="px-3 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold border border-emerald-100">
                     VELL STUDIO: Rp 30.000/bln + Admin Rp 3.000
                   </span>
                 </div>
               </div>
               <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-sm text-[11px] text-slate-400 mb-2 p-2 bg-slate-50 flex gap-2 items-center">
                  <span className="w-1.5 h-1.5 bg-amber-500 rounded-full"></span>
                  Subscription hanya dikelola oleh <strong>{MASTER_ADMIN}</strong>. Gunakan tombol <strong>Download Billing</strong> untuk mengunduh tagihan bulanan resmi dari <strong>VELL STUDIO</strong>.
               </div>
               <div className="border border-slate-200 rounded-2xl overflow-auto shadow-sm">
                  <table className="w-full text-left text-sm whitespace-nowrap">
                    <thead className="bg-slate-50 border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">User Email</th>
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Role</th>
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Ganti Role</th>
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Durasi Sesi</th>
                        {canManageSubscriptions && (
                          <>
                            <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Status</th>
                            <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Pembayaran</th>
                            <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Tgl Jatuh Tempo</th>
                            <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Toleransi (Hari)</th>
                            <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase">Aksi Langganan</th>
                          </>
                        )}
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase text-center">Billing</th>
                        <th className="px-4 py-3 font-bold text-slate-400 text-[10px] uppercase text-center">Hapus</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {profiles.map(profile => {
                        const emailLower = profile.email.toLowerCase();
                        const isMasterAdmin = emailLower === MASTER_ADMIN;
                        const isLockedAccount = LOCKED_ACCOUNTS.hasOwnProperty(emailLower);
                        const isLockedRole = LOCKED_ACCOUNTS[emailLower] || isMasterAdmin;

                        const now = new Date();
                        const endDate = profile.subscription_end_date ? new Date(profile.subscription_end_date) : null;
                        const graceDays = profile.grace_period_days ?? 3;
                        let finalDeadline: Date | null = null;
                        if (endDate) {
                          finalDeadline = new Date(endDate);
                          finalDeadline.setDate(finalDeadline.getDate() + graceDays);
                        }

                        const isPastEnd = endDate ? now > endDate : true;
                        const isPastGrace = finalDeadline ? now > finalDeadline : true;
                        const isInGrace = isPastEnd && !isPastGrace;

                        return (
                          <tr key={profile.id} className="hover:bg-slate-50/50 transition-colors">
                            <td className="px-4 py-4 font-medium text-slate-700">
                              <div>{profile.email}</div>
                              {isMasterAdmin && <span className="text-[9px] text-amber-500 font-bold bg-amber-50 px-1.5 py-0.5 rounded border border-amber-100">MASTER</span>}
                            </td>
                            <td className="px-4 py-4">
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider ${
                                profile.role === 'super-admin' ? 'bg-amber-100 text-amber-700 border border-amber-200' :
                                profile.role === 'admin' ? 'bg-indigo-100 text-indigo-700' : 
                                profile.role === 'manager' ? 'bg-teal-100 text-teal-700' : 'bg-slate-100 text-slate-600'
                              }`}>
                                {profile.role.replace('-', ' ')}
                              </span>
                            </td>
                            <td className="px-4 py-4">
                              <select 
                                onChange={(e) => handleChangeRole(profile.id, e.target.value as UserRole)}
                                value={profile.role}
                                disabled={!!isLockedRole}
                                className={`text-[10px] font-bold border border-slate-200 rounded px-2 py-1.5 outline-none bg-white w-28 ${!!isLockedRole ? 'opacity-50 cursor-not-allowed text-slate-400 bg-slate-100' : 'text-slate-600 hover:border-indigo-300'}`}
                              >
                                {!!isLockedRole ? (
                                   <option value={profile.role}>Fixed</option>
                                ) : (
                                  <>
                                    <option value="receptionist">Receptionist</option>
                                    <option value="manager">Manager</option>
                                    <option value="admin">Admin</option>
                                  </>
                                )}
                              </select>
                            </td>
                            <td className="px-4 py-4">
                              {(() => {
                                const currentHours = profile.session_duration_hours ?? 24;
                                const isCustomEditing = customSessionEdit?.id === profile.id;
                                const isPreset = SESSION_HOUR_PRESETS.includes(currentHours);

                                if (isCustomEditing) {
                                  return (
                                    <div className="flex items-center gap-1">
                                      <input
                                        type="number"
                                        min={1}
                                        max={720}
                                        value={customSessionEdit.hours}
                                        onChange={(e) => setCustomSessionEdit({ id: profile.id, hours: e.target.value })}
                                        className="w-16 text-[10px] font-bold border border-indigo-300 rounded px-1.5 py-1 outline-none focus:ring-1 focus:ring-indigo-500"
                                        placeholder="Jam"
                                        autoFocus
                                      />
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const parsed = parseInt(customSessionEdit.hours, 10);
                                          if (!isNaN(parsed) && parsed >= 1) {
                                            handleChangeSessionDuration(profile.id, parsed);
                                          } else {
                                            alert('Masukkan durasi sesi minimal 1 jam.');
                                          }
                                        }}
                                        className="px-2 py-1 bg-indigo-600 text-white rounded text-[10px] font-bold hover:bg-indigo-700"
                                        title="Simpan durasi sesi"
                                      >
                                        ✓
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setCustomSessionEdit(null)}
                                        className="px-1.5 py-1 bg-slate-100 text-slate-500 rounded text-[10px] font-bold hover:bg-slate-200"
                                        title="Batal"
                                      >
                                        ✕
                                      </button>
                                    </div>
                                  );
                                }

                                return (
                                  <select
                                    value={currentHours}
                                    onChange={(e) => {
                                      if (e.target.value === 'custom') {
                                        setCustomSessionEdit({ id: profile.id, hours: String(currentHours) });
                                      } else {
                                        handleChangeSessionDuration(profile.id, parseInt(e.target.value, 10));
                                      }
                                    }}
                                    className="text-[10px] font-bold border border-slate-200 rounded px-2 py-1.5 outline-none bg-white text-slate-700 hover:border-indigo-300 w-32"
                                    title="Atur batas waktu sesi login akun ini"
                                  >
                                    {!isPreset && (
                                      <option value={currentHours}>{currentHours} Jam (Custom)</option>
                                    )}
                                    <option value={1}>1 Jam</option>
                                    <option value={2}>2 Jam</option>
                                    <option value={4}>4 Jam</option>
                                    <option value={6}>6 Jam</option>
                                    <option value={8}>8 Jam (1 Shift)</option>
                                    <option value={12}>12 Jam</option>
                                    <option value={24}>24 Jam (1 Hari)</option>
                                    <option value={48}>48 Jam (2 Hari)</option>
                                    <option value={72}>72 Jam (3 Hari)</option>
                                    <option value={168}>168 Jam (7 Hari)</option>
                                    <option value="custom">Custom (Jam)...</option>
                                  </select>
                                );
                              })()}
                            </td>
                            {canManageSubscriptions && (
                              <>
                                <td className="px-4 py-4">
                                  {!isMasterAdmin ? (
                                    <div className="flex flex-col gap-1">
                                      <select 
                                        value={profile.subscription_status || 'inactive'} 
                                        onChange={(e) => handleUpdateSubscription(profile.id, e.target.value as 'active' | 'inactive')}
                                        className={`text-[10px] font-bold border rounded px-2 py-1 outline-none w-24 uppercase transition-colors ${
                                          profile.subscription_status === 'active' 
                                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700' 
                                            : 'border-rose-200 bg-rose-50 text-rose-700'
                                        }`}
                                      >
                                        <option value="active">Active</option>
                                        <option value="inactive">Inactive</option>
                                      </select>
                                      {isInGrace && (
                                        <span className="text-[9px] font-extrabold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 animate-pulse text-center">
                                          TOLERANSI
                                        </span>
                                      )}
                                      {isPastGrace && profile.subscription_status === 'active' && (
                                        <span className="text-[9px] font-extrabold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200 text-center">
                                          EXPIRED
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="flex items-center gap-1.5">
                                      <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                                      <span className="text-[10px] font-black text-emerald-700">LIFETIME</span>
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-4">
                                  {!isMasterAdmin ? (
                                    <select
                                      value={profile.payment_status || 'paid'}
                                      onChange={(e) => handleUpdatePaymentStatus(profile.id, e.target.value as 'paid' | 'unpaid')}
                                      className={`text-[10px] font-extrabold border rounded px-2 py-1 outline-none w-28 uppercase transition-colors ${
                                        (profile.payment_status || 'paid') === 'unpaid'
                                          ? 'border-rose-300 bg-rose-50 text-rose-700'
                                          : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                      }`}
                                      title="Atur status pembayaran langganan (Lunas / Belum Lunas)"
                                    >
                                      <option value="paid">Lunas</option>
                                      <option value="unpaid">Belum Lunas</option>
                                    </select>
                                  ) : (
                                    <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                      LUNAS
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-4">
                                  {!isMasterAdmin ? (
                                    <div className="flex flex-col gap-0.5">
                                      <input 
                                        type="date"
                                        value={profile.subscription_end_date ? new Date(profile.subscription_end_date).toISOString().split('T')[0] : ''}
                                        onChange={(e) => handleUpdateSubscription(profile.id, profile.subscription_status || 'inactive', e.target.value, profile.grace_period_days)}
                                        className="text-[10px] border border-slate-200 rounded px-2 py-1 w-32 text-slate-600 focus:border-indigo-500 outline-none"
                                      />
                                      {finalDeadline && (
                                        <span className="text-[9px] text-slate-400">
                                          Batas: {finalDeadline.toISOString().split('T')[0]}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="text-[10px] text-slate-400 font-mono">∞</span>
                                  )}
                                </td>
                                <td className="px-4 py-4">
                                  {!isMasterAdmin ? (
                                    <select
                                      value={profile.grace_period_days ?? 3}
                                      onChange={(e) => handleUpdateSubscription(
                                        profile.id, 
                                        profile.subscription_status || 'inactive', 
                                        profile.subscription_end_date, 
                                        parseInt(e.target.value, 10)
                                      )}
                                      className="text-[10px] font-bold border border-slate-200 rounded px-2 py-1 outline-none bg-white text-slate-700"
                                    >
                                      <option value={0}>0 Hari (Langsung Blokir)</option>
                                      <option value={1}>1 Hari</option>
                                      <option value={3}>3 Hari (Standar)</option>
                                      <option value={5}>5 Hari</option>
                                      <option value={7}>7 Hari (1 Minggu)</option>
                                      <option value={14}>14 Hari</option>
                                    </select>
                                  ) : (
                                    <span className="text-[10px] text-slate-400">-</span>
                                  )}
                                </td>
                                <td className="px-4 py-4">
                                  {!isMasterAdmin ? (
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleExtendMonthly(profile.id, 1)}
                                        className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-bold px-2 py-1 rounded border border-indigo-200 transition-all active:scale-95"
                                        title="Perpanjang 1 Bulan"
                                      >
                                        +1 Bulan
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleExtendMonthly(profile.id, 12)}
                                        className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[10px] font-bold px-2 py-1 rounded border border-emerald-200 transition-all active:scale-95"
                                        title="Perpanjang 1 Tahun"
                                      >
                                        +1 Thn
                                      </button>
                                    </div>
                                  ) : (
                                    <span className="text-[10px] text-emerald-600 font-bold">Aktif Permanen</span>
                                  )}
                                </td>
                              </>
                            )}
                            <td className="px-4 py-4 text-center">
                              <button
                                type="button"
                                onClick={async () => {
                                  setBillingProfile(profile);
                                  await loadInvoiceStats();
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white border border-indigo-200 rounded-lg text-[10px] font-bold transition-all active:scale-95 shadow-sm"
                                title="Download Billing Subscription Bulanan (VELL STUDIO)"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                </svg>
                                <span>Download Billing</span>
                              </button>
                            </td>
                            <td className="px-4 py-4 text-center">
                              {!isMasterAdmin ? (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteAccount(profile)}
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-all"
                                  title="Hapus Akun Ini"
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                  </svg>
                                </button>
                              ) : (
                                <span className="text-[10px] text-slate-300 font-mono" title="Master Admin tidak dapat dihapus">🔒</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
               </div>
            </section>
          </div>
        ) : (
          <div className="p-8 space-y-6 animate-fade-in">
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-6">
              <div className="flex items-start gap-4">
                <div className="p-3 bg-emerald-100 text-emerald-600 rounded-xl">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-base font-bold text-emerald-900">Backup Data Tagihan ke Excel (.xlsx) & PDF Full (.pdf)</h3>
                  <p className="text-xs text-emerald-700 mt-1 leading-relaxed">
                    Unduh seluruh arsip data operasional hotel dan villa Anda ke file Microsoft Excel atau dokumen <strong>PDF Full Semua Data & Item Invoice</strong> yang terstruktur dan siap arsip.
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-6 space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">Cakupan Data Backup Lengkap</h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                  <div className="w-7 h-7 bg-indigo-50 text-indigo-600 rounded-lg flex items-center justify-center font-bold mb-2">1</div>
                  <span className="font-bold text-slate-800 block text-sm">Daftar Invoice</span>
                  <p className="text-[11px] text-slate-500 mt-1">Nomor invoice, data tamu, kamar, tanggal, total transaksi, pembayaran, dan sisa saldo.</p>
                </div>
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                  <div className="w-7 h-7 bg-amber-50 text-amber-600 rounded-lg flex items-center justify-center font-bold mb-2">2</div>
                  <span className="font-bold text-slate-800 block text-sm">Full Rincian Item</span>
                  <p className="text-[11px] text-slate-500 mt-1">Seluruh item tagihan per baris: kamar, extra bed, room service, quantity, malam, dan tarif.</p>
                </div>
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
                  <div className="w-7 h-7 bg-teal-50 text-teal-600 rounded-lg flex items-center justify-center font-bold mb-2">3</div>
                  <span className="font-bold text-slate-800 block text-sm">Riwayat Pembayaran</span>
                  <p className="text-[11px] text-slate-500 mt-1">Catatan tanggal, nominal bayar, dan metode pembayaran (Cash, Transfer, EDC, dll).</p>
                </div>
              </div>

              {exportStatus && (
                <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs rounded-xl flex items-center gap-3">
                  <div className="w-4 h-4 border-2 border-emerald-600 border-t-transparent animate-spin rounded-full"></div>
                  <span className="font-medium">{exportStatus}</span>
                </div>
              )}

              <div className="pt-2 flex flex-col sm:flex-row flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleExportToExcel}
                  disabled={isExporting || isExportingPdf}
                  className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-7 py-3.5 rounded-xl shadow-lg shadow-emerald-200 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2.5 text-sm"
                >
                  {isExporting ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full"></div>
                      Sedang Membuat File Excel...
                    </>
                  ) : (
                    <>
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      Download Backup Excel (.xlsx)
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleExportToPdfFull}
                  disabled={isExporting || isExportingPdf}
                  className="w-full sm:w-auto bg-rose-600 hover:bg-rose-700 text-white font-bold px-7 py-3.5 rounded-xl shadow-lg shadow-rose-200 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2.5 text-sm"
                >
                  {isExportingPdf ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full"></div>
                      Sedang Membuat File PDF Full...
                    </>
                  ) : (
                    <>
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                      </svg>
                      Download Backup PDF Full (.pdf)
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleExportToJson}
                  disabled={isExporting || isExportingPdf}
                  className="w-full sm:w-auto bg-slate-800 hover:bg-slate-900 text-white font-bold px-6 py-3.5 rounded-xl shadow-lg shadow-slate-200 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2 text-sm"
                  title="Backup struktur data mentah lengkap dalam format JSON"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  Download JSON (.json)
                </button>

                <span className="text-[11px] text-slate-400 italic">
                  Data diambil secara real-time langsung dari database cloud.
                </span>
              </div>
            </div>

            {/* BAGIAN UNGGAH / PULIHKAN DATABASE DARI EXCEL ATAU PDF */}
            <div className="bg-indigo-50/70 border border-indigo-200 rounded-2xl p-6 space-y-5">
              <div className="flex items-start gap-4">
                <div className="p-3 bg-indigo-100 text-indigo-600 rounded-xl shrink-0">
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-base font-bold text-indigo-950">
                    Pulihkan / Isi Database Otomatis dari File Backup (Excel / PDF / JSON)
                  </h3>
                  <p className="text-xs text-indigo-800/80 mt-1 leading-relaxed">
                    Unggah file <strong>Backup Excel (.xlsx)</strong>, <strong>Backup PDF Full (.pdf)</strong>, atau <strong>JSON (.json)</strong> yang pernah Anda unduh sebelumnya untuk mengisi database Supabase secara otomatis dan massal.
                  </p>
                </div>
              </div>

              {importSuccess && (
                <div className="p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-start gap-2.5">
                  <span className="text-emerald-600 font-black">✓</span>
                  <span>{importSuccess}</span>
                </div>
              )}

              {importError && (
                <div className="p-4 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-semibold flex items-start gap-2.5">
                  <span className="text-rose-600 font-black">!</span>
                  <span>{importError}</span>
                </div>
              )}

              <div className="bg-white border-2 border-dashed border-indigo-200 hover:border-indigo-400 rounded-2xl p-6 transition-all">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-slate-800">
                      {isParsingBackup
                        ? 'Membaca dan mengekstrak data dari file backup...'
                        : parsedBackup
                          ? `File terpilih: ${parsedBackup.fileName}`
                          : 'Pilih File Backup (.xlsx, .xls, .pdf, atau .json)'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Sistem akan menampilkan pratinjau isi file terlebih dahulu sebelum menuliskan data ke database.
                    </p>
                  </div>

                  <label className={`relative inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl font-bold text-xs shadow-md transition-all cursor-pointer shrink-0 ${
                    isParsingBackup || isImportingBackup
                      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white active:scale-95'
                  }`}>
                    {isParsingBackup ? (
                      <>
                        <div className="w-4 h-4 border-2 border-indigo-600 border-t-transparent animate-spin rounded-full"></div>
                        <span>Memproses File...</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                        </svg>
                        <span>{parsedBackup ? 'Ganti File Backup' : 'Pilih File Backup'}</span>
                      </>
                    )}
                    <input
                      type="file"
                      accept=".xlsx,.xls,.pdf,.json"
                      onChange={handleSelectBackupFile}
                      disabled={isParsingBackup || isImportingBackup}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {parsedBackup && (
                <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-sm">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Sumber File</span>
                      <span className="text-sm font-black text-slate-800 uppercase">{parsedBackup.sourceType}</span>
                    </div>
                    <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-3">
                      <span className="text-[10px] font-bold uppercase text-indigo-500 block">Total Invoice</span>
                      <span className="text-sm font-black text-indigo-900">{parsedBackup.invoices.length} Dokumen</span>
                    </div>
                    <div className="bg-amber-50 border border-amber-100 rounded-xl p-3">
                      <span className="text-[10px] font-bold uppercase text-amber-600 block">Rincian Item</span>
                      <span className="text-sm font-black text-amber-900">{parsedBackup.totalItems} Item</span>
                    </div>
                    <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3">
                      <span className="text-[10px] font-bold uppercase text-emerald-600 block">Pembayaran</span>
                      <span className="text-sm font-black text-emerald-900">{parsedBackup.totalPayments} Transaksi</span>
                    </div>
                  </div>

                  {parsedBackup.warnings.length > 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 space-y-1">
                      {parsedBackup.warnings.map((w, i) => (
                        <p key={i}>• {w}</p>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                    <div>
                      <p className="text-xs font-bold text-slate-800">Penanganan Nomor Invoice yang Sama</p>
                      <p className="text-[11px] text-slate-500">
                        Ditemukan <strong>{restoreBreakdown.newCount}</strong> invoice baru dan <strong>{restoreBreakdown.duplicateCount}</strong> nomor invoice yang sudah ada di database saat ini.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setImportMode('skip')}
                        disabled={isImportingBackup}
                        className={`px-3 py-2 rounded-lg text-[11px] font-bold border transition-all ${
                          importMode === 'skip'
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                        }`}
                      >
                        Lewati Duplikat
                      </button>
                      <button
                        type="button"
                        onClick={() => setImportMode('overwrite')}
                        disabled={isImportingBackup}
                        className={`px-3 py-2 rounded-lg text-[11px] font-bold border transition-all ${
                          importMode === 'overwrite'
                            ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-amber-300'
                        }`}
                      >
                        Timpa Jika Sama
                      </button>
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="max-h-64 overflow-auto">
                      <table className="w-full text-left text-xs whitespace-nowrap">
                        <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                          <tr>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase">#</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase">No. Invoice</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase">Kategori</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase">Tanggal</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase">Nama Tamu</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase text-center">Item</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase text-right">Total</th>
                            <th className="px-3 py-2 font-bold text-slate-500 text-[10px] uppercase text-center">Status DB</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {parsedBackup.invoices.slice(0, 50).map((inv, idx) => {
                            const sub = (inv.items || []).reduce(
                              (s, it) => s + (it.quantity || 0) * (it.nights || 0) * (it.unitPrice || 0),
                              0
                            );
                            const tot = Math.max(0, sub - (inv.discount || 0));
                            const isDup = existingInvoiceByNumber.has((inv.invoiceNumber || '').trim().toLowerCase());
                            return (
                              <tr key={`${inv.id}_${idx}`} className="hover:bg-slate-50/70">
                                <td className="px-3 py-2 text-slate-400">{idx + 1}</td>
                                <td className="px-3 py-2 font-bold text-slate-800">{inv.invoiceNumber}</td>
                                <td className="px-3 py-2">
                                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                    inv.category === 'villa'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-indigo-50 text-indigo-700'
                                  }`}>
                                    {inv.category}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-slate-600">{inv.date || '-'}</td>
                                <td className="px-3 py-2 text-slate-700">{inv.guest?.name || '-'}</td>
                                <td className="px-3 py-2 text-center font-semibold text-slate-700">
                                  {inv.items?.length || 0}
                                </td>
                                <td className="px-3 py-2 text-right font-bold text-slate-800">
                                  Rp {tot.toLocaleString('id-ID')}
                                </td>
                                <td className="px-3 py-2 text-center">
                                  {isDup ? (
                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                      importMode === 'overwrite'
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-slate-100 text-slate-500'
                                    }`}>
                                      {importMode === 'overwrite' ? 'Akan Ditimpa' : 'Dilewati'}
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700">
                                      Data Baru
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {parsedBackup.invoices.length > 50 && (
                      <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500 text-center">
                        Menampilkan 50 dari total {parsedBackup.invoices.length} invoice yang terbaca.
                      </div>
                    )}
                  </div>

                  {isImportingBackup && importProgress && (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs font-bold text-indigo-700">
                        <span>Mengunggah data ke database...</span>
                        <span>{importProgress.done} / {importProgress.total}</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 transition-all duration-300"
                          style={{
                            width: `${Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100)}%`
                          }}
                        ></div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row items-center justify-end gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setParsedBackup(null);
                        setImportError(null);
                      }}
                      disabled={isImportingBackup}
                      className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmRestoreBackup}
                      disabled={isImportingBackup || restoreBreakdown.effectiveCount === 0}
                      className="w-full sm:w-auto px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-lg shadow-indigo-200 transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {isImportingBackup ? (
                        <>
                          <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full"></div>
                          <span>Mengisi Database...</span>
                        </>
                      ) : (
                        <span>Mulai Isi Database ({restoreBreakdown.effectiveCount} Invoice)</span>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <SubscriptionBillingModal
        isOpen={!!billingProfile}
        onClose={() => setBillingProfile(null)}
        profile={billingProfile}
        hotelSettings={formData}
        invoiceStats={invoiceStats}
      />
    </div>
  );
};
