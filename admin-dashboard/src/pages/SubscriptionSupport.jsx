import React, { useState, useEffect, useMemo } from 'react';
import {
  CreditCard, Calendar, Clock, ShieldCheck, AlertTriangle, Mail, Phone,
  Send, CheckCircle2, Copy, RefreshCw, MessageSquare, HelpCircle, Users, X, Sparkles,
  Upload, Eye, FileText, QrCode, Receipt, ChevronDown
} from 'lucide-react';
import {
  db, collection, doc, onSnapshot, addDoc, updateDoc, getDocs, query, where, serverTimestamp, recordSystemActivityLog
} from '../firebase';
import { useCompany } from '../utils/companyContext';
import { showToast } from '../utils/toast';
import PaymentMethodLogo from '../components/PaymentMethodLogo';
import {
  notifyDeveloperOfInquiry,
  notifyDeveloperOfPaymentSubmission,
} from '../services/emailNotificationService';
import {
  DEFAULT_PROVIDER_SUPPORT,
  DEFAULT_SUBSCRIPTION_PLANS,
  DEFAULT_PAYMENT_METHODS,
  PAYMENT_VERIFICATION_STATUS,
  computeSubscriptionSummary,
  formatLongDate,
  formatCurrencyPHP,
  generatePaymentReferenceNumber,
  normalizeTransactionRef,
  validateAndPrepareImageOrReceipt,
} from '../utils/subscriptionUtils';

