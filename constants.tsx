
import React from 'react';
import { BannerSlide, RoomUnit } from './types';

export const HOTEL_INFO = {
  name: 'BLUE ORCHID FAMILY HOTEL',
  address: 'Jalan Kalen Buaya No.22 Pantai Barat Pangandaran West Java-Indonesia',
  phone: '+622657500888/+62 813 2400 3413',
  email: 'hotelpangandaranblueorchid@gmail.com',
  website: '-',
  logo: '',
  bankInfo: 'Bank Mandiri: 1770021861510 a.n BLUE ORCHID FAMILY HOTEL',
  supabaseUrl: 'https://dsmkgfxsrbzpwdprstnn.supabase.co',
  supabaseAnonKey: 'sb_publishable_V-_n46VimIt51dVNW3YF9g_Tz4GXBHE'
};

export const VILLA_INFO = {
  name: 'BLUE ORCHID VILLA',
  address: 'Jalan Kalen Buaya No.22 Pantai Barat Pangandaran West Java-Indonesia',
  phone: '+622657500888/+62 813 2400 3413',
  email: 'hotelpangandaranblueorchid@gmail.com',
  website: '-',
  logo: '',
  bankInfo: 'Bank Mandiri: 1770021861510 a.n BLUE ORCHID VILLA',
  supabaseUrl: 'https://dsmkgfxsrbzpwdprstnn.supabase.co',
  supabaseAnonKey: 'sb_publishable_V-_n46VimIt51dVNW3YF9g_Tz4GXBHE'
};

export const ROOM_TYPES = [
  'Standar',
  'Deluxe',
  'Suite',
  'Junior Suite',
  'President',
  'Cottage'
];

export const VILLA_ROOM_TYPES = [
  'Gazebo 1',
  'Gazebo 2',
  'Gazebo 3',
  'Gazebo 4',
  'Bungalow',
  'Mezanine 1',
  'Mezanine 2',
  'Suite Villa',
  'Ekonomi 4',
  'Deluxe Villa',
  'Family Lantai 1',
  'Family Lantai 2',
  'Garden Villa'
];

export const GUEST_TYPES = [
  'FIT',
  'GOVERNMENT',
  'CORPORATE',
  'OTA',
  'GROUP',
  'WALK-IN',
  'COMPLIMENTARY'
];

export const ROOM_DESCRIPTIONS = [
  'Standar Room',
  'Deluxe Room',
  'Suite Room',
  'Junior Suite Room',
  'President Room',
  'COTTAGE Room',
  'Charge Extra Bed',
  'Charge Extra Towl',
  'Charge Extra Pillow',
  'Charge Air Mineral',
  'Charge Extra Breakfast Dewasa',
  'Charge Extra Breakfast Anak',
  'Charge Late Check-out ',
  'Charge Early Check-in',
  'Restaurant / Room Service',
  'Airport Transfer',
  'Gazebo 1',
  'Gazebo 2',
  'Gazebo 3',
  'Gazebo 4',
  'Bungalow',
  'Mezanine 1',
  'Mezanine 2',
  'Suite Villa',
  'Ekonomi 4',
  'Deluxe Villa',
  'Family Lantai 1',
  'Family Lantai 2',
  'Garden Villa'
];

export const PAYMENT_METHODS = [
  'Cash',
  'QRIS',
  'Credit Card',
  'Bank Transfer',
  'Debit Card/EDC',
  'E-Wallet',
  'Travel Agent'
];

export const TAX_RATE = 0;

