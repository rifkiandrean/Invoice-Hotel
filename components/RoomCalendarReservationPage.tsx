import React, { useState, useMemo } from 'react';
import {
  Invoice,
  RoomUnit,
  RoomReservation,
  ReservationStatus,
  RoomAvailabilityStatus,
} from '../types';
import { ROOM_TYPES, VILLA_ROOM_TYPES, GUEST_TYPES } from '../constants';
import { SaveSettingsResult } from '../services/supabaseService';

interface Props {
  activeCategory: 'hotel' | 'villa';
  rooms: RoomUnit[];
  reservations: RoomReservation[];
  invoices: Invoice[];
  onSaveRooms?: (rooms: RoomUnit[]) => Promise<SaveSettingsResult>;
  onUpsertRoom: (room: RoomUnit) => Promise<SaveSettingsResult>;
  onDeleteRoom: (roomId: string) => Promise<SaveSettingsResult>;
  onSaveRoomsOneByOne: (
    rooms: RoomUnit[],
    onProgress?: (done: number, total: number) => void
  ) => Promise<SaveSettingsResult>;
  onRefreshRooms?: () => Promise<void>;
  onSaveReservations: (reservations: RoomReservation[]) => Promise<SaveSettingsResult>;
  onCreateInvoiceFromReservation: (reservation: RoomReservation) => void;
  onOpenInvoice: (invoice: Invoice) => void;
  onBack: () => void;
}

interface CalendarBookingSpan {
  kind: 'reservation' | 'invoice';
  id: string;
  category: 'hotel' | 'villa';
  roomNumber: string;
  roomId?: string;
  title: string;
  subtitle: string;
  checkIn: string;
  checkOut: string;
  status: ReservationStatus | 'invoice';
  reservation?: RoomReservation;
  invoice?: Invoice;
}

const WEEKDAY_SHORT_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const WEEKDAY_MON_FIRST = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

const toYmd = (date: Date): string => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const parseYmd = (ymd: string): Date | null => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return isNaN(dt.getTime()) ? null : dt;
};

const addDaysYmd = (ymd: string, delta: number): string => {
  const dt = parseYmd(ymd);
  if (!dt) return ymd;
  dt.setDate(dt.getDate() + delta);
  return toYmd(dt);
};

const diffNights = (checkIn: string, checkOut: string): number => {
  const a = parseYmd(checkIn);
  const b = parseYmd(checkOut);
  if (!a || !b) return 1;
  const days = Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(1, days);
};

const occupiesDate = (checkIn: string, checkOut: string, targetYmd: string): boolean => {
  if (!checkIn) return false;
  if (!checkOut || checkOut <= checkIn) {
    return targetYmd === checkIn;
  }
  return targetYmd >= checkIn && targetYmd < checkOut;
};

const rangesOverlap = (aStart: string, aEnd: string, bStart: string, bEnd: string): boolean => {
  const normAEnd = !aEnd || aEnd <= aStart ? addDaysYmd(aStart, 1) : aEnd;
  const normBEnd = !bEnd || bEnd <= bStart ? addDaysYmd(bStart, 1) : bEnd;
  return aStart < normBEnd && normAEnd > bStart;
};

const STATUS_STYLE_MAP: Record<
  ReservationStatus | 'invoice',
  { bg: string; badge: string; label: string }
> = {
  reserved: {
    bg: 'bg-indigo-600 text-white hover:bg-indigo-700 border-indigo-700',
    badge: 'bg-indigo-100 text-indigo-700 border-indigo-200',
    label: 'Dipesan',
  },
  checked_in: {
    bg: 'bg-emerald-600 text-white hover:bg-emerald-700 border-emerald-700',
    badge: 'bg-emerald-100 text-emerald-700 border-emerald-200',
    label: 'Check-In',
  },
  checked_out: {
    bg: 'bg-slate-500 text-white hover:bg-slate-600 border-slate-600',
    badge: 'bg-slate-100 text-slate-700 border-slate-200',
    label: 'Check-Out',
  },
  cancelled: {
    bg: 'bg-slate-200 text-slate-500 border-slate-300 line-through',
    badge: 'bg-slate-100 text-slate-500 border-slate-200',
    label: 'Dibatalkan',
  },
  blocked: {
    bg: 'bg-rose-600 text-white hover:bg-rose-700 border-rose-700',
    badge: 'bg-rose-100 text-rose-700 border-rose-200',
    label: 'Ditutup / Maintenance',
  },
  invoice: {
    bg: 'bg-violet-600 text-white hover:bg-violet-700 border-violet-700',
    badge: 'bg-violet-100 text-violet-700 border-violet-200',
    label: 'Dari Invoice',
  },
};

