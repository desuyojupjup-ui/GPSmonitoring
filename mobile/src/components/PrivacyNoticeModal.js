// ──────────────────────────────────────────────────────────────────────────
// PrivacyNoticeModal.js
//
// Terms of Use & Employee Monitoring & Privacy Notice (RA 10173 Compliant).
//  - mode="gate": Automatically prompts logged-in employees once until they
//    tap "I Acknowledge and Continue", persisting proof of acknowledgment in
//    AsyncStorage and on their Firestore `employees/{id}` profile.
//  - mode="view": Opened on demand from LoginScreen or ProfileScreen so
//    employees can review the full notice at any time.
// ──────────────────────────────────────────────────────────────────────────
import React, { useState, useEffect, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  db,
  doc,
  updateDoc,
  subscribeToCompanyBranding,
} from '../firebase';

export const PRIVACY_NOTICE_VERSION = '1.0';
const ACK_KEY_PREFIX = '@subai_privacy_notice_ack_v1_';

export function buildPrivacyAckStorageKey(user) {
  const identity = (
    user?.email ||
    user?.id ||
    user?.uid ||
    'employee'
  ).toString().trim().toLowerCase();
  return `${ACK_KEY_PREFIX}${identity}`;
}

export async function hasAcknowledgedPrivacyNotice(user) {
  if (!user) return false;
  if (user.privacyNoticeAcknowledged && user.privacyNoticeVersion === PRIVACY_NOTICE_VERSION) {
    return true;
  }
  try {
    const raw = await AsyncStorage.getItem(buildPrivacyAckStorageKey(user));
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed?.acknowledged && parsed?.version === PRIVACY_NOTICE_VERSION);
  } catch (_) {
    return false;
  }
}

