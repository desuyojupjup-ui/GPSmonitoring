// ──────────────────────────────────────────────────────────────────────────
// LocationRequiredModal.js
//
// Global real-time GPS / Location Services guard for the SubAi mobile app.
//  - Polls device Location Services (GPS toggle) and app foreground location
//    permission every 4 seconds while active + immediately on AppState resume.
//  - Pops up a clear "Turn On Location" modal whenever the employee turns off
//    their phone's Location / GPS or revokes location permission.
//  - Triggers Android's native 1-tap "Turn on device location" dialog via
//    Location.enableNetworkProviderAsync() with fallback to Android Location
//    Settings / OS App Settings.
//  - Logs a factual LOCATION_TRACKING_DISABLED anomaly (once per outage episode)
//    via locationLogService so Admin AI Anomalies & Notifications alert immediately.
// ──────────────────────────────────────────────────────────────────────────
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  AppState,
  Linking,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import locationLogService, { LOCATION_UNAVAILABLE_MESSAGE } from '../services/locationLogService';
import presenceService from '../services/presenceService';

const CHECK_INTERVAL_MS = 4000;

export async function promptEnableDeviceLocation(issueType = 'services_off') {
  if (issueType === 'permission_denied') {
    try {
      const res = await Location.requestForegroundPermissionsAsync();
      if (res?.status === 'granted') {
        return true;
      }
    } catch (_) {}
    try {
      await Linking.openSettings();
    } catch (_) {}
    return false;
  }

  // Device GPS / Location Services toggle is OFF
  if (Platform.OS === 'android') {
    try {
      // Triggers Android's native Google Play Services "Turn on device location" popup
      await Location.enableNetworkProviderAsync();
      const enabledNow = await Location.hasServicesEnabledAsync().catch(() => false);
      if (enabledNow) return true;
    } catch (_) {}

    try {
      if (typeof Linking.sendIntent === 'function') {
        await Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS');
        return false;
      }
    } catch (_) {}
  }

  try {
    await Linking.openSettings();
  } catch (_) {}
  return false;
}

