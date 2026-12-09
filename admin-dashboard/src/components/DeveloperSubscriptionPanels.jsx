import React, { useState } from 'react';
import {
  CreditCard, Plus, Edit2, Trash2, X, Mail, Phone, Clock, MessageSquare,
  CheckCircle2, DollarSign, Calendar, HelpCircle, Send, RefreshCw, Sparkles
} from 'lucide-react';
import {
  db, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, recordSystemActivityLog
} from '../firebase';
import { showToast, showConfirmDelete } from '../utils/toast';
import {
  DEFAULT_PROVIDER_SUPPORT,
  formatLongDate,
  formatCurrencyPHP,
  toIsoDateString,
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

export default function DeveloperSubscriptionPanels({
  companies = [],
  plans = [],
  payments = [],
  inquiries = [],
  providerSupport = DEFAULT_PROVIDER_SUPPORT,
  currentUser,
  onExtendCompany,
}) {
  const [activeTab, setActiveTab] = useState('inquiries'); // 'inquiries' | 'plans' | 'payments' | 'support'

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

  React.useEffect(() => {
    setSupportForm({ ...DEFAULT_PROVIDER_SUPPORT, ...providerSupport });
  }, [providerSupport]);

  const newInquiriesCount = inquiries.filter((i) => (i.status || 'New') === 'New').length;
  const totalRevenue = payments
    .filter((p) => String(p.status || 'Paid').toLowerCase() === 'paid')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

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
      {/* Sub-navigation Tabs */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16, paddingBottom: 12, borderBottom: '1px solid #E2E8F0' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {[
            { id: 'inquiries', label: 'Customer Inquiries & Renewals', icon: MessageSquare, badge: newInquiriesCount, badgeColor: '#DC2626' },
            { id: 'plans', label: 'Subscription Plans', icon: Sparkles, badge: plans.length, badgeColor: '#1E5ADB' },
            { id: 'payments', label: 'Payments Ledger', icon: DollarSign, badge: payments.length, badgeColor: '#059669' },
            { id: 'support', label: 'Provider Support Contact', icon: HelpCircle, badge: null },
          ].map((tab) => {
            const IconComp = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 7,
                  padding: '8px 13px', borderRadius: 9, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                  border: isActive ? '1.5px solid #0284C7' : '1px solid #E2E8F0',
                  background: isActive ? '#E0F2FE' : '#F8FAFC',
                  color: isActive ? '#0369A1' : '#334155',
                }}
              >
                <IconComp size={14} />
                <span>{tab.label}</span>
                {tab.badge !== null && tab.badge > 0 && (
                  <span style={{
                    padding: '1px 7px', borderRadius: 999, fontSize: 10.5, fontWeight: 800,
                    background: tab.badgeColor, color: '#FFFFFF',
                  }}>
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {activeTab === 'plans' && (
          <button
            type="button"
            onClick={openAddPlan}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: 'none', background: '#1E5ADB', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
          >
            <Plus size={14} /> Create Subscription Plan
          </button>
        )}
        {activeTab === 'payments' && (
          <button
            type="button"
            onClick={openAddPayment}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: 'none', background: '#059669', color: '#FFFFFF', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
          >
            <Plus size={14} /> Record External Payment
          </button>
        )}
      </div>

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
            <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 5 }}>Email Support</label>
            <input
              type="email"
              value={supportForm.email}
              onChange={(e) => setSupportForm({ ...supportForm, email: e.target.value })}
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
          <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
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
    </div>
  );
}

