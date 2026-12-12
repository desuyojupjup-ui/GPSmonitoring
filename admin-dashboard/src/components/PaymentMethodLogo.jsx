import React from 'react';

/**
 * Crisp inline brand logos for SUBAI subscription payment methods:
 * GCash, Maya, Bank Transfer, and Other.
 */
export default function PaymentMethodLogo({ type = '', name = '', size = 34 }) {
  const key = `${type} ${name}`.toLowerCase();

  // GCash — Official GCash Blue (#007DFE) with circular G + wireless signal arcs
  if (key.includes('gcash')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="GCash"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <rect width="48" height="48" rx="12" fill="#007DFE" />
        {/* Outer subtle glow ring */}
        <circle cx="22" cy="24" r="13.5" stroke="rgba(255,255,255,0.22)" strokeWidth="2" />
        {/* Signature GCash G */}
        <path
          d="M28.2 18.2C26.7 16.5 24.5 15.5 22 15.5C17.3 15.5 13.5 19.3 13.5 24C13.5 28.7 17.3 32.5 22 32.5C26.4 32.5 29.8 29.4 30.2 25.2V23.2H22.2V26.3H26.5C25.8 28.1 24.1 29.3 22 29.3C19.1 29.3 16.7 26.9 16.7 24C16.7 21.1 19.1 18.7 22 18.7C23.5 18.7 24.9 19.3 25.8 20.4L28.2 18.2Z"
          fill="#FFFFFF"
        />
        {/* Signal arcs on right */}
        <path
          d="M32.8 19.2C34.4 20.6 35.3 22.2 35.3 24C35.3 25.8 34.4 27.4 32.8 28.8"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
        />
        <path
          d="M36 16.4C38.4 18.4 39.7 21.1 39.7 24C39.7 26.9 38.4 29.6 36 31.6"
          stroke="#FFFFFF"
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeOpacity="0.82"
        />
      </svg>
    );
  }

  // Maya — Official Maya Dark (#111827) with signature Maya Green (#2FF29E) wordmark
  if (key.includes('maya') || key.includes('paymaya')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="Maya"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <rect width="48" height="48" rx="12" fill="#111827" />
        <rect x="2" y="2" width="44" height="44" rx="10" stroke="#2FF29E" strokeOpacity="0.28" strokeWidth="1.5" />
        <text
          x="24"
          y="28.5"
          textAnchor="middle"
          fill="#2FF29E"
          fontFamily="Inter, system-ui, -apple-system, sans-serif"
          fontWeight="900"
          fontSize="13.5"
          letterSpacing="-0.5"
        >
          maya
        </text>
      </svg>
    );
  }

  // Bank Transfer — Institutional Navy Bank Emblem
  if (key.includes('bank')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="Bank Transfer"
        style={{ flexShrink: 0, display: 'block' }}
      >
        <rect width="48" height="48" rx="12" fill="#1E3A8A" />
        {/* Roof triangle */}
        <path d="M24 11L36 17.5H12L24 11Z" fill="#FFFFFF" />
        {/* Top beam */}
        <rect x="11.5" y="18.5" width="25" height="2.4" rx="1" fill="#BFDBFE" />
        {/* Pillars */}
        <rect x="14" y="22" width="3.2" height="10" rx="0.8" fill="#FFFFFF" />
        <rect x="22.4" y="22" width="3.2" height="10" rx="0.8" fill="#FFFFFF" />
        <rect x="30.8" y="22" width="3.2" height="10" rx="0.8" fill="#FFFFFF" />
        {/* Base steps */}
        <rect x="11.5" y="33" width="25" height="2.6" rx="1" fill="#BFDBFE" />
        <rect x="9.5" y="36.2" width="29" height="2.4" rx="1" fill="#FFFFFF" />
      </svg>
    );
  }

  // Other Payment Method — Clean Slate/Indigo Card & Wallet Emblem
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="Other Payment Method"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <rect width="48" height="48" rx="12" fill="#475569" />
      <rect x="10" y="15" width="28" height="19" rx="3.5" stroke="#FFFFFF" strokeWidth="2.4" />
      <rect x="10" y="19.5" width="28" height="4" fill="#CBD5E1" />
      <rect x="14" y="27" width="8" height="2.6" rx="1" fill="#FFFFFF" />
      <circle cx="32" cy="28.3" r="2.2" fill="#38BDF8" />
    </svg>
  );
}

