import * as XLSX from 'xlsx';
import * as pdfjsLib from 'pdfjs-dist';
import { Invoice, InvoiceItem, Payment } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).href;

export interface ParsedBackupResult {
  sourceType: 'excel' | 'pdf' | 'json';
  fileName: string;
  invoices: Invoice[];
  totalItems: number;
  totalPayments: number;
  warnings: string[];
}

export const buildDeterministicInvoiceId = (
  invoiceNumber: string,
  category: 'hotel' | 'villa' = 'hotel'
): string => {
  const clean = (invoiceNumber || 'INV')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return `restored_${category}_${clean}`.slice(0, 120);
};

export const parseRupiahNumber = (val: unknown): number => {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val) : 0;
  }
  if (val === null || val === undefined) return 0;
  let str = String(val).trim();
  if (!str || str === '-') return 0;

  const isNegative = str.startsWith('-') || str.includes('-Rp');
  str = str.replace(/Rp|IDR|\s+/gi, '');

  // Format ribuan Indonesia: 1.250.000 atau 50.000
  if (/^-?\d{1,3}(\.\d{3})+$/.test(str)) {
    str = str.replace(/\./g, '');
  } else if (/^-?\d{1,3}(,\d{3})+$/.test(str)) {
    str = str.replace(/,/g, '');
  } else if (str.includes('.') && str.includes(',')) {
    // Format 1.250.000,00 -> buang titik ribuan, koma jadi desimal
    str = str.replace(/\./g, '').replace(',', '.');
  } else {
    str = str.replace(/[^0-9.-]/g, '');
  }

  const num = parseFloat(str);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(Math.abs(num));
  return isNegative && num >= 0 ? -rounded : Math.round(num);
};

const normalizeDash = (val: unknown): string => {
  if (val === null || val === undefined) return '';
  const s = String(val).trim();
  return s === '-' ? '' : s;
};

const normalizeDateCell = (val: unknown): string => {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' && val > 20000 && val < 90000) {
    // Konversi serial number tanggal Excel ke YYYY-MM-DD
    const utcDays = Math.floor(val - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().split('T')[0];
    }
  }
  const s = String(val).trim();
  return s === '-' ? '' : s;
};

const normalizeStatus = (val: unknown): 'draft' | 'paid' | 'cancelled' => {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'paid' || s === 'lunas') return 'paid';
  if (s === 'cancelled' || s === 'cancel' || s === 'batal') return 'cancelled';
  return 'draft';
};

const normalizeCategory = (val: unknown, invoiceNumber?: string): 'hotel' | 'villa' => {
  const s = String(val || '').trim().toLowerCase();
  if (s.includes('villa')) return 'villa';
  if (s.includes('hotel')) return 'hotel';
  if (invoiceNumber && invoiceNumber.toUpperCase().startsWith('VIL-')) return 'villa';
  return 'hotel';
};

const getRowValue = (row: Record<string, any>, candidates: string[]): any => {
  for (const key of candidates) {
    if (key in row && row[key] !== undefined) return row[key];
  }
  const normalizedMap = new Map<string, any>();
  Object.keys(row).forEach((k) => {
    normalizedMap.set(k.trim().toLowerCase(), row[k]);
  });
  for (const key of candidates) {
    const val = normalizedMap.get(key.trim().toLowerCase());
    if (val !== undefined) return val;
  }
  return undefined;
};

const makeEmptyInvoice = (
  invoiceNumber: string,
  category: 'hotel' | 'villa',
  date: string
): Invoice => ({
  id: buildDeterministicInvoiceId(invoiceNumber, category),
  category,
  invoiceNumber,
  date: date || new Date().toISOString().split('T')[0],
  guest: {
    name: '',
    company: '',
    email: '',
    phone: '',
    address: '',
  },
  stay: {
    roomNumber: '',
    roomType: '',
    guestType: 'FIT',
    checkIn: '',
    checkOut: '',
    guestsCount: 1,
  },
  items: [],
  payments: [],
  taxRate: 0,
  discount: 0,
  status: 'draft',
  notes: '',
  remarks: '',
  cashierName: '',
});

