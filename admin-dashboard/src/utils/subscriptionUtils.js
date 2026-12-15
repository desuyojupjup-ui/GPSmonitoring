/**
 * SUBAI Subscription & System Provider Support Utilities
 *
 * Subscriptions are managed externally by the Developer (System Provider) in the
 * Developer Portal; each Company Admin Portal views its own subscription status,
 * remaining days, plan dates, and can request renewals or contact support.
 */

export const DEFAULT_PROVIDER_SUPPORT = {
  providerName: 'SUBAI System Provider',
  email: 'onanoymoushackers@gmail.com',
  phone: '+63 917 123 4567',
  businessHours: 'Mon – Sat, 8:00 AM – 6:00 PM (PHT)',
  website: 'https://subai.com',
  instructions:
    'Subscriptions and company accounts are activated directly by our team. Contact us via email, phone, or the inquiry form below to subscribe, upgrade, or renew your plan.',
};

export const DEFAULT_SUBSCRIPTION_PLANS = [
  {
    id: 'Monthly Plan',
    name: 'Monthly Plan',
    billingCycle: 'Monthly',
    durationDays: 30,
    maxEmployees: 50,
    price: 2500,
    currency: 'PHP',
    priceLabel: '₱2,500 / month',
    description: 'Ideal for growing teams. Up to 50 monitored employees with full GPS, attendance & facial verification.',
  },
  {
    id: 'Quarterly Plan',
    name: 'Quarterly Plan',
    billingCycle: 'Quarterly',
    durationDays: 90,
    maxEmployees: 150,
    price: 6800,
    currency: 'PHP',
    priceLabel: '₱6,800 / 3 months',
    description: 'Best value for multi-site operations. Up to 150 employees with AI anomaly & fraud monitoring.',
  },
  {
    id: 'Annual Plan',
    name: 'Annual Plan',
    billingCycle: 'Annual',
    durationDays: 365,
    maxEmployees: 500,
    price: 24000,
    currency: 'PHP',
    priceLabel: '₱24,000 / year',
    description: 'Enterprise-grade coverage for up to 500+ employees with priority support and custom branding.',
  },
];

export const DEFAULT_PAYMENT_METHODS = [
  {
    id: 'gcash',
    name: 'GCash',
    type: 'GCash',
    accountHolderName: 'SUBAI Workforce Monitoring',
    accountNumber: '0917 123 4567',
    qrCodeDataUrl: '',
    instructions: 'Send the exact subscription amount via GCash Express Send. Include the generated Payment Reference Number in the GCash message and upload a clear screenshot of the receipt.',
    enabled: true,
  },
  {
    id: 'maya',
    name: 'Maya',
    type: 'Maya',
    accountHolderName: 'SUBAI Workforce Monitoring',
    accountNumber: '0917 123 4567',
    qrCodeDataUrl: '',
    instructions: 'Transfer the exact subscription amount via Maya Send Money. Save the confirmation receipt showing the transaction reference number and upload it below.',
    enabled: true,
  },
  {
    id: 'bank_transfer',
    name: 'Bank Transfer',
    type: 'Bank Transfer',
    accountHolderName: 'SUBAI Technologies Inc.',
    accountNumber: 'BDO Savings • 0012-3456-7890',
    qrCodeDataUrl: '',
    instructions: 'Transfer via InstaPay or PESONet to the account above. Upload a clear photo or PDF of your bank transfer confirmation slip with the reference number visible.',
    enabled: true,
  },
  {
    id: 'other',
    name: 'Other Payment Method',
    type: 'Other',
    accountHolderName: 'SUBAI System Provider',
    accountNumber: 'Contact support@subai.com for details',
    qrCodeDataUrl: '',
    instructions: 'For check deposits, OTC remittances, or corporate invoicing, coordinate with our billing team and upload your official proof of payment below.',
    enabled: true,
  },
];

export const PAYMENT_METHOD_TYPES = ['GCash', 'Maya', 'Bank Transfer', 'Other'];

export const PAYMENT_VERIFICATION_STATUS = {
  PENDING: 'Pending Verification',
  PAID: 'Paid',
  REJECTED: 'Rejected',
  REUPLOAD: 'Re-upload Requested',
};

export function generatePaymentReferenceNumber(companyId = '') {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const cleanCo = String(companyId || 'SUB').replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'SUB';
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `SUBAI-${y}${m}${d}-${cleanCo}-${rand}`;
}

export function normalizeTransactionRef(ref) {
  return String(ref || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();
}

const ALLOWED_RECEIPT_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
];

const MAX_RAW_RECEIPT_BYTES = 5 * 1024 * 1024; // 5 MB raw upload cap
const MAX_PDF_BYTES = 600 * 1024; // 600 KB for PDF stored directly in Firestore

/**
 * Validates and prepares a receipt or QR image file into a compact Data URL
 * suitable for secure storage in Firestore (< 700 KB encoded).
 */
