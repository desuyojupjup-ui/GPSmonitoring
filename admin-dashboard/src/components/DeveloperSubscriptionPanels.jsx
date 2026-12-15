import React, { useState, useMemo } from 'react';
import {
  CreditCard, Plus, Edit2, Trash2, X, Mail, Phone, Clock, MessageSquare,
  CheckCircle2, DollarSign, Calendar, HelpCircle, Send, RefreshCw, Sparkles,
  Eye, XCircle, RotateCcw, History, Settings, QrCode, Upload, ShieldCheck, Receipt, FileText
} from 'lucide-react';
import {
  db, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, recordSystemActivityLog
} from '../firebase';
import { showToast, showConfirmDelete } from '../utils/toast';
import PaymentMethodLogo from './PaymentMethodLogo';
import { isDeveloper } from '../utils/roles';
import {
  notifyCompanyOfInquiryReply,
  notifyCompanyOfPaymentDecision,
  sendTestProviderEmail,
  fetchGmailInboxInquiries,
} from '../services/emailNotificationService';
import {
  DEFAULT_PROVIDER_SUPPORT,
  DEFAULT_PAYMENT_METHODS,
  PAYMENT_METHOD_TYPES,
  PAYMENT_VERIFICATION_STATUS,
  formatLongDate,
  formatCurrencyPHP,
  toIsoDateString,
  addDaysToIsoDate,
  normalizeTransactionRef,
  validateAndPrepareImageOrReceipt,
} from '../utils/subscriptionUtils';

const cardStyle = {
  backgroundColor: '#FFFFFF',
  padding: '20px',
  borderRadius: '14px',
  boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
  border: '1px solid #E2E8F0',
};

