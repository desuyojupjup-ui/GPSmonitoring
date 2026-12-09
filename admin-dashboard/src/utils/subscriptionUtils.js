/**
 * SUBAI Subscription & System Provider Support Utilities
 *
 * Subscriptions are managed externally by the Developer (System Provider) in the
 * Developer Portal; each Company Admin Portal views its own subscription status,
 * remaining days, plan dates, and can request renewals or contact support.
 */

export const DEFAULT_PROVIDER_SUPPORT = {
  providerName: 'SUBAI System Provider',
  email: 'support@subai.com',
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