// =====================================================================
// 1. PARSER EXCEL (.xlsx / .xls)
// =====================================================================
export const parseExcelBackup = async (file: File): Promise<ParsedBackupResult> => {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheetNames = workbook.SheetNames;
  const warnings: string[] = [];

  if (sheetNames.length === 0) {
    throw new Error('File Excel tidak memiliki sheet/lembar kerja.');
  }

  const findSheet = (keywords: string[]) =>
    sheetNames.find((name) =>
      keywords.some((kw) => name.trim().toLowerCase().includes(kw.toLowerCase()))
    );

  const invoiceSheetName = findSheet(['daftar invoice', 'invoice']) || sheetNames[0];
  const itemSheetName = findSheet(['rincian item', 'item']);
  const paymentSheetName = findSheet(['riwayat pembayaran', 'pembayaran', 'payment']);

  const invoiceMap = new Map<string, Invoice>();

  // 1. Baca Sheet Daftar Invoice
  const invRows = XLSX.utils.sheet_to_json<Record<string, any>>(
    workbook.Sheets[invoiceSheetName],
    { defval: '' }
  );

  invRows.forEach((row) => {
    const invNo = String(
      getRowValue(row, ['No. Invoice', 'No Invoice', 'Invoice Number', 'Folio No']) || ''
    ).trim();
    if (!invNo) return;

    const category = normalizeCategory(getRowValue(row, ['Kategori', 'Category']), invNo);
    const invDate = normalizeDateCell(getRowValue(row, ['Tanggal', 'Date'])) || new Date().toISOString().split('T')[0];

    const inv = makeEmptyInvoice(invNo, category, invDate);
    inv.status = normalizeStatus(getRowValue(row, ['Status']));
    inv.guest = {
      name: normalizeDash(getRowValue(row, ['Nama Tamu', 'Guest Name', 'Tamu'])),
      company: normalizeDash(getRowValue(row, ['Perusahaan', 'Company'])),
      email: normalizeDash(getRowValue(row, ['Email Tamu', 'Email'])),
      phone: normalizeDash(getRowValue(row, ['No. HP Tamu', 'No HP', 'Phone', 'Telepon'])),
      address: normalizeDash(getRowValue(row, ['Alamat Tamu', 'Alamat', 'Address'])),
    };
    inv.stay = {
      roomNumber: normalizeDash(getRowValue(row, ['No. Kamar', 'No Kamar', 'Room No', 'Room Number'])),
      roomType: normalizeDash(getRowValue(row, ['Tipe Kamar', 'Room Type'])),
      guestType: normalizeDash(getRowValue(row, ['Tipe Tamu', 'Guest Type'])) || 'FIT',
      checkIn: normalizeDateCell(getRowValue(row, ['Check-In', 'Check In', 'Arrival'])),
      checkOut: normalizeDateCell(getRowValue(row, ['Check-Out', 'Check Out', 'Departure'])),
      guestsCount: Math.max(1, Math.round(parseRupiahNumber(getRowValue(row, ['Jumlah Tamu', 'Guests'])) || 1)),
    };
    inv.discount = Math.max(0, parseRupiahNumber(getRowValue(row, ['Diskon (Rp)', 'Diskon', 'Discount'])));
    inv.cashierName = normalizeDash(getRowValue(row, ['Kasir', 'Cashier']));
    inv.notes = normalizeDash(getRowValue(row, ['Catatan', 'Notes']));
    inv.remarks = normalizeDash(getRowValue(row, ['Remarks']));

    invoiceMap.set(invNo, inv);
  });

  // 2. Baca Sheet Rincian Item
  if (itemSheetName && workbook.Sheets[itemSheetName]) {
    const itemRows = XLSX.utils.sheet_to_json<Record<string, any>>(
      workbook.Sheets[itemSheetName],
      { defval: '' }
    );

    itemRows.forEach((row, idx) => {
      const invNo = String(
        getRowValue(row, ['No. Invoice', 'No Invoice', 'Invoice Number']) || ''
      ).trim();
      if (!invNo) return;

      const cat = normalizeCategory(getRowValue(row, ['Kategori', 'Category']), invNo);
      const itemDate = normalizeDateCell(getRowValue(row, ['Tanggal', 'Tgl Item', 'Date']));
      let targetInv = invoiceMap.get(invNo);
      if (!targetInv) {
        targetInv = makeEmptyInvoice(invNo, cat, itemDate || new Date().toISOString().split('T')[0]);
        invoiceMap.set(invNo, targetInv);
      }

      const description = normalizeDash(getRowValue(row, ['Deskripsi', 'Deskripsi Item', 'Description']));
      if (!description) return;

      const quantity = Math.max(1, parseRupiahNumber(getRowValue(row, ['Jumlah', 'Qty', 'Quantity'])) || 1);
      const nights = Math.max(1, parseRupiahNumber(getRowValue(row, ['Malam', 'Mlm', 'Nights'])) || 1);
      const unitPrice = Math.max(0, parseRupiahNumber(getRowValue(row, ['Harga Satuan (Rp)', 'Harga Satuan', 'Tarif (Rp)', 'Unit Price'])));
      const rawTotal = Math.max(0, parseRupiahNumber(getRowValue(row, ['Total (Rp)', 'Total', 'Subtotal'])));
      const computedTotal = unitPrice > 0 ? quantity * nights * unitPrice : rawTotal;

      const item: InvoiceItem = {
        id: `item_${targetInv.items.length + 1}_${idx}`,
        date: itemDate || targetInv.date,
        description,
        quantity,
        nights,
        unitPrice: unitPrice > 0 ? unitPrice : Math.round(rawTotal / Math.max(1, quantity * nights)),
        total: computedTotal,
      };
      targetInv.items.push(item);
    });
  } else {
    warnings.push('Sheet "Rincian Item" tidak ditemukan di file Excel.');
  }

  // 3. Baca Sheet Riwayat Pembayaran
  if (paymentSheetName && workbook.Sheets[paymentSheetName]) {
    const payRows = XLSX.utils.sheet_to_json<Record<string, any>>(
      workbook.Sheets[paymentSheetName],
      { defval: '' }
    );

    payRows.forEach((row, idx) => {
      const invNo = String(
        getRowValue(row, ['No. Invoice', 'No Invoice', 'Invoice Number']) || ''
      ).trim();
      if (!invNo) return;

      let targetInv = invoiceMap.get(invNo);
      if (!targetInv) {
        targetInv = makeEmptyInvoice(invNo, normalizeCategory('', invNo), new Date().toISOString().split('T')[0]);
        invoiceMap.set(invNo, targetInv);
      }

      const amount = Math.max(0, parseRupiahNumber(getRowValue(row, ['Jumlah (Rp)', 'Jumlah', 'Amount'])));
      const method = normalizeDash(getRowValue(row, ['Metode', 'Method'])) || 'Cash';
      const date = normalizeDateCell(getRowValue(row, ['Tanggal', 'Date'])) || targetInv.date;

      if (amount > 0 || method) {
        const payment: Payment = {
          id: `pay_${targetInv.payments.length + 1}_${idx}`,
          date,
          method,
          amount,
        };
        targetInv.payments.push(payment);
      }
    });
  }

  const invoices = Array.from(invoiceMap.values()).sort((a, b) =>
    (b.date || '').localeCompare(a.date || '')
  );

  if (invoices.length === 0) {
    throw new Error('Tidak ditemukan data invoice yang valid di dalam file Excel ini. Pastikan file berasal dari hasil Download Backup Excel aplikasi.');
  }

  return {
    sourceType: 'excel',
    fileName: file.name,
    invoices,
    totalItems: invoices.reduce((s, inv) => s + inv.items.length, 0),
    totalPayments: invoices.reduce((s, inv) => s + inv.payments.length, 0),
    warnings,
  };
};

