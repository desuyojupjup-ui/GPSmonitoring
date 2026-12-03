// ──────────────────────────────────────────────────────────────────────────
// Security Risk Scorer — pure function, no Firestore dependency.
// Accepts an array of security_events and returns a composite risk score.
// ──────────────────────────────────────────────────────────────────────────
import { SECURITY, RISK } from './securityConfig';

const W = SECURITY.RISK_WEIGHTS;

/**
 * Calculate security risk score from an array of security_events documents.
 * @param {Array} events - array of security_events docs
 * @param {number} windowHours - only consider events within this window (default 24h)
 * @returns {{ score: number, level: object, breakdown: object }}
 */
export function calculateRiskScore(events = [], windowHours = 24) {
  const cutoff = Date.now() - windowHours * 60 * 60 * 1000;

  const recent = events.filter((e) => {
    const ts = e.createdAt?.toDate
      ? e.createdAt.toDate().getTime()
      : new Date(e.createdAt || e.timestamp || 0).getTime();
    return ts >= cutoff;
  });

  const breakdown = {};
  let rawScore = 0;

  recent.forEach((e) => {
    const type = e.eventType || 'UNKNOWN';
    const weight = W[type] || 5;
    breakdown[type] = (breakdown[type] || 0) + 1;
    rawScore += weight;
  });

  // Multiple distinct signal types amplifier (+10 for each type > 2)
  const distinctTypes = Object.keys(breakdown).length;
  if (distinctTypes >= 3) rawScore += 20;

  // Repeated same-type amplifier
  Object.values(breakdown).forEach((count) => {
    if (count >= 3) rawScore += 10;
  });

  const score = Math.min(100, Math.round(rawScore));
  const level = RISK.level(score);

  return { score, level, breakdown, recentCount: recent.length };
}

/**
 * Get human-readable severity label for a single event type.
 */
export function getSeverityForEventType(eventType) {
  return SECURITY.EVENT_SEVERITY[eventType] || 'Low';
}

/**
 * Build a compact event description string.
 */
export function describeEvent(eventType, extra = {}) {
  const descriptions = {
    FAKE_GPS_DETECTED: 'Mock location activity detected on this device.',
    VPN_DETECTED: 'VPN or proxy usage detected during active attendance.',
    DEVICE_INTEGRITY_VIOLATION: 'Device integrity check failed (root/jailbreak detected).',
    GPS_SPEED_ANOMALY: `Unrealistic movement speed detected (${extra.speed ? Math.round(extra.speed) + ' km/h' : 'exceeds threshold'}).`,
    GPS_JUMP: `Sudden location change of ${extra.distanceM ? Math.round(extra.distanceM) + 'm' : '>500m'} in ${extra.elapsedSec ? extra.elapsedSec + 's' : 'short time'}.`,
    LOCATION_FROZEN: 'Location has not changed during an extended period of active duty.',
    GPS_DISABLED: 'Location services were unavailable during an active monitoring period.',
    LOCATION_TRACKING_DISABLED: extra.reason
      ? `Location tracking unavailable during active monitoring period (${extra.reason}).`
      : 'Location tracking is currently unavailable during active monitoring period.',
    TRAVEL_TIME_EXCEEDED: `Travel time exceeded from ${extra.origin || 'previous destination'} to ${extra.destination || 'next destination'} (${extra.elapsedMinutes ? extra.elapsedMinutes + 'm elapsed' : 'allowed travel window exceeded'}).`,
    INCOMPLETE_SITE_VISITS: Array.isArray(extra.unvisitedSites) && extra.unvisitedSites.length > 0
      ? `Employee checked out with unvisited assigned site(s): ${extra.unvisitedSites.join(', ')}.`
      : 'Employee checked out without completing all assigned site visits.',
    LOCATION_UPDATE_INTERRUPTED: 'Location updates stopped unexpectedly during active shift.',
    UNUSUAL_GPS_ACCURACY: `GPS accuracy is unusually low (${extra.accuracy ? Math.round(extra.accuracy * 10) / 10 + 'm' : 'poor signal'}).`,
    UNAUTHORIZED_LOCATION: `You are outside the assigned geofence (${extra.distance ? Math.round(extra.distance) + 'm away' : 'location mismatch'}).`,
    OVERTIME_SHIFT_EXCEEDED: `You are still clocked in beyond scheduled shift hours (${extra.details || 'Shift end time elapsed'}).`,
    EARLY_CHECKOUT: `You checked out early before scheduled shift end (${extra.details || 'Early departure'}).`,
    REPEATED_FACIAL_VERIFICATION_FAILURE: `Failed facial verification ${extra.count || 3}+ consecutive times.`,
    MULTIPLE_SECURITY_SIGNALS: 'Multiple security signals detected simultaneously during active attendance.',
    SUSPICIOUS_MOVEMENT: 'Suspicious movement pattern detected.',
  };
  return descriptions[eventType] || `Security signal detected: ${eventType}`;
}