export const BANNER_GRADIENT_PRESETS = [
  {
    label: 'Indigo Violet',
    value: 'bg-gradient-to-r from-indigo-600 to-violet-600',
    dotClass: 'from-indigo-600 to-violet-600'
  },
  {
    label: 'Emerald Teal',
    value: 'bg-gradient-to-r from-emerald-500 to-teal-600',
    dotClass: 'from-emerald-500 to-teal-600'
  },
  {
    label: 'Rose Orange',
    value: 'bg-gradient-to-r from-rose-500 to-orange-500',
    dotClass: 'from-rose-500 to-orange-500'
  },
  {
    label: 'Sky Blue',
    value: 'bg-gradient-to-r from-sky-500 to-blue-600',
    dotClass: 'from-sky-500 to-blue-600'
  },
  {
    label: 'Amber Gold',
    value: 'bg-gradient-to-r from-amber-500 to-orange-600',
    dotClass: 'from-amber-500 to-orange-600'
  },
  {
    label: 'Slate Dark',
    value: 'bg-gradient-to-r from-slate-800 to-slate-900',
    dotClass: 'from-slate-800 to-slate-900'
  }
];

export const DEFAULT_DASHBOARD_BANNERS: BannerSlide[] = [
  {
    id: '1',
    title: 'Selamat Datang di Hotel Invoice by VELL',
    subtitle: 'Sistem manajemen operasional hotel & villa yang efisien, modern, dan terintegrasi AI.',
    gradient: 'bg-gradient-to-r from-indigo-600 to-violet-600',
    icon: '🏨'
  },
  {
    id: '2',
    title: 'Kelola Tamu Lebih Mudah',
    subtitle: 'Catat transaksi, cetak invoice, dan pantau status pembayaran dalam satu dashboard.',
    gradient: 'bg-gradient-to-r from-emerald-500 to-teal-600',
    icon: '✨'
  },
  {
    id: '3',
    title: 'Fitur AI Personal Assistant',
    subtitle: 'Gunakan AI untuk membuat catatan personal yang hangat bagi setiap tamu Anda.',
    gradient: 'bg-gradient-to-r from-rose-500 to-orange-500',
    icon: '🤖'
  }
];

export const DEFAULT_ROOMS: RoomUnit[] = [
  { id: 'h-101', category: 'hotel', roomNumber: '101', roomType: 'Standar', defaultRate: 350000, status: 'available' },
  { id: 'h-102', category: 'hotel', roomNumber: '102', roomType: 'Standar', defaultRate: 350000, status: 'available' },
  { id: 'h-103', category: 'hotel', roomNumber: '103', roomType: 'Deluxe', defaultRate: 450000, status: 'available' },
  { id: 'h-201', category: 'hotel', roomNumber: '201', roomType: 'Deluxe', defaultRate: 450000, status: 'available' },
  { id: 'h-202', category: 'hotel', roomNumber: '202', roomType: 'Suite', defaultRate: 650000, status: 'available' },
  { id: 'h-203', category: 'hotel', roomNumber: '203', roomType: 'Junior Suite', defaultRate: 550000, status: 'available' },
  { id: 'h-301', category: 'hotel', roomNumber: '301', roomType: 'President', defaultRate: 850000, status: 'available' },
  { id: 'h-c1', category: 'hotel', roomNumber: 'C1', roomType: 'Cottage', defaultRate: 750000, status: 'available' },
  { id: 'v-gz1', category: 'villa', roomNumber: 'Gazebo 1', roomType: 'Gazebo 1', defaultRate: 750000, status: 'available' },
  { id: 'v-gz2', category: 'villa', roomNumber: 'Gazebo 2', roomType: 'Gazebo 2', defaultRate: 750000, status: 'available' },
  { id: 'v-bng', category: 'villa', roomNumber: 'Bungalow', roomType: 'Bungalow', defaultRate: 1200000, status: 'available' },
  { id: 'v-mz1', category: 'villa', roomNumber: 'Mezanine 1', roomType: 'Mezanine 1', defaultRate: 950000, status: 'available' },
  { id: 'v-sv', category: 'villa', roomNumber: 'Suite Villa', roomType: 'Suite Villa', defaultRate: 1500000, status: 'available' },
  { id: 'v-fl1', category: 'villa', roomNumber: 'Family Lt. 1', roomType: 'Family Lantai 1', defaultRate: 1350000, status: 'available' },
  { id: 'v-gd', category: 'villa', roomNumber: 'Garden Villa', roomType: 'Garden Villa', defaultRate: 1100000, status: 'available' }
];