// =====================================================================
// 2. PARSER PDF FULL (Backup_Full_Item_Invoice_*.pdf)
// =====================================================================
interface PdfWord {
  str: string;
  x: number;
  y: number;
}

interface PdfLine {
  y: number;
  words: PdfWord[];
  text: string;
}

const extractPdfLinesPerPage = async (file: File): Promise<PdfLine[][]> => {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  const pdf = await loadingTask.promise;
  const pages: PdfLine[][] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const rawWords: PdfWord[] = [];

    for (const item of content.items as any[]) {
      if (!item || typeof item.str !== 'string') continue;
      const trimmed = item.str.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      const x = Array.isArray(item.transform) ? Number(item.transform[4]) || 0 : 0;
      const y = Array.isArray(item.transform) ? Number(item.transform[5]) || 0 : 0;
      rawWords.push({ str: trimmed, x, y });
    }

    // Urutkan Y dari atas ke bawah (PDF y besar = di atas), lalu X dari kiri ke kanan
    rawWords.sort((a, b) => {
      if (Math.abs(a.y - b.y) > 2.8) return b.y - a.y;
      return a.x - b.x;
    });

    const lines: PdfLine[] = [];
    for (const word of rawWords) {
      const existing = lines.find((ln) => Math.abs(ln.y - word.y) <= 2.8);
      if (existing) {
        existing.words.push(word);
      } else {
        lines.push({ y: word.y, words: [word], text: '' });
      }
    }

    lines.forEach((ln) => {
      ln.words.sort((a, b) => a.x - b.x);
      ln.text = ln.words.map((w) => w.str).join(' ').replace(/\s+/g, ' ').trim();
    });

    pages.push(lines);
  }

  return pages;
};