export default function PrivacyNoticeModal({
  user = null,
  companyBranding: propBranding = null,
  mode = 'gate', // 'gate' | 'view'
  visible: propVisible = false,
  onClose,
  onAcknowledged,
}) {
  const [gateVisible, setGateVisible] = useState(false);
  const [acknowledgedAt, setAcknowledgedAt] = useState(null);
  const [saving, setSaving] = useState(false);
  const [branding, setBranding] = useState(propBranding || null);

  const companyId = user?.companyId || propBranding?.companyId || 'company_default';

  useEffect(() => {
    if (propBranding) {
      setBranding(propBranding);
    }
  }, [propBranding]);

  useEffect(() => {
    if (propBranding?.name && (propBranding?.dpoEmail || propBranding?.ownerEmail)) {
      return;
    }
    if (!user && !propBranding?.companyId) return;
    const unsub = subscribeToCompanyBranding(companyId, (b) => {
      if (b) setBranding((prev) => ({ ...(prev || {}), ...b }));
    });
    return () => unsub();
  }, [companyId, user?.email, propBranding?.companyId, propBranding?.name, propBranding?.dpoEmail, propBranding?.ownerEmail]);

  // Check acknowledgment status whenever user changes (for gate mode & status badge)
  useEffect(() => {
    let active = true;
    if (!user) {
      setGateVisible(false);
      setAcknowledgedAt(null);
      return () => { active = false; };
    }

    (async () => {
      try {
        if (user.privacyNoticeAcknowledged && user.privacyNoticeVersion === PRIVACY_NOTICE_VERSION) {
          if (active) {
            setAcknowledgedAt(user.privacyNoticeAcknowledgedAt || new Date().toISOString());
            setGateVisible(false);
          }
          return;
        }
        const raw = await AsyncStorage.getItem(buildPrivacyAckStorageKey(user));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.acknowledged && parsed?.version === PRIVACY_NOTICE_VERSION) {
            if (active) {
              setAcknowledgedAt(parsed.acknowledgedAt || null);
              setGateVisible(false);
            }
            return;
          }
        }
        if (active && mode === 'gate') {
          setGateVisible(true);
        }
      } catch (_) {
        if (active && mode === 'gate') {
          setGateVisible(true);
        }
      }
    })();

    return () => { active = false; };
  }, [user?.email, user?.id, user?.privacyNoticeAcknowledged, user?.privacyNoticeVersion, mode]);

  const isVisible = mode === 'gate' ? gateVisible : Boolean(propVisible);

  const resolvedCompanyName = (
    branding?.name ||
    user?.companyName ||
    'SubAi'
  ).toString().trim() || 'SubAi';

  const resolvedRetention = branding?.retentionDays
    ? `${branding.retentionDays} days`
    : '90 days';

  const resolvedDpoEmail = (
    branding?.dpoEmail ||
    branding?.ownerEmail ||
    'dpo@subai.com'
  ).toString().trim();

  const handleAcknowledge = useCallback(async () => {
    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      if (user) {
        const record = {
          acknowledged: true,
          version: PRIVACY_NOTICE_VERSION,
          acknowledgedAt: nowIso,
          companyName: resolvedCompanyName,
        };
        await AsyncStorage.setItem(buildPrivacyAckStorageKey(user), JSON.stringify(record)).catch(() => {});
        setAcknowledgedAt(nowIso);

        // Persist employee acknowledgment to Firestore for RA 10173 compliance audit trail
        const empId = user?.id && !String(user.id).startsWith('cached_') && !String(user.id).startsWith('emp_current')
          ? user.id
          : null;
        if (empId) {
          updateDoc(doc(db, 'employees', empId), {
            privacyNoticeAcknowledged: true,
            privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
            privacyNoticeAcknowledgedAt: nowIso,
          }).catch(() => {});
        }
      }

      if (mode === 'gate') {
        setGateVisible(false);
      }
      if (typeof onAcknowledged === 'function') {
        onAcknowledged(nowIso);
      }
      if (typeof onClose === 'function') {
        onClose();
      }
    } finally {
      setSaving(false);
    }
  }, [user, mode, resolvedCompanyName, onAcknowledged, onClose]);

  if (!isVisible) return null;

  return (
    <Modal
      visible={isVisible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (mode === 'view' && typeof onClose === 'function') {
          onClose();
        }
      }}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          {/* Header */}
          <View style={styles.headerRow}>
            <View style={styles.badgePill}>
              <Ionicons name="shield-checkmark" size={14} color="#1E40AF" />
              <Text style={styles.badgeText}>TERMS OF USE &amp; PRIVACY NOTICE</Text>
            </View>
            {mode === 'view' && typeof onClose === 'function' && (
              <TouchableOpacity
                onPress={onClose}
                style={styles.closeIconBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close" size={20} color="#64748B" />
              </TouchableOpacity>
            )}
          </View>

          <Text style={styles.mainTitle}>EMPLOYEE MONITORING &amp; PRIVACY NOTICE</Text>
          <Text style={styles.companySubtitle}>
            {resolvedCompanyName} • Data Privacy Act of 2012 (RA 10173)
          </Text>

          {/* Scrollable Policy Body */}
          <ScrollView
            style={styles.scrollArea}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={true}
          >
            {/* Section 1 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>1. Purpose of This Application</Text>
              <Text style={styles.bodyText}>
                This application is provided by <Text style={styles.boldText}>{resolvedCompanyName}</Text> for workforce management, attendance verification, field dispatch, and operational security.
              </Text>
            </View>

            {/* Section 2 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>2. Data We Collect</Text>
              <Text style={styles.bodyText}>
                Depending on your assigned role (on-site, remote, or field-based), this system collects:
              </Text>
              <View style={styles.bulletList}>
                <View style={styles.bulletRow}>
                  <Text style={styles.bulletDot}>•</Text>
                  <Text style={styles.bulletText}>
                    <Text style={styles.boldText}>Account &amp; Identity Data:</Text> Name, employee ID, role, and work schedule.
                  </Text>
                </View>
                <View style={styles.bulletRow}>
                  <Text style={styles.bulletDot}>•</Text>
                  <Text style={styles.bulletText}>
                    <Text style={styles.boldText}>Time &amp; Activity Logs:</Text> Clock-in/clock-out timestamps, break logs, and system active/idle status.
                  </Text>
                </View>
                <View style={styles.bulletRow}>
                  <Text style={styles.bulletDot}>•</Text>
                  <Text style={styles.bulletText}>
                    <Text style={styles.boldText}>Location Data (Field Roles Only):</Text> Real-time GPS coordinates and geofence check-ins.
                  </Text>
                </View>
              </View>
            </View>

            {/* Section 3 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>3. When Tracking Is Active</Text>
              <Text style={styles.bodyText}>
                Location and activity monitoring operate strictly during your official working hours from the moment you clock in until you clock out. Tracking automatically pauses during unpaid breaks and stops completely off-shift. If installed on a personal device, this app will never access your personal files, messages, contacts, or off-duty location.
              </Text>
            </View>

            {/* Section 4 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>4. Lawful Basis &amp; Data Sharing</Text>
              <Text style={styles.bodyText}>
                Data is processed under <Text style={styles.boldText}>{resolvedCompanyName}</Text>&apos;s legitimate business interests and employment obligations pursuant to the Data Privacy Act of 2012 (RA 10173). Logs are accessible only to authorized HR, IT, and supervisory personnel and will never be sold or shared with unauthorized third parties.
              </Text>
            </View>

            {/* Section 5 */}
            <View style={[styles.section, { marginBottom: 4 }]}>
              <Text style={styles.sectionTitle}>5. Data Retention &amp; Employee Rights</Text>
              <Text style={styles.bodyText}>
                Operational logs are retained for <Text style={styles.boldText}>{resolvedRetention}</Text>, while attendance records are kept in accordance with Philippine labor regulations. You have the right to review your records and request corrections for technical inaccuracies. For privacy concerns, contact our Data Protection Officer at <Text style={styles.emailText}>{resolvedDpoEmail}</Text>.
              </Text>
            </View>

            {acknowledgedAt && (
              <View style={styles.ackStatusBox}>
                <Ionicons name="checkmark-circle" size={16} color="#059669" />
                <Text style={styles.ackStatusText}>
                  Acknowledged on {new Date(acknowledgedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                </Text>
              </View>
            )}
          </ScrollView>

          {/* Primary Action Button */}
          <TouchableOpacity
            style={[styles.primaryBtn, saving && styles.primaryBtnDisabled]}
            onPress={handleAcknowledge}
            disabled={saving}
            activeOpacity={0.85}
          >
            {saving ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="checkmark-circle-outline" size={19} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>I Acknowledge and Continue</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 18,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '88%',
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 18,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#1E40AF',
    letterSpacing: 0.5,
  },
  closeIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: 0.2,
    marginBottom: 4,
  },
  companySubtitle: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
    marginBottom: 14,
  },
  scrollArea: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 16,
  },
  scrollContent: {
    paddingVertical: 14,
  },
  section: {
    marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#1E293B',
    marginBottom: 5,
  },
  bodyText: {
    fontSize: 12.5,
    color: '#475569',
    lineHeight: 19,
  },
  boldText: {
    fontWeight: '700',
    color: '#0F172A',
  },
  emailText: {
    fontWeight: '700',
    color: '#1D4ED8',
  },
  bulletList: {
    marginTop: 6,
    gap: 5,
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: 4,
    gap: 6,
  },
  bulletDot: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1E5ADB',
    lineHeight: 19,
  },
  bulletText: {
    flex: 1,
    fontSize: 12.5,
    color: '#475569',
    lineHeight: 19,
  },
  ackStatusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  ackStatusText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#065F46',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#1E5ADB',
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 14,
    shadowColor: '#1E5ADB',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryBtnDisabled: {
    opacity: 0.7,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
  },
});

