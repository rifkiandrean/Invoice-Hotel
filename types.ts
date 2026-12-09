
export type UserRole = 'super-admin' | 'admin' | 'manager' | 'receptionist';

export interface UserProfile {
  id: string;
  email: string;
  role: UserRole;
  fullName?: string;
  photoURL?: string;
  updated_at?: string;
  subscription_status?: 'active' | 'inactive';
  payment_status?: 'paid' | 'unpaid';
  subscription_end_date?: string;
  grace_period_days?: number; // Toleransi waktu jatuh tempo (misal: 3 hari, 7 hari)
  billing_cycle?: 'monthly' | 'yearly' | 'custom';
  session_duration_hours?: number; // Durasi sesi login dinamis per akun (dalam jam, default 24 jam)
}

export interface BannerSlide {
  id: string;
  title: string;
  subtitle: string;
  gradient: string;
  icon: string;
}

export interface HotelSettings {
  name: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  logo: string;
  bankInfo?: string;
  signature?: string;
  stamp?: string;
  defaultTaxRate: number;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  settingsPin?: string;
}

export interface InvoiceItem {
  id: string;
  date: string;
  description: string;
  quantity: number;
  nights: number;
  unitPrice: number;
  total: number;
}

export interface Payment {
  id: string;
  date: string;
  method: string;
  amount: number;
}

export interface GuestInfo {
  name: string;
  company?: string;
  email: string;
  phone: string;
  address: string;
}

export interface StayDetails {
  roomNumber: string;
  roomType: string;
  guestType: string; 
  checkIn: string;
  checkOut: string;
  guestsCount: number;
}

export interface Invoice {
  id: string;
  category: 'hotel' | 'villa';
  invoiceNumber: string;
  date: string;
  guest: GuestInfo;
  stay: StayDetails;
  items: InvoiceItem[];
  payments: Payment[];
  taxRate: number;
  discount: number;
  status: 'draft' | 'paid' | 'cancelled';
  notes: string;
  remarks?: string;
  hotelSnap?: HotelSettings;
  cashierName?: string;
}

export type ViewMode = 'list' | 'create' | 'view' | 'settings' | 'statistics' | 'payment' | 'reservations';

export type RoomAvailabilityStatus = 'available' | 'maintenance';

export interface RoomUnit {
  id: string;
  category: 'hotel' | 'villa';
  roomNumber: string;
  roomType: string;
  defaultRate: number;
  status: RoomAvailabilityStatus;
  notes?: string;
}

export type ReservationStatus = 'reserved' | 'checked_in' | 'checked_out' | 'cancelled' | 'blocked';

export interface RoomReservation {
  id: string;
  category: 'hotel' | 'villa';
  roomId: string;
  roomNumber: string;
  roomType: string;
  guestName: string;
  guestPhone?: string;
  guestEmail?: string;
  guestType?: string;
  guestsCount: number;
  checkIn: string;
  checkOut: string;
  status: ReservationStatus;
  nightlyRate: number;
  depositAmount?: number;
  notes?: string;
  invoiceId?: string;
  updatedAt?: string;
}
