import React, { useState, useEffect } from 'react';
import { HotelSettings, UserProfile } from '../types';
import { InvoiceStatsSummary } from './SubscriptionBillingModal';

declare var html2pdf: any;

interface Props {
  profile: UserProfile;
  hotelSettings: HotelSettings;
  invoiceStats: InvoiceStatsSummary;
  onBack: () => void;
}

const MONTHLY_PRICE = 30000;
const ADMIN_FEE = 3000;

export const PaymentBillingPage: React.FC<Props> = ({
  profile,
  hotelSettings,
  invoiceStats,
  onBack,
}) => {
  const [months, setMonths] = useState<number>(1);
  const [hotelNameInput, setHotelNameInput] = useState<string>(hotelSettings.name || '');
  const [isDownloading, setIsDownloading] = useState(false);

  useEffect(() => {
    setHotelNameInput(hotelSettings.name || 'BLUE ORCHID FAMILY HOTEL');
  }, [hotelSettings.name]);

  const now = new Date();
  const yyyymm = `${now.getFullYear()}${(now.getMonth() + 1).toString().padStart(2, '0')}`;
  const shortRef = (profile.id || profile.email).replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || '0001';
  const billingNumber = `BILL-VELL-${yyyymm}-${shortRef}`;

  const subscriptionTotal = MONTHLY_PRICE * months;
  const grandTotal = subscriptionTotal + ADMIN_FEE;
  const formatCurrency = (val: number) => val.toLocaleString('id-ID');

  const endDate = profile.subscription_end_date ? new Date(profile.subscription_end_date) : null;
  const validEndDate = endDate && !isNaN(endDate.getTime()) ? endDate : null;
  const graceDays = typeof profile.grace_period_days === 'number' ? profile.grace_period_days : 3;

  const finalDeadline = validEndDate ? new Date(validEndDate) : null;
  if (finalDeadline) {
    finalDeadline.setDate(finalDeadline.getDate() + graceDays);
  }

  const isPastEnd = validEndDate ? now > validEndDate : false;
  const isWithinGrace = !!(validEndDate && finalDeadline && isPastEnd && now <= finalDeadline);
  const daysUntilEnd = validEndDate
    ? Math.ceil((validEndDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    : null;
  const daysLeftInGrace = finalDeadline
    ? Math.ceil((finalDeadline.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
    : 0;

  const isUnpaid = profile.payment_status === 'unpaid' || profile.subscription_status !== 'active';

  const formatDateLong = (d: Date) =>
    d.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

  const formattedToday = formatDateLong(now);
  const periodLabel = now.toLocaleDateString('id-ID', {
    month: 'long',
    year: 'numeric',
  });

  const dueDateLabel = validEndDate
    ? formatDateLong(validEndDate)
    : (() => {
        const nextMonth = new Date(now);
        nextMonth.setMonth(nextMonth.getMonth() + months);
        return formatDateLong(nextMonth);
      })();

  const handleDownloadPDF = async () => {
    const element = document.getElementById('payment-page-billing-pdf');
    if (!element) return;

    setIsDownloading(true);
    try {
      const safeHotel = (hotelNameInput || 'Hotel').replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeEmail = profile.email.split('@')[0].replace(/[^a-zA-Z0-9_-]/g, '_');
      const opt = {
        margin: 8,
        filename: `Billing_Subscription_VELL_STUDIO_${safeHotel}_${safeEmail}_${yyyymm}.pdf`,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          letterRendering: true,
          backgroundColor: '#FFFFFF',
          scrollY: 0,
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      };

      await html2pdf().set(opt).from(element).save();
    } catch (err: any) {
      console.error('Gagal membuat PDF Billing:', err);
      alert('Gagal mengunduh PDF Billing: ' + (err?.message || 'Terjadi kesalahan'));
    } finally {
      setIsDownloading(false);
    }
  };

  const waConfirmMessage = encodeURIComponent(
    `Halo Admin VELL STUDIO, saya ingin konfirmasi pembayaran subscription HotelFlow (${hotelNameInput || hotelSettings.name}) untuk akun ${profile.email} (${months} bulan - Total Rp ${formatCurrency(grandTotal)}, No. Billing ${billingNumber}).`
  );

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-10">
      {/* Top Bar Navigation & Quick Summary Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="text-slate-600 font-bold text-xs flex items-center gap-1.5 hover:text-slate-900 bg-white border border-slate-200 px-3 py-2 rounded-xl shadow-sm transition-all"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            Kembali
          </button>
          <div>
            <h2 className="text-xl lg:text-2xl font-black text-slate-900 tracking-tight">
              Pembayaran &amp; Informasi Jatuh Tempo
            </h2>
            <p className="text-xs text-slate-500">
              Rincian status langganan, tanggal jatuh tempo, dan bill tagihan resmi VELL STUDIO
            </p>
          </div>
        </div>

        <a
          href={`https://wa.me/6282115123431?text=${waConfirmMessage}`}
          target="_blank"
          rel="noreferrer"
          className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-md flex items-center justify-center gap-2 transition-all active:scale-95 shrink-0"
        >
          <span>Konfirmasi Pembayaran (WhatsApp)</span>
        </a>
      </div>

      {/* Informasi Jatuh Tempo & Status Pembayaran */}
      <div
        className={`rounded-3xl border-2 p-5 sm:p-6 shadow-sm no-print ${
          isUnpaid || isWithinGrace
            ? 'bg-gradient-to-r from-rose-50 via-amber-50/70 to-white border-rose-200'
            : 'bg-white border-slate-200'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-slate-200/80">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center text-xl shrink-0 shadow-sm ${
                isUnpaid || isWithinGrace
                  ? 'bg-rose-600 text-white'
                  : 'bg-emerald-600 text-white'
              }`}
            >
              💳
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-black text-slate-900 uppercase tracking-tight">
                  Informasi Jatuh Tempo Langganan
                </h3>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                    isUnpaid
                      ? 'bg-rose-600 text-white'
                      : 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                  }`}
                >
                  {isUnpaid ? 'BELUM LUNAS' : 'LUNAS'}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-1">
                Akun: <strong className="text-slate-900">{profile.email}</strong> • Role:{' '}
                <strong className="uppercase text-indigo-700">{profile.role.replace('-', ' ')}</strong>
              </p>
            </div>
          </div>

          <div className="text-left lg:text-right">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
              Total Tagihan ({months} Bulan + Admin)
            </p>
            <p className="text-2xl font-black text-indigo-700">
              Rp {formatCurrency(grandTotal)}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 mt-5">
          <div className="bg-white/90 rounded-2xl p-4 border border-slate-200/80">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Tanggal Jatuh Tempo
            </p>
            <p className="text-sm font-black text-slate-900 mt-1">
              {validEndDate ? formatDateLong(validEndDate) : 'Belum diatur'}
            </p>
            <p className="text-[11px] mt-1 font-semibold text-slate-500">
              {validEndDate
                ? isPastEnd
                  ? 'Sudah melewati tanggal jatuh tempo'
                  : daysUntilEnd === 0
                  ? 'Jatuh tempo hari ini'
                  : `${daysUntilEnd} hari lagi menuju jatuh tempo`
                : 'Hubungi admin untuk penjadwalan tanggal'}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl p-4 border border-slate-200/80">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Masa Toleransi
            </p>
            <p className="text-sm font-black text-amber-700 mt-1">
              {graceDays} Hari
            </p>
            <p className="text-[11px] mt-1 font-semibold text-slate-500">
              {isWithinGrace
                ? `Sisa toleransi ${daysLeftInGrace} hari lagi`
                : 'Tambahan waktu setelah jatuh tempo'}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl p-4 border border-slate-200/80">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Batas Akhir Toleransi
            </p>
            <p className={`text-sm font-black mt-1 ${isWithinGrace ? 'text-rose-600' : 'text-slate-900'}`}>
              {finalDeadline ? formatDateLong(finalDeadline) : '-'}
            </p>
            <p className="text-[11px] mt-1 font-semibold text-slate-500">
              {finalDeadline ? 'Batas akhir sebelum akses dikunci' : 'Menunggu tanggal jatuh tempo'}
            </p>
          </div>

          <div className="bg-white/90 rounded-2xl p-4 border border-slate-200/80">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
              Status Layanan &amp; Bayar
            </p>
            <p className={`text-sm font-black mt-1 ${isUnpaid ? 'text-rose-600' : 'text-emerald-700'}`}>
              {profile.subscription_status === 'active' ? 'AKTIF' : 'NONAKTIF'} •{' '}
              {isUnpaid ? 'BELUM LUNAS' : 'LUNAS'}
            </p>
            <p className="text-[11px] mt-1 font-semibold text-slate-500">
              Biaya Rp 30.000/bln + Admin Rp 3.000
            </p>
          </div>
        </div>
      </div>

      {/* Bill Controls & Printable / Downloadable Document */}
      <div className="bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
        <div className="bg-slate-50 border-b border-slate-200 px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 no-print">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-black tracking-wider uppercase">
                BILL RESMI
              </span>
              <h3 className="text-base font-extrabold text-slate-900">
                Bill Tagihan Subscription Bulanan
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Pilih durasi perpanjangan lalu cetak atau unduh bill dalam format PDF.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5">
              <span className="text-[10px] font-bold text-slate-500 uppercase">Hotel:</span>
              <input
                type="text"
                value={hotelNameInput}
                onChange={(e) => setHotelNameInput(e.target.value)}
                className="text-xs font-bold text-slate-800 bg-transparent outline-none w-36 sm:w-44"
                placeholder="Nama Hotel"
              />
            </div>

            <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5">
              <span className="text-[10px] font-bold text-slate-500 uppercase">Durasi:</span>
              <select
                value={months}
                onChange={(e) => setMonths(parseInt(e.target.value, 10))}
                className="text-xs font-bold text-indigo-700 bg-transparent outline-none cursor-pointer"
              >
                <option value={1}>1 Bulan (Rp 33.000)</option>
                <option value={2}>2 Bulan (Rp 63.000)</option>
                <option value={3}>3 Bulan (Rp 93.000)</option>
                <option value={6}>6 Bulan (Rp 183.000)</option>
                <option value={12}>12 Bulan (Rp 363.000)</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => window.print()}
              className="bg-slate-200 hover:bg-slate-300 text-slate-700 px-3.5 py-2 rounded-xl text-xs font-bold transition-all"
            >
              Print Bill
            </button>

            <button
              type="button"
              onClick={handleDownloadPDF}
              disabled={isDownloading}
              className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-md shadow-indigo-200 flex items-center gap-2 transition-all active:scale-95 disabled:opacity-50"
            >
              {isDownloading ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent animate-spin rounded-full"></div>
                  <span>Memproses PDF...</span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  <span>Download Bill PDF</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Bill Document Preview */}
        <div className="p-4 sm:p-8 bg-slate-100/70 print:p-0 print:bg-white flex justify-center">
          <div
            id="payment-page-billing-pdf"
            className="w-full max-w-[780px] bg-white border border-slate-200 shadow-lg print:shadow-none print:border-0 rounded-sm p-6 sm:p-10 text-slate-900 leading-snug"
          >
            {/* 1. Header Penyedia Jasa VELL STUDIO */}
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-6 border-b-2 border-slate-900">
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <div className="w-11 h-11 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black text-base tracking-wider">
                    VS
                  </div>
                  <div>
                    <h1 className="text-xl font-black tracking-tight text-slate-900 uppercase">
                      VELL STUDIO
                    </h1>
                    <p className="text-[11px] font-bold text-indigo-600 uppercase tracking-wider">
                      Penyedia Jasa Sistem &amp; Layanan Cloud HotelFlow
                    </p>
                  </div>
                </div>
                <div className="text-[11px] text-slate-600 space-y-0.5 mt-2">
                  <p>Website Resmi: <strong>www.vellstudio.my.id</strong></p>
                  <p>Layanan Dukungan &amp; Konfirmasi: <strong>082115123431 (WhatsApp)</strong></p>
                </div>
              </div>

              <div className="sm:text-right">
                <span className="inline-block px-3 py-1 bg-slate-900 text-white text-[10px] font-black uppercase tracking-[0.2em] rounded">
                  BILLING SUBSCRIPTION
                </span>
                <div className="mt-3 text-xs space-y-1">
                  <p className="text-slate-500">
                    No. Billing: <strong className="text-slate-900 font-mono">{billingNumber}</strong>
                  </p>
                  <p className="text-slate-500">
                    Tanggal Terbit: <strong className="text-slate-900">{formattedToday}</strong>
                  </p>
                  <p className="text-slate-500">
                    Periode Tagihan: <strong className="text-slate-900">{periodLabel} ({months} Bulan)</strong>
                  </p>
                </div>
              </div>
            </div>

            {/* 2. Keterangan Hotel & Akun Penerima Tagihan */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 my-6">
              <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
                  Ditagihkan Kepada (Nama Hotel)
                </p>
                <h2 className="text-sm font-black text-slate-900 uppercase">
                  {hotelNameInput || hotelSettings.name}
                </h2>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  {hotelSettings.address || '-'}
                </p>
                <div className="mt-2 pt-2 border-t border-slate-200 text-[11px] text-slate-600 space-y-0.5">
                  <p>Telp: {hotelSettings.phone || '-'}</p>
                  <p>Email Hotel: {hotelSettings.email || '-'}</p>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/70">
                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
                  Detail Akun &amp; Jatuh Tempo
                </p>
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Email Akun:</span>
                    <span className="font-bold text-slate-900 break-all text-right">{profile.email}</span>
                  </div>
                  {profile.fullName && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Nama Akun:</span>
                      <span className="font-bold text-slate-900 text-right">{profile.fullName}</span>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Role / Akses:</span>
                    <span className="font-bold uppercase text-indigo-700 text-right">
                      {profile.role.replace('-', ' ')}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Status Layanan:</span>
                    <span className={`font-black uppercase text-right ${
                      profile.subscription_status === 'active' ? 'text-emerald-700' : 'text-rose-600'
                    }`}>
                      {profile.subscription_status === 'active' ? 'AKTIF' : 'NONAKTIF'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Status Pembayaran:</span>
                    <span className={`font-black uppercase text-right ${
                      isUnpaid ? 'text-rose-600' : 'text-emerald-700'
                    }`}>
                      {isUnpaid ? 'BELUM LUNAS' : 'LUNAS'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Jatuh Tempo:</span>
                    <span className="font-bold text-slate-900 text-right">{dueDateLabel}</span>
                  </div>
                  {finalDeadline && (
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Batas Toleransi:</span>
                      <span className="font-bold text-amber-700 text-right">
                        {formatDateLong(finalDeadline)} ({graceDays} Hari)
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 3. Statistik Penggunaan */}
            <div className="mb-6 bg-indigo-50/70 border border-indigo-200 rounded-xl p-4">
              <p className="text-[10px] font-black text-indigo-700 uppercase tracking-widest mb-3">
                Ringkasan Aktivitas &amp; Total Item Invoice yang Sudah Dibuat
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-white rounded-lg p-3 border border-indigo-100">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">Nama Hotel</p>
                  <p className="text-xs font-black text-slate-900 mt-1 leading-tight">
                    {hotelNameInput || hotelSettings.name}
                  </p>
                </div>
                <div className="bg-white rounded-lg p-3 border border-indigo-100">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">Total Invoice Dibuat</p>
                  <p className="text-base font-black text-indigo-700 mt-0.5">
                    {invoiceStats.totalInvoices} <span className="text-[11px] font-bold text-slate-500">Invoice</span>
                  </p>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    Hotel: {invoiceStats.hotelInvoices} • Villa: {invoiceStats.villaInvoices}
                  </p>
                </div>
                <div className="bg-white rounded-lg p-3 border border-indigo-100">
                  <p className="text-[10px] font-bold text-slate-400 uppercase">Total Item Invoice Dibuat</p>
                  <p className="text-base font-black text-emerald-700 mt-0.5">
                    {invoiceStats.totalItems} <span className="text-[11px] font-bold text-slate-500">Item</span>
                  </p>
                  <p className="text-[10px] text-slate-500 mt-0.5">
                    Seluruh baris transaksi tercatat
                  </p>
                </div>
              </div>
            </div>

            {/* 4. Tabel Rincian Biaya */}
            <div className="border border-slate-300 rounded-xl overflow-hidden mb-6">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white text-[10px] uppercase tracking-wider">
                    <th className="py-3 px-4 w-10 text-center">No</th>
                    <th className="py-3 px-4">Keterangan Layanan Subscription</th>
                    <th className="py-3 px-4 text-right">Harga Satuan</th>
                    <th className="py-3 px-4 text-center">Jumlah</th>
                    <th className="py-3 px-4 text-right">Total (Rp)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  <tr>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-500">1</td>
                    <td className="py-3.5 px-4">
                      <p className="font-bold text-slate-900">
                        Pembelian Subscription Aplikasi HotelFlow (Per Bulan)
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Layanan sistem manajemen invoice &amp; operasional untuk <strong>{hotelNameInput || hotelSettings.name}</strong> ({invoiceStats.totalItems} item invoice tercatat).
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-right font-semibold text-slate-700 whitespace-nowrap">
                      Rp {formatCurrency(MONTHLY_PRICE)} / bln
                    </td>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-800 whitespace-nowrap">
                      {months} Bulan
                    </td>
                    <td className="py-3.5 px-4 text-right font-bold text-slate-900 whitespace-nowrap">
                      Rp {formatCurrency(subscriptionTotal)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-500">2</td>
                    <td className="py-3.5 px-4">
                      <p className="font-bold text-slate-900">Biaya Admin Layanan</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Biaya administrasi tagihan &amp; pemeliharaan server cloud oleh VELL STUDIO.
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-right font-semibold text-slate-700 whitespace-nowrap">
                      Rp {formatCurrency(ADMIN_FEE)}
                    </td>
                    <td className="py-3.5 px-4 text-center font-bold text-slate-800 whitespace-nowrap">
                      1x
                    </td>
                    <td className="py-3.5 px-4 text-right font-bold text-slate-900 whitespace-nowrap">
                      Rp {formatCurrency(ADMIN_FEE)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="bg-slate-50 border-t border-slate-300 px-4 py-4">
                <div className="flex flex-col items-end space-y-1.5 text-xs">
                  <div className="flex justify-between w-full sm:w-72 text-slate-600">
                    <span>Subtotal Subscription ({months} Bulan):</span>
                    <span className="font-bold text-slate-800">Rp {formatCurrency(subscriptionTotal)}</span>
                  </div>
                  <div className="flex justify-between w-full sm:w-72 text-slate-600">
                    <span>Biaya Admin:</span>
                    <span className="font-bold text-slate-800">Rp {formatCurrency(ADMIN_FEE)}</span>
                  </div>
                  <div className="flex justify-between w-full sm:w-72 pt-2 border-t border-slate-300 text-sm">
                    <span className="font-black text-slate-900 uppercase">Total Tagihan:</span>
                    <span className="font-black text-indigo-700 text-base">
                      Rp {formatCurrency(grandTotal)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 5. Keterangan Penyedia Jasa VELL STUDIO & Pengesahan */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-4 border-t border-slate-200 items-end">
              <div className="sm:col-span-2 bg-slate-50 border border-slate-200 rounded-xl p-4 text-[11px] text-slate-600 space-y-1.5">
                <p className="font-black text-slate-900 uppercase tracking-wider text-[10px]">
                  Keterangan Penyedia Jasa — VELL STUDIO
                </p>
                <p className="leading-relaxed">
                  Layanan aplikasi manajemen invoice dan operasional <strong>{hotelNameInput || hotelSettings.name}</strong> disediakan, dikembangkan, dan dikelola secara resmi oleh <strong>VELL STUDIO</strong> (<em>www.vellstudio.my.id</em>).
                </p>
                <p className="leading-relaxed">
                  Tarif langganan bulanan sebesar <strong>Rp 30.000/bulan</strong> dan biaya admin <strong>Rp 3.000</strong>. Untuk konfirmasi pembayaran atau perpanjangan masa aktif, silakan hubungi layanan dukungan <strong>VELL STUDIO</strong> di WhatsApp <strong>082115123431</strong>.
                </p>
              </div>

              <div className="text-center sm:text-right flex flex-col items-center sm:items-end justify-end">
                <p className="text-[11px] text-slate-500">Diterbitkan secara resmi oleh,</p>
                <div className="my-3 px-4 py-2 border-2 border-slate-900 rounded-lg inline-block">
                  <p className="text-sm font-black tracking-widest text-slate-900 uppercase">
                    VELL STUDIO
                  </p>
                  <p className="text-[9px] font-bold text-indigo-600 uppercase tracking-wider">
                    Official Service Provider
                  </p>
                </div>
                <p className="text-[10px] font-bold text-slate-700">Divisi Billing &amp; Subscription</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