export const RoomCalendarReservationPage: React.FC<Props> = ({
  activeCategory,
  rooms,
  reservations,
  invoices,
  onUpsertRoom,
  onDeleteRoom,
  onSaveRoomsOneByOne,
  onRefreshRooms,
  onSaveReservations,
  onCreateInvoiceFromReservation,
  onOpenInvoice,
  onBack,
}) => {
  const today = useMemo(() => new Date(), []);
  const todayYmd = useMemo(() => toYmd(today), [today]);

  const [categoryFilter, setCategoryFilter] = useState<'all' | 'hotel' | 'villa'>(activeCategory);
  const [calendarView, setCalendarView] = useState<'matrix' | 'grid'>('matrix');
  const [selectedYear, setSelectedYear] = useState<number>(today.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(today.getMonth()); // 0..11
  const [searchTerm, setSearchTerm] = useState('');
  const [syncNotice, setSyncNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modals State
  const [isReservationModalOpen, setIsReservationModalOpen] = useState(false);
  const [editingReservationId, setEditingReservationId] = useState<string | null>(null);
  const [reservationForm, setReservationForm] = useState<RoomReservation>({
    id: '',
    category: activeCategory,
    roomId: '',
    roomNumber: '',
    roomType: ROOM_TYPES[0],
    guestName: '',
    guestPhone: '',
    guestEmail: '',
    guestType: GUEST_TYPES[0],
    guestsCount: 1,
    checkIn: todayYmd,
    checkOut: addDaysYmd(todayYmd, 1),
    status: 'reserved',
    nightlyRate: 350000,
    depositAmount: 0,
    notes: '',
  });
  const [isSavingReservation, setIsSavingReservation] = useState(false);

  const [activeSubPage, setActiveSubPage] = useState<'calendar' | 'rooms'>('calendar');
  const [roomManagerCategoryFilter, setRoomManagerCategoryFilter] = useState<'all' | 'hotel' | 'villa'>('all');
  const [roomManagerStatusFilter, setRoomManagerStatusFilter] = useState<'all' | 'available' | 'maintenance'>('all');
  const [roomManagerSearch, setRoomManagerSearch] = useState('');
  const roomFormContainerRef = React.useRef<HTMLFormElement>(null);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [roomForm, setRoomForm] = useState<RoomUnit>({
    id: '',
    category: activeCategory,
    roomNumber: '',
    roomType: ROOM_TYPES[0],
    defaultRate: 350000,
    status: 'available',
    notes: '',
  });
  const [isSavingRoom, setIsSavingRoom] = useState(false);
  const [deletingRoomId, setDeletingRoomId] = useState<string | null>(null);
  const [isRefreshingRooms, setIsRefreshingRooms] = useState(false);
  const [bulkRoomSyncProgress, setBulkRoomSyncProgress] = useState<{ done: number; total: number } | null>(null);

  // Days in selected month
  const daysInMonth = useMemo(() => {
    const totalDays = new Date(selectedYear, selectedMonth + 1, 0).getDate();
    return Array.from({ length: totalDays }, (_, i) => {
      const day = i + 1;
      const dt = new Date(selectedYear, selectedMonth, day);
      const ymd = toYmd(dt);
      const dow = dt.getDay();
      return {
        day,
        ymd,
        dow,
        weekdayShort: WEEKDAY_SHORT_ID[dow],
        isWeekend: dow === 0 || dow === 6,
        isToday: ymd === todayYmd,
      };
    });
  }, [selectedYear, selectedMonth, todayYmd]);

  const monthInputValue = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}`;

  const handleStepMonth = (delta: number) => {
    const dt = new Date(selectedYear, selectedMonth + delta, 1);
    setSelectedYear(dt.getFullYear());
    setSelectedMonth(dt.getMonth());
  };

  const handleJumpToday = () => {
    setSelectedYear(today.getFullYear());
    setSelectedMonth(today.getMonth());
  };

  // Combine saved rooms with any roomNumbers referenced in active invoices or reservations so nothing is hidden
  const effectiveRooms = useMemo(() => {
    const list = [...rooms];
    const seen = new Set(list.map((r) => `${r.category}:${r.roomNumber.trim().toLowerCase()}`));

    invoices.forEach((inv) => {
      if (inv.status === 'cancelled') return;
      const rNum = (inv.stay?.roomNumber || '').trim();
      if (!rNum) return;
      const cat = inv.category === 'villa' ? 'villa' : 'hotel';
      const key = `${cat}:${rNum.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({
          id: `inv-room-${cat}-${rNum}`,
          category: cat,
          roomNumber: rNum,
          roomType: inv.stay?.roomType || (cat === 'villa' ? VILLA_ROOM_TYPES[0] : ROOM_TYPES[0]),
          defaultRate: inv.items?.[0]?.unitPrice || 0,
          status: 'available',
          notes: 'Otomatis dari data invoice',
        });
      }
    });

    return list.sort((a, b) => {
      if (a.category !== b.category) return a.category.localeCompare(b.category);
      return a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
    });
  }, [rooms, invoices]);

  const visibleRooms = useMemo(() => {
    return effectiveRooms.filter((r) => {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        return (
          r.roomNumber.toLowerCase().includes(q) ||
          r.roomType.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [effectiveRooms, categoryFilter, searchTerm]);

  // Combine active Reservations + unlinked non-cancelled Invoices for calendar display
  const calendarBookings = useMemo<CalendarBookingSpan[]>(() => {
    const linkedInvoiceIds = new Set(
      reservations.map((r) => r.invoiceId).filter((id): id is string => Boolean(id))
    );

    const resItems: CalendarBookingSpan[] = reservations
      .filter((r) => r.status !== 'cancelled' && r.checkIn)
      .map((r) => ({
        kind: 'reservation',
        id: r.id,
        category: r.category,
        roomNumber: r.roomNumber,
        roomId: r.roomId,
        title:
          r.status === 'blocked'
            ? r.notes || 'Ditutup / Maintenance'
            : r.guestName || 'Tamu',
        subtitle: `${r.roomNumber} • ${diffNights(r.checkIn, r.checkOut)} mlm`,
        checkIn: r.checkIn,
        checkOut: r.checkOut || addDaysYmd(r.checkIn, 1),
        status: r.status,
        reservation: r,
      }));

    const invItems: CalendarBookingSpan[] = invoices
      .filter(
        (inv) =>
          inv.status !== 'cancelled' &&
          !linkedInvoiceIds.has(inv.id) &&
          inv.stay?.checkIn &&
          inv.stay?.roomNumber
      )
      .map((inv) => ({
        kind: 'invoice',
        id: `inv-${inv.id}`,
        category: inv.category === 'villa' ? 'villa' : 'hotel',
        roomNumber: inv.stay.roomNumber.trim(),
        title: inv.guest?.name || inv.invoiceNumber,
        subtitle: `${inv.invoiceNumber} • ${diffNights(inv.stay.checkIn, inv.stay.checkOut)} mlm`,
        checkIn: inv.stay.checkIn,
        checkOut: inv.stay.checkOut || addDaysYmd(inv.stay.checkIn, 1),
        status: 'invoice',
        invoice: inv,
      }));

    return [...resItems, ...invItems];
  }, [reservations, invoices]);

  // Helper to match booking to a room row
  const getBookingsForRoom = (room: RoomUnit): CalendarBookingSpan[] => {
    const targetRoomNorm = room.roomNumber.trim().toLowerCase();
    return calendarBookings.filter(
      (b) =>
        b.category === room.category &&
        (b.roomId === room.id || b.roomNumber.trim().toLowerCase() === targetRoomNorm)
    );
  };

  // KPI Metrics for Today & Selected Month
  const monthStartYmd = daysInMonth[0]?.ymd || '';
  const monthEndYmd = addDaysYmd(daysInMonth[daysInMonth.length - 1]?.ymd || '', 1);

  const metrics = useMemo(() => {
    const scopedRooms =
      categoryFilter === 'all'
        ? effectiveRooms
        : effectiveRooms.filter((r) => r.category === categoryFilter);
    const totalRooms = scopedRooms.length;
    const maintenanceRooms = scopedRooms.filter((r) => r.status === 'maintenance').length;

    let occupiedToday = 0;
    let checkInsToday = 0;
    let checkOutsToday = 0;

    scopedRooms.forEach((room) => {
      const roomBookings = getBookingsForRoom(room);
      if (roomBookings.some((b) => occupiesDate(b.checkIn, b.checkOut, todayYmd))) {
        occupiedToday += 1;
      }
    });

    calendarBookings.forEach((b) => {
      if (categoryFilter !== 'all' && b.category !== categoryFilter) return;
      if (b.checkIn === todayYmd && b.status !== 'blocked') checkInsToday += 1;
      if (b.checkOut === todayYmd && b.status !== 'blocked') checkOutsToday += 1;
    });

    const monthlyReservationsCount = calendarBookings.filter(
      (b) =>
        (categoryFilter === 'all' || b.category === categoryFilter) &&
        rangesOverlap(b.checkIn, b.checkOut, monthStartYmd, monthEndYmd)
    ).length;

    const availableToday = Math.max(0, totalRooms - maintenanceRooms - occupiedToday);

    return {
      totalRooms,
      maintenanceRooms,
      occupiedToday,
      availableToday,
      checkInsToday,
      checkOutsToday,
      monthlyReservationsCount,
    };
  }, [effectiveRooms, calendarBookings, categoryFilter, todayYmd, monthStartYmd, monthEndYmd]);

  // Conflict check for modal form
  const formConflict = useMemo(() => {
    if (!reservationForm.roomNumber || !reservationForm.checkIn) return null;
    return calendarBookings.find((b) => {
      if (editingReservationId && b.reservation?.id === editingReservationId) return false;
      const sameRoom =
        b.category === reservationForm.category &&
        (b.roomId === reservationForm.roomId ||
          b.roomNumber.trim().toLowerCase() === reservationForm.roomNumber.trim().toLowerCase());
      if (!sameRoom) return false;
      return rangesOverlap(
        reservationForm.checkIn,
        reservationForm.checkOut,
        b.checkIn,
        b.checkOut
      );
    });
  }, [calendarBookings, reservationForm, editingReservationId]);

  const openNewReservationModal = (
    prefillRoom?: RoomUnit,
    prefillDate?: string,
    mode: 'reserved' | 'blocked' = 'reserved'
  ) => {
    const fallbackRoom =
      prefillRoom ||
      visibleRooms[0] ||
      effectiveRooms[0];
    const startDate = prefillDate || todayYmd;
    const cat = fallbackRoom?.category || (categoryFilter === 'all' ? activeCategory : categoryFilter);

    setEditingReservationId(null);
    setReservationForm({
      id: `res_${Date.now()}`,
      category: cat,
      roomId: fallbackRoom?.id || '',
      roomNumber: fallbackRoom?.roomNumber || '',
      roomType: fallbackRoom?.roomType || (cat === 'villa' ? VILLA_ROOM_TYPES[0] : ROOM_TYPES[0]),
      guestName: mode === 'blocked' ? 'Blokir Ketersediaan' : '',
      guestPhone: '',
      guestEmail: '',
      guestType: GUEST_TYPES[0],
      guestsCount: 1,
      checkIn: startDate,
      checkOut: addDaysYmd(startDate, 1),
      status: mode,
      nightlyRate: fallbackRoom?.defaultRate || 350000,
      depositAmount: 0,
      notes: '',
    });
    setIsReservationModalOpen(true);
  };

  const openEditReservationModal = (res: RoomReservation) => {
    setEditingReservationId(res.id);
    setReservationForm({ ...res });
    setIsReservationModalOpen(true);
  };

  const handleSaveReservationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reservationForm.roomNumber) {
      alert('Pilih nomor kamar atau unit terlebih dahulu.');
      return;
    }
    if (!reservationForm.checkIn || !reservationForm.checkOut || reservationForm.checkOut <= reservationForm.checkIn) {
      alert('Tanggal Check-Out harus setelah tanggal Check-In.');
      return;
    }
    if (reservationForm.status !== 'blocked' && !reservationForm.guestName.trim()) {
      alert('Nama tamu wajib diisi untuk reservasi.');
      return;
    }
    if (formConflict && reservationForm.status !== 'cancelled') {
      alert(
        `Bentrok jadwal pada kamar ${reservationForm.roomNumber}!\nSudah terisi oleh "${formConflict.title}" (${formConflict.checkIn} s/d ${formConflict.checkOut}). Silakan pilih kamar atau tanggal lain.`
      );
      return;
    }

    setIsSavingReservation(true);
    try {
      const updatedItem: RoomReservation = {
        ...reservationForm,
        guestName:
          reservationForm.status === 'blocked'
            ? reservationForm.guestName.trim() || 'Ditutup / Maintenance'
            : reservationForm.guestName.trim(),
        updatedAt: new Date().toISOString(),
      };

      const exists = reservations.some((r) => r.id === updatedItem.id);
      const nextList = exists
        ? reservations.map((r) => (r.id === updatedItem.id ? updatedItem : r))
        : [updatedItem, ...reservations];

      const res = await onSaveReservations(nextList);
      setIsReservationModalOpen(false);
      if (res.success) {
        setSyncNotice({
          type: 'success',
          text:
            updatedItem.status === 'blocked'
              ? `Ketersediaan kamar ${updatedItem.roomNumber} berhasil diperbarui ke Supabase.`
              : `Reservasi atas nama "${updatedItem.guestName}" (${updatedItem.roomNumber}) berhasil disimpan ke Supabase.`,
        });
      } else {
        setSyncNotice({
          type: 'error',
          text: res.error || 'Reservasi disimpan lokal sementara karena gagal terhubung ke Supabase.',
        });
      }
    } finally {
      setIsSavingReservation(false);
    }
  };

  const handleQuickStatusChange = async (newStatus: ReservationStatus) => {
    if (!editingReservationId) return;
    setIsSavingReservation(true);
    try {
      const nextList = reservations.map((r) =>
        r.id === editingReservationId
          ? { ...r, status: newStatus, updatedAt: new Date().toISOString() }
          : r
      );
      const res = await onSaveReservations(nextList);
      setIsReservationModalOpen(false);
      setSyncNotice({
        type: res.success ? 'success' : 'error',
        text: res.success
          ? `Status reservasi diubah menjadi "${STATUS_STYLE_MAP[newStatus].label}" dan tersimpan ke Supabase.`
          : res.error || 'Gagal memperbarui status ke Supabase.',
      });
    } finally {
      setIsSavingReservation(false);
    }
  };

  const handleDeleteReservation = async () => {
    if (!editingReservationId) return;
    if (!confirm('Hapus data reservasi / blokir jadwal ini secara permanen?')) return;
    setIsSavingReservation(true);
    try {
      const nextList = reservations.filter((r) => r.id !== editingReservationId);
      const res = await onSaveReservations(nextList);
      setIsReservationModalOpen(false);
      setSyncNotice({
        type: res.success ? 'success' : 'error',
        text: res.success
          ? 'Data reservasi berhasil dihapus dari Supabase.'
          : res.error || 'Gagal menghapus dari Supabase.',
      });
    } finally {
      setIsSavingReservation(false);
    }
  };

  // Room Inventory Management Handlers
  const openAddRoomForm = () => {
    const cat = categoryFilter === 'all' ? activeCategory : categoryFilter;
    setEditingRoomId(null);
    setRoomForm({
      id: `room_${Date.now()}`,
      category: cat,
      roomNumber: '',
      roomType: cat === 'villa' ? VILLA_ROOM_TYPES[0] : ROOM_TYPES[0],
      defaultRate: cat === 'villa' ? 750000 : 350000,
      status: 'available',
      notes: '',
    });
  };

  const handleSaveRoomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedNum = roomForm.roomNumber.trim();
    if (!cleanedNum) return;

    const duplicate = rooms.some(
      (r) =>
        r.id !== editingRoomId &&
        r.category === roomForm.category &&
        r.roomNumber.trim().toLowerCase() === cleanedNum.toLowerCase()
    );
    if (duplicate) {
      alert(`Nomor kamar "${cleanedNum}" sudah ada di kategori ${roomForm.category}.`);
      return;
    }

    setIsSavingRoom(true);
    try {
      const payload: RoomUnit = {
        ...roomForm,
        id: editingRoomId || roomForm.id || `room_${Date.now()}`,
        roomNumber: cleanedNum,
      };

      const res = await onUpsertRoom(payload);
      openAddRoomForm();
      setSyncNotice({
        type: res.success ? 'success' : 'error',
        text: res.success
          ? `Kamar ${payload.roomNumber} berhasil disimpan ke Supabase.`
          : res.error || 'Data kamar disimpan lokal sementara.',
      });
    } finally {
      setIsSavingRoom(false);
    }
  };

  const handleToggleRoomMaintenance = async (room: RoomUnit) => {
    const nextStatus: RoomAvailabilityStatus =
      room.status === 'maintenance' ? 'available' : 'maintenance';
    const updatedRoom: RoomUnit = { ...room, status: nextStatus };

    const res = await onUpsertRoom(updatedRoom);
    setSyncNotice({
      type: res.success ? 'success' : 'error',
      text: res.success
        ? `Status kamar ${room.roomNumber} disimpan ke Supabase: ${
            nextStatus === 'maintenance' ? 'Maintenance / Tutup' : 'Tersedia'
          }.`
        : res.error || 'Status kamar disimpan lokal sementara.',
    });
  };

  const handleRefreshRoomsFromCloud = async () => {
    if (!onRefreshRooms) return;
    setIsRefreshingRooms(true);
    try {
      await onRefreshRooms();
      setSyncNotice({
        type: 'success',
        text: 'Data kamar berhasil diperbarui dari Supabase secara real-time.',
      });
    } finally {
      setIsRefreshingRooms(false);
    }
  };

  const handleDeleteRoom = async (roomId: string, roomNumber: string) => {
    if (roomId.startsWith('inv-room-')) {
      setSyncNotice({
        type: 'error',
        text: `Kamar ${roomNumber} berasal otomatis dari data invoice. Untuk menghapusnya dari daftar ini, edit atau hapus data kamar pada invoice terkait.`,
      });
      return;
    }
    if (!confirm(`Hapus kamar "${roomNumber}" dari daftar ketersediaan?`)) return;
    setDeletingRoomId(roomId);
    try {
      const res = await onDeleteRoom(roomId);
      if (editingRoomId === roomId) openAddRoomForm();
      if (res.success && onRefreshRooms) {
        await onRefreshRooms();
      }
      setSyncNotice({
        type: res.success ? 'success' : 'error',
        text: res.success
          ? `Kamar ${roomNumber} berhasil dihapus dan data kamar otomatis diperbarui dari Supabase.`
          : res.error || 'Gagal menghapus kamar dari Supabase.',
      });
    } finally {
      setDeletingRoomId(null);
    }
  };

  const handleSyncAllRoomsOneByOne = async () => {
    const roomsToSync = effectiveRooms.map((r) => ({ ...r }));
    if (roomsToSync.length === 0) return;
    setIsSavingRoom(true);
    setBulkRoomSyncProgress({ done: 0, total: roomsToSync.length });
    try {
      const res = await onSaveRoomsOneByOne(roomsToSync, (done, total) => {
        setBulkRoomSyncProgress({ done, total });
      });
      setSyncNotice({
        type: res.success ? 'success' : 'error',
        text: res.success
          ? `${roomsToSync.length} kamar berhasil disimpan satu per satu ke Supabase.`
          : res.error || 'Sebagian kamar disimpan sementara di browser lokal.',
      });
    } finally {
      setIsSavingRoom(false);
      setBulkRoomSyncProgress(null);
    }
  };

  // Monthly 7-column Grid Cells
  const monthGridCells = useMemo(() => {
    const firstDayOfMonth = new Date(selectedYear, selectedMonth, 1);
    const mondayOffset = (firstDayOfMonth.getDay() + 6) % 7; // 0 = Mon .. 6 = Sun
    const cells: Array<{
      date: Date;
      ymd: string;
      inCurrentMonth: boolean;
      dayNumber: number;
    }> = [];

    const gridStart = new Date(selectedYear, selectedMonth, 1 - mondayOffset);
    const totalCells = Math.ceil((mondayOffset + daysInMonth.length) / 7) * 7;

    for (let i = 0; i < totalCells; i++) {
      const dt = new Date(gridStart);
      dt.setDate(gridStart.getDate() + i);
      cells.push({
        date: dt,
        ymd: toYmd(dt),
        inCurrentMonth: dt.getMonth() === selectedMonth,
        dayNumber: dt.getDate(),
      });
    }
    return cells;
  }, [selectedYear, selectedMonth, daysInMonth.length]);

  const formatRp = (val: number) => val.toLocaleString('id-ID');

  const managedRoomsFiltered = useMemo(() => {
    return effectiveRooms.filter((r) => {
      if (roomManagerCategoryFilter !== 'all' && r.category !== roomManagerCategoryFilter) return false;
      if (roomManagerStatusFilter !== 'all' && r.status !== roomManagerStatusFilter) return false;
      if (roomManagerSearch.trim()) {
        const q = roomManagerSearch.toLowerCase();
        return (
          r.roomNumber.toLowerCase().includes(q) ||
          r.roomType.toLowerCase().includes(q) ||
          (r.notes || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [effectiveRooms, roomManagerCategoryFilter, roomManagerStatusFilter, roomManagerSearch]);

  if (activeSubPage === 'rooms') {
    const totalManaged = effectiveRooms.length;
    const totalAvailable = effectiveRooms.filter((r) => r.status !== 'maintenance').length;
    const totalMaintenance = effectiveRooms.filter((r) => r.status === 'maintenance').length;
    const totalHotelUnits = effectiveRooms.filter((r) => r.category === 'hotel').length;
    const totalVillaUnits = effectiveRooms.filter((r) => r.category === 'villa').length;

    return (
      <div className="max-w-[1600px] mx-auto space-y-5 pb-12 animate-fade-in">
        {/* Full-Page Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setActiveSubPage('calendar')}
              className="text-slate-600 font-bold text-xs flex items-center gap-1.5 hover:text-slate-900 bg-white border border-slate-200 px-3.5 py-2.5 rounded-xl shadow-sm transition-all shrink-0"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
              Kembali ke Kalender
            </button>
            <div>
              <h2 className="text-xl lg:text-2xl font-black text-slate-900 tracking-tight">
                Atur Ketersediaan &amp; Daftar Kamar
              </h2>
              <p className="text-xs text-slate-500">
                Kelola unit kamar, tarif per malam, status Tersedia / Maintenance, dan simpan satu per satu ke Supabase
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onRefreshRooms && (
              <button
                type="button"
                onClick={handleRefreshRoomsFromCloud}
                disabled={isRefreshingRooms || isSavingRoom || deletingRoomId !== null}
                className="px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-xs font-bold shadow-sm transition-all flex items-center gap-1.5"
                title="Ambil data kamar terbaru langsung dari Supabase"
              >
                <svg className={`w-3.5 h-3.5 ${isRefreshingRooms ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357-2H15" />
                </svg>
                <span>{isRefreshingRooms ? 'Memperbarui...' : 'Muat Ulang'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSyncAllRoomsOneByOne}
              disabled={isSavingRoom || deletingRoomId !== null}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-1.5"
              title="Simpan seluruh daftar kamar satu per satu ke tabel Supabase"
            >
              <span>
                {bulkRoomSyncProgress
                  ? `Menyimpan ${bulkRoomSyncProgress.done}/${bulkRoomSyncProgress.total}...`
                  : `Simpan Satu per Satu (${totalManaged})`}
              </span>
            </button>
          </div>
        </div>

        {syncNotice && (
          <div
            className={`px-4 py-3 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-2 ${
              syncNotice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <span>{syncNotice.text}</span>
            <button
              type="button"
              onClick={() => setSyncNotice(null)}
              className="text-[11px] font-bold opacity-70 hover:opacity-100"
            >
              Tutup
            </button>
          </div>
        )}

        {/* KPI Ringkasan Kamar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Total Kamar Terdaftar
            </p>
            <p className="text-2xl font-black text-slate-900 mt-1">{totalManaged}</p>
            <p className="text-[11px] text-slate-500 mt-1">
              {totalHotelUnits} Hotel &bull; {totalVillaUnits} Villa
            </p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Status Tersedia
            </p>
            <p className="text-2xl font-black text-emerald-600 mt-1">{totalAvailable}</p>
            <p className="text-[11px] text-slate-500 mt-1">Siap menerima reservasi tamu</p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Status Maintenance
            </p>
            <p className="text-2xl font-black text-rose-600 mt-1">{totalMaintenance}</p>
            <p className="text-[11px] text-slate-500 mt-1">Ditutup sementara di kalender</p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Mode Penyimpanan
            </p>
            <p className="text-sm font-black text-indigo-600 mt-2">Real-Time Per Baris</p>
            <p className="text-[11px] text-slate-500 mt-1">Setiap kamar tersimpan langsung ke Supabase</p>
          </div>
        </div>

        {/* Form Tambah / Edit Kamar */}
        <form
          ref={roomFormContainerRef}
          onSubmit={handleSaveRoomSubmit}
          className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                {editingRoomId ? `Edit Unit Kamar: ${roomForm.roomNumber}` : 'Tambah Unit Kamar Baru'}
              </h3>
              <p className="text-[11px] text-slate-500">
                Data kamar disimpan satu per satu langsung ke database Supabase
              </p>
            </div>
            {editingRoomId && (
              <button
                type="button"
                onClick={openAddRoomForm}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                + Tambah Baru Saja
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3.5 items-end">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Kategori</label>
              <select
                value={roomForm.category}
                onChange={(e) => {
                  const nextCat = e.target.value as 'hotel' | 'villa';
                  setRoomForm((prev) => ({
                    ...prev,
                    category: nextCat,
                    roomType: nextCat === 'villa' ? VILLA_ROOM_TYPES[0] : ROOM_TYPES[0],
                  }));
                }}
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              >
                <option value="hotel">Hotel &amp; Cottage</option>
                <option value="villa">Villa</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">No. / Nama Kamar</label>
              <input
                type="text"
                value={roomForm.roomNumber}
                onChange={(e) => setRoomForm((prev) => ({ ...prev, roomNumber: e.target.value }))}
                placeholder="Contoh: 104 / Gazebo 3"
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-xs font-bold bg-white"
                required
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Tipe Kamar</label>
              <select
                value={roomForm.roomType}
                onChange={(e) => setRoomForm((prev) => ({ ...prev, roomType: e.target.value }))}
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              >
                {(roomForm.category === 'villa' ? VILLA_ROOM_TYPES : ROOM_TYPES).map((rt) => (
                  <option key={rt} value={rt}>
                    {rt}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Tarif / Malam (Rp)</label>
              <input
                type="number"
                min={0}
                value={roomForm.defaultRate}
                onChange={(e) =>
                  setRoomForm((prev) => ({
                    ...prev,
                    defaultRate: Math.max(0, parseInt(e.target.value, 10) || 0),
                  }))
                }
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ketersediaan</label>
              <select
                value={roomForm.status}
                onChange={(e) =>
                  setRoomForm((prev) => ({
                    ...prev,
                    status: e.target.value as RoomAvailabilityStatus,
                  }))
                }
                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              >
                <option value="available">Tersedia</option>
                <option value="maintenance">Maintenance</option>
              </select>
            </div>

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={isSavingRoom}
                className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white py-2.5 px-4 rounded-xl text-xs font-bold shadow-md transition-all"
              >
                {isSavingRoom ? 'Menyimpan...' : editingRoomId ? 'Simpan Perubahan' : '+ Tambah Kamar'}
              </button>
              {editingRoomId && (
                <button
                  type="button"
                  onClick={openAddRoomForm}
                  className="px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
                >
                  Batal
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
              Catatan Unit / Fasilitas (Opsional)
            </label>
            <input
              type="text"
              value={roomForm.notes || ''}
              onChange={(e) => setRoomForm((prev) => ({ ...prev, notes: e.target.value }))}
              placeholder="Contoh: Lantai 1 dekat kolam renang, AC baru, dll."
              className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-xs bg-white"
            />
          </div>
        </form>

        {/* Daftar & Filter Kamar Full-Page */}
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/70">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex bg-slate-200/70 p-1 rounded-xl">
                {(['all', 'hotel', 'villa'] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setRoomManagerCategoryFilter(cat)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      roomManagerCategoryFilter === cat
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat === 'all' ? 'Semua Kategori' : cat === 'hotel' ? 'Hotel & Cottage' : 'Villa'}
                  </button>
                ))}
              </div>

              <div className="inline-flex bg-slate-200/70 p-1 rounded-xl">
                {(['all', 'available', 'maintenance'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setRoomManagerStatusFilter(st)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      roomManagerStatusFilter === st
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st === 'all' ? 'Semua Status' : st === 'available' ? 'Tersedia' : 'Maintenance'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                value={roomManagerSearch}
                onChange={(e) => setRoomManagerSearch(e.target.value)}
                placeholder="Cari no. kamar, tipe, atau catatan..."
                className="w-full sm:w-64 px-3.5 py-2 border border-slate-200 rounded-xl text-xs bg-white outline-none focus:ring-1 focus:ring-indigo-500"
              />
              <span className="text-[11px] font-bold text-slate-500 whitespace-nowrap">
                {managedRoomsFiltered.length} unit
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500 font-bold">
                <tr>
                  <th className="px-4 py-3">Kategori</th>
                  <th className="px-4 py-3">No. / Nama Kamar</th>
                  <th className="px-4 py-3">Tipe Kamar</th>
                  <th className="px-4 py-3 text-right">Tarif / Malam</th>
                  <th className="px-4 py-3">Catatan</th>
                  <th className="px-4 py-3 text-center">Status Ketersediaan</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {managedRoomsFiltered.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-4 py-3 uppercase font-bold text-[10px] text-slate-500">
                      <span
                        className={`px-2 py-0.5 rounded-md ${
                          r.category === 'villa'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {r.category}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-black text-slate-900">{r.roomNumber}</td>
                    <td className="px-4 py-3 text-slate-700 font-medium">{r.roomType}</td>
                    <td className="px-4 py-3 text-right font-bold text-slate-800 whitespace-nowrap">
                      Rp {formatRp(r.defaultRate)}
                    </td>
                    <td className="px-4 py-3 text-slate-500 max-w-[240px] truncate">
                      {r.notes || <span className="text-slate-300 italic">—</span>}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => handleToggleRoomMaintenance(r)}
                        className={`px-3 py-1 rounded-full text-[10px] font-black uppercase border transition-all ${
                          r.status === 'maintenance'
                            ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                        }`}
                        title="Klik untuk mengubah status Tersedia / Maintenance langsung ke Supabase"
                      >
                        {r.status === 'maintenance' ? 'Maintenance' : 'Tersedia'}
                      </button>
                    </td>
                    <td className="px-4 py-3 text-right space-x-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingRoomId(r.id);
                          setRoomForm({ ...r });
                          roomFormContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}
                        className="text-indigo-600 hover:text-indigo-800 font-bold"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={deletingRoomId === r.id}
                        onClick={() => handleDeleteRoom(r.id, r.roomNumber)}
                        className="text-rose-600 hover:text-rose-800 disabled:opacity-50 font-bold"
                      >
                        {deletingRoomId === r.id ? 'Menghapus...' : 'Hapus'}
                      </button>
                    </td>
                  </tr>
                ))}

                {managedRoomsFiltered.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                      Tidak ada unit kamar yang cocok dengan filter pencarian.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1600px] mx-auto space-y-5 pb-12">
      {/* Top Header & Actions */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="text-slate-600 font-bold text-xs flex items-center gap-1.5 hover:text-slate-900 bg-white border border-slate-200 px-3 py-2 rounded-xl shadow-sm transition-all shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            Kembali
          </button>
          <div>
            <h2 className="text-xl lg:text-2xl font-black text-slate-900 tracking-tight">
              Ketersediaan &amp; Kalender Reservasi Kamar
            </h2>
            <p className="text-xs text-slate-500">
              Pantau jadwal hunian, blokir tanggal maintenance, dan kelola reservasi 1 bulan sekaligus
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              openAddRoomForm();
              setActiveSubPage('rooms');
              void onRefreshRooms?.();
            }}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold shadow-sm flex items-center gap-1.5 transition-all"
          >
            <span>🛏️</span>
            <span>Atur Ketersediaan Kamar ({effectiveRooms.length})</span>
          </button>
          <button
            type="button"
            onClick={() => openNewReservationModal(undefined, todayYmd, 'blocked')}
            className="px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition-all"
          >
            Blokir Tanggal
          </button>
          <button
            type="button"
            onClick={() => openNewReservationModal(undefined, todayYmd, 'reserved')}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md flex items-center gap-1.5 transition-all active:scale-95"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" d="M12 4v16m8-8H4" />
            </svg>
            <span>Buat Reservasi</span>
          </button>
        </div>
      </div>

      {syncNotice && (
        <div
          className={`px-4 py-3 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            syncNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{syncNotice.text}</span>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-[11px] font-bold opacity-70 hover:opacity-100"
          >
            Tutup
          </button>
        </div>
      )}

      {/* KPI Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Kamar Tersedia Hari Ini
          </p>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-2xl font-black text-emerald-600">{metrics.availableToday}</span>
            <span className="text-xs font-bold text-slate-400">/ {metrics.totalRooms} kamar</span>
          </div>
          {metrics.maintenanceRooms > 0 && (
            <p className="text-[11px] text-rose-600 font-semibold mt-1">
              {metrics.maintenanceRooms} kamar sedang maintenance
            </p>
          )}
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Kamar Terisi Hari Ini
          </p>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-2xl font-black text-indigo-600">{metrics.occupiedToday}</span>
            <span className="text-xs font-bold text-slate-400">
              ({metrics.totalRooms > 0 ? Math.round((metrics.occupiedToday / metrics.totalRooms) * 100) : 0}% okupansi)
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">Tanggal {todayYmd}</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Check-In / Out Hari Ini
          </p>
          <div className="flex items-center gap-3 mt-1">
            <span className="text-lg font-black text-emerald-700">+{metrics.checkInsToday} In</span>
            <span className="text-slate-300">|</span>
            <span className="text-lg font-black text-amber-600">{metrics.checkOutsToday} Out</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">Aktivitas kedatangan &amp; kepulangan</p>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm">
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            Total Jadwal Bulan Ini
          </p>
          <div className="flex items-baseline gap-2 mt-1">
            <span className="text-2xl font-black text-slate-900">{metrics.monthlyReservationsCount}</span>
            <span className="text-xs font-bold text-slate-400">reservasi &amp; invoice</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1">
            {MONTH_NAMES_ID[selectedMonth]} {selectedYear}
          </p>
        </div>
      </div>

      {/* Filter Toolbar & Month Navigator */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        {/* Category & Search */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex bg-slate-100 p-1 rounded-xl">
            {(['all', 'hotel', 'villa'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  categoryFilter === cat
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {cat === 'all' ? 'Semua Unit' : cat === 'hotel' ? 'Hotel & Cottage' : 'Villa'}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Cari no. kamar / tipe..."
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium outline-none focus:ring-2 focus:ring-indigo-500 w-44 sm:w-52"
          />
        </div>

        {/* Month Navigation */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleStepMonth(-1)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700"
          >
            ← Bulan Lalu
          </button>
          <input
            type="month"
            value={monthInputValue}
            onChange={(e) => {
              const [y, m] = e.target.value.split('-').map(Number);
              if (y && m) {
                setSelectedYear(y);
                setSelectedMonth(m - 1);
              }
            }}
            className="px-3 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50/60 text-indigo-900 text-xs font-extrabold outline-none cursor-pointer"
          />
          <button
            type="button"
            onClick={handleJumpToday}
            className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-indigo-600"
          >
            Bulan Ini
          </button>
          <button
            type="button"
            onClick={() => handleStepMonth(1)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700"
          >
            Bulan Depan →
          </button>
        </div>

        {/* View Toggle */}
        <div className="inline-flex bg-slate-100 p-1 rounded-xl self-start xl:self-auto">
          <button
            type="button"
            onClick={() => setCalendarView('matrix')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              calendarView === 'matrix'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Matriks Kamar (1 Bulan)
          </button>
          <button
            type="button"
            onClick={() => setCalendarView('grid')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              calendarView === 'grid'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Kalender Bulanan (Grid)
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-3 text-[11px] font-bold text-slate-600 px-1">
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-white border border-slate-300"></span> Tersedia (klik sel untuk pesan)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-indigo-600"></span> Dipesan
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-emerald-600"></span> Check-In
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-slate-500"></span> Check-Out
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-violet-600"></span> Dari Invoice
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded bg-rose-600"></span> Maintenance / Diblokir
        </span>
      </div>

      {/* 1. MATRIX (TAPE CHART) 1-MONTH CALENDAR */}
      {calendarView === 'matrix' ? (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black text-slate-800 uppercase tracking-wider">
              Matriks Ketersediaan Kamar — {MONTH_NAMES_ID[selectedMonth]} {selectedYear} ({daysInMonth.length} Hari)
            </h3>
            <span className="text-[11px] text-slate-500">
              Klik kotak kosong untuk reservasi cepat • Klik blok nama tamu untuk ubah status / buat invoice
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="sticky left-0 z-20 bg-slate-900 text-left px-4 py-2.5 min-w-[175px] border-r border-slate-700">
                    <span className="text-[10px] font-black uppercase tracking-widest">Kamar / Unit</span>
                  </th>
                  {daysInMonth.map((d) => (
                    <th
                      key={d.ymd}
                      className={`min-w-[38px] px-1 py-2 text-center border-r border-slate-700/70 ${
                        d.isToday
                          ? 'bg-indigo-600 text-white'
                          : d.isWeekend
                          ? 'bg-slate-800 text-amber-300'
                          : ''
                      }`}
                    >
                      <div className="text-[9px] font-bold opacity-75 uppercase">{d.weekdayShort}</div>
                      <div className="text-xs font-black leading-tight">{d.day}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {visibleRooms.length === 0 ? (
                  <tr>
                    <td colSpan={daysInMonth.length + 1} className="py-12 text-center text-slate-400">
                      Tidak ada kamar sesuai filter. Klik <strong>Atur Ketersediaan Kamar</strong> untuk menambah kamar.
                    </td>
                  </tr>
                ) : (
                  visibleRooms.map((room) => {
                    const roomBookings = getBookingsForRoom(room);
                    const cells: React.ReactNode[] = [];

                    let idx = 0;
                    while (idx < daysInMonth.length) {
                      const dayObj = daysInMonth[idx];
                      const activeBooking = roomBookings.find((b) =>
                        occupiesDate(b.checkIn, b.checkOut, dayObj.ymd)
                      );

                      if (activeBooking) {
                        let span = 1;
                        while (idx + span < daysInMonth.length) {
                          const nextDay = daysInMonth[idx + span];
                          if (!occupiesDate(activeBooking.checkIn, activeBooking.checkOut, nextDay.ymd)) {
                            break;
                          }
                          span += 1;
                        }

                        const style = STATUS_STYLE_MAP[activeBooking.status];
                        cells.push(
                          <td
                            key={`${room.id}-${dayObj.ymd}`}
                            colSpan={span}
                            className="p-0.5 border-r border-slate-100 align-middle"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                if (activeBooking.reservation) {
                                  openEditReservationModal(activeBooking.reservation);
                                } else if (activeBooking.invoice) {
                                  onOpenInvoice(activeBooking.invoice);
                                }
                              }}
                              title={`${activeBooking.title} (${activeBooking.checkIn} s/d ${activeBooking.checkOut}) — ${style.label}`}
                              className={`w-full h-9 rounded-lg px-2 text-left border shadow-sm transition-all flex items-center justify-between gap-1 overflow-hidden ${style.bg}`}
                            >
                              <span className="font-bold text-[11px] truncate">
                                {activeBooking.title}
                              </span>
                              {span >= 2 && (
                                <span className="text-[9px] font-black uppercase opacity-85 shrink-0">
                                  {activeBooking.status === 'invoice'
                                    ? 'INV'
                                    : activeBooking.status === 'blocked'
                                    ? 'BLK'
                                    : `${diffNights(activeBooking.checkIn, activeBooking.checkOut)}M`}
                                </span>
                              )}
                            </button>
                          </td>
                        );
                        idx += span;
                      } else {
                        const isMaint = room.status === 'maintenance';
                        cells.push(
                          <td
                            key={`${room.id}-${dayObj.ymd}`}
                            className={`p-0.5 border-r border-slate-100 text-center align-middle ${
                              isMaint
                                ? 'bg-rose-50/70'
                                : dayObj.isToday
                                ? 'bg-indigo-50/50'
                                : dayObj.isWeekend
                                ? 'bg-slate-50/80'
                                : 'bg-white'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                openNewReservationModal(
                                  room,
                                  dayObj.ymd,
                                  isMaint ? 'blocked' : 'reserved'
                                )
                              }
                              title={
                                isMaint
                                  ? `Kamar ${room.roomNumber} sedang Maintenance`
                                  : `Klik untuk reservasi kamar ${room.roomNumber} mulai ${dayObj.ymd}`
                              }
                              className={`w-full h-9 rounded-lg transition-all flex items-center justify-center text-[11px] font-bold ${
                                isMaint
                                  ? 'text-rose-400 hover:bg-rose-100/70'
                                  : 'text-transparent hover:text-indigo-600 hover:bg-indigo-50 border border-transparent hover:border-indigo-200'
                              }`}
                            >
                              {isMaint ? '🔧' : '+'}
                            </button>
                          </td>
                        );
                        idx += 1;
                      }
                    }

                    return (
                      <tr key={room.id} className="hover:bg-slate-50/40">
                        <td className="sticky left-0 z-10 bg-white border-r border-slate-200 px-3.5 py-2 shadow-[2px_0_4px_rgba(0,0,0,0.02)]">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    room.status === 'maintenance' ? 'bg-rose-500' : 'bg-emerald-500'
                                  }`}
                                  title={room.status === 'maintenance' ? 'Maintenance' : 'Tersedia'}
                                ></span>
                                <span className="font-black text-slate-900 text-xs truncate">
                                  {room.roomNumber}
                                </span>
                                <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                                  {room.category}
                                </span>
                              </div>
                              <p className="text-[10px] text-slate-500 truncate mt-0.5">
                                {room.roomType} {room.defaultRate > 0 ? `• Rp ${formatRp(room.defaultRate)}` : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleToggleRoomMaintenance(room)}
                              className={`text-[9px] font-bold px-1.5 py-1 rounded border shrink-0 transition-all ${
                                room.status === 'maintenance'
                                  ? 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                                  : 'bg-slate-50 border-slate-200 text-slate-500 hover:bg-slate-100'
                              }`}
                              title="Klik untuk ubah status Tersedia / Maintenance"
                            >
                              {room.status === 'maintenance' ? 'Maint' : 'Ready'}
                            </button>
                          </div>
                        </td>
                        {cells}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* 2. MONTHLY 7-COLUMN GRID VIEW */
        <div className="bg-white rounded-3xl border border-slate-200 shadow-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
            <h3 className="text-sm font-black text-slate-800 uppercase tracking-wider">
              Kalender Bulanan — {MONTH_NAMES_ID[selectedMonth]} {selectedYear}
            </h3>
            <span className="text-[11px] text-slate-500">
              Klik tanggal untuk menambah reservasi • Klik tamu untuk melihat detail
            </span>
          </div>

          <div className="grid grid-cols-7 bg-slate-900 text-white text-center">
            {WEEKDAY_MON_FIRST.map((dayName, idx) => (
              <div
                key={dayName}
                className={`py-2.5 text-[10px] font-black uppercase tracking-widest border-r border-slate-800 last:border-r-0 ${
                  idx >= 5 ? 'text-amber-300' : ''
                }`}
              >
                {dayName}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 divide-x divide-y divide-slate-200">
            {monthGridCells.map((cell) => {
              const dayBookings = calendarBookings.filter(
                (b) =>
                  (categoryFilter === 'all' || b.category === categoryFilter) &&
                  occupiesDate(b.checkIn, b.checkOut, cell.ymd)
              );
              const scopedTotal = visibleRooms.filter((r) => r.status !== 'maintenance').length;
              const availCount = Math.max(0, scopedTotal - dayBookings.length);
              const isTodayCell = cell.ymd === todayYmd;

              return (
                <div
                  key={cell.ymd}
                  className={`min-h-[120px] p-2 flex flex-col justify-between transition-colors ${
                    !cell.inCurrentMonth
                      ? 'bg-slate-50/70 text-slate-400'
                      : isTodayCell
                      ? 'bg-indigo-50/40'
                      : 'bg-white hover:bg-slate-50/50'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <span
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-black ${
                          isTodayCell
                            ? 'bg-indigo-600 text-white'
                            : cell.inCurrentMonth
                            ? 'text-slate-800'
                            : 'text-slate-400'
                        }`}
                      >
                        {cell.dayNumber}
                      </span>
                      {cell.inCurrentMonth && (
                        <button
                          type="button"
                          onClick={() => openNewReservationModal(undefined, cell.ymd, 'reserved')}
                          className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                          title="Sisa kamar tersedia / klik untuk buat reservasi di tanggal ini"
                        >
                          Sisa {availCount}
                        </button>
                      )}
                    </div>

                    <div className="space-y-1">
                      {dayBookings.slice(0, 4).map((b) => {
                        const style = STATUS_STYLE_MAP[b.status];
                        return (
                          <button
                            key={`${cell.ymd}-${b.id}`}
                            type="button"
                            onClick={() => {
                              if (b.reservation) openEditReservationModal(b.reservation);
                              else if (b.invoice) onOpenInvoice(b.invoice);
                            }}
                            className={`w-full text-left px-1.5 py-1 rounded text-[10px] font-bold truncate border ${style.badge} hover:opacity-90`}
                            title={`${b.roomNumber} — ${b.title}`}
                          >
                            <span className="font-black">{b.roomNumber}:</span> {b.title}
                          </button>
                        );
                      })}
                      {dayBookings.length > 4 && (
                        <p className="text-[9px] font-bold text-slate-500 pl-1">
                          +{dayBookings.length - 4} lainnya
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MODAL 1: BUAT / EDIT RESERVASI ATAU BLOKIR KETERSEDIAAN */}
      {isReservationModalOpen && (
        <div className="fixed inset-0 z-[105] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fade-in overflow-y-auto">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200 max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-base font-black uppercase tracking-wide">
                  {editingReservationId
                    ? reservationForm.status === 'blocked'
                      ? 'Edit Blokir Ketersediaan Kamar'
                      : 'Detail & Edit Reservasi Kamar'
                    : reservationForm.status === 'blocked'
                    ? 'Blokir Ketersediaan Kamar'
                    : 'Buat Reservasi Kamar Baru'}
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  Data otomatis tersimpan ke Supabase &amp; tampil di kalender 1 bulan
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsReservationModalOpen(false)}
                className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveReservationSubmit} className="p-6 space-y-4 overflow-y-auto flex-1">
              {/* Mode Toggle */}
              <div className="flex gap-2 bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() =>
                    setReservationForm((prev) => ({
                      ...prev,
                      status: prev.status === 'blocked' ? 'reserved' : prev.status,
                      guestName: prev.guestName === 'Blokir Ketersediaan' ? '' : prev.guestName,
                    }))
                  }
                  className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${
                    reservationForm.status !== 'blocked'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Reservasi Tamu
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setReservationForm((prev) => ({
                      ...prev,
                      status: 'blocked',
                      guestName: prev.guestName || 'Maintenance / Ditutup',
                    }))
                  }
                  className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${
                    reservationForm.status === 'blocked'
                      ? 'bg-rose-600 text-white shadow'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Blokir Ketersediaan (Maintenance)
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Kategori Properti</label>
                  <select
                    value={reservationForm.category}
                    onChange={(e) => {
                      const nextCat = e.target.value as 'hotel' | 'villa';
                      const firstInCat = effectiveRooms.find((r) => r.category === nextCat);
                      setReservationForm((prev) => ({
                        ...prev,
                        category: nextCat,
                        roomId: firstInCat?.id || '',
                        roomNumber: firstInCat?.roomNumber || '',
                        roomType:
                          firstInCat?.roomType ||
                          (nextCat === 'villa' ? VILLA_ROOM_TYPES[0] : ROOM_TYPES[0]),
                        nightlyRate: firstInCat?.defaultRate ?? prev.nightlyRate,
                      }));
                    }}
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold bg-white"
                  >
                    <option value="hotel">Hotel &amp; Cottage</option>
                    <option value="villa">Villa</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Pilih Kamar / Unit</label>
                  <select
                    value={reservationForm.roomId || reservationForm.roomNumber}
                    onChange={(e) => {
                      const val = e.target.value;
                      const matched = effectiveRooms.find(
                        (r) =>
                          r.category === reservationForm.category &&
                          (r.id === val || r.roomNumber === val)
                      );
                      if (matched) {
                        setReservationForm((prev) => ({
                          ...prev,
                          roomId: matched.id,
                          roomNumber: matched.roomNumber,
                          roomType: matched.roomType,
                          nightlyRate: matched.defaultRate || prev.nightlyRate,
                        }));
                      }
                    }}
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold bg-white"
                    required
                  >
                    {effectiveRooms
                      .filter((r) => r.category === reservationForm.category)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.roomNumber} — {r.roomType} ({r.status === 'maintenance' ? 'MAINT' : `Rp ${formatRp(r.defaultRate)}`})
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Tanggal Check-In</label>
                  <input
                    type="date"
                    value={reservationForm.checkIn}
                    onChange={(e) => {
                      const nextIn = e.target.value;
                      setReservationForm((prev) => ({
                        ...prev,
                        checkIn: nextIn,
                        checkOut: prev.checkOut <= nextIn ? addDaysYmd(nextIn, 1) : prev.checkOut,
                      }));
                    }}
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">
                    Tanggal Check-Out ({diffNights(reservationForm.checkIn, reservationForm.checkOut)} Malam)
                  </label>
                  <input
                    type="date"
                    min={addDaysYmd(reservationForm.checkIn, 1)}
                    value={reservationForm.checkOut}
                    onChange={(e) =>
                      setReservationForm((prev) => ({ ...prev, checkOut: e.target.value }))
                    }
                    className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold"
                    required
                  />
                </div>
              </div>

              {/* Live Overlap Availability Status */}
              {formConflict ? (
                <div className="px-4 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700">
                  ⚠️ Kamar {reservationForm.roomNumber} bentrok dengan &ldquo;{formConflict.title}&rdquo; ({formConflict.checkIn} s/d {formConflict.checkOut}).
                </div>
              ) : (
                <div className="px-4 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700">
                  ✓ Kamar {reservationForm.roomNumber || '-'} tersedia pada rentang tanggal ini.
                </div>
              )}

              {reservationForm.status !== 'blocked' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-bold text-slate-600 mb-1">Nama Tamu / Pemesan</label>
                    <input
                      type="text"
                      value={reservationForm.guestName}
                      onChange={(e) =>
                        setReservationForm((prev) => ({ ...prev, guestName: e.target.value }))
                      }
                      placeholder="Nama lengkap tamu..."
                      className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">No. HP / WhatsApp</label>
                    <input
                      type="text"
                      value={reservationForm.guestPhone || ''}
                      onChange={(e) =>
                        setReservationForm((prev) => ({ ...prev, guestPhone: e.target.value }))
                      }
                      placeholder="08xxxxxxxxxx"
                      className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Tipe Tamu &amp; Jumlah Orang</label>
                    <div className="flex gap-2">
                      <select
                        value={reservationForm.guestType || GUEST_TYPES[0]}
                        onChange={(e) =>
                          setReservationForm((prev) => ({ ...prev, guestType: e.target.value }))
                        }
                        className="flex-1 px-3 py-2.5 border border-slate-200 rounded-xl text-sm font-bold bg-white"
                      >
                        {GUEST_TYPES.map((gt) => (
                          <option key={gt} value={gt}>
                            {gt}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={reservationForm.guestsCount}
                        onChange={(e) =>
                          setReservationForm((prev) => ({
                            ...prev,
                            guestsCount: Math.max(1, parseInt(e.target.value, 10) || 1),
                          }))
                        }
                        className="w-20 px-3 py-2.5 border border-slate-200 rounded-xl text-sm font-bold text-center"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Harga / Malam (Rp)</label>
                    <input
                      type="number"
                      min={0}
                      value={reservationForm.nightlyRate}
                      onChange={(e) =>
                        setReservationForm((prev) => ({
                          ...prev,
                          nightlyRate: Math.max(0, parseInt(e.target.value, 10) || 0),
                        }))
                      }
                      className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">DP / Deposit (Rp)</label>
                    <input
                      type="number"
                      min={0}
                      value={reservationForm.depositAmount || 0}
                      onChange={(e) =>
                        setReservationForm((prev) => ({
                          ...prev,
                          depositAmount: Math.max(0, parseInt(e.target.value, 10) || 0),
                        }))
                      }
                      className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Status Reservasi</label>
                    <select
                      value={reservationForm.status}
                      onChange={(e) =>
                        setReservationForm((prev) => ({
                          ...prev,
                          status: e.target.value as ReservationStatus,
                        }))
                      }
                      className="w-full px-3.5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold bg-white"
                    >
                      <option value="reserved">Dipesan (Reserved)</option>
                      <option value="checked_in">Sudah Check-In</option>
                      <option value="checked_out">Sudah Check-Out</option>
                      <option value="cancelled">Dibatalkan</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">Estimasi Total Tagihan</label>
                    <div className="px-3.5 py-2.5 rounded-xl bg-slate-100 text-sm font-black text-indigo-700">
                      Rp {formatRp(reservationForm.nightlyRate * diffNights(reservationForm.checkIn, reservationForm.checkOut))}
                    </div>
                  </div>
                </div>
              ) : null}

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  {reservationForm.status === 'blocked' ? 'Alasan Penutupan / Maintenance' : 'Catatan Tambahan'}
                </label>
                <textarea
                  rows={2}
                  value={reservationForm.notes || ''}
                  onChange={(e) =>
                    setReservationForm((prev) => ({ ...prev, notes: e.target.value }))
                  }
                  placeholder={
                    reservationForm.status === 'blocked'
                      ? 'Contoh: Perbaikan AC, pengecatan kamar, dll.'
                      : 'Permintaan khusus tamu (extra bed, lantai bawah, dll.)'
                  }
                  className="w-full px-3.5 py-2 border border-slate-200 rounded-xl text-sm"
                />
              </div>

              <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {editingReservationId && (
                    <>
                      <button
                        type="button"
                        onClick={handleDeleteReservation}
                        className="px-3 py-2 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-bold"
                      >
                        Hapus
                      </button>
                      {reservationForm.status === 'reserved' && (
                        <button
                          type="button"
                          onClick={() => handleQuickStatusChange('checked_in')}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                        >
                          Check-In Sekarang
                        </button>
                      )}
                      {reservationForm.status === 'checked_in' && (
                        <button
                          type="button"
                          onClick={() => handleQuickStatusChange('checked_out')}
                          className="px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold"
                        >
                          Check-Out
                        </button>
                      )}
                      {reservationForm.status !== 'blocked' && (
                        <button
                          type="button"
                          onClick={() => {
                            const linked = reservationForm.invoiceId
                              ? invoices.find((i) => i.id === reservationForm.invoiceId)
                              : undefined;
                            setIsReservationModalOpen(false);
                            if (linked) {
                              onOpenInvoice(linked);
                            } else {
                              onCreateInvoiceFromReservation(reservationForm);
                            }
                          }}
                          className="px-3.5 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold shadow-sm"
                        >
                          {reservationForm.invoiceId ? 'Lihat Invoice' : 'Buat Invoice Tamu'}
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setIsReservationModalOpen(false)}
                    className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingReservation || (!!formConflict && reservationForm.status !== 'cancelled')}
                    className="px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white text-xs font-bold shadow-md"
                  >
                    {isSavingReservation ? 'Menyimpan...' : 'Simpan ke Supabase'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};