const INQUIRY_STATUS_STYLE = {
  'New':         { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' },
  'Contacted':   { bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' },
  'In Progress': { bg: '#F3E8FF', color: '#6D28D9', border: '#DDD6FE' },
  'Resolved':    { bg: '#DCFCE7', color: '#166534', border: '#86EFAC' },
};

const VERIFICATION_STATUS_STYLE = {
  'Pending Verification': { bg: '#FEF3C7', color: '#92400E', border: '#FCD34D', dot: '#F59E0B' },
  'Paid':                 { bg: '#DCFCE7', color: '#166534', border: '#86EFAC', dot: '#16A34A' },
  'Rejected':             { bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5', dot: '#DC2626' },
  'Re-upload Requested':  { bg: '#F3E8FF', color: '#6D28D9', border: '#DDD6FE', dot: '#7C3AED' },
};

export default function DeveloperSubscriptionPanels({
  companies = [],
  plans = [],
  paymentMethods = DEFAULT_PAYMENT_METHODS,
  paymentRequests = [],
  subscriptionHistory = [],
  payments = [],
  inquiries = [],
  providerSupport = DEFAULT_PROVIDER_SUPPORT,
  currentUser,
  onExtendCompany,
}) {
  const [activeTab, setActiveTab] = useState('verification'); // 'verification' | 'methods' | 'inquiries' | 'plans' | 'payments' | 'support'
  const [verificationFilter, setVerificationFilter] = useState('All');

  // Manual Payment Verification Modals
  const [receiptModalReq, setReceiptModalReq] = useState(null);
  const [actionPrompt, setActionPrompt] = useState(null); // { type: 'reject' | 'reupload', req }
  const [actionReason, setActionReason] = useState('');
  const [processingReqId, setProcessingReqId] = useState(null);
  const [historyCompany, setHistoryCompany] = useState(null); // { companyId, companyName }

  // Payment Method Settings Modal
  const [methodModal, setMethodModal] = useState(false);
  const [editingMethodIndex, setEditingMethodIndex] = useState(null);
  const [savingMethod, setSavingMethod] = useState(false);
  const [methodForm, setMethodForm] = useState({
    id: '',
    name: '',
    type: 'GCash',
    accountHolderName: '',
    accountNumber: '',
    qrCodeDataUrl: '',
    instructions: '',
    enabled: true,
  });

  // Plan Modal
  const [planModal, setPlanModal] = useState(false);
  const [editingPlanIndex, setEditingPlanIndex] = useState(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const [planForm, setPlanForm] = useState({
    name: '',
    billingCycle: 'Monthly',
    durationDays: 30,
    maxEmployees: 50,
    price: 2500,
    priceLabel: '₱2,500 / month',
    description: '',
  });

  // Payment Modal
  const [paymentModal, setPaymentModal] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    companyId: '',
    planName: 'Monthly Plan',
    amount: 2500,
    paymentMethod: 'GCash',
    referenceNo: '',
    paymentDate: toIsoDateString(new Date()),
    billingPeriod: '',
    status: 'Paid',
    notes: '',
  });

  // Provider Support Contact Form
  const [supportForm, setSupportForm] = useState(providerSupport);
  const [savingSupport, setSavingSupport] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  // Inquiry Reply Modal (replies in-system + notifies Company Gmail)
  const [replyInquiryTarget, setReplyInquiryTarget] = useState(null);
  const [replyMessage, setReplyMessage] = useState('');
  const [replyStatus, setReplyStatus] = useState('Contacted');
  const [sendingReply, setSendingReply] = useState(false);
  const [syncingGmail, setSyncingGmail] = useState(false);

  React.useEffect(() => {
    setSupportForm({ ...DEFAULT_PROVIDER_SUPPORT, ...providerSupport });
  }, [providerSupport]);

  const newInquiriesCount = inquiries.filter((i) => (i.status || 'New') === 'New').length;
  const pendingPaymentsCount = paymentRequests.filter(
    (r) => (r.verificationStatus || PAYMENT_VERIFICATION_STATUS.PENDING) === PAYMENT_VERIFICATION_STATUS.PENDING
  ).length;
  const filteredPaymentRequests = useMemo(() => {
    if (verificationFilter === 'All') return paymentRequests;
    return paymentRequests.filter(
      (r) => (r.verificationStatus || PAYMENT_VERIFICATION_STATUS.PENDING) === verificationFilter
    );
  }, [paymentRequests, verificationFilter]);

  const totalRevenue = payments
    .filter((p) => String(p.status || 'Paid').toLowerCase() === 'paid')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const requireSystemProvider = () => {
    if (!isDeveloper(currentUser)) {
      showToast('Unauthorized', 'Only authorized System Provider accounts can verify subscription payments.', 'error');
      return false;
    }
    return true;
  };

  // ── Manual Payment Approval (Section D & E) ─────────────────────────────
  const handleApprovePayment = async (req) => {
    if (!req || !requireSystemProvider()) return;
    if (req.verificationStatus === PAYMENT_VERIFICATION_STATUS.PAID) {
      return showToast('Already Approved', 'This payment has already been verified and activated.', 'info');
    }

    const adminEmail = currentUser?.email || 'developer@subai.com';
    const targetCompany = companies.find((c) => c.id === req.companyId);
    const matchedPlan =
      plans.find((p) => String(p.id || p.name || '').toLowerCase() === String(req.planId || req.planName || '').toLowerCase()) ||
      null;

    const durationDays = Math.max(1, Number(req.durationDays || matchedPlan?.durationDays || 30));
    const maxEmployees = Math.max(1, Number(req.maxEmployees || matchedPlan?.maxEmployees || targetCompany?.maxEmployees || 50));
    const planLabel = req.planName || matchedPlan?.name || 'Monthly Plan';
    const billingAmount = Number(req.billingAmount ?? matchedPlan?.price ?? 0);

    // Start date = today; if renewing an active non-expired subscription, extend from current end date
    const todayIso = toIsoDateString(new Date());
    const currentEndIso = toIsoDateString(targetCompany?.subscriptionEndDate);
    const isCurrentlyActiveFuture =
      currentEndIso &&
      currentEndIso > todayIso &&
      String(targetCompany?.status || '').toLowerCase() === 'active';
    const baseIsoForExpiry = isCurrentlyActiveFuture && req.requestType === 'Renewal' ? currentEndIso : todayIso;
    const newStartDate = todayIso;
    const newExpirationDate = addDaysToIsoDate(baseIsoForExpiry, durationDays);
    const billingPeriodLabel = `${formatLongDate(newStartDate)} – ${formatLongDate(newExpirationDate)}`;

    setProcessingReqId(req.id);
    try {
      // Prevent duplicate paid transaction reference
      const normRef = normalizeTransactionRef(req.transactionRefNo || req.transactionRefNormalized);
      if (normRef) {
        const dupPaid = payments.some(
          (p) =>
            p.requestId !== req.id &&
            String(p.status || '').toLowerCase() === 'paid' &&
            normalizeTransactionRef(p.referenceNo || p.transactionRefNormalized) === normRef
        );
        if (dupPaid) {
          setProcessingReqId(null);
          return showToast(
            'Duplicate Transaction Reference',
            `Transaction reference "${req.transactionRefNo}" is already recorded as Paid. Approval blocked for security.`,
            'error'
          );
        }
      }

      // 1. Save verified payment transaction in subscription_payments
      const paymentDocRef = await addDoc(collection(db, 'subscription_payments'), {
        companyId: req.companyId,
        companyName: req.companyName || targetCompany?.name || req.companyId,
        requestId: req.id,
        receiptId: req.receiptId || '',
        planId: req.planId || planLabel,
        planName: planLabel,
        amount: billingAmount,
        currency: req.currency || 'PHP',
        paymentMethod: req.paymentMethodName || req.paymentMethodType || 'Manual',
        paymentReferenceNo: req.paymentReferenceNo || '',
        referenceNo: req.transactionRefNo || '',
        transactionRefNormalized: normRef,
        paymentDate: todayIso,
        billingPeriod: billingPeriodLabel,
        status: 'Paid',
        notes: req.notes || `Approved manual payment (${req.requestType || 'Renewal'})`,
        approvedBy: adminEmail,
        recordedBy: adminEmail,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });

      // 2. Activate / extend company subscription & update employee capacity
      if (req.companyId) {
        await updateDoc(doc(db, 'companies', req.companyId), {
          plan: planLabel,
          planLabel,
          subscriptionStatus: 'Active',
          status: 'Active',
          subscriptionStartDate: newStartDate,
          subscriptionEndDate: newExpirationDate,
          maxEmployees,
          lastPaymentTransactionId: paymentDocRef.id,
          lastVerifiedBy: adminEmail,
          updatedAt: serverTimestamp(),
        });
      }

      // 3. Mark subscription_requests doc as Paid
      await updateDoc(doc(db, 'subscription_requests', req.id), {
        verificationStatus: PAYMENT_VERIFICATION_STATUS.PAID,
        paymentTransactionId: paymentDocRef.id,
        verifiedBy: adminEmail,
        verifiedAt: serverTimestamp(),
        verifiedAtMs: Date.now(),
        activatedStartDate: newStartDate,
        activatedEndDate: newExpirationDate,
        updatedAt: serverTimestamp(),
      });

      // 4. Write audit entry to subscription_history
      await addDoc(collection(db, 'subscription_history'), {
        companyId: req.companyId,
        companyName: req.companyName || targetCompany?.name || req.companyId,
        requestId: req.id,
        paymentTransactionId: paymentDocRef.id,
        planId: req.planId || planLabel,
        action: req.requestType === 'Plan Switch' ? 'Switched Plan' : 'Renewed / Activated',
        previousPlan: targetCompany?.planLabel || targetCompany?.plan || req.currentPlan || '',
        newPlan: planLabel,
        startDate: newStartDate,
        expirationDate: newExpirationDate,
        maxEmployees,
        amount: billingAmount,
        paymentMethod: req.paymentMethodName || req.paymentMethodType || '',
        paymentReferenceNo: req.paymentReferenceNo || '',
        transactionRefNo: req.transactionRefNo || '',
        approvedBy: adminEmail,
        notes: `Verified payment and activated ${planLabel} until ${formatLongDate(newExpirationDate)}.`,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });

      // 5. Create Activity Log
      await recordSystemActivityLog({
        action: `Approved subscription payment (${formatCurrencyPHP(billingAmount)} • ${planLabel}, TxRef: ${req.transactionRefNo}) for "${req.companyName}" — Active until ${formatLongDate(newExpirationDate)}`,
        module: 'System',
        status: 'Success',
        user: adminEmail,
        companyId: req.companyId,
      }).catch(() => {});

      // 6. Notify Company Owner (In-System + Gmail)
      await addDoc(collection(db, 'notifications'), {
        companyId: req.companyId,
        type: 'SUBSCRIPTION_APPROVED',
        severity: 'info',
        title: 'Subscription Payment Approved & Activated',
        message: `Your payment of ${formatCurrencyPHP(billingAmount)} (${req.paymentReferenceNo || req.transactionRefNo}) for ${planLabel} has been verified. Your subscription is now Active until ${formatLongDate(newExpirationDate)} (up to ${maxEmployees} employees).`,
        read: false,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      }).catch(() => {});

      const companyEmail = req.ownerEmail || targetCompany?.ownerEmail || '';
      const emailRes = await notifyCompanyOfPaymentDecision({
        companyEmail,
        developerEmail: providerSupport?.email || '',
        companyName: req.companyName || targetCompany?.name || 'Company',
        planName: planLabel,
        billingAmount,
        decision: 'approved',
        startDate: formatLongDate(newStartDate),
        expirationDate: formatLongDate(newExpirationDate),
        maxEmployees,
        paymentReferenceNo: req.paymentReferenceNo || '',
        transactionRefNo: req.transactionRefNo || '',
      });

      showToast(
        'Payment Approved & Subscription Activated',
        `${req.companyName} is now active on ${planLabel} until ${formatLongDate(newExpirationDate)}.${emailRes.sent ? ` Gmail sent to ${companyEmail}.` : ''}`,
        'success'
      );
      setReceiptModalReq(null);
    } catch (err) {
      console.error('Approve payment error:', err);
      showToast('Approval Failed', err.message || 'Could not approve payment.', 'error');
    } finally {
      setProcessingReqId(null);
    }
  };

  // ── Reject Payment or Request New Receipt ───────────────────────────────
  const handleConfirmPaymentAction = async (e) => {
    e.preventDefault();
    if (!actionPrompt || !requireSystemProvider()) return;
    const { type, req } = actionPrompt;
    const cleanReason = actionReason.trim();
    if (!cleanReason) {
      return showToast('Reason Required', 'Please provide a clear reason or instruction for the Company Owner.', 'warning');
    }
    const adminEmail = currentUser?.email || 'developer@subai.com';
    const isReject = type === 'reject';
    const nextStatus = isReject ? PAYMENT_VERIFICATION_STATUS.REJECTED : PAYMENT_VERIFICATION_STATUS.REUPLOAD;

    setProcessingReqId(req.id);
    try {
      await updateDoc(doc(db, 'subscription_requests', req.id), {
        verificationStatus: nextStatus,
        ...(isReject ? { rejectionReason: cleanReason } : { reuploadNote: cleanReason }),
        verifiedBy: adminEmail,
        verifiedAt: serverTimestamp(),
        verifiedAtMs: Date.now(),
        updatedAt: serverTimestamp(),
      });

      await addDoc(collection(db, 'subscription_history'), {
        companyId: req.companyId,
        companyName: req.companyName || req.companyId,
        requestId: req.id,
        planId: req.planId || req.planName,
        action: isReject ? 'Payment Rejected' : 'New Receipt Requested',
        newPlan: req.planName || '',
        amount: Number(req.billingAmount) || 0,
        paymentMethod: req.paymentMethodName || req.paymentMethodType || '',
        paymentReferenceNo: req.paymentReferenceNo || '',
        transactionRefNo: req.transactionRefNo || '',
        approvedBy: adminEmail,
        notes: cleanReason,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });

      await recordSystemActivityLog({
        action: `${isReject ? 'Rejected' : 'Requested new receipt for'} subscription payment (${req.paymentReferenceNo || req.transactionRefNo}) for "${req.companyName}": ${cleanReason}`,
        module: 'System',
        status: isReject ? 'Warning' : 'Info',
        user: adminEmail,
        companyId: req.companyId,
      }).catch(() => {});

      await addDoc(collection(db, 'notifications'), {
        companyId: req.companyId,
        type: isReject ? 'SUBSCRIPTION_REJECTED' : 'SUBSCRIPTION_REUPLOAD_REQUESTED',
        severity: isReject ? 'high' : 'medium',
        title: isReject ? 'Subscription Payment Rejected' : 'New Payment Receipt Requested',
        message: isReject
          ? `Your payment submission (${req.paymentReferenceNo || req.transactionRefNo}) for ${req.planName} was rejected. Reason: ${cleanReason}`
          : `The System Provider requested a new receipt for your payment (${req.paymentReferenceNo || req.transactionRefNo}). Note: ${cleanReason}`,
        read: false,
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      }).catch(() => {});

      const targetCo = companies.find((c) => c.id === req.companyId);
      const companyEmail = req.ownerEmail || targetCo?.ownerEmail || '';
      const emailRes = await notifyCompanyOfPaymentDecision({
        companyEmail,
        developerEmail: providerSupport?.email || '',
        companyName: req.companyName || targetCo?.name || 'Company',
        planName: req.planName || 'Subscription',
        billingAmount: Number(req.billingAmount) || 0,
        decision: isReject ? 'rejected' : 'reupload',
        reason: cleanReason,
        paymentReferenceNo: req.paymentReferenceNo || '',
        transactionRefNo: req.transactionRefNo || '',
      });

      showToast(
        isReject ? 'Payment Rejected' : 'New Receipt Requested',
        `${req.companyName} has been notified${emailRes.sent ? ` (Gmail sent to ${companyEmail})` : ''}.`,
        'success'
      );
      setActionPrompt(null);
      setActionReason('');
      setReceiptModalReq(null);
    } catch (err) {
      console.error('Payment verification action error:', err);
      showToast('Action Failed', err.message || 'Could not update payment submission.', 'error');
    } finally {
      setProcessingReqId(null);
    }
  };

  // ── Payment Method Settings CRUD (Section C) ────────────────────────────
  const persistPaymentMethods = async (nextMethods, toastTitle = 'Payment Methods Saved') => {
    await setDoc(
      doc(db, 'platform_config', 'payment_methods'),
      {
        methods: nextMethods,
        updatedBy: currentUser?.email || 'developer@subai.com',
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    showToast(toastTitle, 'Company Owner Portals updated immediately.', 'success');
  };

  const openAddMethod = () => {
    setEditingMethodIndex(null);
    setMethodForm({
      id: '',
      name: '',
      type: 'GCash',
      accountHolderName: '',
      accountNumber: '',
      qrCodeDataUrl: '',
      instructions: '',
      enabled: true,
    });
    setMethodModal(true);
  };

  const openEditMethod = (m, idx) => {
    setEditingMethodIndex(idx);
    setMethodForm({
      id: m.id || `pm_${idx}`,
      name: m.name || '',
      type: m.type || 'Other',
      accountHolderName: m.accountHolderName || '',
      accountNumber: m.accountNumber || '',
      qrCodeDataUrl: m.qrCodeDataUrl || '',
      instructions: m.instructions || '',
      enabled: m.enabled !== false,
    });
    setMethodModal(true);
  };

  const handleQrUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const prepared = await validateAndPrepareImageOrReceipt(file, { allowPdf: false, maxWidth: 640, quality: 0.85 });
      setMethodForm((prev) => ({ ...prev, qrCodeDataUrl: prepared.dataUrl }));
    } catch (err) {
      showToast('Invalid QR Image', err.message || 'Please upload a JPG, PNG, or WebP QR code image.', 'error');
    }
  };

  const handleSaveMethod = async () => {
    if (!requireSystemProvider()) return;
    const cleanName = methodForm.name.trim();
    if (!cleanName) return showToast('Validation Error', 'Payment Method Name is required.', 'error');
    setSavingMethod(true);
    try {
      const nextItem = {
        id: methodForm.id || `${methodForm.type.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}`,
        name: cleanName,
        type: methodForm.type || 'Other',
        accountHolderName: methodForm.accountHolderName.trim(),
        accountNumber: methodForm.accountNumber.trim(),
        qrCodeDataUrl: methodForm.qrCodeDataUrl || '',
        instructions: methodForm.instructions.trim(),
        enabled: Boolean(methodForm.enabled),
      };
      const updated = [...paymentMethods];
      if (editingMethodIndex !== null && editingMethodIndex >= 0 && editingMethodIndex < updated.length) {
        updated[editingMethodIndex] = nextItem;
      } else {
        updated.push(nextItem);
      }
      await persistPaymentMethods(updated, 'Payment Method Saved');
      setMethodModal(false);
    } catch (err) {
      showToast('Save Failed', err.message || 'Could not save payment method.', 'error');
    } finally {
      setSavingMethod(false);
    }
  };

  const handleToggleMethodEnabled = async (idx) => {
    if (!requireSystemProvider()) return;
    try {
      const updated = paymentMethods.map((m, i) => (i === idx ? { ...m, enabled: m.enabled === false } : m));
      await persistPaymentMethods(updated, updated[idx].enabled ? 'Payment Method Enabled' : 'Payment Method Disabled');
    } catch (err) {
      showToast('Update Failed', err.message || 'Could not toggle payment method.', 'error');
    }
  };

  const handleDeleteMethod = async (idx) => {
    if (!requireSystemProvider()) return;
    const target = paymentMethods[idx];
    if (!target) return;
    const ok = await showConfirmDelete(`Delete "${target.name}"?`, 'This payment method will no longer appear in the Company Owner Portal.');
    if (!ok) return;
    try {
      const updated = paymentMethods.filter((_, i) => i !== idx);
      await persistPaymentMethods(updated, 'Payment Method Deleted');
    } catch (err) {
      showToast('Delete Failed', err.message || 'Could not delete payment method.', 'error');
    }
  };

  // ── Subscription Plan CRUD ──────────────────────────────────────────────
  const openAddPlan = () => {
    setEditingPlanIndex(null);
    setPlanForm({
      name: '',
      billingCycle: 'Monthly',
      durationDays: 30,
      maxEmployees: 50,
      price: 2500,
      priceLabel: '₱2,500 / month',
      description: '',
    });
    setPlanModal(true);
  };

  const openEditPlan = (plan, idx) => {
    setEditingPlanIndex(idx);
    setPlanForm({
      name: plan.name || plan.id || '',
      billingCycle: plan.billingCycle || 'Monthly',
      durationDays: Number(plan.durationDays) || 30,
      maxEmployees: Number(plan.maxEmployees) || 50,
      price: Number(plan.price) || 0,
      priceLabel: plan.priceLabel || '',
      description: plan.description || '',
    });
    setPlanModal(true);
  };

  const handleSavePlan = async () => {
    const cleanName = planForm.name.trim();
    if (!cleanName) return showToast('Validation Error', 'Plan Name is required.', 'error');
    setSavingPlan(true);
    try {
      const nextPlan = {
        id: cleanName,
        name: cleanName,
        billingCycle: planForm.billingCycle || 'Monthly',
        durationDays: Math.max(1, Number(planForm.durationDays) || 30),
        maxEmployees: Math.max(1, Number(planForm.maxEmployees) || 50),
        price: Number(planForm.price) || 0,
        currency: 'PHP',
        priceLabel:
          planForm.priceLabel.trim() ||
          `${formatCurrencyPHP(planForm.price)} / ${String(planForm.billingCycle || 'month').toLowerCase()}`,
        description: planForm.description.trim(),
      };
      const updatedPlans = [...plans];
      if (editingPlanIndex !== null && editingPlanIndex >= 0 && editingPlanIndex < updatedPlans.length) {
        updatedPlans[editingPlanIndex] = nextPlan;
      } else {
        updatedPlans.push(nextPlan);
      }
      await setDoc(
        doc(db, 'platform_config', 'subscription_plans'),
        { plans: updatedPlans, updatedBy: currentUser?.email || 'developer@subai.com', updatedAt: serverTimestamp() },
        { merge: true }
      );
      showToast('Subscription Plan Saved', `"${cleanName}" is now available for all companies.`, 'success');
      setPlanModal(false);
    } catch (err) {
      showToast('Save Failed', err.message || 'Could not save subscription plan.', 'error');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleDeletePlan = async (idx) => {
    const target = plans[idx];
    if (!target) return;
    const ok = await showConfirmDelete(
      `Delete Plan "${target.name || target.id}"?`,
      'Existing companies keep their current plan label; this removes the plan from new selections.'
    );
    if (!ok) return;
    try {
      const updatedPlans = plans.filter((_, i) => i !== idx);
      await setDoc(
        doc(db, 'platform_config', 'subscription_plans'),
        { plans: updatedPlans, updatedBy: currentUser?.email || 'developer@subai.com', updatedAt: serverTimestamp() },
        { merge: true }
      );
      showToast('Plan Deleted', `"${target.name || target.id}" removed.`, 'success');
    } catch (err) {
      showToast('Delete Failed', err.message || 'Could not delete plan.', 'error');
    }
  };

  // ── External Payment Recording ──────────────────────────────────────────
  const openAddPayment = () => {
    const firstComp = companies[0];
    const defaultPlan = plans[0];
    setPaymentForm({
      companyId: firstComp?.id || '',
      planName: firstComp?.planLabel || firstComp?.plan || defaultPlan?.name || 'Monthly Plan',
      amount: Number(defaultPlan?.price) || 2500,
      paymentMethod: 'GCash',
      referenceNo: '',
      paymentDate: toIsoDateString(new Date()),
      billingPeriod: '',
      status: 'Paid',
      notes: '',
    });
    setPaymentModal(true);
  };

  const handleSavePayment = async () => {
    if (!paymentForm.companyId) return showToast('Company Required', 'Select the company that paid.', 'error');
    const comp = companies.find((c) => c.id === paymentForm.companyId);
    setSavingPayment(true);
    try {
      await addDoc(collection(db, 'subscription_payments'), {
        companyId: paymentForm.companyId,
        companyName: comp?.name || paymentForm.companyId,
        planName: paymentForm.planName || 'Monthly Plan',
        amount: Number(paymentForm.amount) || 0,
        currency: 'PHP',
        paymentMethod: paymentForm.paymentMethod || 'GCash',
        referenceNo: paymentForm.referenceNo.trim(),
        paymentDate: paymentForm.paymentDate || toIsoDateString(new Date()),
        billingPeriod: paymentForm.billingPeriod.trim(),
        status: paymentForm.status || 'Paid',
        notes: paymentForm.notes.trim(),
        recordedBy: currentUser?.email || 'developer@subai.com',
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });
      await recordSystemActivityLog({
        action: `Recorded ${formatCurrencyPHP(paymentForm.amount)} subscription payment for "${comp?.name || paymentForm.companyId}" (${paymentForm.planName})`,
        module: 'System',
        status: 'Success',
        user: currentUser?.email || 'developer@subai.com',
        companyId: paymentForm.companyId,
      }).catch(() => {});
      showToast('Payment Recorded', `Logged ${formatCurrencyPHP(paymentForm.amount)} for ${comp?.name || 'company'}.`, 'success');
      setPaymentModal(false);
    } catch (err) {
      showToast('Save Failed', err.message || 'Could not record payment.', 'error');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleDeletePayment = async (p) => {
    const ok = await showConfirmDelete('Delete Payment Record?', `Remove payment entry for ${p.companyName}?`);
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'subscription_payments', p.id));
      showToast('Payment Deleted', 'Payment entry removed.', 'success');
    } catch (err) {
      showToast('Delete Failed', err.message || 'Could not delete payment.', 'error');
    }
  };

  // ── Customer Inquiry Actions ────────────────────────────────────────────
  const handleUpdateInquiryStatus = async (inq, nextStatus) => {
    try {
      await updateDoc(doc(db, 'customer_inquiries', inq.id), {
        status: nextStatus,
        handledBy: currentUser?.email || 'developer@subai.com',
        updatedAt: serverTimestamp(),
      });
      showToast('Inquiry Updated', `Marked as ${nextStatus}.`, 'success');
    } catch (err) {
      showToast('Update Failed', err.message || 'Could not update inquiry status.', 'error');
    }
  };

  const handleDeleteInquiry = async (inq) => {
    const ok = await showConfirmDelete('Delete Inquiry?', `Remove inquiry from ${inq.companyName || inq.contactName}?`);
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'customer_inquiries', inq.id));
      showToast('Inquiry Removed', 'Customer inquiry deleted.', 'success');
    } catch (err) {
      showToast('Delete Failed', err.message || 'Could not delete inquiry.', 'error');
    }
  };

  const openReplyInquiryModal = (inq) => {
    setReplyInquiryTarget(inq);
    setReplyMessage(inq.developerReply || '');
    setReplyStatus(inq.status && inq.status !== 'New' ? inq.status : 'Resolved');
  };

  const handleSendInquiryReply = async (e) => {
    e.preventDefault();
    if (!replyInquiryTarget) return;
    const cleanReply = replyMessage.trim();
    if (!cleanReply) {
      return showToast('Reply Required', 'Please enter a reply message to send to the company.', 'warning');
    }
    const adminEmail = currentUser?.email || 'developer@subai.com';
    setSendingReply(true);
    try {
      await updateDoc(doc(db, 'customer_inquiries', replyInquiryTarget.id), {
        developerReply: cleanReply,
        status: replyStatus || 'Resolved',
        repliedBy: adminEmail,
        repliedAtMs: Date.now(),
        repliedAt: serverTimestamp(),
        handledBy: adminEmail,
        updatedAt: serverTimestamp(),
      });

      if (replyInquiryTarget.companyId) {
        await addDoc(collection(db, 'notifications'), {
          companyId: replyInquiryTarget.companyId,
          type: 'SYSTEM_PROVIDER_REPLY',
          severity: 'info',
          title: `Reply from SUBAI System Provider (${replyStatus})`,
          message: cleanReply,
          read: false,
          createdAtMs: Date.now(),
          createdAt: serverTimestamp(),
        }).catch(() => {});
      }

      const matchedCo = replyInquiryTarget.companyId
        ? companies.find((c) => c.id === replyInquiryTarget.companyId)
        : null;
      const targetEmail = replyInquiryTarget.contactEmail || matchedCo?.ownerEmail || '';
      const emailRes = await notifyCompanyOfInquiryReply({
        companyEmail: targetEmail,
        developerEmail: providerSupport?.email || '',
        companyName: replyInquiryTarget.companyName || matchedCo?.name || '',
        contactName: replyInquiryTarget.contactName || '',
        inquiryType: replyInquiryTarget.type || 'Subscription Inquiry',
        replyMessage: cleanReply,
        status: replyStatus,
      });

      await recordSystemActivityLog({
        action: `Replied to ${replyInquiryTarget.companyName || replyInquiryTarget.contactName} inquiry (${replyStatus})`,
        module: 'System',
        status: 'Success',
        user: adminEmail,
        companyId: replyInquiryTarget.companyId || 'company_default',
      }).catch(() => {});

      showToast(
        'Reply Saved & Sent',
        emailRes.sent
          ? `Reply saved in system and emailed to ${targetEmail}.`
          : `Reply saved in system${emailRes.notConfigured ? ' (configure GMAIL_USER & GMAIL_APP_PASSWORD in Vercel to also send Gmail)' : ''}.`,
        'success'
      );
      setReplyInquiryTarget(null);
      setReplyMessage('');
    } catch (err) {
      showToast('Reply Failed', err.message || 'Could not send reply.', 'error');
    } finally {
      setSendingReply(false);
    }
  };

  const handleSendTestEmail = async () => {
    const target = (supportForm.email || '').trim();
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      return showToast('Valid Gmail Required', 'Enter your Developer Gmail address in the Email Support field first.', 'warning');
    }
    setSendingTestEmail(true);
    try {
      const res = await sendTestProviderEmail({ toEmail: target });
      if (res.sent) {
        showToast('Test Gmail Sent!', `Check your inbox at ${target}.`, 'success');
      } else if (res.notConfigured) {
        showToast('Gmail SMTP Not Configured Yet', 'Add GMAIL_USER and GMAIL_APP_PASSWORD in Vercel Environment Variables and redeploy.', 'warning');
      } else {
        showToast('Test Failed', res.error || 'Could not send test email.', 'error');
      }
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleSyncGmailInbox = async () => {
    if (!requireSystemProvider()) return;
    setSyncingGmail(true);
    try {
      const res = await fetchGmailInboxInquiries();
      if (res.notConfigured) {
        return showToast('Gmail Not Configured', 'Set GMAIL_USER and GMAIL_APP_PASSWORD in Vercel Environment Variables to sync Gmail.', 'warning');
      }
      if (!res.ok) {
        return showToast('Gmail Sync Failed', res.error || 'Could not read Gmail inbox.', 'error');
      }

      const existingMsgIds = new Set(
        inquiries.map((i) => String(i.gmailMessageId || '').trim()).filter(Boolean)
      );

      let importedCount = 0;
      for (const em of res.emails) {
        const msgId = String(em.gmailMessageId || '').trim();
        if (!msgId || existingMsgIds.has(msgId)) continue;
        existingMsgIds.add(msgId);

        const matchedCo = companies.find(
          (c) => String(c.ownerEmail || '').trim().toLowerCase() === String(em.fromEmail || '').trim().toLowerCase()
        );

        await addDoc(collection(db, 'customer_inquiries'), {
          type: 'Direct Gmail Inquiry',
          source: 'Direct Gmail',
          gmailMessageId: msgId,
          gmailSubject: em.subject || '',
          companyId: matchedCo?.id || '',
          companyName: matchedCo?.name || em.fromName || 'Direct Gmail Sender',
          contactName: matchedCo?.ownerName || em.fromName || em.fromEmail,
          contactEmail: em.fromEmail,
          contactPhone: matchedCo?.phone || '',
          requestedPlan: matchedCo?.planLabel || matchedCo?.plan || '',
          message: em.message || em.subject || '(No message body)',
          status: 'New',
          createdAtMs: em.dateMs || Date.now(),
          createdAt: serverTimestamp(),
        });
        importedCount++;
      }

      if (importedCount > 0) {
        showToast('Gmail Inbox Synced', `Imported ${importedCount} new inquiry email(s) from ${res.mailbox || 'Gmail'}.`, 'success');
      } else {
        showToast('Gmail Up to Date', `Checked ${res.mailbox || 'Gmail'} — no new inquiry emails to import.`, 'info');
      }
    } catch (err) {
      showToast('Gmail Sync Error', err.message || 'Could not import Gmail messages.', 'error');
    } finally {
      setSyncingGmail(false);
    }
  };

  // ── Provider Support Contact Save ───────────────────────────────────────
  const handleSaveSupportContact = async (e) => {
    e.preventDefault();
    setSavingSupport(true);
    try {
      await setDoc(
        doc(db, 'platform_config', 'support_contact'),
        {
          providerName: supportForm.providerName.trim() || DEFAULT_PROVIDER_SUPPORT.providerName,
          email: supportForm.email.trim() || DEFAULT_PROVIDER_SUPPORT.email,
          phone: supportForm.phone.trim() || DEFAULT_PROVIDER_SUPPORT.phone,
          businessHours: supportForm.businessHours.trim() || DEFAULT_PROVIDER_SUPPORT.businessHours,
          instructions: supportForm.instructions.trim() || DEFAULT_PROVIDER_SUPPORT.instructions,
          updatedBy: currentUser?.email || 'developer@subai.com',
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      showToast('Contact Info Saved', 'Updated System Provider contact details across Login & Company Portals.', 'success');
    } catch (err) {
      showToast('Save Failed', err.message || 'Could not save contact info.', 'error');
    } finally {
      setSavingSupport(false);
    }
  };

  return (
    <div style={cardStyle}>
      {/* Sub-navigation Underline Tabs */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        marginBottom: 18,
        borderBottom: '1px solid #E2E8F0',
        flexWrap: 'wrap',
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          overflowX: 'auto',
          flexWrap: 'nowrap',
          marginBottom: -1,
          scrollbarWidth: 'none',
        }}>
          {[
            { id: 'verification', label: 'Subscription Payments', icon: Receipt, badge: pendingPaymentsCount, badgeColor: '#D97706' },
            { id: 'methods', label: 'Payment Methods', icon: Settings, badge: paymentMethods.filter((m) => m.enabled !== false).length, badgeColor: '#0284C7' },
            { id: 'inquiries', label: 'Inquiries & Renewals', icon: MessageSquare, badge: newInquiriesCount, badgeColor: '#DC2626' },
            { id: 'plans', label: 'Subscription Plans', icon: Sparkles, badge: plans.length, badgeColor: '#1E5ADB' },
            { id: 'payments', label: 'Payments Ledger', icon: DollarSign, badge: payments.length, badgeColor: '#059669' },
            { id: 'support', label: 'Support Contact', icon: HelpCircle, badge: null },
          ].map((tab) => {
            const IconComp = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '10px 13px',
                  border: 'none',
                  borderBottom: isActive ? '2.5px solid #1E5ADB' : '2.5px solid transparent',
                  borderRadius: 0,
                  background: 'transparent',
                  color: isActive ? '#1E5ADB' : '#64748B',
                  fontSize: 12.5,
                  fontWeight: isActive ? 800 : 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  transition: 'color 0.15s ease, border-color 0.15s ease',
                }}
              >
                <IconComp size={14} />
                <span>{tab.label}</span>
                {tab.badge !== null && tab.badge > 0 && (
                  <span style={{
                    padding: '1px 6px',
                    borderRadius: 999,
                    fontSize: 10.5,
                    fontWeight: 800,
                    background: isActive ? tab.badgeColor : '#E2E8F0',
                    color: isActive ? '#FFFFFF' : '#334155',
                  }}>
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === 'inquiries' && (
          <button
            type="button"
            disabled={syncingGmail}
            onClick={handleSyncGmailInbox}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 13px', marginBottom: 6, borderRadius: 8, border: '1px solid #BFDBFE', background: '#EFF6FF', color: '#1D4ED8', fontSize: 12, fontWeight: 700, cursor: syncingGmail ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap', opacity: syncingGmail ? 0.7 : 1 }}
          >
            <RefreshCw size={13} /> {syncingGmail ? 'Syncing Gmail...' : 'Sync Gmail Inbox'}
          </button>
        )}
        {activeTab === 'methods' && (
          <button
            type="button"
            onClick={openAddMethod}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 13px', marginBottom: 6, borderRadius: 8, border: 'none', background: '#0284C7', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            <Plus size={14} /> Add Payment Method
          </button>
        )}
        {activeTab === 'plans' && (
          <button
            type="button"
            onClick={openAddPlan}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 13px', marginBottom: 6, borderRadius: 8, border: 'none', background: '#1E5ADB', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            <Plus size={14} /> Create Subscription Plan
          </button>
        )}
        {activeTab === 'payments' && (
          <button
            type="button"
            onClick={openAddPayment}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 13px', marginBottom: 6, borderRadius: 8, border: 'none', background: '#059669', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
          >
            <Plus size={14} /> Record External Payment
          </button>
        )}
      </div>

      {/* TAB 0: Subscription Payment Management (Manual Verification) */}
      {activeTab === 'verification' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {['All', PAYMENT_VERIFICATION_STATUS.PENDING, PAYMENT_VERIFICATION_STATUS.REUPLOAD, PAYMENT_VERIFICATION_STATUS.PAID, PAYMENT_VERIFICATION_STATUS.REJECTED].map((st) => {
                const active = verificationFilter === st;
                const count = st === 'All'
                  ? paymentRequests.length
                  : paymentRequests.filter((r) => (r.verificationStatus || PAYMENT_VERIFICATION_STATUS.PENDING) === st).length;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setVerificationFilter(st)}
                    style={{
                      padding: '5px 11px', borderRadius: 999, fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                      border: active ? '1.5px solid #1E5ADB' : '1px solid #E2E8F0',
                      background: active ? '#1E5ADB' : '#FFFFFF',
                      color: active ? '#FFFFFF' : '#475569',
                    }}
                  >
                    {st} ({count})
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: 11.5, color: '#64748B', display: 'flex', alignItems: 'center', gap: 5 }}>
              <ShieldCheck size={14} color="#0284C7" />
              <span>Manual Verification: Subscriptions activate only after System Provider approval.</span>
            </div>
          </div>

          <div className="responsive-table-scroll">
            <table style={{ width: '100%', minWidth: 960, borderCollapse: 'collapse', fontSize: 12.5, textAlign: 'left' }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                  <th style={{ padding: '10px 12px' }}>Company Name</th>
                  <th style={{ padding: '10px 12px' }}>Subscription Plan</th>
                  <th style={{ padding: '10px 12px' }}>Billing Amount</th>
                  <th style={{ padding: '10px 12px' }}>Payment Method</th>
                  <th style={{ padding: '10px 12px' }}>Transaction Ref #</th>
                  <th style={{ padding: '10px 12px' }}>Receipt</th>
                  <th style={{ padding: '10px 12px' }}>Submitted</th>
                  <th style={{ padding: '10px 12px' }}>Verification Status</th>
                  <th style={{ padding: '10px 12px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPaymentRequests.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ padding: 32, textAlign: 'center', color: '#64748B' }}>
                      No subscription payment submissions in this category yet. Payments uploaded by Company Owners appear here live for verification.
                    </td>
                  </tr>
                ) : (
                  filteredPaymentRequests.map((req) => {
                    const st = VERIFICATION_STATUS_STYLE[req.verificationStatus] || VERIFICATION_STATUS_STYLE['Pending Verification'];
                    const isPaid = req.verificationStatus === PAYMENT_VERIFICATION_STATUS.PAID;
                    const busy = processingReqId === req.id;
                    return (
                      <tr key={req.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                        <td style={{ padding: '11px 12px' }}>
                          <div style={{ fontWeight: 800, color: '#0F172A' }}>{req.companyName || '—'}</div>
                          <div style={{ fontSize: 11, color: '#64748B' }}>{req.ownerName || req.ownerEmail || ''}</div>
                        </td>
                        <td style={{ padding: '11px 12px' }}>
                          <div style={{ fontWeight: 700, color: '#1E293B' }}>{req.planName || '—'}</div>
                          <div style={{ fontSize: 11, color: '#64748B' }}>{req.requestType || 'Renewal'} &bull; {req.durationDays || 30}d &bull; Max {req.maxEmployees || 50} emp</div>
                        </td>
                        <td style={{ padding: '11px 12px', fontWeight: 800, color: '#065F46', whiteSpace: 'nowrap' }}>
                          {formatCurrencyPHP(req.billingAmount)}
                        </td>
                        <td style={{ padding: '11px 12px', fontWeight: 600, color: '#334155' }}>
                          {req.paymentMethodName || req.paymentMethodType || '—'}
                        </td>
                        <td style={{ padding: '11px 12px' }}>
                          <div style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 800, color: '#0F172A' }}>
                            {req.transactionRefNo || '—'}
                          </div>
                          {req.paymentReferenceNo && (
                            <div style={{ fontFamily: 'monospace', fontSize: 10.5, color: '#64748B' }}>
                              Ref: {req.paymentReferenceNo}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '11px 12px', whiteSpace: 'nowrap' }}>
                          {req.receiptDataUrl ? (
                            <button
                              type="button"
                              onClick={() => setReceiptModalReq(req)}
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 5,
                                padding: '5px 9px', borderRadius: 7, border: '1px solid #BFDBFE',
                                background: '#EFF6FF', color: '#1D4ED8', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                              }}
                            >
                              <Eye size={12} /> View Receipt
                            </button>
                          ) : (
                            <span style={{ fontSize: 11, color: '#94A3B8' }}>No file</span>
                          )}
                        </td>
                        <td style={{ padding: '11px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>
                          {formatLongDate(req.submittedAt || (req.submittedAtMs ? new Date(req.submittedAtMs) : null))}
                        </td>
                        <td style={{ padding: '11px 12px' }}>
                          <span style={{
                            display: 'inline-flex', alignItems: 'center', gap: 5,
                            padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                            background: st.bg, color: st.color, border: `1px solid ${st.border}`,
                            whiteSpace: 'nowrap',
                          }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: st.dot }} />
                            {req.verificationStatus || PAYMENT_VERIFICATION_STATUS.PENDING}
                          </span>
                          {req.verifiedBy && (
                            <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 3 }}>
                              By: {req.verifiedBy}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '11px 12px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            {!isPaid && (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleApprovePayment(req)}
                                  title="Approve Payment & Activate Subscription"
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    padding: '5px 9px', borderRadius: 6, border: 'none',
                                    background: '#059669', color: '#FFFFFF', fontSize: 11, fontWeight: 700,
                                    cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.65 : 1,
                                  }}
                                >
                                  <CheckCircle2 size={12} /> Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => { setActionPrompt({ type: 'reupload', req }); setActionReason(''); }}
                                  title="Request New Receipt"
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    padding: '5px 8px', borderRadius: 6, border: '1px solid #DDD6FE',
                                    background: '#F5F3FF', color: '#6D28D9', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                  }}
                                >
                                  <RotateCcw size={11} /> New Receipt
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => { setActionPrompt({ type: 'reject', req }); setActionReason(''); }}
                                  title="Reject Payment"
                                  style={{
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    padding: '5px 8px', borderRadius: 6, border: '1px solid #FCA5A5',
                                    background: '#FEF2F2', color: '#DC2626', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                  }}
                                >
                                  <XCircle size={11} /> Reject
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => setHistoryCompany({ companyId: req.companyId, companyName: req.companyName || req.companyId })}
                              title="View Company Payment History"
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                padding: '5px 8px', borderRadius: 6, border: '1px solid #CBD5E1',
                                background: '#FFFFFF', color: '#334155', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                              }}
                            >
                              <History size={11} /> History
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: Payment Method Settings (Section C) */}
      {activeTab === 'methods' && (
        <div>
          <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#64748B' }}>
            Configure payment channels shown to Company Owners when renewing or switching plans. Only <strong>Enabled</strong> payment methods appear in the Company Owner Portal.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 14 }}>
            {paymentMethods.map((m, idx) => {
              const isEnabled = m.enabled !== false;
              return (
                <div key={m.id || idx} style={{
                  borderRadius: 12, border: isEnabled ? '1.5px solid #BFDBFE' : '1px solid #E2E8F0',
                  background: isEnabled ? '#FFFFFF' : '#F8FAFC', padding: 16,
                  display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12,
                  opacity: isEnabled ? 1 : 0.78,
                }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <PaymentMethodLogo type={m.type} name={m.name} size={36} />
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 800, color: '#0F172A' }}>{m.name}</div>
                          {m.type && !String(m.name || '').toLowerCase().includes(String(m.type).toLowerCase()) && (
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#1D4ED8', background: '#EFF6FF', padding: '1px 7px', borderRadius: 999 }}>
                              {m.type}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleToggleMethodEnabled(idx)}
                        style={{
                          padding: '4px 10px', borderRadius: 999, fontSize: 11, fontWeight: 800, cursor: 'pointer',
                          border: isEnabled ? '1px solid #86EFAC' : '1px solid #CBD5E1',
                          background: isEnabled ? '#DCFCE7' : '#E2E8F0',
                          color: isEnabled ? '#166534' : '#475569',
                        }}
                      >
                        {isEnabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                    <div style={{ marginTop: 10, fontSize: 12, color: '#334155', lineHeight: 1.5 }}>
                      <div><strong>Account Holder:</strong> {m.accountHolderName || '—'}</div>
                      <div><strong>Account #:</strong> <span style={{ fontFamily: 'monospace' }}>{m.accountNumber || '—'}</span></div>
                    </div>
                    {m.qrCodeDataUrl && (
                      <div style={{ marginTop: 8 }}>
                        <img src={m.qrCodeDataUrl} alt={`${m.name} QR`} style={{ width: 76, height: 76, objectFit: 'contain', borderRadius: 8, border: '1px solid #E2E8F0', background: '#FFFFFF', padding: 4 }} />
                      </div>
                    )}
                    {m.instructions && (
                      <p style={{ margin: '8px 0 0', fontSize: 11.5, color: '#64748B', lineHeight: 1.45 }}>
                        {m.instructions}
                      </p>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => openEditMethod(m, idx)}
                      style={{ flex: 1, padding: '7px 10px', borderRadius: 7, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#0F172A', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                    >
                      <Edit2 size={12} /> Configure
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteMethod(idx)}
                      style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 1: Customer Inquiries & Renewal Requests */}
      {activeTab === 'inquiries' && (
        <div className="responsive-table-scroll">
          <table style={{ width: '100%', minWidth: 740, borderCollapse: 'collapse', fontSize: 12.5, textAlign: 'left' }}>
            <thead>
              <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                <th style={{ padding: '10px 12px' }}>Type &amp; Source</th>
                <th style={{ padding: '10px 12px' }}>Company / Contact</th>
                <th style={{ padding: '10px 12px' }}>Plan &amp; Message</th>
                <th style={{ padding: '10px 12px' }}>Date</th>
                <th style={{ padding: '10px 12px' }}>Status</th>
                <th style={{ padding: '10px 12px' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {inquiries.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ padding: 32, textAlign: 'center', color: '#64748B' }}>
                    No customer inquiries or renewal requests yet. Inquiries from <strong>/login</strong> and <strong>Company Admin Portals</strong> appear here live.
                  </td>
                </tr>
              ) : (
                inquiries.map((inq) => {
                  const st = INQUIRY_STATUS_STYLE[inq.status] || INQUIRY_STATUS_STYLE.New;
                  const matchedCompany = inq.companyId ? companies.find((c) => c.id === inq.companyId) : null;
                  return (
                    <tr key={inq.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 12px' }}>
                        <div style={{ fontWeight: 800, color: '#0F172A' }}>{inq.type || 'Subscription Inquiry'}</div>
                        <div style={{ fontSize: 11, color: '#64748B' }}>{inq.source || 'Web Portal'}</div>
                      </td>
                      <td style={{ padding: '11px 12px' }}>
                        <div style={{ fontWeight: 700, color: '#0F172A' }}>{inq.companyName || 'Prospective Company'}</div>
                        <div style={{ fontSize: 11.5, color: '#334155' }}>{inq.contactName || '—'}</div>
                        <div style={{ fontSize: 11, color: '#64748B', fontFamily: 'monospace' }}>
                          {inq.contactEmail || '—'} {inq.contactPhone ? `• ${inq.contactPhone}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '11px 12px', maxWidth: 320 }}>
                        {inq.requestedPlan && (
                          <span style={{ display: 'inline-block', marginBottom: 4, padding: '2px 8px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, background: '#EFF6FF', color: '#1D4ED8' }}>
                            Plan: {inq.requestedPlan}
                          </span>
                        )}
                        <div style={{ color: '#475569', lineHeight: 1.4 }}>{inq.message}</div>
                        {inq.developerReply && (
                          <div style={{ marginTop: 6, padding: '6px 9px', borderRadius: 7, background: '#F0FDF4', border: '1px solid #BBF7D0', fontSize: 11.5, color: '#166534' }}>
                            <strong>Reply:</strong> {inq.developerReply}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '11px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>
                        {formatLongDate(inq.createdAt || (inq.createdAtMs ? new Date(inq.createdAtMs) : null))}
                      </td>
                      <td style={{ padding: '11px 12px' }}>
                        <select
                          value={inq.status || 'New'}
                          onChange={(e) => handleUpdateInquiryStatus(inq, e.target.value)}
                          style={{
                            padding: '4px 8px', borderRadius: 8, fontSize: 11, fontWeight: 700,
                            background: st.bg, color: st.color, border: `1px solid ${st.border}`, cursor: 'pointer',
                          }}
                        >
                          <option value="New">New</option>
                          <option value="Contacted">Contacted</option>
                          <option value="In Progress">In Progress</option>
                          <option value="Resolved">Resolved</option>
                        </select>
                      </td>
                      <td style={{ padding: '11px 12px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => openReplyInquiryModal(inq)}
                            title="Reply & Email Company Gmail"
                            style={{ padding: '5px 9px', borderRadius: 6, border: '1px solid #BFDBFE', background: '#EFF6FF', color: '#1D4ED8', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Mail size={11} /> Reply
                          </button>
                          {matchedCompany && onExtendCompany && (
                            <button
                              type="button"
                              onClick={() => onExtendCompany(matchedCompany)}
                              style={{ padding: '5px 9px', borderRadius: 6, border: '1px solid #6EE7B7', background: '#ECFDF5', color: '#065F46', fontSize: 11, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                            >
                              <RefreshCw size={11} /> Extend
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteInquiry(inq)}
                            style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 2: Subscription Plans */}
      {activeTab === 'plans' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
          {plans.map((p, idx) => (
            <div key={p.id || p.name || idx} style={{ borderRadius: 12, border: '1px solid #E2E8F0', background: '#F8FAFC', padding: 16, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: '#0F172A' }}>{p.name || p.id}</div>
                  <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#E0F2FE', color: '#0369A1' }}>
                    {p.durationDays || 30} Days
                  </span>
                </div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#1E5ADB', marginTop: 6 }}>
                  {p.priceLabel || formatCurrencyPHP(p.price)}
                </div>
                <div style={{ fontSize: 11.5, color: '#334155', fontWeight: 600, marginTop: 4 }}>
                  Max {p.maxEmployees || 100} Employees &bull; {p.billingCycle || 'Monthly'}
                </div>
                {p.description && (
                  <p style={{ margin: '6px 0 0', fontSize: 12, color: '#64748B', lineHeight: 1.45 }}>{p.description}</p>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => openEditPlan(p, idx)}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: 7, border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#0F172A', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5 }}
                >
                  <Edit2 size={12} /> Edit Plan
                </button>
                <button
                  type="button"
                  onClick={() => handleDeletePlan(idx)}
                  style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 3: Payments Ledger */}
      {activeTab === 'payments' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, padding: '10px 14px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: '#065F46' }}>
              Total Recorded Subscription Payments ({payments.length})
            </span>
            <span style={{ fontSize: 16, fontWeight: 900, color: '#065F46' }}>
              {formatCurrencyPHP(totalRevenue)}
            </span>
          </div>
          <div className="responsive-table-scroll">
            <table style={{ width: '100%', minWidth: 700, borderCollapse: 'collapse', fontSize: 12.5, textAlign: 'left' }}>
              <thead>
                <tr style={{ background: '#F8FAFC', borderBottom: '1px solid #E2E8F0', color: '#475569', fontSize: 11, textTransform: 'uppercase', fontWeight: 700 }}>
                  <th style={{ padding: '10px 12px' }}>Company</th>
                  <th style={{ padding: '10px 12px' }}>Plan &amp; Period</th>
                  <th style={{ padding: '10px 12px' }}>Amount</th>
                  <th style={{ padding: '10px 12px' }}>Method &amp; Ref</th>
                  <th style={{ padding: '10px 12px' }}>Date</th>
                  <th style={{ padding: '10px 12px' }}>Status</th>
                  <th style={{ padding: '10px 12px' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ padding: 28, textAlign: 'center', color: '#64748B' }}>
                      No payments recorded yet. Click <strong>Record External Payment</strong> (or log one when extending a subscription).
                    </td>
                  </tr>
                ) : (
                  payments.map((p) => (
                    <tr key={p.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '10px 12px', fontWeight: 700, color: '#0F172A' }}>{p.companyName}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ fontWeight: 700, color: '#1E293B' }}>{p.planName}</div>
                        {p.billingPeriod && <div style={{ fontSize: 11, color: '#64748B' }}>{p.billingPeriod}</div>}
                      </td>
                      <td style={{ padding: '10px 12px', fontWeight: 800, color: '#065F46' }}>{formatCurrencyPHP(p.amount)}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ fontWeight: 600, color: '#334155' }}>{p.paymentMethod || 'External'}</div>
                        {p.referenceNo && <div style={{ fontSize: 11, color: '#64748B', fontFamily: 'monospace' }}>Ref: {p.referenceNo}</div>}
                      </td>
                      <td style={{ padding: '10px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>{formatLongDate(p.paymentDate)}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{ padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: '#DCFCE7', color: '#166534' }}>
                          {p.status || 'Paid'}
                        </span>
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <button
                          type="button"
                          onClick={() => handleDeletePayment(p)}
                          style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', cursor: 'pointer' }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: System Provider Contact Settings */}
      {activeTab === 'support' && (
        <form onSubmit={handleSaveSupportContact} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Provider Display Name</label>
            <input
              value={supportForm.providerName}
              onChange={(e) => setSupportForm({ ...supportForm, providerName: e.target.value })}
              style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Developer Gmail / Email Support (Receives Inquiries)</label>
            <input
              type="email"
              value={supportForm.email}
              onChange={(e) => setSupportForm({ ...supportForm, email: e.target.value })}
              placeholder="e.g. yourgmail@gmail.com"
              style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Contact Number</label>
            <input
              value={supportForm.phone}
              onChange={(e) => setSupportForm({ ...supportForm, phone: e.target.value })}
              style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Support Hours</label>
            <input
              value={supportForm.businessHours}
              onChange={(e) => setSupportForm({ ...supportForm, businessHours: e.target.value })}
              style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Subscription &amp; Support Instructions (Shown to Companies &amp; on Login)</label>
            <textarea
              rows={2}
              value={supportForm.instructions}
              onChange={(e) => setSupportForm({ ...supportForm, instructions: e.target.value })}
              style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ gridColumn: '1 / -1', padding: '12px 14px', borderRadius: 10, background: '#F0FDF4', border: '1px solid #86EFAC', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#166534', textTransform: 'uppercase' }}>
                Public Inquiry Link (Shareable for Prospective Company Owners)
              </div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#0F172A', fontFamily: 'monospace', marginTop: 3 }}>
                {typeof window !== 'undefined' ? `${window.location.origin}/inquire` : 'https://gpsmonitoring.vercel.app/inquire'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                onClick={async () => {
                  const url = typeof window !== 'undefined' ? `${window.location.origin}/inquire` : 'https://gpsmonitoring.vercel.app/inquire';
                  try {
                    await navigator.clipboard.writeText(url);
                    showToast('Public Link Copied', `${url} copied to clipboard.`, 'success');
                  } catch {
                    showToast('Public Inquiry Link', url, 'info');
                  }
                }}
                style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #86EFAC', background: '#FFFFFF', color: '#166534', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
              >
                Copy Public Link
              </button>
              <a
                href="/inquire"
                target="_blank"
                rel="noopener noreferrer"
                style={{ padding: '7px 12px', borderRadius: 8, border: 'none', background: '#16A34A', color: '#FFFFFF', fontWeight: 700, fontSize: 12, textDecoration: 'none' }}
              >
                Open Page
              </a>
            </div>
          </div>
          <div style={{ gridColumn: '1 / -1', padding: '12px 14px', borderRadius: 10, background: '#EFF6FF', border: '1px solid #BFDBFE', fontSize: 12, color: '#1E3A8A', lineHeight: 1.55 }}>
            <strong>Gmail Notifications (Automatic):</strong> All company inquiries &amp; payment submissions are emailed directly to the <strong>Developer Gmail</strong> above, and your replies or payment approvals automatically email the <strong>Company&apos;s Gmail</strong>.
            <div style={{ marginTop: 4, fontSize: 11.5, color: '#334155' }}>
              To activate live Gmail delivery on Vercel, add environment variables <code>GMAIL_USER</code> (your Gmail) and <code>GMAIL_APP_PASSWORD</code> (16-char Google App Password from Google Account → Security → 2-Step Verification → App Passwords), then redeploy.
            </div>
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={sendingTestEmail}
              onClick={handleSendTestEmail}
              style={{ padding: '10px 16px', borderRadius: 9, border: '1px solid #BFDBFE', background: '#EFF6FF', color: '#1D4ED8', fontWeight: 700, fontSize: 13, cursor: sendingTestEmail ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 7 }}
            >
              <Mail size={15} /> {sendingTestEmail ? 'Sending Test...' : 'Send Test Gmail'}
            </button>
            <button
              type="submit"
              disabled={savingSupport}
              style={{ padding: '10px 18px', borderRadius: 9, border: 'none', background: '#0284C7', color: '#FFFFFF', fontWeight: 700, fontSize: 13, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 7 }}
            >
              <CheckCircle2 size={15} /> {savingSupport ? 'Saving...' : 'Save Contact Details'}
            </button>
          </div>
        </form>
      )}

      {/* Create / Edit Subscription Plan Modal */}
      {planModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>
                {editingPlanIndex !== null ? 'Edit Subscription Plan' : 'Create Subscription Plan'}
              </h3>
              <button onClick={() => setPlanModal(false)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748B' }}><X size={18} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Plan Name *</label>
                <input value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} placeholder="e.g. Monthly Plan" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Billing Cycle</label>
                  <select value={planForm.billingCycle} onChange={(e) => setPlanForm({ ...planForm, billingCycle: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                    <option value="Monthly">Monthly</option>
                    <option value="Quarterly">Quarterly</option>
                    <option value="Annual">Annual</option>
                    <option value="Custom">Custom</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Duration (Days)</label>
                  <input type="number" min="1" value={planForm.durationDays} onChange={(e) => setPlanForm({ ...planForm, durationDays: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Price (PHP)</label>
                  <input type="number" min="0" value={planForm.price} onChange={(e) => setPlanForm({ ...planForm, price: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Max Employees</label>
                  <input type="number" min="1" value={planForm.maxEmployees} onChange={(e) => setPlanForm({ ...planForm, maxEmployees: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Display Price Label</label>
                <input value={planForm.priceLabel} onChange={(e) => setPlanForm({ ...planForm, priceLabel: e.target.value })} placeholder="e.g. ₱2,500 / month" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Description</label>
                <textarea rows={2} value={planForm.description} onChange={(e) => setPlanForm({ ...planForm, description: e.target.value })} placeholder="Plan benefits and included features..." style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button onClick={() => setPlanModal(false)} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={handleSavePlan} disabled={savingPlan} style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#1E5ADB', color: '#FFFFFF', fontWeight: 700, cursor: 'pointer' }}>
                {savingPlan ? 'Saving...' : 'Save Plan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Record External Payment Modal */}
      {paymentModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>Record External Payment</h3>
              <button onClick={() => setPaymentModal(false)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748B' }}><X size={18} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Company *</label>
                <select value={paymentForm.companyId} onChange={(e) => setPaymentForm({ ...paymentForm, companyId: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                  {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Plan</label>
                  <select value={paymentForm.planName} onChange={(e) => setPaymentForm({ ...paymentForm, planName: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                    {plans.map((p) => <option key={p.id || p.name} value={p.name || p.id}>{p.name || p.id}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Amount (PHP)</label>
                  <input type="number" min="0" value={paymentForm.amount} onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Payment Method</label>
                  <select value={paymentForm.paymentMethod} onChange={(e) => setPaymentForm({ ...paymentForm, paymentMethod: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                    <option value="GCash">GCash</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Maya">Maya</option>
                    <option value="Cash">Cash</option>
                    <option value="Check / Invoice">Check / Invoice</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Payment Date</label>
                  <input type="date" value={paymentForm.paymentDate} onChange={(e) => setPaymentForm({ ...paymentForm, paymentDate: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Reference No.</label>
                  <input value={paymentForm.referenceNo} onChange={(e) => setPaymentForm({ ...paymentForm, referenceNo: e.target.value })} placeholder="e.g. GCASH-928374" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Billing Period</label>
                  <input value={paymentForm.billingPeriod} onChange={(e) => setPaymentForm({ ...paymentForm, billingPeriod: e.target.value })} placeholder="e.g. Dec 1 – Dec 31, 2026" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button onClick={() => setPaymentModal(false)} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={handleSavePayment} disabled={savingPayment} style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#059669', color: '#FFFFFF', fontWeight: 700, cursor: 'pointer' }}>
                {savingPayment ? 'Recording...' : 'Save Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View Receipt & Quick Verification Modal */}
      {receiptModalReq && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 720, maxHeight: '92vh', overflowY: 'auto', background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.35)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17.5, fontWeight: 800, color: '#0F172A' }}>
                  Payment Receipt Verification — {receiptModalReq.companyName}
                </h3>
                <div style={{ fontSize: 12, color: '#64748B', marginTop: 3 }}>
                  {receiptModalReq.planName} &bull; <strong>{formatCurrencyPHP(receiptModalReq.billingAmount)}</strong> &bull; {receiptModalReq.paymentMethodName || receiptModalReq.paymentMethodType}
                </div>
                <div style={{ fontSize: 11.5, color: '#334155', fontFamily: 'monospace', marginTop: 3 }}>
                  Payment Ref: {receiptModalReq.paymentReferenceNo || '—'} &bull; Transaction Ref: <strong>{receiptModalReq.transactionRefNo || '—'}</strong>
                </div>
              </div>
              <button onClick={() => setReceiptModalReq(null)} style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <X size={16} />
              </button>
            </div>

            {receiptModalReq.notes && (
              <div style={{ padding: '8px 12px', borderRadius: 8, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 12, color: '#334155', marginBottom: 12 }}>
                <strong>Owner Notes:</strong> {receiptModalReq.notes}
              </div>
            )}

            {receiptModalReq.receiptMimeType === 'application/pdf' ? (
              <iframe title="Payment Receipt PDF" src={receiptModalReq.receiptDataUrl} style={{ width: '100%', height: 460, border: '1px solid #E2E8F0', borderRadius: 10 }} />
            ) : (
              <div style={{ textAlign: 'center', background: '#F8FAFC', padding: 12, borderRadius: 10, border: '1px solid #E2E8F0' }}>
                <img src={receiptModalReq.receiptDataUrl} alt="Submitted Payment Receipt" style={{ maxWidth: '100%', maxHeight: 480, borderRadius: 8, objectFit: 'contain' }} />
              </div>
            )}

            {receiptModalReq.verificationStatus !== PAYMENT_VERIFICATION_STATUS.PAID && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => { setActionPrompt({ type: 'reject', req: receiptModalReq }); setActionReason(''); }}
                  style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', fontWeight: 700, fontSize: 12.5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <XCircle size={14} /> Reject Payment
                </button>
                <button
                  type="button"
                  onClick={() => { setActionPrompt({ type: 'reupload', req: receiptModalReq }); setActionReason(''); }}
                  style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid #DDD6FE', background: '#F5F3FF', color: '#6D28D9', fontWeight: 700, fontSize: 12.5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <RotateCcw size={14} /> Request New Receipt
                </button>
                <button
                  type="button"
                  disabled={processingReqId === receiptModalReq.id}
                  onClick={() => handleApprovePayment(receiptModalReq)}
                  style={{ padding: '9px 18px', borderRadius: 8, border: 'none', background: '#059669', color: '#FFFFFF', fontWeight: 700, fontSize: 12.5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <CheckCircle2 size={14} /> {processingReqId === receiptModalReq.id ? 'Activating...' : 'Approve Payment & Activate'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reject / Request New Receipt Reason Modal */}
      {actionPrompt && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.68)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10100, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 440, background: '#FFFFFF', borderRadius: 16, padding: 22, boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, color: '#0F172A' }}>
                {actionPrompt.type === 'reject' ? 'Reject Subscription Payment' : 'Request New Payment Receipt'}
              </h3>
              <button onClick={() => setActionPrompt(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748B' }}><X size={18} /></button>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 12.5, color: '#475569' }}>
              {actionPrompt.type === 'reject'
                ? `Provide the reason for rejecting ${actionPrompt.req.companyName}'s payment (${actionPrompt.req.transactionRefNo}).`
                : `Tell ${actionPrompt.req.companyName} what needs to be corrected (e.g. blurry screenshot, missing reference number).`}
            </p>
            <form onSubmit={handleConfirmPaymentAction} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <textarea
                rows={3}
                required
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder={actionPrompt.type === 'reject' ? 'e.g. Payment not received in bank/GCash account...' : 'e.g. Please upload a clearer receipt showing the full reference number...'}
                style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" onClick={() => setActionPrompt(null)} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                <button
                  type="submit"
                  disabled={processingReqId === actionPrompt.req.id}
                  style={{
                    padding: '8px 16px', borderRadius: 8, border: 'none',
                    background: actionPrompt.type === 'reject' ? '#DC2626' : '#7C3AED',
                    color: '#FFFFFF', fontWeight: 700, cursor: 'pointer',
                  }}
                >
                  {actionPrompt.type === 'reject' ? 'Confirm Reject' : 'Send Re-upload Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Company Payment & Subscription History Modal */}
      {historyCompany && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10050, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 680, maxHeight: '88vh', overflowY: 'auto', background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>
                  Subscription &amp; Payment History — {historyCompany.companyName}
                </h3>
                <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                  Complete audit trail of manual verifications, activations, and paid transactions
                </div>
              </div>
              <button onClick={() => setHistoryCompany(null)} style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <X size={16} />
              </button>
            </div>
            {(() => {
              const compHistory = subscriptionHistory.filter((h) => h.companyId === historyCompany.companyId);
              const compPayments = payments.filter((p) => p.companyId === historyCompany.companyId);
              if (compHistory.length === 0 && compPayments.length === 0) {
                return <div style={{ padding: 24, textAlign: 'center', color: '#64748B', fontSize: 13 }}>No subscription or payment history recorded yet for this company.</div>;
              }
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {compHistory.map((h) => (
                    <div key={h.id} style={{ padding: '12px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <strong style={{ fontSize: 13, color: '#0F172A' }}>{h.action} — {h.newPlan || 'Subscription'}</strong>
                        <span style={{ fontSize: 11.5, color: '#64748B' }}>{formatLongDate(h.createdAt || (h.createdAtMs ? new Date(h.createdAtMs) : null))}</span>
                      </div>
                      <div style={{ fontSize: 12, color: '#334155', marginTop: 4 }}>
                        {h.amount ? `${formatCurrencyPHP(h.amount)} • ` : ''}{h.paymentMethod ? `${h.paymentMethod} • ` : ''}{h.transactionRefNo ? `Tx: ${h.transactionRefNo}` : ''}
                      </div>
                      {h.startDate && h.expirationDate && (
                        <div style={{ fontSize: 11.5, color: '#059669', fontWeight: 700, marginTop: 3 }}>
                          Period: {formatLongDate(h.startDate)} → {formatLongDate(h.expirationDate)} {h.maxEmployees ? `• Max ${h.maxEmployees} employees` : ''}
                        </div>
                      )}
                      {h.notes && <div style={{ fontSize: 11.5, color: '#475569', marginTop: 3 }}>{h.notes}</div>}
                      {h.approvedBy && <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 3 }}>Admin: {h.approvedBy}</div>}
                    </div>
                  ))}
                  {compHistory.length === 0 && compPayments.map((p) => (
                    <div key={p.id} style={{ padding: '12px 14px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, fontWeight: 700, color: '#065F46' }}>
                        <span>{p.planName} ({p.status || 'Paid'})</span>
                        <span>{formatCurrencyPHP(p.amount)}</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#334155', marginTop: 3 }}>
                        {p.paymentMethod} {p.referenceNo ? `• Ref: ${p.referenceNo}` : ''} • {formatLongDate(p.paymentDate)}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Add / Configure Payment Method Modal */}
      {methodModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto', background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>
                {editingMethodIndex !== null ? 'Configure Payment Method' : 'Add Payment Method'}
              </h3>
              <button onClick={() => setMethodModal(false)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748B' }}><X size={18} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Method Name *</label>
                  <input value={methodForm.name} onChange={(e) => setMethodForm({ ...methodForm, name: e.target.value })} placeholder="e.g. GCash" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Type</label>
                  <select value={methodForm.type} onChange={(e) => setMethodForm({ ...methodForm, type: e.target.value })} style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}>
                    {PAYMENT_METHOD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Account Holder Name</label>
                <input value={methodForm.accountHolderName} onChange={(e) => setMethodForm({ ...methodForm, accountHolderName: e.target.value })} placeholder="e.g. SUBAI Technologies Inc." style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Account Number</label>
                <input value={methodForm.accountNumber} onChange={(e) => setMethodForm({ ...methodForm, accountNumber: e.target.value })} placeholder="e.g. 0917 123 4567 or BDO 0012-3456-7890" style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'monospace', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>QR Code Upload (Optional)</label>
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleQrUpload} style={{ fontSize: 12 }} />
                {methodForm.qrCodeDataUrl && (
                  <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                    <img src={methodForm.qrCodeDataUrl} alt="QR Preview" style={{ width: 84, height: 84, objectFit: 'contain', borderRadius: 8, border: '1px solid #CBD5E1', padding: 4 }} />
                    <button type="button" onClick={() => setMethodForm({ ...methodForm, qrCodeDataUrl: '' })} style={{ padding: '5px 10px', borderRadius: 6, border: '1px solid #FCA5A5', background: '#FEF2F2', color: '#DC2626', fontSize: 11.5, fontWeight: 700, cursor: 'pointer' }}>
                      Remove QR
                    </button>
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Payment Instructions</label>
                <textarea rows={3} value={methodForm.instructions} onChange={(e) => setMethodForm({ ...methodForm, instructions: e.target.value })} placeholder="Step-by-step instructions shown to Company Owners..." style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }} />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, fontWeight: 700, color: '#0F172A', cursor: 'pointer' }}>
                <input type="checkbox" checked={methodForm.enabled} onChange={(e) => setMethodForm({ ...methodForm, enabled: e.target.checked })} />
                Enable this payment method in Company Owner Portal
              </label>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
              <button onClick={() => setMethodModal(false)} style={{ flex: 1, padding: '10px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button onClick={handleSaveMethod} disabled={savingMethod} style={{ flex: 1, padding: '10px', borderRadius: 8, border: 'none', background: '#0284C7', color: '#FFFFFF', fontWeight: 700, cursor: 'pointer' }}>
                {savingMethod ? 'Saving...' : 'Save Payment Method'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Reply to Company Inquiry Modal (In-System + Gmail) */}
      {replyInquiryTarget && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10150, padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 16, padding: 22, boxShadow: '0 20px 50px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, color: '#0F172A' }}>
                  Reply to {replyInquiryTarget.companyName || replyInquiryTarget.contactName}
                </h3>
                <div style={{ fontSize: 11.5, color: '#64748B', fontFamily: 'monospace', marginTop: 2 }}>
                  Gmail Recipient: {replyInquiryTarget.contactEmail || 'No email on file'}
                </div>
              </div>
              <button onClick={() => setReplyInquiryTarget(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#64748B' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '9px 11px', borderRadius: 8, background: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: 12, color: '#475569', marginBottom: 12 }}>
              <strong>Original Message:</strong> {replyInquiryTarget.message}
            </div>
            <form onSubmit={handleSendInquiryReply} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Update Inquiry Status</label>
                <select
                  value={replyStatus}
                  onChange={(e) => setReplyStatus(e.target.value)}
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}
                >
                  <option value="Contacted">Contacted</option>
                  <option value="In Progress">In Progress</option>
                  <option value="Resolved">Resolved</option>
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>Your Reply Message *</label>
                <textarea
                  rows={4}
                  required
                  value={replyMessage}
                  onChange={(e) => setReplyMessage(e.target.value)}
                  placeholder="Write your response or approval update — this will be saved in-system and sent to the company's Gmail..."
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <button type="button" onClick={() => setReplyInquiryTarget(null)} style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                <button
                  type="submit"
                  disabled={sendingReply}
                  style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#1E5ADB', color: '#FFFFFF', fontWeight: 700, cursor: sendingReply ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <Send size={13} /> {sendingReply ? 'Sending...' : 'Send Reply & Email'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