export default function LocationRequiredModal({ user }) {
  const [visible, setVisible] = useState(false);
  const [issueType, setIssueType] = useState(null); // 'services_off' | 'permission_denied'
  const [checking, setChecking] = useState(false);
  const [anomalyLogged, setAnomalyLogged] = useState(false);
  const userRef = useRef(user);
  const mountedRef = useRef(true);
  const checkingRef = useRef(false);

  userRef.current = user;

  const getResolvedEmployee = useCallback(() => {
    const u = userRef.current || {};
    const pUser = presenceService?.currentUser || {};
    const empId = presenceService?.currentEmployeeId || u.id || pUser.id || u.uid || null;
    return {
      ...pUser,
      ...u,
      id: empId,
      companyId: u.companyId || pUser.companyId || 'company_default',
      email: u.email || pUser.email || '',
      name: u.name || pUser.name || 'Employee',
    };
  }, []);

  const checkDeviceLocation = useCallback(async () => {
    if (!userRef.current || checkingRef.current) return;
    checkingRef.current = true;
    try {
      // Automatically enforce shift-end shutoff first
      await locationLogService.enforceMonitoringPeriodWindow().catch(() => {});

      // Only require GPS & alert when an active shift tracking session is running.
      // Once checked out or shift has ended, location tracking is automatically OFF.
      if (!locationLogService.isTrackingRequired()) {
        if (mountedRef.current) {
          setVisible(false);
          setIssueType(null);
          setAnomalyLogged(false);
        }
        return;
      }

      let servicesEnabled = true;
      let permStatus = 'granted';

      try {
        servicesEnabled = await Location.hasServicesEnabledAsync();
      } catch (_) {
        servicesEnabled = false;
      }

      try {
        const perm = await Location.getForegroundPermissionsAsync();
        permStatus = perm?.status || 'denied';
      } catch (_) {
        permStatus = 'denied';
      }

      if (!mountedRef.current) return;

      // Re-check in case shift ended or user checked out during async check
      if (!locationLogService.isTrackingRequired()) {
        setVisible(false);
        setIssueType(null);
        setAnomalyLogged(false);
        return;
      }

      const emp = getResolvedEmployee();

      if (!servicesEnabled || permStatus !== 'granted') {
        const nextIssue = !servicesEnabled ? 'services_off' : 'permission_denied';
        const reason = !servicesEnabled
          ? 'Location services turned off on employee device'
          : 'Location permission disabled on employee device';

        setIssueType(nextIssue);
        setVisible(true);

        const res = await locationLogService.reportLocationUnavailable({
          employee: emp,
          reason,
        });
        if (mountedRef.current && (res?.logged || res?.alreadyLogged)) {
          setAnomalyLogged(true);
        }
      } else {
        setVisible(false);
        setIssueType(null);
        setAnomalyLogged(false);
        await locationLogService.reportLocationRestored({ employee: emp });
      }
    } catch (err) {
      console.warn('[LocationRequiredModal] Location check notice:', err?.message);
    } finally {
      checkingRef.current = false;
    }
  }, [getResolvedEmployee]);

  useEffect(() => {
    mountedRef.current = true;
    if (!user) {
      setVisible(false);
      return () => {
        mountedRef.current = false;
      };
    }

    // Immediate check on mount / login
    checkDeviceLocation();

    // Fast poll while app is in foreground (lightweight OS flag check, zero GPS battery drain)
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') {
        checkDeviceLocation();
      }
    }, CHECK_INTERVAL_MS);

    // Instant re-check when returning from Android quick-settings shade or Settings screen
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        checkDeviceLocation();
      }
    });

    // React immediately when shift monitoring starts, stops (check-out / shift end), or flags an outage
    const unsubMon = locationLogService.subscribeStatus((st) => {
      if (!mountedRef.current) return;
      if (!st?.monitoringActive) {
        // Location tracking is automatically OFF (checked out, shift ended, or not yet checked in)
        setVisible(false);
        setIssueType(null);
        setAnomalyLogged(false);
        return;
      }
      if (st?.locationUnavailable) {
        setVisible(true);
        setIssueType((prev) =>
          prev || (String(st.reason || '').toLowerCase().includes('permission') ? 'permission_denied' : 'services_off')
        );
        setAnomalyLogged(true);
      } else {
        // Monitoring just became active — verify GPS right away
        checkDeviceLocation();
      }
    });

    return () => {
      mountedRef.current = false;
      clearInterval(interval);
      try { appStateSub?.remove?.(); } catch (_) {}
      unsubMon();
    };
  }, [user, checkDeviceLocation]);

  const handleTurnOnLocation = async () => {
    setChecking(true);
    try {
      await promptEnableDeviceLocation(issueType || 'services_off');
      // Short pause so OS updates location state before re-checking
      await new Promise((r) => setTimeout(r, 450));
      await checkDeviceLocation();
    } finally {
      if (mountedRef.current) setChecking(false);
    }
  };

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await checkDeviceLocation();
    } finally {
      if (mountedRef.current) setChecking(false);
    }
  };

  if (!user || !visible) return null;

  const isPermissionIssue = issueType === 'permission_denied';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleRecheck}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.iconRing}>
            <View style={styles.iconWrap}>
              <Ionicons name="location-outline" size={36} color="#DC2626" />
            </View>
          </View>

          <Text style={styles.title}>
            {isPermissionIssue ? 'Location Permission Required' : 'Turn On Device Location'}
          </Text>

          <Text style={styles.message}>
            {isPermissionIssue
              ? 'Location access is disabled for SubAi. Please allow location permission so your shift tracking and attendance can continue.'
              : LOCATION_UNAVAILABLE_MESSAGE}
          </Text>

          {anomalyLogged && (
            <View style={styles.anomalyPill}>
              <Ionicons name="alert-circle" size={16} color="#B45309" />
              <Text style={styles.anomalyPillText}>
                Location Disabled anomaly recorded and reported to Admin.
              </Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.primaryBtn, checking && styles.btnDisabled]}
            onPress={handleTurnOnLocation}
            disabled={checking}
            activeOpacity={0.85}
          >
            {checking ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="navigate" size={18} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>
                  {isPermissionIssue ? 'Allow Location Access' : 'Turn On Location'}
                </Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={handleRecheck}
            disabled={checking}
            activeOpacity={0.75}
          >
            <Ionicons name="refresh-outline" size={16} color="#4F46E5" />
            <Text style={styles.secondaryBtnText}>I&apos;ve Turned It On — Check Again</Text>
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
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 16,
  },
  iconRing: {
    width: 82,
    height: 82,
    borderRadius: 41,
    backgroundColor: '#FEF2F2',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  iconWrap: {
    width: 62,
    height: 62,
    borderRadius: 31,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: '#0F172A',
    textAlign: 'center',
    marginBottom: 8,
  },
  message: {
    fontSize: 13.5,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 16,
  },
  anomalyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FCD34D',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginBottom: 18,
    alignSelf: 'stretch',
  },
  anomalyPillText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#92400E',
    lineHeight: 17,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 14,
    alignSelf: 'stretch',
    marginBottom: 10,
  },
  btnDisabled: {
    opacity: 0.7,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#EEF2FF',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignSelf: 'stretch',
  },
  secondaryBtnText: {
    color: '#4F46E5',
    fontSize: 13.5,
    fontWeight: '700',
  },
});

