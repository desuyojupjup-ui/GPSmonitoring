import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  HelpCircle, Mail, Phone, Clock, Copy, MessageSquare, Send,
  CheckCircle2, Sparkles, ArrowRight, Building2
} from 'lucide-react';
import { db, collection, doc, onSnapshot, addDoc, serverTimestamp } from '../firebase';
import { showToast } from '../utils/toast';
import {
  DEFAULT_PROVIDER_SUPPORT,
  DEFAULT_SUBSCRIPTION_PLANS,
  formatCurrencyPHP,
} from '../utils/subscriptionUtils';
import { notifyDeveloperOfInquiry } from '../services/emailNotificationService';
import logoImg from '../assets/logo.png';

export default function PublicInquiry() {
  const [providerSupport, setProviderSupport] = useState(DEFAULT_PROVIDER_SUPPORT);
  const [plans, setPlans] = useState(DEFAULT_SUBSCRIPTION_PLANS);

  const [companyName, setCompanyName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [inquiryType, setInquiryType] = useState('Subscription Inquiry');
  const [requestedPlan, setRequestedPlan] = useState('Monthly Plan');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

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
    return () => {
      unsubSupport();
      unsubPlans();
    };
  }, []);

  const handleCopy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied', `${label} copied to clipboard.`, 'success');
    } catch {
      showToast(label, text, 'info');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!companyName.trim() || !contactName.trim() || !contactEmail.trim()) {
      return showToast('Required Fields', 'Please enter your Company Name, Your Name, and Email Address.', 'warning');
    }
    if (!message.trim()) {
      return showToast('Message Required', 'Please write your subscription question or inquiry.', 'warning');
    }

    setSubmitting(true);
    try {
      const cleanEmail = contactEmail.trim().toLowerCase();
      await addDoc(collection(db, 'customer_inquiries'), {
        type: inquiryType,
        source: 'Public Inquiry Link (/inquire)',
        companyId: '',
        companyName: companyName.trim(),
        contactName: contactName.trim(),
        contactEmail: cleanEmail,
        contactPhone: contactPhone.trim(),
        requestedPlan: requestedPlan || 'Monthly Plan',
        message: message.trim(),
        status: 'New',
        createdAtMs: Date.now(),
        createdAt: serverTimestamp(),
      });

      const emailRes = await notifyDeveloperOfInquiry({
        developerEmail: providerSupport?.email || '',
        companyName: companyName.trim(),
        contactName: contactName.trim(),
        contactEmail: cleanEmail,
        contactPhone: contactPhone.trim(),
        type: inquiryType,
        requestedPlan: requestedPlan || 'Monthly Plan',
        message: message.trim(),
        source: 'Public Inquiry Link (/inquire)',
      }).catch(() => ({ sent: false }));

      setSubmitted(true);
      showToast(
        'Inquiry Submitted!',
        emailRes?.sent
          ? `Your inquiry was sent to ${providerSupport.providerName} and emailed to ${providerSupport.email}.`
          : `Your inquiry has been delivered to ${providerSupport.providerName}.`,
        'success'
      );
    } catch (err) {
      console.error('Public inquiry error:', err);
      showToast('Submission Failed', `Could not submit online. Please email ${providerSupport.email} directly.`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setCompanyName('');
    setContactName('');
    setContactEmail('');
    setContactPhone('');
    setMessage('');
    setSubmitted(false);
  };

  return (
    <div style={{
      minHeight: '100vh',
      background: 'linear-gradient(160deg, #F8FAFC 0%, #EFF6FF 55%, #F0FDF4 100%)',
      padding: '24px 16px 48px',
      fontFamily: "'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif",
      color: '#0F172A',
    }}>
      {/* Top Brand Header */}
      <div style={{
        maxWidth: 960,
        margin: '0 auto 24px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <img
            src={logoImg}
            alt="SUBAI Logo"
            style={{ height: 42, width: 'auto', objectFit: 'contain' }}
          />
          <div>
            <div style={{ fontSize: 16, fontWeight: 900, color: '#0F172A', lineHeight: 1.1 }}>
              SUBAI Workforce Monitoring
            </div>
            <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 600 }}>
              GPS Attendance, Live Tracking &amp; Field Operations Platform
            </div>
          </div>
        </div>
        <Link
          to="/login"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '9px 15px',
            borderRadius: 10,
            border: '1px solid #CBD5E1',
            background: '#FFFFFF',
            color: '#0F172A',
            fontWeight: 700,
            fontSize: 12.5,
            textDecoration: 'none',
            boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
          }}
        >
          Company Admin Sign In <ArrowRight size={14} />
        </Link>
      </div>

      {/* Main Content Container */}
      <div style={{ maxWidth: 960, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 22 }}>
        {/* Contact System Provider Card (Exact Design) */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: 18,
          border: '1px solid #E2E8F0',
          padding: 26,
          boxShadow: '0 10px 30px rgba(15, 23, 42, 0.06)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 48, height: 48, borderRadius: 12,
              background: '#EFF6FF', color: '#1E5ADB',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              flexShrink: 0,
            }}>
              <HelpCircle size={24} />
            </div>
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                Contact System Provider
              </div>
              <div style={{ fontSize: 19, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                {providerSupport.providerName}
              </div>
            </div>
          </div>

          <p style={{ margin: 0, fontSize: 13, color: '#475569', lineHeight: 1.6 }}>
            {providerSupport.instructions}
          </p>

          {/* Direct Contact Channels */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
              gap: 10, flexWrap: 'wrap',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Mail size={17} color="#1E5ADB" />
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Email Support</div>
                  <a href={`mailto:${providerSupport.email}`} style={{ fontSize: 14, fontWeight: 700, color: '#1E5ADB', textDecoration: 'none' }}>
                    {providerSupport.email}
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(providerSupport.email, 'Email Support')}
                style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 7, padding: '6px 11px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: '#334155' }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>

            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '12px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
              gap: 10, flexWrap: 'wrap',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Phone size={17} color="#16A34A" />
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Contact Number</div>
                  <a href={`tel:${providerSupport.phone}`} style={{ fontSize: 14, fontWeight: 700, color: '#0F172A', textDecoration: 'none' }}>
                    {providerSupport.phone}
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(providerSupport.phone, 'Contact Number')}
                style={{ border: '1px solid #CBD5E1', background: '#FFFFFF', borderRadius: 7, padding: '6px 11px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: '#334155' }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>

            <div style={{
              display: 'flex', alignItems: 'center', gap: 10,
              padding: '10px 14px', borderRadius: 10, background: '#F8FAFC', border: '1px solid #E2E8F0',
              fontSize: 12.5, color: '#475569',
            }}>
              <Clock size={15} color="#64748B" />
              <span><strong>Support Hours:</strong> {providerSupport.businessHours}</span>
            </div>
          </div>

          {/* Direct Inquiry Form */}
          <div style={{ paddingTop: 10, borderTop: '1px solid #F1F5F9' }}>
            {submitted ? (
              <div style={{
                padding: '24px 20px',
                borderRadius: 12,
                background: '#F0FDF4',
                border: '1px solid #86EFAC',
                textAlign: 'center',
              }}>
                <CheckCircle2 size={36} color="#16A34A" style={{ marginBottom: 8 }} />
                <h3 style={{ margin: '0 0 6px', fontSize: 17, fontWeight: 800, color: '#166534' }}>
                  Inquiry Sent Successfully!
                </h3>
                <p style={{ margin: '0 0 16px', fontSize: 13, color: '#334155', maxWidth: 480, marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.55 }}>
                  Thank you, <strong>{contactName}</strong>! The {providerSupport.providerName} has received your inquiry for <strong>{companyName}</strong> and will reply to <strong>{contactEmail}</strong> shortly.
                </p>
                <button
                  type="button"
                  onClick={resetForm}
                  style={{
                    padding: '9px 18px', borderRadius: 9, border: 'none',
                    background: '#0F172A', color: '#FFFFFF', fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
                  }}
                >
                  Send Another Inquiry
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <MessageSquare size={15} color="#1E5ADB" /> Send a Direct Message to System Provider
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <input
                    type="text"
                    required
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Company / Organization Name *"
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, outline: 'none' }}
                  />
                  <input
                    type="text"
                    required
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    placeholder="Company Owner / Contact Name *"
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, outline: 'none' }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <input
                    type="email"
                    required
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder="Your Gmail / Email Address *"
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, outline: 'none' }}
                  />
                  <input
                    type="text"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                    placeholder="Your Contact Number (optional)"
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, outline: 'none' }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                  <select
                    value={inquiryType}
                    onChange={(e) => setInquiryType(e.target.value)}
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, background: '#FFFFFF' }}
                  >
                    <option value="Subscription Inquiry">Subscription Inquiry</option>
                    <option value="New Company Account">Avail System / New Company Account</option>
                    <option value="Plan Upgrade">Plan Upgrade</option>
                    <option value="Demo Request">Request Live Demo</option>
                  </select>
                  <select
                    value={requestedPlan}
                    onChange={(e) => setRequestedPlan(e.target.value)}
                    style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, background: '#FFFFFF' }}
                  >
                    {plans.map((p) => (
                      <option key={p.id || p.name} value={p.name || p.id}>
                        {p.name || p.id} — {p.priceLabel || formatCurrencyPHP(p.price)}
                      </option>
                    ))}
                  </select>
                </div>

                <textarea
                  rows={4}
                  required
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="Write your subscription question, number of employees to monitor, or account activation request..."
                  style={{ padding: '10px 12px', borderRadius: 9, border: '1px solid #CBD5E1', fontSize: 13, resize: 'vertical', fontFamily: 'inherit' }}
                />

                <button
                  type="submit"
                  disabled={submitting}
                  style={{
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                    padding: '12px 16px', borderRadius: 10, border: 'none',
                    background: '#0F172A', color: '#FFFFFF', fontWeight: 700, fontSize: 13.5,
                    cursor: submitting ? 'not-allowed' : 'pointer', opacity: submitting ? 0.7 : 1,
                  }}
                >
                  <Send size={15} /> {submitting ? 'Sending...' : 'Send to System Provider'}
                </button>
              </form>
            )}
          </div>
        </div>

        {/* Available Subscription Plans Reference */}
        <div style={{
          background: '#FFFFFF',
          borderRadius: 18,
          border: '1px solid #E2E8F0',
          padding: 24,
          boxShadow: '0 6px 20px rgba(15, 23, 42, 0.04)',
        }}>
          <div style={{ marginBottom: 14 }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 7 }}>
              <Sparkles size={16} color="#1E5ADB" /> Available Subscription Plans
            </h3>
            <p style={{ margin: '3px 0 0', fontSize: 12.5, color: '#64748B' }}>
              Click any plan below to select it in the inquiry form above.
            </p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 }}>
            {plans.map((p) => {
              const name = p.name || p.id;
              const isSelected = requestedPlan === name;
              return (
                <button
                  key={name}
                  type="button"
                  onClick={() => {
                    setRequestedPlan(name);
                    setInquiryType('New Company Account');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  style={{
                    textAlign: 'left',
                    borderRadius: 12,
                    border: isSelected ? '2px solid #1E5ADB' : '1px solid #E2E8F0',
                    background: isSelected ? '#F8FAFF' : '#FFFFFF',
                    padding: 16,
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 800, color: '#0F172A' }}>{name}</span>
                      <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#E0F2FE', color: '#0369A1' }}>
                        {p.durationDays || 30} Days
                      </span>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#1E5ADB', marginTop: 6 }}>
                      {p.priceLabel || formatCurrencyPHP(p.price)}
                    </div>
                    <div style={{ fontSize: 12, color: '#475569', marginTop: 6, lineHeight: 1.45 }}>
                      {p.description || `Up to ${p.maxEmployees || 100} monitored employees`}
                    </div>
                  </div>
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: '#1E5ADB', display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                    <Building2 size={13} /> {isSelected ? 'Selected in Form' : 'Select Plan to Inquire'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

