// ──────────────────────────────────────────────────────────────────────────
// Real-time Employee Presence & Heartbeat Service
//
// Maintains the active online status of the currently logged-in employee
// using Cloud Firestore as the single source of truth (no /api/sync relays
// or BroadcastChannel local DB overrides).
// ──────────────────────────────────────────────────────────────────────────
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import {
  db,
  doc,
  updateDoc,
  collection,
  query,
  where,
  getDocs,
  serverTimestamp,
  ensureAuthenticatedSession,
  syncEmployeeUserProfile,
  setMobileCompanyScope,
} from '../firebase';
import locationLogService from './locationLogService';

class PresenceService {
  constructor() {
    this.timer = null;
    this.appStateSubscription = null;
    this.currentEmployeeId = null;
    this.currentUser = null;
    this.currentStatus = 'Online';
    this.isRunning = false;
    this.lastFix = null;
  }

  setCurrentStatus(status) {
    if (status) {
      this.currentStatus = status;
    }
  }

  setEmployeeId(empId) {
    if (empId && !String(empId).startsWith('emp_current')) {
      this.currentEmployeeId = empId;
    }
  }

  async resolveEmployeeId(user, forceRefresh = false) {
    if (!forceRefresh && this.currentEmployeeId && !String(this.currentEmployeeId).startsWith('emp_current')) {
      return this.currentEmployeeId;
    }

    const targetUser = user || this.currentUser;
    const email = (targetUser?.email || '').trim().toLowerCase();

    try {
      await ensureAuthenticatedSession();
    } catch (_) {}

    // 1. Direct email query first (works across ANY companyId without needing _activeMobileCompanyId first)
    if (email && !email.includes('admin@')) {
      try {
        const emailSnap = await getDocs(query(collection(db, 'employees'), where('email', '==', email)));
        if (emailSnap && !emailSnap.empty) {
          // Prefer canonical doc carrying idNum so mobile and admin always target the same employee record
          const matchDoc = emailSnap.docs.find((d) => {
            const dData = d.data() || {};
            return dData.idNum && dData.idNum !== 'N/A';
          }) || emailSnap.docs[0];
          const matchData = matchDoc.data() || {};
          this.currentEmployeeId = matchDoc.id;
          this.duplicateEmployeeIds = emailSnap.docs.map((d) => d.id).filter((id) => id !== matchDoc.id);
          const resolvedCompanyId = matchData.companyId || targetUser?.companyId || 'company_default';
          setMobileCompanyScope(resolvedCompanyId);
          this.currentUser = {
            ...(targetUser || {}),
            ...matchData,
            id: matchDoc.id,
            companyId: resolvedCompanyId,
            email,
          };
          return this.currentEmployeeId;
        }
      } catch (emailErr) {
        console.warn('[PresenceService] Email lookup notice:', emailErr?.message);
      }
    }

    // 2. Fallback: company-scoped collection scan
    try {
      const snap = await getDocs(collection(db, 'employees'));
      if (snap && !snap.empty) {
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));

        if (targetUser?.id && docs.some(d => d.id === targetUser.id)) {
          const match = docs.find(d => d.id === targetUser.id);
          this.currentEmployeeId = targetUser.id;
          if (match?.companyId) setMobileCompanyScope(match.companyId);
          this.currentUser = { ...(targetUser || {}), ...match, id: match.id };
          return this.currentEmployeeId;
        }

        if (targetUser?.uid) {
          const matchUid = docs.find(d => d.id === targetUser.uid || d.uid === targetUser.uid);
          if (matchUid) {
            this.currentEmployeeId = matchUid.id;
            if (matchUid.companyId) setMobileCompanyScope(matchUid.companyId);
            this.currentUser = { ...(targetUser || {}), ...matchUid, id: matchUid.id };
            return this.currentEmployeeId;
          }
        }

        if (email && !email.includes('admin@')) {
          const match =
            docs.find(data => (data.email || data.empEmail || '').trim().toLowerCase() === email) ||
            docs.find(data => {
              const empMail = (data.email || data.empEmail || '').trim().toLowerCase();
              const prefix = email.split('@')[0];
              return prefix && empMail.startsWith(prefix + '@');
            });

          if (match) {
            this.currentEmployeeId = match.id;
            if (match.companyId) setMobileCompanyScope(match.companyId);
            this.currentUser = { ...(targetUser || {}), ...match, id: match.id };
            return match.id;
          }
        }
      }
    } catch (e) {
      console.warn('[PresenceService] Error resolving employee ID:', e?.message);
    }
    return null;
  }

  async getQuickLocation() {
    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => true);
      const { status } = await Location.getForegroundPermissionsAsync();
      if (!servicesEnabled || status !== 'granted') {
        if (!this.lastFix) {
          try {
            const cached = await AsyncStorage.getItem('@last_known_location');
            if (cached) this.lastFix = JSON.parse(cached);
          } catch (_) {}
        }
        return this.lastFix;
      }

      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
        timeInterval: 3000,
        maximumAge: 15000,
      });

      if (loc && loc.coords) {
        this.lastFix = {
          lat: loc.coords.latitude,
          lng: loc.coords.longitude,
          accuracy: loc.coords.accuracy,
          speed: loc.coords.speed || 0,
        };
        AsyncStorage.setItem('@last_known_location', JSON.stringify(this.lastFix)).catch(() => {});
        return this.lastFix;
      }
    } catch (_) {
      if (!this.lastFix) {
        try {
          const cached = await AsyncStorage.getItem('@last_known_location');
          if (cached) this.lastFix = JSON.parse(cached);
        } catch (__) {}
      }
    }
    return this.lastFix;
  }

  async sendHeartbeat(isOnline = true, explicitStatus = null) {
    if (!this.currentUser && !this.currentEmployeeId) return;

    try {
      await ensureAuthenticatedSession();
    } catch (_) {}

    let empId = await this.resolveEmployeeId(this.currentUser);
    // Ensure user_profiles/{uid} is synced so Firestore rules always permit employee heartbeat updates
    try {
      await syncEmployeeUserProfile({ ...(this.currentUser || {}), id: empId || this.currentUser?.id });
    } catch (_) {}

    // Enforce shift-end shutoff BEFORE deciding whether to read GPS coordinates
    try {
      await locationLogService.enforceMonitoringPeriodWindow();
    } catch (_) {}

    // Only actively fetch GPS coordinates when shift monitoring is active AND device Location Services are enabled
    const isActivelyMonitored = locationLogService.isPeriodicLoggingActive();
    let gpsEnabledNow = true;
    if (isOnline) {
      try {
        const servicesOn = await Location.hasServicesEnabledAsync();
        const perm = await Location.getForegroundPermissionsAsync();
        gpsEnabledNow = Boolean(servicesOn && perm?.status === 'granted');
      } catch (_) {
        gpsEnabledNow = true;
      }
    }
    const loc = (isOnline && isActivelyMonitored && gpsEnabledNow) ? await this.getQuickLocation() : null;

    const now = Date.now();
    const isoString = new Date().toISOString();

    const payload = {
      isOnline: Boolean(isOnline),
      gpsDisabled: Boolean(isOnline && !gpsEnabledNow),
      locationEnabled: Boolean(gpsEnabledNow),
      isLocationTrackingActive: Boolean(isOnline && isActivelyMonitored && gpsEnabledNow),
      lastActive: now,
      lastHeartbeat: now,
      lastHeartbeatAt: serverTimestamp(),
      lastSeen: isoString,
      updatedAt: isoString,
    };

    if (!isOnline) {
      payload.locationTrackingStatus = 'Off (Logged Out)';
      payload.locationTrackingReason = 'Employee logged out of mobile app';
    } else if (isOnline && !gpsEnabledNow) {
      payload.locationTrackingStatus = 'Location Tracking Disabled';
      payload.locationTrackingReason = 'Device Location Services (GPS) turned off';
    } else if (isOnline && gpsEnabledNow && isActivelyMonitored) {
      payload.locationTrackingStatus = 'Active';
      payload.locationTrackingReason = null;
      payload.locationUnavailableSince = null;
    }

    if (explicitStatus) {
      this.currentStatus = explicitStatus;
      payload.status = explicitStatus;
    } else if (isOnline) {
      payload.status = (this.currentStatus && this.currentStatus !== 'Offline') ? this.currentStatus : 'Online';
    } else {
      payload.status = 'Offline';
    }

    if (loc && loc.lat && loc.lng) {
      payload.lat = loc.lat;
      payload.lng = loc.lng;
      payload.latitude = loc.lat;
      payload.longitude = loc.lng;
      payload.locationAccuracy = loc.accuracy || 10;

      try {
        if (isActivelyMonitored) {
          locationLogService.onLocationUpdate(loc);
        }
      } catch (_) {}
    }

    if (empId && !String(empId).startsWith('emp_current')) {
      try {
        await updateDoc(doc(db, 'employees', empId), payload);
        if (Array.isArray(this.duplicateEmployeeIds) && this.duplicateEmployeeIds.length > 0) {
          this.duplicateEmployeeIds.forEach((extraId) => {
            updateDoc(doc(db, 'employees', extraId), payload).catch(() => {});
          });
        }
      } catch (e) {
        const msg = String(e?.message || '').toLowerCase();
        const code = e?.code || '';
        if (code === 'not-found' || code === 'permission-denied' || msg.includes('no document to update') || msg.includes('insufficient permissions')) {
          // Re-resolve authoritative Firestore doc ID by email & re-sync profile once, then retry
          this.currentEmployeeId = null;
          empId = await this.resolveEmployeeId(this.currentUser, true);
          if (empId) {
            await syncEmployeeUserProfile({ ...(this.currentUser || {}), id: empId }).catch(() => {});
            await updateDoc(doc(db, 'employees', empId), payload).catch((retryErr) => {
              console.warn('[PresenceService] retry updateDoc error:', retryErr?.message);
            });
          }
        } else {
          console.warn('[PresenceService] updateDoc error:', e?.message);
        }
      }
    }
  }

  async startPresence(user, employeeId = null, initialStatus = null) {
    if (!user && !employeeId) return;

    this.currentUser = user ? { ...(this.currentUser || {}), ...user } : this.currentUser;
    if (this.currentUser?.companyId) {
      setMobileCompanyScope(this.currentUser.companyId);
    }
    if (employeeId && !String(employeeId).startsWith('emp_current')) {
      this.currentEmployeeId = employeeId;
    }
    if (initialStatus && initialStatus !== 'Offline') {
      this.currentStatus = initialStatus;
    } else {
      this.currentStatus = 'Online';
    }
    this.isRunning = true;

    if (!this.currentEmployeeId) {
      await this.resolveEmployeeId(this.currentUser);
    }

    await this.sendHeartbeat(true, this.currentStatus || 'Online');

    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (this.isRunning) {
        this.sendHeartbeat(true);
      }
    }, 25000);

    if (!this.appStateSubscription) {
      this.appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
        if (nextAppState === 'active' && this.isRunning) {
          this.sendHeartbeat(true);
        } else if (nextAppState.match(/inactive|background/) && this.isRunning) {
          this.sendHeartbeat(true);
        }
      });
    }
  }

  async stopPresence(user = null) {
    this.isRunning = false;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.appStateSubscription) {
      try { this.appStateSubscription.remove(); } catch (_) {}
      this.appStateSubscription = null;
    }

    if (user) this.currentUser = user;

    try {
      await locationLogService.stopPeriodicLogging({ silent: true, reason: 'logged_out' }).catch(() => {});
    } catch (_) {}

    // AWAIT offline heartbeat while Firebase Auth is STILL signed in (with 4s safety timeout)
    try {
      await Promise.race([
        this.sendHeartbeat(false, 'Offline'),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
    } catch (_) {}

    this.currentUser = null;
    this.currentEmployeeId = null;
  }
}

export const presenceService = new PresenceService();
export default presenceService;