export function validateAndPrepareImageOrReceipt(file, { allowPdf = true, maxWidth = 1200, quality = 0.78 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No file selected.'));
      return;
    }
    const mime = String(file.type || '').toLowerCase();
    const allowed = allowPdf
      ? ALLOWED_RECEIPT_MIME_TYPES
      : ALLOWED_RECEIPT_MIME_TYPES.filter((t) => t !== 'application/pdf');

    if (!allowed.includes(mime)) {
      reject(new Error(allowPdf ? 'Invalid file type. Please upload JPG, PNG, WebP, or PDF only.' : 'Invalid image type. Please upload JPG, PNG, or WebP only.'));
      return;
    }
    if (file.size > MAX_RAW_RECEIPT_BYTES) {
      reject(new Error('File is too large. Maximum allowed file size is 5 MB.'));
      return;
    }
    if (mime === 'application/pdf') {
      if (file.size > MAX_PDF_BYTES) {
        reject(new Error('PDF receipt must be 600 KB or smaller. Please compress the PDF or upload a screenshot (JPG/PNG).'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        resolve({
          dataUrl: String(reader.result || ''),
          fileName: file.name,
          mimeType: mime,
          fileSizeBytes: file.size,
        });
      };
      reader.onerror = () => reject(new Error('Failed to read PDF file.'));
      reader.readAsDataURL(file);
      return;
    }

    // Compress image via canvas so it stays crisp and comfortably under Firestore 1 MB limit
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          const scale = img.width > maxWidth ? maxWidth / img.width : 1;
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          let outUrl = canvas.toDataURL('image/jpeg', quality);
          if (outUrl.length > 700000) {
            outUrl = canvas.toDataURL('image/jpeg', 0.58);
          }
          resolve({
            dataUrl: outUrl,
            fileName: file.name,
            mimeType: 'image/jpeg',
            fileSizeBytes: Math.round((outUrl.length * 3) / 4),
          });
        } catch (err) {
          reject(new Error('Could not process image file.'));
        }
      };
      img.onerror = () => reject(new Error('Corrupted or unreadable image file.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export function toIsoDateString(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const parsed = new Date(val);
    if (!isNaN(parsed.getTime())) {
      return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
    }
    return '';
  }
  if (typeof val?.toDate === 'function') {
    try {
      const d = val.toDate();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    } catch (_) {
      return '';
    }
  }
  if (typeof val?.seconds === 'number') {
    const d = new Date(val.seconds * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
  }
  return '';
}

export function addDaysToIsoDate(baseIso, days) {
  const iso = toIsoDateString(baseIso) || toIsoDateString(new Date());
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + (Number(days) || 0));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function formatLongDate(val) {
  const iso = toIsoDateString(val);
  if (!iso) return 'Not Set';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  if (isNaN(dt.getTime())) return 'Not Set';
  return dt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

export function formatCurrencyPHP(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '₱0';
  return `₱${num.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/**
 * Computes the company's live subscription summary:
 *   - planName (e.g., "Monthly Plan", "Business Plan")
 *   - startDateIso / endDateIso + formatted long strings
 *   - daysLeft (calendar days remaining, clamped >= 0 for display)
 *   - effectiveStatus: 'Active' | 'Expiring Soon' | 'Expired' | 'Suspended' | 'Pending'
 */
export function computeSubscriptionSummary(company, now = new Date()) {
  if (!company) {
    return {
      planName: 'Monthly Plan',
      startDateIso: '',
      endDateIso: '',
      startDateLabel: 'Not Set',
      endDateLabel: 'Not Set',
      daysLeft: null,
      daysLeftLabel: 'No expiration set',
      effectiveStatus: 'Active',
      rawStatus: 'Active',
      maxEmployees: 100,
      isExpired: false,
      isExpiringSoon: false,
    };
  }

  const rawStatus = String(company.subscriptionStatus || company.status || 'Active').trim();
  const statusLower = rawStatus.toLowerCase();
  const planName = company.planLabel || company.plan || 'Monthly Plan';

  const startDateIso = toIsoDateString(company.subscriptionStartDate || company.createdAt);
  const endDateIso = toIsoDateString(company.subscriptionEndDate);

  let daysLeft = null;
  let isExpired = false;
  let isExpiringSoon = false;

  if (endDateIso) {
    const [ey, em, ed] = endDateIso.split('-').map(Number);
    const endDay = new Date(ey, (em || 1) - 1, ed || 1);
    const todayDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.round((endDay.getTime() - todayDay.getTime()) / (24 * 60 * 60 * 1000));
    daysLeft = diffDays;
    if (diffDays < 0) {
      isExpired = true;
    } else if (diffDays <= 7) {
      isExpiringSoon = true;
    }
  }

  let effectiveStatus = 'Active';
  if (statusLower === 'suspended' || statusLower === 'inactive') {
    effectiveStatus = 'Suspended';
  } else if (statusLower === 'pending') {
    effectiveStatus = 'Pending';
  } else if (isExpired || statusLower === 'expired') {
    effectiveStatus = 'Expired';
  } else if (isExpiringSoon) {
    effectiveStatus = 'Expiring Soon';
  } else {
    effectiveStatus = 'Active';
  }

  let daysLeftLabel = 'Active Subscription';
  if (effectiveStatus === 'Suspended') {
    daysLeftLabel = 'Subscription Suspended';
  } else if (daysLeft === null) {
    daysLeftLabel = 'Active (No Expiry Set)';
  } else if (daysLeft < 0) {
    daysLeftLabel = `Expired ${Math.abs(daysLeft)} Day${Math.abs(daysLeft) === 1 ? '' : 's'} Ago`;
  } else if (daysLeft === 0) {
    daysLeftLabel = 'Expires Today';
  } else {
    daysLeftLabel = `${daysLeft} Day${daysLeft === 1 ? '' : 's'} Left`;
  }

  return {
    planName,
    startDateIso,
    endDateIso,
    startDateLabel: formatLongDate(startDateIso),
    endDateLabel: formatLongDate(endDateIso),
    daysLeft,
    daysLeftLabel,
    effectiveStatus,
    rawStatus,
    maxEmployees: Number(company.maxEmployees) || 100,
    isExpired,
    isExpiringSoon,
  };
}

