import React, { useState, useEffect, useMemo } from 'react';
import {
  CreditCard, Calendar, Clock, ShieldCheck, AlertTriangle, Mail, Phone,
  Send, CheckCircle2, Copy, RefreshCw, MessageSquare, HelpCircle, Users, X, Sparkles
} from 'lucide-react';
import {
  db, collection, doc, onSnapshot, addDoc, query, where, serverTimestamp, recordSystemActivityLog
} from '../firebase';
import { useCompany } from '../utils/companyContext';
import { showToast } from '../utils/toast';
import {
  DEFAULT_PROVIDER_SUPPORT,
  DEFAULT_SUBSCRIPTION_PLANS,
  computeSubscriptionSummary,
  formatLongDate,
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

export default function SubscriptionSupport() {
  const { activeCompany, activeCompanyId, activeCompanyName, user, matchesCompany } = useCompany();
  const [providerSupport, setProviderSupport] = useState(DEFAULT_PROVIDER_SUPPORT);
  const [plans, setPlans] = useState(DEFAULT_SUBSCRIPTION_PLANS);
  const [employeeCount, setEmployeeCount] = useState(0);
  const [companyInquiries, setCompanyInquiries] = useState([]);

  // Renewal Request Modal
  const [renewalModal, setRenewalModal] = useState(false);
  const [renewalPlan, setRenewalPlan] = useState('Monthly Plan');
  const [renewalNote, setRenewalNote] = useState('');
  const [submittingRenewal, setSubmittingRenewal] = useState(false);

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

    const unsubEmp = onSnapshot(
      query(collection(db, 'employees')),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(matchesCompany);
        setEmployeeCount(list.length);
      },
      () => {}
    );

    let unsubInq = () => {};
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
    }

    return () => {
      unsubSupport();
      unsubPlans();
      unsubEmp();
      unsubInq();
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

  const handleSubmitRenewal = async (e) => {
    e.preventDefault();
    setSubmittingRenewal(true);
    try {
      const payload = {
        type: 'Renewal Request',
        source: 'Company Admin Portal',
        companyId: activeCompanyId || 'company_default',
        companyName: activeCompanyName || 'Company',
        contactName: user?.name || activeCompany?.ownerName || 'Company Admin',
        contactEmail: user?.email || activeCompany?.ownerEmail || '',
        contactPhone: contactPhone.trim() || activeCompany?.phone || '',
        currentPlan: sub.planName,
        requestedPlan: renewalPlan,
        currentExpiration: sub.endDateIso || '',
        message: renewalNote.trim() || `Requesting renewal for ${activeCompanyName} (${renewalPlan}).`,
        status: 'New',
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      };
      await addDoc(collection(db, 'customer_inquiries'), payload);
      await recordSystemActivityLog({
        action: `Submitted subscription renewal request (${renewalPlan}) for ${activeCompanyName}`,
        module: 'Settings',
        status: 'Success',
        user: user?.email || 'Company Admin',
        companyId: activeCompanyId,
      }).catch(() => {});

      showToast(
        'Renewal Request Sent',
        'Your renewal request has been sent to the System Provider. They will contact you shortly to confirm payment and extend your subscription.',
        'success'
      );
      setRenewalNote('');
      setRenewalModal(false);
    } catch (err) {
      console.error('Renewal request error:', err);
      showToast('Request Failed', err.message || 'Could not send renewal request. Please email support directly.', 'error');
    } finally {
      setSubmittingRenewal(false);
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
      showToast(
        'Inquiry Sent',
        'Your message has been delivered to the SUBAI System Provider.',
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
          onClick={() => setRenewalModal(true)}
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
                onClick={() => setRenewalModal(true)}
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
                  onClick={() => { setRenewalPlan(p.name || p.id); setRenewalModal(true); }}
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
                      <td style={{ padding: '10px 12px', color: '#475569', maxWidth: 340 }}>{inq.message}</td>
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

      {/* Request Renewal Modal */}
      {renewalModal && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: 16,
        }}>
          <div style={{
            width: '100%', maxWidth: 460, background: '#FFFFFF', borderRadius: 16,
            padding: 24, boxShadow: '0 20px 50px rgba(0,0,0,0.25)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0F172A' }}>Request Subscription Renewal</h3>
              <button
                type="button"
                onClick={() => setRenewalModal(false)}
                style={{ border: 'none', background: '#F1F5F9', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 12.5, color: '#475569', lineHeight: 1.5 }}>
              Submit your renewal request below. The SUBAI System Provider will reach out with payment instructions and activate/extend your subscription directly.
            </p>
            <form onSubmit={handleSubmitRenewal} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Preferred Subscription Plan
                </label>
                <select
                  value={renewalPlan}
                  onChange={(e) => setRenewalPlan(e.target.value)}
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13 }}
                >
                  {plans.map((p) => (
                    <option key={p.id || p.name} value={p.name || p.id}>
                      {p.name || p.id} {p.priceLabel ? `(${p.priceLabel})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>
                  Notes / Payment Preference (Optional)
                </label>
                <textarea
                  rows={3}
                  value={renewalNote}
                  onChange={(e) => setRenewalNote(e.target.value)}
                  placeholder="e.g., Ready to pay via GCash or Bank Transfer for next month..."
                  style={{ width: '100%', padding: '9px 11px', borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 13, fontFamily: 'inherit' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 6 }}>
                <button
                  type="button"
                  onClick={() => setRenewalModal(false)}
                  style={{ padding: '9px 15px', borderRadius: 8, border: '1px solid #CBD5E1', background: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingRenewal}
                  style={{
                    padding: '9px 18px', borderRadius: 8, border: 'none',
                    background: '#1E5ADB', color: '#FFFFFF', fontWeight: 700, fontSize: 13,
                    cursor: submittingRenewal ? 'not-allowed' : 'pointer',
                  }}
                >
                  {submittingRenewal ? 'Submitting...' : 'Submit Renewal Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