const isPdfFooterLine = (text: string): boolean => {
  const t = text.trim();
  return (
    t.startsWith('VELL HOTEL | Blue Orchid Hotel - Arsip Backup') ||
    /^Halaman\s+\d+\s+dari\s+\d+$/i.test(t)
  );
};

const joinWordsInRange = (words: PdfWord[], minX: number, maxX: number): string =>
  words
    .filter((w) => w.x >= minX && w.x < maxX)
    .map((w) => w.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

export const parsePdfBackup = async (file: File): Promise<ParsedBackupResult> => {
  const pages = await extractPdfLinesPerPage(file);
  const allLines = pages.flat().filter((ln) => ln.text && !isPdfFooterLine(ln.text));
  const totalExtractedChars = allLines.reduce((s, l) => s + l.text.length, 0);

  if (totalExtractedChars < 30) {
    throw new Error(
      'File PDF ini tidak memiliki teks yang dapat diekstrak (kemungkinan berupa PDF hasil tangkapan gambar lama). Silakan gunakan file Backup Excel (.xlsx) atau Backup PDF Full terbaru.'
    );
  }

  const warnings: string[] = [];
  const invoiceMap = new Map<string, Invoice>();

  // Pisahkan Bagian 1 dan Bagian 2
  const part2Idx = allLines.findIndex((ln) =>
    /BAGIAN\s*2\s*[-–—]?\s*REKAPITULASI/i.test(ln.text)
  );
  const part1Lines = part2Idx >= 0 ? allLines.slice(0, part2Idx) : allLines;
  const part2Lines = part2Idx >= 0 ? allLines.slice(part2Idx + 1) : [];

  // ----- Parse Bagian 1: Blok Lengkap Per Invoice -----
  let currentInv: Invoice | null = null;
  let section: 'none' | 'info' | 'items_header' | 'items' | 'extra' = 'none';
  let currentExtraKey: 'discount' | 'payments' | 'notes' | 'remarks' | null = null;
  let paymentBuffer = '';
  let infoCol0: string[] = [];
  let infoCol1: string[] = [];
  let infoCol2: string[] = [];

  const finalizeInfoColumns = (inv: Invoice) => {
    const c0 = infoCol0.join(' ').replace(/\s+/g, ' ').trim();
    const c1 = infoCol1.join(' ').replace(/\s+/g, ' ').trim();
    const c2 = infoCol2.join(' ').replace(/\s+/g, ' ').trim();

    if (c0) {
      const tamuMatch = c0.match(/Tamu:\s*(.*?)(?=Perusahaan:|HP\/Email:|$)/i);
      const compMatch = c0.match(/Perusahaan:\s*(.*?)(?=HP\/Email:|$)/i);
      const contactMatch = c0.match(/HP\/Email:\s*(.*)$/i);
      if (tamuMatch) inv.guest.name = normalizeDash(tamuMatch[1]);
      if (compMatch) inv.guest.company = normalizeDash(compMatch[1]);
      if (contactMatch) {
        const parts = contactMatch[1].split('/').map((p) => normalizeDash(p));
        inv.guest.phone = parts[0] || '';
        inv.guest.email = parts.slice(1).join('/') || '';
      }
    }

    if (c1) {
      const kamarMatch = c1.match(/Kamar:\s*(.*?)(?=Tipe Tamu:|Check-In\/Out:|$)/i);
      const tipeTamuMatch = c1.match(/Tipe Tamu:\s*(.*?)(?=Check-In\/Out:|$)/i);
      const stayMatch = c1.match(/Check-In\/Out:\s*(.*)$/i);

      if (kamarMatch) {
        const rawRoom = kamarMatch[1].trim();
        const parenMatch = rawRoom.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
        if (parenMatch) {
          inv.stay.roomNumber = normalizeDash(parenMatch[1]);
          inv.stay.roomType = normalizeDash(parenMatch[2]);
        } else {
          inv.stay.roomNumber = normalizeDash(rawRoom);
        }
      }
      if (tipeTamuMatch) {
        const rawGt = tipeTamuMatch[1].trim();
        const gtMatch = rawGt.match(/^(.*?)\s*\((\d+)\s*org\)/i);
        if (gtMatch) {
          inv.stay.guestType = normalizeDash(gtMatch[1]) || 'FIT';
          inv.stay.guestsCount = Math.max(1, parseInt(gtMatch[2], 10) || 1);
        } else {
          inv.stay.guestType = normalizeDash(rawGt) || 'FIT';
        }
      }
      if (stayMatch) {
        const [ci, co] = stayMatch[1].split(/\s+s\/d\s+/i).map((s) => normalizeDash(s));
        inv.stay.checkIn = ci || '';
        inv.stay.checkOut = co || '';
      }
    }

    if (c2) {
      const kasirMatch = c2.match(/Kasir:\s*(.*?)(?=Total:|$)/i);
      if (kasirMatch) inv.cashierName = normalizeDash(kasirMatch[1]);
    }
  };

  const finalizePaymentBuffer = (inv: Invoice | null) => {
    if (!inv || !paymentBuffer.trim()) return;
    const raw = paymentBuffer.replace(/^Riwayat Pembayaran:\s*/i, '').trim();
    const segments = raw.split(/\s*\|\s*/);
    segments.forEach((seg, idx) => {
      const m = seg.match(/^(.*?)\s*\(([^:]+):\s*Rp\s*([0-9.,-]+)\)\s*$/i);
      if (m) {
        inv.payments.push({
          id: `pay_pdf_${inv.payments.length + 1}_${idx}`,
          date: normalizeDash(m[1]) || inv.date,
          method: normalizeDash(m[2]) || 'Cash',
          amount: Math.max(0, parseRupiahNumber(m[3])),
        });
      }
    });
    paymentBuffer = '';
  };

  const commitCurrentInvoice = () => {
    if (!currentInv) return;
    if (section === 'info') {
      finalizeInfoColumns(currentInv);
    }
    finalizePaymentBuffer(currentInv);
    invoiceMap.set(currentInv.invoiceNumber, currentInv);
    currentInv = null;
    section = 'none';
    currentExtraKey = null;
    infoCol0 = [];
    infoCol1 = [];
    infoCol2 = [];
  };

  for (const line of part1Lines) {
    const headerMatch = line.text.match(
      /^#(\d+)\s+([A-Z0-9._\/-]+)\s+\[(HOTEL|VILLA)\]\s*\|\s*Tgl:\s*([^\s]+)/i
    );

    if (headerMatch) {
      commitCurrentInvoice();
      const invNo = headerMatch[2].trim();
      const category = headerMatch[3].toUpperCase() === 'VILLA' ? 'villa' : 'hotel';
      const dateStr = normalizeDash(headerMatch[4]) || new Date().toISOString().split('T')[0];
      const statusMatch = line.text.match(/STATUS:\s*(DRAFT|PAID|CANCELLED)/i);

      currentInv = makeEmptyInvoice(invNo, category, dateStr);
      if (statusMatch) {
        currentInv.status = normalizeStatus(statusMatch[1]);
      }
      section = 'info';
      continue;
    }

    if (!currentInv) continue;

    // Deteksi awal tabel item
    if (
      section === 'info' &&
      /Deskripsi Item/i.test(line.text) &&
      /Harga Satuan/i.test(line.text)
    ) {
      finalizeInfoColumns(currentInv);
      section = 'items';
      continue;
    }

    // Info block (sebelum tabel item)
    if (section === 'info') {
      const s0 = joinWordsInRange(line.words, 0, 215);
      const s1 = joinWordsInRange(line.words, 215, 410);
      const s2 = joinWordsInRange(line.words, 410, 700);
      if (s0) infoCol0.push(s0);
      if (s1) infoCol1.push(s1);
      if (s2) infoCol2.push(s2);
      continue;
    }

    // Deteksi blok tambahan (Diskon / Pembayaran / Catatan / Remarks)
    if (/^(Diskon:|Riwayat Pembayaran:|Catatan:|Remarks:)/i.test(line.text)) {
      section = 'extra';
      if (/^Diskon:/i.test(line.text)) {
        finalizePaymentBuffer(currentInv);
        currentExtraKey = 'discount';
        const val = line.text.replace(/^Diskon:\s*/i, '');
        currentInv.discount = Math.max(0, Math.abs(parseRupiahNumber(val)));
      } else if (/^Riwayat Pembayaran:/i.test(line.text)) {
        finalizePaymentBuffer(currentInv);
        currentExtraKey = 'payments';
        paymentBuffer = line.text;
      } else if (/^Catatan:/i.test(line.text)) {
        finalizePaymentBuffer(currentInv);
        currentExtraKey = 'notes';
        currentInv.notes = line.text.replace(/^Catatan:\s*/i, '').trim();
      } else if (/^Remarks:/i.test(line.text)) {
        finalizePaymentBuffer(currentInv);
        currentExtraKey = 'remarks';
        currentInv.remarks = line.text.replace(/^Remarks:\s*/i, '').trim();
      }
      continue;
    }

    if (section === 'extra') {
      if (currentExtraKey === 'payments') {
        paymentBuffer += ' ' + line.text;
      } else if (currentExtraKey === 'notes') {
        currentInv.notes = (currentInv.notes + ' ' + line.text).trim();
      } else if (currentExtraKey === 'remarks') {
        currentInv.remarks = (currentInv.remarks + ' ' + line.text).trim();
      }
      continue;
    }

    // Baris item tabel di Bagian 1
    if (section === 'items') {
      if (/Tidak ada item tercatat\./i.test(line.text)) continue;
      // Lewati header tabel yang terulang jika terpecah halaman
      if (/Deskripsi Item/i.test(line.text) && /Harga Satuan/i.test(line.text)) continue;

      const noCol = joinWordsInRange(line.words, 0, 56);
      if (/^\d+$/.test(noCol)) {
        const itemDate = normalizeDash(joinWordsInRange(line.words, 52, 118));
        const desc = joinWordsInRange(line.words, 115, 326);
        const qtyStr = joinWordsInRange(line.words, 324, 368);
        const nightsStr = joinWordsInRange(line.words, 366, 404);
        const unitStr = joinWordsInRange(line.words, 400, 488);
        const totalStr = joinWordsInRange(line.words, 485, 700);

        const quantity = Math.max(1, parseRupiahNumber(qtyStr) || 1);
        const nights = Math.max(1, parseRupiahNumber(nightsStr) || 1);
        const unitPrice = Math.max(0, parseRupiahNumber(unitStr));
        const parsedTotal = Math.max(0, parseRupiahNumber(totalStr));
        const total = unitPrice > 0 ? quantity * nights * unitPrice : parsedTotal;

        currentInv.items.push({
          id: `item_pdf_${currentInv.items.length + 1}`,
          date: itemDate || currentInv.date,
          description: desc || 'Item',
          quantity,
          nights,
          unitPrice,
          total,
        });
      } else if (currentInv.items.length > 0) {
        // Deskripsi ter-wrap ke baris berikutnya
        const contDesc = joinWordsInRange(line.words, 110, 330);
        if (contDesc) {
          const lastItem = currentInv.items[currentInv.items.length - 1];
          lastItem.description = `${lastItem.description} ${contDesc}`.replace(/\s+/g, ' ').trim();
        }
      }
    }
  }
  commitCurrentInvoice();

  // ----- Parse Bagian 2: Master Tabel Item (Cross-fill / Fallback) -----
  if (part2Lines.length > 0) {
    let inPart2Table = false;
    let lastPart2Item: { invNo: string; item: InvoiceItem } | null = null;
    const part2ItemsByInv = new Map<string, { category: 'hotel' | 'villa'; guestName: string; items: InvoiceItem[] }>();

    for (const line of part2Lines) {
      if (/No\.\s*Invoice/i.test(line.text) && /Deskripsi Item/i.test(line.text)) {
        inPart2Table = true;
        continue;
      }
      if (/GRAND TOTAL SELURUH ITEM/i.test(line.text)) {
        break;
      }
      if (!inPart2Table) continue;

      const noCol = joinWordsInRange(line.words, 0, 54);
      if (/^\d+$/.test(noCol)) {
        const invNo = joinWordsInRange(line.words, 50, 128);
        if (!invNo) continue;
        const kat = joinWordsInRange(line.words, 124, 158);
        const guestName = normalizeDash(joinWordsInRange(line.words, 154, 226));
        const itemDate = normalizeDash(joinWordsInRange(line.words, 222, 276));
        const desc = joinWordsInRange(line.words, 272, 396);
        const qtyStr = joinWordsInRange(line.words, 392, 418);
        const nightsStr = joinWordsInRange(line.words, 415, 444);
        const tarifStr = joinWordsInRange(line.words, 440, 504);
        const totalStr = joinWordsInRange(line.words, 500, 700);

        const quantity = Math.max(1, parseRupiahNumber(qtyStr) || 1);
        const nights = Math.max(1, parseRupiahNumber(nightsStr) || 1);
        const unitPrice = Math.max(0, parseRupiahNumber(tarifStr));
        const parsedTotal = Math.max(0, parseRupiahNumber(totalStr));

        const item: InvoiceItem = {
          id: `item_p2_${noCol}`,
          date: itemDate,
          description: desc || 'Item',
          quantity,
          nights,
          unitPrice,
          total: unitPrice > 0 ? quantity * nights * unitPrice : parsedTotal,
        };

        const bucket = part2ItemsByInv.get(invNo) || {
          category: normalizeCategory(kat, invNo),
          guestName,
          items: [],
        };
        bucket.items.push(item);
        part2ItemsByInv.set(invNo, bucket);
        lastPart2Item = { invNo, item };
      } else if (lastPart2Item) {
        const contDesc = joinWordsInRange(line.words, 270, 398);
        if (contDesc) {
          lastPart2Item.item.description = `${lastPart2Item.item.description} ${contDesc}`.replace(/\s+/g, ' ').trim();
        }
      }
    }

    part2ItemsByInv.forEach((bucket, invNo) => {
      const existing = invoiceMap.get(invNo);
      if (!existing) {
        const skeleton = makeEmptyInvoice(
          invNo,
          bucket.category,
          bucket.items[0]?.date || new Date().toISOString().split('T')[0]
        );
        skeleton.guest.name = bucket.guestName;
        skeleton.items = bucket.items;
        invoiceMap.set(invNo, skeleton);
      } else if (existing.items.length === 0 && bucket.items.length > 0) {
        existing.items = bucket.items.map((it) => ({
          ...it,
          date: it.date || existing.date,
        }));
      }
    });
  }

  const invoices = Array.from(invoiceMap.values()).sort((a, b) =>
    (b.date || '').localeCompare(a.date || '')
  );

  if (invoices.length === 0) {
    throw new Error(
      'Struktur data invoice tidak ditemukan di file PDF ini. Pastikan PDF yang diunggah adalah file "Backup_Full_Item_Invoice_*.pdf" yang diunduh dari menu Backup.'
    );
  }

  return {
    sourceType: 'pdf',
    fileName: file.name,
    invoices,
    totalItems: invoices.reduce((s, inv) => s + inv.items.length, 0),
    totalPayments: invoices.reduce((s, inv) => s + inv.payments.length, 0),
    warnings,
  };
};

// =====================================================================
// 3. PARSER JSON (.json) - Opsional / Lengkap
// =====================================================================
export const parseJsonBackup = async (file: File): Promise<ParsedBackupResult> => {
  const text = await file.text();
  const parsed = JSON.parse(text);
  const rawList: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.invoices)
      ? parsed.invoices
      : [];

  const invoices: Invoice[] = rawList
    .filter((inv) => inv && inv.invoiceNumber)
    .map((inv, idx) => {
      const cat = normalizeCategory(inv.category, inv.invoiceNumber);
      return {
        ...makeEmptyInvoice(String(inv.invoiceNumber), cat, String(inv.date || '')),
        ...inv,
        id: inv.id ? String(inv.id) : buildDeterministicInvoiceId(String(inv.invoiceNumber), cat) + `_${idx}`,
        category: cat,
        status: normalizeStatus(inv.status),
        items: Array.isArray(inv.items) ? inv.items : [],
        payments: Array.isArray(inv.payments) ? inv.payments : [],
      };
    });

  if (invoices.length === 0) {
    throw new Error('File JSON tidak berisi daftar invoice yang valid.');
  }

  return {
    sourceType: 'json',
    fileName: file.name,
    invoices,
    totalItems: invoices.reduce((s, inv) => s + inv.items.length, 0),
    totalPayments: invoices.reduce((s, inv) => s + inv.payments.length, 0),
    warnings: [],
  };
};

export const parseBackupFile = async (file: File): Promise<ParsedBackupResult> => {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    return parseExcelBackup(file);
  }
  if (lower.endsWith('.pdf')) {
    return parsePdfBackup(file);
  }
  if (lower.endsWith('.json')) {
    return parseJsonBackup(file);
  }
  throw new Error('Format file tidak didukung. Silakan unggah file Excel (.xlsx), PDF (.pdf), atau JSON (.json).');
};