const STATUS_BADGE = {
  'Active':        { bg: '#DCFCE7', color: '#166534', border: '#86EFAC', dot: '#16A34A' },
  'Expiring Soon': { bg: '#FEF3C7', color: '#92400E', border: '#FCD34D', dot: '#F59E0B' },
  'Expired':       { bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5', dot: '#EF4444' },
  'Suspended':     { bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5', dot: '#DC2626' },
  'Pending':       { bg: '#E0F2FE', color: '#075985', border: '#7DD3FC', dot: '#0284C7' },
};

const INQUIRY_STATUS_BADGE = {
  'New':         { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE' },
  'Contacted':   { bg: '#FEF3C7', color: '#92400E', border: '#FDE68A' },
  'In Progress': { bg: '#F3E8FF', color: '#6D28D9', border: '#DDD6FE' },
  'Resolved':    { bg: '#DCFCE7', color: '#166534', border: '#86EFAC' },
};

const VERIFICATION_STATUS_BADGE = {
  'Pending Verification': { bg: '#FEF3C7', color: '#92400E', border: '#FCD34D', dot: '#F59E0B' },
  'Paid':                 { bg: '#DCFCE7', color: '#166534', border: '#86EFAC', dot: '#16A34A' },
  'Rejected':             { bg: '#FEE2E2', color: '#991B1B', border: '#FCA5A5', dot: '#DC2626' },
  'Re-upload Requested':  { bg: '#F3E8FF', color: '#6D28D9', border: '#DDD6FE', dot: '#7C3AED' },
};

export default function SubscriptionSupport() {
  const { activeCompany, activeCompanyId, activeCompanyName, user, matchesCompany } = useCompany();
  const [providerSupport, setProviderSupport] = useState(DEFAULT_PROVIDER_SUPPORT);
  const [plans, setPlans] = useState(DEFAULT_SUBSCRIPTION_PLANS);
  const [paymentMethods, setPaymentMethods] = useState(DEFAULT_PAYMENT_METHODS);
  const [employeeCount, setEmployeeCount] = useState(0);
  const [companyInquiries, setCompanyInquiries] = useState([]);
  const [paymentSubmissions, setPaymentSubmissions] = useState([]);

  // Subscription Billing & Manual Payment Modal
  const [renewalModal, setRenewalModal] = useState(false);
  const [renewalRequestType, setRenewalRequestType] = useState('Renewal'); // 'Renewal' | 'Plan Switch'
  const [renewalPlan, setRenewalPlan] = useState('Monthly Plan');
  const [selectedMethodId, setSelectedMethodId] = useState('');
  const [methodDropdownOpen, setMethodDropdownOpen] = useState(false);
  const [paymentRefNo, setPaymentRefNo] = useState('');
  const [transactionRefNo, setTransactionRefNo] = useState('');
  const [receiptFile, setReceiptFile] = useState(null); // { dataUrl, fileName, mimeType, fileSizeBytes }
  const [receiptError, setReceiptError] = useState('');
  const [renewalNote, setRenewalNote] = useState('');
  const [submittingRenewal, setSubmittingRenewal] = useState(false);

  // Re-upload Receipt Modal (when System Provider requests a new receipt)
  const [reuploadTarget, setReuploadTarget] = useState(null);
  const [reuploadTxRef, setReuploadTxRef] = useState('');
  const [reuploadFile, setReuploadFile] = useState(null);
  const [reuploadError, setReuploadError] = useState('');
  const [submittingReupload, setSubmittingReupload] = useState(false);

  // Receipt Preview Modal
  const [previewReceipt, setPreviewReceipt] = useState(null);

  const enabledPaymentMethods = useMemo(
    () => (Array.isArray(paymentMethods) ? paymentMethods.filter((m) => m && m.enabled !== false) : []),
    [paymentMethods]
  );

  const selectedPlanObj = useMemo(() => {
    return (
      plans.find((p) => String(p.name || p.id || '').toLowerCase() === String(renewalPlan || '').toLowerCase()) ||
      plans[0] ||
      DEFAULT_SUBSCRIPTION_PLANS[0]
    );
  }, [plans, renewalPlan]);

  const selectedMethodObj = useMemo(() => {
    return enabledPaymentMethods.find((m) => m.id === selectedMethodId) || enabledPaymentMethods[0] || null;
  }, [enabledPaymentMethods, selectedMethodId]);

  // Contact System Provider Form
  const [contactType, setContactType] = useState('Subscription Inquiry');
  const [contactPhone, setContactPhone] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [submittingContact, setSubmittingContact] = useState(false);

  const sub = useMemo(() => computeSubscriptionSummary(activeCompany), [activeCompany]);
  const badge = STATUS_BADGE[sub.effectiveStatus] || STATUS_BADGE.Active;

  useEffect(() => {
    const unsubSupport = onSnapshot(
      doc(db, 'platform_config', 'support_contact'),
      (snap) => {
        if (snap.exists && snap.exists()) {
          setProviderSupport({ ...DEFAULT_PROVIDER_SUPPORT, ...snap.data() });
        }
      },
      () => {}
    );

    const unsubPlans = onSnapshot(
      doc(db, 'platform_config', 'subscription_plans'),
      (snap) => {
        if (snap.exists && snap.exists() && Array.isArray(snap.data()?.plans) && snap.data().plans.length > 0) {
          setPlans(snap.data().plans);
        }
      },
      () => {}
    );

    const unsubPaymentMethods = onSnapshot(
      doc(db, 'platform_config', 'payment_methods'),
      (snap) => {
        if (snap.exists && snap.exists() && Array.isArray(snap.data()?.methods)) {
          setPaymentMethods(snap.data().methods);
        }
      },
      () => {}
    );

    const unsubEmp = onSnapshot(
      query(collection(db, 'employees')),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(matchesCompany);
        setEmployeeCount(list.length);
      },
      () => {}
    );

    let unsubInq = () => {};
    let unsubReq = () => {};
    if (activeCompanyId && activeCompanyId !== 'ALL') {
      try {
        unsubInq = onSnapshot(
          query(collection(db, 'customer_inquiries'), where('companyId', '==', activeCompanyId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
            setCompanyInquiries(list);
          },
          () => {}
        );
      } catch (_) {}
      try {
        unsubReq = onSnapshot(
          query(collection(db, 'subscription_requests'), where('companyId', '==', activeCompanyId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() }))
              .sort((a, b) => (b.submittedAtMs || 0) - (a.submittedAtMs || 0));
            setPaymentSubmissions(list);
          },
          () => {}
        );
      } catch (_) {}
    }

    return () => {
      unsubSupport();
      unsubPlans();
      unsubPaymentMethods();
      unsubEmp();
      unsubInq();
      unsubReq();
    };
  }, [activeCompanyId, matchesCompany]);

  useEffect(() => {
    if (sub.planName) setRenewalPlan(sub.planName);
  }, [sub.planName]);

  const handleCopy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied', `${label} copied to clipboard.`, 'success');
    } catch {
      showToast(label, text, 'info');
    }
  };

  const openBillingModal = (planName, requestType = 'Renewal') => {
    const targetPlan = planName || sub.planName || plans[0]?.name || 'Monthly Plan';
    setRenewalPlan(targetPlan);
    setRenewalRequestType(requestType);
    setSelectedMethodId(enabledPaymentMethods[0]?.id || '');
    setMethodDropdownOpen(false);
    setPaymentRefNo(generatePaymentReferenceNumber(activeCompanyId));
    setTransactionRefNo('');
    setReceiptFile(null);
    setReceiptError('');
    setRenewalNote('');
    setRenewalModal(true);
  };

  const handleReceiptSelect = async (e, isReupload = false) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (isReupload) setReuploadError('');
    else setReceiptError('');
    try {
      const prepared = await validateAndPrepareImageOrReceipt(file, { allowPdf: true, maxWidth: 1200, quality: 0.78 });
      if (isReupload) setReuploadFile(prepared);
      else setReceiptFile(prepared);
    } catch (err) {
      if (isReupload) {
        setReuploadFile(null);
        setReuploadError(err.message || 'Invalid receipt file.');
      } else {
        setReceiptFile(null);
        setReceiptError(err.message || 'Invalid receipt file.');
      }
    }
  };

  const checkDuplicateTransactionRef = async (normalizedRef, ignoreRequestId = null) => {
    if (!normalizedRef) return false;
    // Check in company's own loaded submissions first
    const localDup = paymentSubmissions.some(
      (s) =>
        s.id !== ignoreRequestId &&
        normalizeTransactionRef(s.transactionRefNo || s.transactionRefNormalized) === normalizedRef &&
        String(s.verificationStatus || '').toLowerCase() !== 'rejected'
    );
    if (localDup) return true;

    // Cross-check Firestore subscription_requests for duplicate transactionRefNormalized
    try {
      const qReq = query(
        collection(db, 'subscription_requests'),
        where('transactionRefNormalized', '==', normalizedRef)
      );
      const snap = await getDocs(qReq);
      const hasDup = snap.docs.some((d) => {
        if (ignoreRequestId && d.id === ignoreRequestId) return false;
        const st = String(d.data()?.verificationStatus || '').toLowerCase();
        return st !== 'rejected';
      });
      if (hasDup) return true;
    } catch (_) {
      // If scoped rules restrict cross-company reads, local company check still protects against duplicates
    }
    return false;
  };

  const handleSubmitRenewal = async (e) => {
    e.preventDefault();
    if (!selectedPlanObj) {
      return showToast('Plan Required', 'Please select a subscription plan.', 'warning');
    }
    if (!selectedMethodObj) {
      return showToast('Payment Method Required', 'No enabled payment method is selected. Please contact the System Provider.', 'warning');
    }
    const cleanTxRef = transactionRefNo.trim();
    if (cleanTxRef.length < 4) {
      return showToast('Transaction Reference Required', 'Please enter your payment transaction reference number (at least 4 characters).', 'warning');
    }
    if (!receiptFile || !receiptFile.dataUrl) {
      return showToast('Receipt Required', 'Please upload your payment receipt (JPG, PNG, WebP, or PDF) before submitting.', 'warning');
    }

    const normalizedTxRef = normalizeTransactionRef(cleanTxRef);
    setSubmittingRenewal(true);
    try {
      const isDuplicate = await checkDuplicateTransactionRef(normalizedTxRef);
      if (isDuplicate) {
        setSubmittingRenewal(false);
        return showToast(
          'Duplicate Transaction Reference',
          `Transaction reference "${cleanTxRef}" has already been submitted. Please verify your receipt and enter a unique reference number.`,
          'error'
        );
      }

      const nowMs = Date.now();
      const billingAmount = Number(selectedPlanObj.price) || 0;
      const refCode = paymentRefNo || generatePaymentReferenceNumber(activeCompanyId);

      // 1. Create Subscription Request (STRICTLY Pending Verification — NEVER auto-activates)
      const reqPayload = {
        requestType: renewalRequestType,
        companyId: activeCompanyId || 'company_default',
        companyName: activeCompanyName || 'Company',
        ownerName: user?.name || activeCompany?.ownerName || 'Company Admin',
        ownerEmail: user?.email || activeCompany?.ownerEmail || '',
        currentPlan: sub.planName,
        planId: selectedPlanObj.id || selectedPlanObj.name,
        planName: selectedPlanObj.name || selectedPlanObj.id,
        billingCycle: selectedPlanObj.billingCycle || 'Monthly',
        durationDays: Number(selectedPlanObj.durationDays) || 30,
        maxEmployees: Number(selectedPlanObj.maxEmployees) || 50,
        billingAmount,
        currency: selectedPlanObj.currency || 'PHP',
        paymentMethodId: selectedMethodObj.id,
        paymentMethodName: selectedMethodObj.name,
        paymentMethodType: selectedMethodObj.type || selectedMethodObj.name,
        paymentReferenceNo: refCode,
        transactionRefNo: cleanTxRef,
        transactionRefNormalized: normalizedTxRef,
        receiptFileName: receiptFile.fileName,
        receiptMimeType: receiptFile.mimeType,
        receiptDataUrl: receiptFile.dataUrl,
        receiptVersion: 1,
        notes: renewalNote.trim(),
        verificationStatus: PAYMENT_VERIFICATION_STATUS.PENDING,
        submittedAtMs: nowMs,
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      const reqDocRef = await addDoc(collection(db, 'subscription_requests'), reqPayload);

      // 2. Save dedicated Payment Receipt record linked by requestId
      const receiptDocRef = await addDoc(collection(db, 'payment_receipts'), {
        requestId: reqDocRef.id,
        companyId: activeCompanyId || 'company_default',
        companyName: activeCompanyName || 'Company',
        paymentReferenceNo: refCode,
        transactionRefNo: cleanTxRef,
        transactionRefNormalized: normalizedTxRef,
        fileName: receiptFile.fileName,
        mimeType: receiptFile.mimeType,
        fileSizeBytes: receiptFile.fileSizeBytes || 0,
        dataUrl: receiptFile.dataUrl,
        version: 1,
        uploadedBy: user?.email || 'Company Admin',
        uploadedAtMs: nowMs,
        uploadedAt: serverTimestamp(),
      });

      // Link receiptId back onto request
      await updateDoc(doc(db, 'subscription_requests', reqDocRef.id), {
        receiptId: receiptDocRef.id,
      }).catch(() => {});

      await recordSystemActivityLog({
        action: `Submitted manual subscription payment (${selectedPlanObj.name} • ${formatCurrencyPHP(billingAmount)} via ${selectedMethodObj.name}, TxRef: ${cleanTxRef}) — Pending Verification`,
        module: 'Settings',
        status: 'Success',
        user: user?.email || 'Company Admin',
        companyId: activeCompanyId,
      }).catch(() => {});

      const devEmailRes = await notifyDeveloperOfPaymentSubmission({
        developerEmail: providerSupport?.email || '',
        companyName: activeCompanyName || 'Company',
        ownerName: user?.name || activeCompany?.ownerName || 'Company Admin',
        ownerEmail: user?.email || activeCompany?.ownerEmail || '',
        planName: selectedPlanObj.name || selectedPlanObj.id,
        billingAmount,
        paymentMethodName: selectedMethodObj.name,
        paymentReferenceNo: refCode,
        transactionRefNo: cleanTxRef,
        requestType: renewalRequestType,
      });

      showToast(
        'Payment Submitted for Verification',
        `Reference ${refCode} received${devEmailRes.sent ? ' and emailed to the System Provider' : ''}. Your subscription will be activated once the System Provider verifies your receipt.`,
        'success'
      );
      setRenewalModal(false);
    } catch (err) {
      console.error('Manual payment submission error:', err);
      showToast('Submission Failed', err.message || 'Could not submit payment. Please try again.', 'error');
    } finally {
      setSubmittingRenewal(false);
    }
  };

  const openReuploadModal = (req) => {
    setReuploadTarget(req);
    setReuploadTxRef(req.transactionRefNo || '');
    setReuploadFile(null);
    setReuploadError('');
  };

  const handleSubmitReupload = async (e) => {
    e.preventDefault();
    if (!reuploadTarget) return;
    const cleanTxRef = reuploadTxRef.trim();
    if (cleanTxRef.length < 4) {
      return showToast('Transaction Reference Required', 'Enter a valid transaction reference number.', 'warning');
    }
    if (!reuploadFile || !reuploadFile.dataUrl) {
      return showToast('Receipt Required', 'Please upload a new payment receipt image or PDF.', 'warning');
    }

    const normalizedTxRef = normalizeTransactionRef(cleanTxRef);
    setSubmittingReupload(true);
    try {
      const isDuplicate = await checkDuplicateTransactionRef(normalizedTxRef, reuploadTarget.id);
      if (isDuplicate) {
        setSubmittingReupload(false);
        return showToast(
          'Duplicate Transaction Reference',
          `Transaction reference "${cleanTxRef}" is already used by another submission.`,
          'error'
        );
      }

      const nextVersion = (Number(reuploadTarget.receiptVersion) || 1) + 1;
      const nowMs = Date.now();

      const receiptDocRef = await addDoc(collection(db, 'payment_receipts'), {
        requestId: reuploadTarget.id,
        companyId: activeCompanyId || 'company_default',
        companyName: activeCompanyName || 'Company',
        paymentReferenceNo: reuploadTarget.paymentReferenceNo || '',
        transactionRefNo: cleanTxRef,
        transactionRefNormalized: normalizedTxRef,
        fileName: reuploadFile.fileName,
        mimeType: reuploadFile.mimeType,
        fileSizeBytes: reuploadFile.fileSizeBytes || 0,
        dataUrl: reuploadFile.dataUrl,
        version: nextVersion,
        uploadedBy: user?.email || 'Company Admin',
        uploadedAtMs: nowMs,
        uploadedAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'subscription_requests', reuploadTarget.id), {
        transactionRefNo: cleanTxRef,
        transactionRefNormalized: normalizedTxRef,
        receiptId: receiptDocRef.id,
        receiptFileName: reuploadFile.fileName,
        receiptMimeType: reuploadFile.mimeType,
        receiptDataUrl: reuploadFile.dataUrl,
        receiptVersion: nextVersion,
        verificationStatus: PAYMENT_VERIFICATION_STATUS.PENDING,
        reuploadNote: '',
        updatedAt: serverTimestamp(),
      });

      await recordSystemActivityLog({
        action: `Uploaded new payment receipt (v${nextVersion}) for ${reuploadTarget.paymentReferenceNo || reuploadTarget.planName}`,
        module: 'Settings',
        status: 'Success',
        user: user?.email || 'Company Admin',
        companyId: activeCompanyId,
      }).catch(() => {});

      showToast('New Receipt Submitted', 'Your updated receipt has been sent to the System Provider for verification.', 'success');
      setReuploadTarget(null);
    } catch (err) {
      console.error('Receipt re-upload error:', err);
      showToast('Upload Failed', err.message || 'Could not upload new receipt.', 'error');
    } finally {
      setSubmittingReupload(false);
    }
  };

  const handleSubmitContact = async (e) => {
    e.preventDefault();
    if (!contactMessage.trim()) {
      return showToast('Message Required', 'Please enter your inquiry or message for the System Provider.', 'warning');
    }
    setSubmittingContact(true);
    try {
      await addDoc(collection(db, 'customer_inquiries'), {
        type: contactType,
        source: 'Company Admin Portal',
        companyId: activeCompanyId || 'company_default',
        companyName: activeCompanyName || 'Company',
        contactName: user?.name || activeCompany?.ownerName || 'Company Admin',
        contactEmail: user?.email || activeCompany?.ownerEmail || '',
        contactPhone: contactPhone.trim(),
        currentPlan: sub.planName,
        requestedPlan: sub.planName,
        message: contactMessage.trim(),
        status: 'New',
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });

      const devEmailRes = await notifyDeveloperOfInquiry({
        developerEmail: providerSupport?.email || '',
        companyName: activeCompanyName || 'Company',
        contactName: user?.name || activeCompany?.ownerName || 'Company Admin',
        contactEmail: user?.email || activeCompany?.ownerEmail || '',
        contactPhone: contactPhone.trim(),
        type: contactType,
        requestedPlan: sub.planName,
        message: contactMessage.trim(),
        source: 'Company Admin Portal',
      });

      showToast(
        'Inquiry Sent',
        devEmailRes.sent
          ? `Your message has been delivered in-system and emailed to ${providerSupport.email}.`
          : 'Your message has been delivered to the SUBAI System Provider.',
        'success'
      );
      setContactMessage('');
    } catch (err) {
      console.error('Support contact error:', err);
      showToast('Send Failed', err.message || 'Could not send message. Please use Email Support or Contact Number.', 'error');
    } finally {
      setSubmittingContact(false);
    }
  };

  const capacityPct = Math.min(100, Math.round((employeeCount / Math.max(1, sub.maxEmployees)) * 100));

  return (
    <div className="page-body" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Page Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: '#0F172A' }}>
            Company Subscription &amp; Support
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748B' }}>
            View your active SUBAI subscription status, remaining days, renewal options, and System Provider contact channels.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openBillingModal(sub.planName, 'Renewal')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 18px',
            borderRadius: 10,
            border: 'none',
            background: '#1E5ADB',
            color: '#FFFFFF',
            fontWeight: 700,
            fontSize: 13,
            cursor: 'pointer',
            boxShadow: '0 4px 12px rgba(30, 90, 219, 0.22)',
          }}
        >
          <RefreshCw size={15} /> Request Renewal
        </button>
      </div>

      {/* Top Row: Subscription Summary Card + Contact System Provider Info */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 20 }}>
        {/* Company Subscription Card */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: 16,
          border: '1px solid #E2E8F0',
          padding: 24,
          boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{
                width: 46, height: 46, borderRadius: 12,
                background: 'linear-gradient(135deg, #1E5ADB 0%, #3B82F6 100%)',
                color: '#FFFFFF', display: 'flex', alignItems: 'center', justifyContent: 'center',
                boxShadow: '0 4px 12px rgba(30, 90, 219, 0.25)',
              }}>
                <CreditCard size={22} />
              </div>
              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  Company Subscription
                </div>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                  {activeCompanyName}
                </div>
              </div>
            </div>

            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '5px 12px', borderRadius: 999,
              background: badge.bg, color: badge.color, border: `1px solid ${badge.border}`,
              fontSize: 12, fontWeight: 800,
            }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: badge.dot }} />
              {sub.effectiveStatus}
            </span>
          </div>

          {/* Highlighted Remaining Days Banner */}
          <div style={{
            padding: '16px 18px',
            borderRadius: 12,
            background: sub.isExpired || sub.effectiveStatus === 'Suspended'
              ? '#FEF2F2'
              : sub.isExpiringSoon
                ? '#FFFBEB'
                : 'linear-gradient(135deg, #EFF6FF 0%, #F0FDF4 100%)',
            border: `1px solid ${badge.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {sub.isExpired || sub.effectiveStatus === 'Suspended' ? (
                <AlertTriangle size={22} color="#DC2626" />
              ) : (
                <Clock size={22} color={sub.isExpiringSoon ? '#D97706' : '#1E5ADB'} />
              )}
              <div>
                <div style={{ fontSize: 22, fontWeight: 900, color: '#0F172A', lineHeight: 1.1 }}>
                  {sub.daysLeftLabel}
                </div>
                <div style={{ fontSize: 12, color: '#475569', marginTop: 3 }}>
                  Managed &amp; activated externally by the SUBAI System Provider
                </div>
              </div>
            </div>
            {(sub.isExpiringSoon || sub.isExpired) && (
              <button
                type="button"
                onClick={() => openBillingModal(sub.planName, 'Renewal')}
                style={{
                  padding: '8px 14px', borderRadius: 8, border: 'none',
                  background: '#DC2626', color: '#FFFFFF', fontWeight: 700, fontSize: 12, cursor: 'pointer',
                }}
              >
                Renew Now
              </button>
            )}
          </div>

          {/* Subscription Details Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '12px 14px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Plan</div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: '#0F172A', marginTop: 4 }}>{sub.planName}</div>
            </div>
            <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '12px 14px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Status</div>
              <div style={{ fontSize: 14.5, fontWeight: 800, color: badge.color, marginTop: 4 }}>{sub.effectiveStatus}</div>
            </div>
            <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '12px 14px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Calendar size={12} /> Start Date
              </div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0F172A', marginTop: 4 }}>{sub.startDateLabel}</div>
            </div>
            <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '12px 14px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Calendar size={12} /> Expiration Date
              </div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0F172A', marginTop: 4 }}>{sub.endDateLabel}</div>
            </div>
          </div>

          {/* Employee Capacity Bar */}
          <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: 10, padding: '12px 14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Users size={14} color="#1E5ADB" /> Monitored Workforce Capacity
              </span>
              <span style={{ fontSize: 12, fontWeight: 800, color: '#0F172A' }}>
                {employeeCount} / {sub.maxEmployees} Employees
              </span>
            </div>
            <div style={{ height: 8, background: '#E2E8F0', borderRadius: 999, overflow: 'hidden' }}>
              <div style={{
                width: `${capacityPct}%`,
                height: '100%',
                background: capacityPct >= 90 ? '#EF4444' : '#1E5ADB',
                borderRadius: 999,
                transition: 'width 0.3s ease',
              }} />
            </div>
          </div>
        </div>

        {/* Contact System Provider Card */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: 16,
          border: '1px solid #E2E8F0',
          padding: 24,
          boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 46, height: 46, borderRadius: 12,
              background: '#EFF6FF', color: '#1E5ADB',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <HelpCircle size={22} />
            </div>
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Contact System Provider
              </div>
              <div style={{ fontSize: 17, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                {providerSupport.providerName}
              </div>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: 12.5, color: '#475569', lineHeight: 1.55 }}>
            {providerSupport.instructions}
          </p>

          {/* Direct Contact Channels */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '11px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Mail size={16} color="#1E5ADB" />
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Email Support</div>
                  <a href={`mailto:${providerSupport.email}`} style={{ fontSize: 13.5, fontWeight: 700, color: '#1E5ADB', textDecoration: 'none' }}>
                    {providerSupport.email}
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(providerSupport.email, 'Email Support')}
                style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 7, padding: '5px 9px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#334155' }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>

            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '11px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Phone size={16} color="#16A34A" />
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Contact Number</div>
                  <a href={`tel:${providerSupport.phone}`} style={{ fontSize: 13.5, fontWeight: 700, color: '#0F172A', textDecoration: 'none' }}>
                    {providerSupport.phone}
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(providerSupport.phone, 'Contact Number')}
                style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 7, padding: '5px 9px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: '#334155' }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>

            <div style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '9px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
              fontSize: 12, color: '#475569',
            }}>
              <Clock size={14} color="#64748B" />
              <span><strong>Support Hours:</strong> {providerSupport.businessHours}</span>
            </div>
          </div>

          {/* Direct Inquiry Form */}
          <form onSubmit={handleSubmitContact} style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 6, borderTop: '1px solid #F1F5F9' }}>
            <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 6 }}>
              <MessageSquare size={14} color="#1E5ADB" /> Send a Direct Message to System Provider
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <select
                value={contactType}
                onChange={(e) => setContactType(e.target.value)}
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12.5, background: '#FFFFFF' }}
              >
                <option value="Subscription Inquiry">Subscription Inquiry</option>
                <option value="Plan Upgrade">Plan Upgrade</option>
                <option value="Renewal Request">Renewal Request</option>
                <option value="Technical Support">Technical Support</option>
              </select>
              <input
                type="text"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="Your Contact Number (optional)"
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12.5 }}
              />
            </div>
            <textarea
              rows={3}
              value={contactMessage}
              onChange={(e) => setContactMessage(e.target.value)}
              placeholder="Write your subscription question, upgrade request, or support concern..."
              style={{ padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12.5, resize: 'vertical', fontFamily: 'inherit' }}
            />
            <button
              type="submit"
              disabled={submittingContact}
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                padding: '10px 14px', borderRadius: 9, border: 'none',
                background: '#0F172A', color: '#FFFFFF', fontWeight: 700, fontSize: 12.5,
                cursor: submittingContact ? 'not-allowed' : 'pointer', opacity: submittingContact ? 0.7 : 1,
              }}
            >
              <Send size={14} /> {submittingContact ? 'Sending...' : 'Send to System Provider'}
            </button>
          </form>
        </div>
      </div>

      {/* Available Subscription Plans Overview (Read-Only Reference) */}
      <div style={{
        background: '#FFFFFF',
        borderRadius: 16,
        border: '1px solid #E2E8F0',
        padding: 22,
        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 7 }}>
              <Sparkles size={16} color="#1E5ADB" /> Available Subscription Plans
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
              To upgrade or renew, click Request Renewal — our team activates your plan after payment confirmation.
            </p>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 }}>
          {plans.map((p) => {
            const isCurrent = String(sub.planName || '').toLowerCase() === String(p.name || p.id || '').toLowerCase();
            return (
              <div
                key={p.id || p.name}
                style={{
                  borderRadius: 12,
                  border: isCurrent ? '2px solid #1E5ADB' : '1px solid #E2E8F0',
                  background: isCurrent ? '#F8FAFF' : '#FFFFFF',
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 15, fontWeight: 800, color: '#0F172A' }}>{p.name || p.id}</span>
                    {isCurrent && (
                      <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: '#1E5ADB', color: '#FFFFFF' }}>
                        Current
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 18, fontWeight: 900, color: '#1E5ADB', marginTop: 6 }}>
                    {p.priceLabel || (p.price ? `₱${Number(p.price).toLocaleString()}` : 'Custom Pricing')}
                  </div>
                  <div style={{ fontSize: 12, color: '#475569', marginTop: 6, lineHeight: 1.45 }}>
                    {p.description || `Up to ${p.maxEmployees || 100} monitored employees • ${p.durationDays || 30} days`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openBillingModal(p.name || p.id, isCurrent ? 'Renewal' : 'Plan Switch')}
                  style={{
                    width: '100%', padding: '8px 12px', borderRadius: 8,
                    border: isCurrent ? '1px solid #1E5ADB' : '1px solid #CBD5E1',
                    background: isCurrent ? '#1E5ADB' : '#FFFFFF',
                    color: isCurrent ? '#FFFFFF' : '#0F172A',
                    fontWeight: 700, fontSize: 12, cursor: 'pointer',
                  }}
                >
                  {isCurrent ? 'Request Renewal' : 'Inquire / Switch Plan'}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Payment Submissions & Verification Status Table */}
      <div style={{
        background: '#FFFFFF',
        borderRadius: 16,
        border: '1px solid #E2E8F0',
        padding: 22,
        boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 7 }}>
              <Receipt size={16} color="#1E5ADB" /> Subscription Payment Submissions &amp; Verification Status
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748B' }}>
              All manual subscription payments are reviewed by the SUBAI System Provider before plan activation.
            </p>
          </div>
          <span style={{ fontSize: 11.5, fontWeight: 700, color: '#475569', background: '#F1F5F9', padding: '4px 10px', borderRadius: 999 }}>
            {paymentSubmissions.length} Submission{paymentSubmissions.length === 1 ? '' : 's'}
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', minWidth: 780, borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#F8FAFC', textAlign: 'left', color: '#64748B', fontSize: 11, textTransform: 'uppercase' }}>
                <th style={{ padding: '10px 12px' }}>Plan &amp; Type</th>
                <th style={{ padding: '10px 12px' }}>Amount</th>
                <th style={{ padding: '10px 12px' }}>Payment Method</th>
                <th style={{ padding: '10px 12px' }}>Payment &amp; Tx Ref #</th>
                <th style={{ padding: '10px 12px' }}>Submitted</th>
                <th style={{ padding: '10px 12px' }}>Verification Status</th>
                <th style={{ padding: '10px 12px' }}>Receipt / Action</th>
              </tr>
            </thead>
            <tbody>
              {paymentSubmissions.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: 26, textAlign: 'center', color: '#64748B' }}>
                    No payment submissions yet. Click <strong>Request Renewal</strong> or <strong>Inquire / Switch Plan</strong> above to submit a manual payment with receipt.
                  </td>
                </tr>
              ) : (
                paymentSubmissions.map((req) => {
                  const vStyle = VERIFICATION_STATUS_BADGE[req.verificationStatus] || VERIFICATION_STATUS_BADGE['Pending Verification'];
                  const needsReupload = req.verificationStatus === PAYMENT_VERIFICATION_STATUS.REUPLOAD;
                  return (
                    <tr key={req.id} style={{ borderTop: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '11px 12px' }}>
                        <div style={{ fontWeight: 800, color: '#0F172A' }}>{req.planName || '—'}</div>
                        <div style={{ fontSize: 11, color: '#64748B' }}>{req.requestType || 'Renewal'} &bull; {req.durationDays || 30} days</div>
                      </td>
                      <td style={{ padding: '11px 12px', fontWeight: 800, color: '#0F172A', whiteSpace: 'nowrap' }}>
                        {formatCurrencyPHP(req.billingAmount)}
                      </td>
                      <td style={{ padding: '11px 12px', color: '#334155', fontWeight: 600 }}>
                        {req.paymentMethodName || req.paymentMethodType || '—'}
                      </td>
                      <td style={{ padding: '11px 12px' }}>
                        <div style={{ fontFamily: 'monospace', fontSize: 11.5, fontWeight: 700, color: '#1E5ADB' }}>
                          {req.paymentReferenceNo || '—'}
                        </div>
                        <div style={{ fontFamily: 'monospace', fontSize: 11, color: '#475569' }}>
                          Tx: {req.transactionRefNo || '—'}
                        </div>
                      </td>
                      <td style={{ padding: '11px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>
                        {formatLongDate(req.submittedAt || (req.submittedAtMs ? new Date(req.submittedAtMs) : null))}
                      </td>
                      <td style={{ padding: '11px 12px' }}>
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 5,
                          padding: '3px 10px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                          background: vStyle.bg, color: vStyle.color, border: `1px solid ${vStyle.border}`,
                        }}>
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: vStyle.dot }} />
                          {req.verificationStatus || 'Pending Verification'}
                        </span>
                        {req.verificationStatus === PAYMENT_VERIFICATION_STATUS.REJECTED && req.rejectionReason && (
                          <div style={{ fontSize: 11, color: '#B91C1C', marginTop: 4, maxWidth: 220 }}>
                            Reason: {req.rejectionReason}
                          </div>
                        )}
                        {needsReupload && req.reuploadNote && (
                          <div style={{ fontSize: 11, color: '#6D28D9', marginTop: 4, maxWidth: 220 }}>
                            Note: {req.reuploadNote}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '11px 12px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          {req.receiptDataUrl && (
                            <button
                              type="button"
                              onClick={() => setPreviewReceipt({
                                title: `${req.planName} Receipt`,
                                fileName: req.receiptFileName || 'receipt',
                                mimeType: req.receiptMimeType || 'image/jpeg',
                                dataUrl: req.receiptDataUrl,
                                paymentReferenceNo: req.paymentReferenceNo,
                                transactionRefNo: req.transactionRefNo,
                              })}
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                padding: '5px 9px', borderRadius: 7, border: '1px solid #CBD5E1',
                                background: '#FFFFFF', color: '#0F172A', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                              }}
                            >
                              <Eye size={12} /> View
                            </button>
                          )}
                          {needsReupload && (
                            <button
                              type="button"
                              onClick={() => openReuploadModal(req)}
                              style={{
                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                padding: '5px 10px', borderRadius: 7, border: 'none',
                                background: '#7C3AED', color: '#FFFFFF', fontSize: 11.5, fontWeight: 700, cursor: 'pointer',
                              }}
                            >
                              <Upload size={12} /> Upload New Receipt
                            </button>
                          )}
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

      {/* Company's Renewal & Support History */}
      {companyInquiries.length > 0 && (
        <div style={{
          background: '#FFFFFF',
          borderRadius: 16,
          border: '1px solid #E2E8F0',
          padding: 22,
          boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
        }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 800, color: '#0F172A' }}>
            Your Renewal Requests &amp; Support Inquiries
          </h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ background: '#F8FAFC', textAlign: 'left', color: '#64748B', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '10px 12px' }}>Type</th>
                  <th style={{ padding: '10px 12px' }}>Plan</th>
                  <th style={{ padding: '10px 12px' }}>Message</th>
                  <th style={{ padding: '10px 12px' }}>Date</th>
                  <th style={{ padding: '10px 12px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {companyInquiries.map((inq) => {
                  const st = INQUIRY_STATUS_BADGE[inq.status] || INQUIRY_STATUS_BADGE.New;
                  return (
                    <tr key={inq.id} style={{ borderTop: '1px solid #F1F5F9' }}>
                      <td style={{ padding: '10px 12px', fontWeight: 700, color: '#0F172A' }}>{inq.type || 'Inquiry'}</td>
                      <td style={{ padding: '10px 12px', color: '#334155' }}>{inq.requestedPlan || inq.currentPlan || '—'}</td>
                      <td style={{ padding: '10px 12px', color: '#475569', maxWidth: 340 }}>
                        <div>{inq.message}</div>
                        {inq.developerReply && (
                          <div style={{ marginTop: 6, padding: '6px 9px', borderRadius: 7, background: '#F0FDF4', border: '1px solid #BBF7D0', fontSize: 11.5, color: '#166534' }}>
                            <strong>System Provider Reply:</strong> {inq.developerReply}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>
                        {formatLongDate(inq.createdAt || (inq.createdAtMs ? new Date(inq.createdAtMs) : null))}
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <span style={{
                          padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                          background: st.bg, color: st.color, border: `1px solid ${st.border}`,
                        }}>
                          {inq.status || 'New'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Subscription Billing & Manual Payment Submission Modal */}
      {renewalModal && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: 16,
        }}>
          <div style={{
            width: '100%', maxWidth: 620, maxHeight: '92vh', overflowY: 'auto',
            background: '#FFFFFF', borderRadius: 16, padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.28)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#0F172A' }}>
                  {renewalRequestType === 'Plan Switch' ? 'Switch Subscription Plan & Pay' : 'Request Subscription Renewal & Pay'}
                </h3>
                <div style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                  Manual Payment Verification &bull; Activated by System Provider after receipt confirmation
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRenewalModal(false)}
                style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmitRenewal} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* 1 & 2. Selected Plan + Corresponding Price */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'center', padding: '14px 16px', borderRadius: 12, background: '#EFF6FF', border: '1px solid #BFDBFE' }}>
                <div>
                  <label style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#1E40AF', textTransform: 'uppercase', marginBottom: 4 }}>
                    Selected Subscription Plan
                  </label>
                  <select
                    value={renewalPlan}
                    onChange={(e) => setRenewalPlan(e.target.value)}
                    style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid #93C5FD', background: '#FFFFFF', fontSize: 13, fontWeight: 700, color: '#0F172A' }}
                  >
                    {plans.map((p) => (
                      <option key={p.id || p.name} value={p.name || p.id}>
                        {p.name || p.id} — {p.priceLabel || formatCurrencyPHP(p.price)}
                      </option>
                    ))}
                  </select>
                  <div style={{ fontSize: 11.5, color: '#334155', marginTop: 5 }}>
                    {selectedPlanObj?.durationDays || 30} Days &bull; Up to {selectedPlanObj?.maxEmployees || 50} Monitored Employees
                  </div>
                </div>
                <div style={{ textAlign: 'right', paddingLeft: 10 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 800, color: '#1E40AF', textTransform: 'uppercase' }}>Amount Due</div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: '#1E5ADB', lineHeight: 1.15 }}>
                    {formatCurrencyPHP(selectedPlanObj?.price || 0)}
                  </div>
                  <div style={{ fontSize: 11, color: '#475569' }}>{selectedPlanObj?.billingCycle || 'Monthly'}</div>
                </div>
              </div>

              {/* 6. Unique Payment Reference Number */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px dashed #94A3B8' }}>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>
                    Unique Payment Reference Number
                  </div>
                  <div style={{ fontSize: 14.5, fontWeight: 800, color: '#0F172A', fontFamily: 'monospace', marginTop: 2 }}>
                    {paymentRefNo}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(paymentRefNo, 'Payment Reference Number')}
                  style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 7, padding: '6px 10px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#334155' }}
                >
                  <Copy size={12} /> Copy Ref
                </button>
              </div>

              {/* 3 & 4. Payment Method Selector (Only Enabled Methods) */}
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                  Select Payment Method <span style={{ color: '#DC2626' }}>*</span>
                </label>
                {enabledPaymentMethods.length === 0 ? (
                  <div style={{ padding: 12, borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: 12.5 }}>
                    No payment methods are currently enabled by the System Provider. Please contact {providerSupport.email}.
                  </div>
                ) : (
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      onClick={() => setMethodDropdownOpen((prev) => !prev)}
                      style={{
                        width: '100%',
                        padding: '9px 12px',
                        borderRadius: 10,
                        border: methodDropdownOpen ? '1.5px solid #1E5ADB' : '1px solid #CBD5E1',
                        background: '#FFFFFF',
                        color: '#0F172A',
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        boxShadow: methodDropdownOpen ? '0 0 0 3px rgba(30, 90, 219, 0.12)' : 'none',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        {selectedMethodObj && (
                          <PaymentMethodLogo type={selectedMethodObj.type} name={selectedMethodObj.name} size={28} />
                        )}
                        <span style={{ fontWeight: 800 }}>
                          {selectedMethodObj ? selectedMethodObj.name : 'Select a payment method...'}
                        </span>
                      </span>
                      <ChevronDown
                        size={16}
                        color="#64748B"
                        style={{
                          flexShrink: 0,
                          transform: methodDropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform 0.15s ease',
                        }}
                      />
                    </button>

                    {methodDropdownOpen && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 'calc(100% + 6px)',
                          left: 0,
                          right: 0,
                          background: '#FFFFFF',
                          border: '1px solid #CBD5E1',
                          borderRadius: 11,
                          boxShadow: '0 14px 32px rgba(15, 23, 42, 0.16)',
                          zIndex: 40,
                          overflow: 'hidden',
                          padding: 4,
                        }}
                      >
                        {enabledPaymentMethods.map((m) => {
                          const active = selectedMethodObj?.id === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setSelectedMethodId(m.id);
                                setMethodDropdownOpen(false);
                              }}
                              style={{
                                width: '100%',
                                padding: '9px 10px',
                                borderRadius: 8,
                                border: 'none',
                                background: active ? '#EFF6FF' : 'transparent',
                                color: active ? '#1E40AF' : '#0F172A',
                                fontSize: 13,
                                fontWeight: active ? 800 : 700,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 10,
                                textAlign: 'left',
                              }}
                            >
                              <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                                <PaymentMethodLogo type={m.type} name={m.name} size={28} />
                                <span>{m.name}</span>
                              </span>
                              {active && <CheckCircle2 size={15} color="#1E5ADB" />}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 5. Provider Payment Instructions & QR Code */}
              {selectedMethodObj && (
                <div style={{ padding: '14px 16px', borderRadius: 12, background: '#F8FAFC', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <PaymentMethodLogo type={selectedMethodObj.type} name={selectedMethodObj.name} size={24} />
                        <div style={{ fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>
                          {selectedMethodObj.name} Payment Details
                        </div>
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#0F172A' }}>
                        Account Name: <span style={{ fontWeight: 800 }}>{selectedMethodObj.accountHolderName || '—'}</span>
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#0F172A', marginTop: 3, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span>Account #: <span style={{ fontFamily: 'monospace', color: '#1E5ADB' }}>{selectedMethodObj.accountNumber || '—'}</span></span>
                        {selectedMethodObj.accountNumber && (
                          <button
                            type="button"
                            onClick={() => handleCopy(selectedMethodObj.accountNumber, 'Account Number')}
                            style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 6, padding: '2px 7px', cursor: 'pointer', fontSize: 11, fontWeight: 600, color: '#334155', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <Copy size={11} /> Copy
                          </button>
                        )}
                      </div>
                      {selectedMethodObj.instructions && (
                        <p style={{ margin: '8px 0 0', fontSize: 12, color: '#475569', lineHeight: 1.5 }}>
                          {selectedMethodObj.instructions}
                        </p>
                      )}
                    </div>
                    {selectedMethodObj.qrCodeDataUrl && (
                      <div style={{ textAlign: 'center', background: '#FFFFFF', padding: 8, borderRadius: 10, border: '1px solid #CBD5E1' }}>
                        <img
                          src={selectedMethodObj.qrCodeDataUrl}
                          alt={`${selectedMethodObj.name} QR Code`}
                          style={{ width: 110, height: 110, objectFit: 'contain', display: 'block', borderRadius: 6 }}
                        />
                        <div style={{ fontSize: 10, fontWeight: 700, color: '#64748B', marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 3 }}>
                          <QrCode size={10} /> Scan to Pay
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 7. Transaction Reference Number */}
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Transaction Reference Number <span style={{ color: '#DC2626' }}>*</span>
                </label>
                <input
                  type="text"
                  required
                  value={transactionRefNo}
                  onChange={(e) => setTransactionRefNo(e.target.value)}
                  placeholder="Enter GCash / Maya / Bank Transaction Reference Number"
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'monospace' }}
                />
              </div>

              {/* 8. Payment Receipt Upload */}
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Upload Payment Receipt (JPG, PNG, WebP, or PDF) <span style={{ color: '#DC2626' }}>*</span>
                </label>
                <div style={{
                  border: receiptError ? '1.5px dashed #DC2626' : '1.5px dashed #94A3B8',
                  borderRadius: 10, padding: 14, background: '#F8FAFC', textAlign: 'center',
                }}>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={(e) => handleReceiptSelect(e, false)}
                    style={{ fontSize: 12.5, maxWidth: '100%' }}
                  />
                  {receiptError && (
                    <div style={{ fontSize: 12, color: '#DC2626', fontWeight: 700, marginTop: 6 }}>{receiptError}</div>
                  )}
                  {receiptFile && (
                    <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                      {receiptFile.mimeType === 'application/pdf' ? (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 12px', borderRadius: 8, background: '#EFF6FF', color: '#1D4ED8', fontSize: 12, fontWeight: 700 }}>
                          <FileText size={14} /> {receiptFile.fileName}
                        </div>
                      ) : (
                        <img
                          src={receiptFile.dataUrl}
                          alt="Receipt Preview"
                          style={{ maxHeight: 130, maxWidth: '100%', borderRadius: 8, border: '1px solid #CBD5E1' }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Notes */}
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Additional Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={renewalNote}
                  onChange={(e) => setRenewalNote(e.target.value)}
                  placeholder="Optional remarks for the System Provider billing team..."
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit' }}
                />
              </div>

              {/* Manual Verification Notice */}
              <div style={{ padding: '10px 12px', borderRadius: 9, background: '#FFFBEB', border: '1px solid #FDE68A', fontSize: 12, color: '#92400E', display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <ShieldCheck size={16} color="#D97706" style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  <strong>Manual Payment Verification:</strong> Submitting your receipt does not immediately activate your plan. The SUBAI System Provider will verify your payment and activate your subscription.
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={() => setRenewalModal(false)}
                  style={{ padding: '9px 15px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingRenewal || enabledPaymentMethods.length === 0}
                  style={{
                    padding: '9px 18px', borderRadius: 8, border: 'none',
                    background: '#1E5ADB', color: '#FFFFFF', fontWeight: 700, fontSize: 13,
                    cursor: submittingRenewal || enabledPaymentMethods.length === 0 ? 'not-allowed' : 'pointer',
                    opacity: submittingRenewal || enabledPaymentMethods.length === 0 ? 0.65 : 1,
                  }}
                >
                  {submittingRenewal ? 'Submitting Payment...' : 'Submit Payment for Verification'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Re-upload Receipt Modal */}
      {reuploadTarget && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1250, padding: 16,
        }}>
          <div style={{
            width: '100%', maxWidth: 480, background: '#FFFFFF', borderRadius: 16,
            padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.28)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>Upload New Payment Receipt</h3>
              <button
                type="button"
                onClick={() => setReuploadTarget(null)}
                style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} />
              </button>
            </div>
            {reuploadTarget.reuploadNote && (
              <div style={{ padding: '10px 12px', borderRadius: 9, background: '#F3E8FF', border: '1px solid #DDD6FE', color: '#6D28D9', fontSize: 12.5, marginBottom: 12 }}>
                <strong>System Provider Note:</strong> {reuploadTarget.reuploadNote}
              </div>
            )}
            <form onSubmit={handleSubmitReupload} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Transaction Reference Number
                </label>
                <input
                  type="text"
                  required
                  value={reuploadTxRef}
                  onChange={(e) => setReuploadTxRef(e.target.value)}
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'monospace' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  New Receipt File (JPG, PNG, WebP, or PDF)
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => handleReceiptSelect(e, true)}
                  style={{ fontSize: 12.5 }}
                />
                {reuploadError && (
                  <div style={{ fontSize: 12, color: '#DC2626', fontWeight: 700, marginTop: 6 }}>{reuploadError}</div>
                )}
                {reuploadFile && reuploadFile.mimeType !== 'application/pdf' && (
                  <img
                    src={reuploadFile.dataUrl}
                    alt="New Receipt Preview"
                    style={{ maxHeight: 140, maxWidth: '100%', borderRadius: 8, border: '1px solid #CBD5E1', marginTop: 10 }}
                  />
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => setReuploadTarget(null)}
                  style={{ padding: '9px 15px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReupload}
                  style={{ padding: '9px 18px', borderRadius: 8, border: 'none', background: '#7C3AED', color: '#FFFFFF', fontWeight: 700, fontSize: 13, cursor: submittingReupload ? 'not-allowed' : 'pointer' }}
                >
                  {submittingReupload ? 'Uploading...' : 'Submit New Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt Preview Modal */}
      {previewReceipt && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.7)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1300, padding: 16,
        }}>
          <div style={{
            width: '100%', maxWidth: 680, maxHeight: '90vh', overflowY: 'auto',
            background: '#FFFFFF', borderRadius: 16, padding: 22, boxShadow: '0 20px 50px rgba(0,0,0,0.35)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 800, color: '#0F172A' }}>{previewReceipt.title}</h3>
                <div style={{ fontSize: 11.5, color: '#64748B', fontFamily: 'monospace', marginTop: 2 }}>
                  Ref: {previewReceipt.paymentReferenceNo || '—'} &bull; Tx: {previewReceipt.transactionRefNo || '—'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewReceipt(null)}
                style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} />
              </button>
            </div>
            {previewReceipt.mimeType === 'application/pdf' ? (
              <iframe
                title="Payment Receipt PDF"
                src={previewReceipt.dataUrl}
                style={{ width: '100%', height: 480, border: '1px solid #E2E8F0', borderRadius: 10 }}
              />
            ) : (
              <div style={{ textAlign: 'center', background: '#F8FAFC', padding: 12, borderRadius: 10, border: '1px solid #E2E8F0' }}>
                <img
                  src={previewReceipt.dataUrl}
                  alt="Payment Receipt"
                  style={{ maxWidth: '100%', maxHeight: 520, borderRadius: 8, objectFit: 'contain' }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

