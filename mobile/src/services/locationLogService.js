// ──────────────────────────────────────────────────────────────────────────
// locationLogService.js
//
// Continuous Shift Location Monitoring Service:
//  - Pure Firestore Sites resolution (no hardcoded fallback coordinates).
//  - Respects assignment.locationSyncInterval.
//  - Separates Attendance Completion from Location Monitoring Period (Req 10):
//    automatically stops GPS watching & location logging once the scheduled
//    shift monitoring window ends, while leaving Clock Out available.
//  - Location Disabled Detection (Req 11): detects disabled GPS / revoked
//    location permissions during active monitoring, surfaces factual UI state
//    ("Location tracking is currently unavailable. Please enable location
//    services to continue monitoring."), and logs a factual non-fraud
//    `LOCATION_TRACKING_DISABLED` event with last known location.
//  - Feeds Mobile Field Employee GPS ticks to `travelMonitorService` (Req 14).
//  - Stamps `companyId` on all LocationLogs / location_logs / tracking_logs.
// ──────────────────────────────────────────────────────────────────────────
import * as Location from 'expo-location';
import * as Network from 'expo-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { queueOfflineRecord } from './offlineSyncService';
import {
  db,
  collection,
  addDoc,
  serverTimestamp,
  doc,
  updateDoc,
  getDocs,
  ensureAuthenticatedSession,
  syncEmployeeUserProfile,
  subscribeToLogout,
} from '../firebase';
import { evaluateGeofence, parseRadius } from '../utils/geo';
import { resolveShift, isScheduledShiftEnded, isMobileFieldEmployee } from '../utils/assignmentUtils';
import { writeSecurityEvent } from './securityLogger';
import travelMonitorService from './travelMonitorService';
import { stopMonitoring as stopBackgroundMonitoring } from './backgroundMonitor';

const ASG_LOG_SESSION_KEY = '@geostride_active_location_log_session';
const PERIODIC_TIMER_MS = 60 * 1000;
const LOCATION_HEALTH_POLL_MS = 5 * 1000;
const ALERT_COOLDOWN_MS = 60 * 1000;

export const LOCATION_UNAVAILABLE_MESSAGE =
  'Location tracking is currently unavailable. Please enable location services to continue monitoring.';

class LocationLogService {
  constructor() {
    this.intervalId = null;
    this.locationHealthIntervalId = null;
    this.shiftEndTimeoutId = null;
    this.locationWatcher = null;
    this.activeSession = null;
    this.isRecording = false;
    this.lastGeofenceAlertTime = 0;
    this.lastOutOfFenceState = false;
    this.hasConfirmedInsideOnce = false;
    this.cachedSiteGeofence = null;
    this.lastSavedLogTime = 0;
    this.lastKnownCoords = null;
    this.currentSpeedMs = 0;
    this.locationDisabledLoggedForEpisode = false;
    this.statusListeners = new Set();
    this.monitoringStatus = {
      monitoringActive: false,
      monitoringEnded: false,
      checkedOut: false,
      trackingOffReason: null,
      shiftEndStr: null,
      locationUnavailable: false,
      reason: null,
      message: null,
      speedMs: 0,
      lastUpdatedAt: null,
    };
  }

  subscribeStatus(callback) {
    if (typeof callback === 'function') {
      this.statusListeners.add(callback);
      try { callback({ ...this.monitoringStatus }); } catch (_) {}
    }
    return () => this.statusListeners.delete(callback);
  }

  emitStatus(patch = {}) {
    this.monitoringStatus = {
      ...this.monitoringStatus,
      ...patch,
      speedMs: this.currentSpeedMs,
      lastUpdatedAt: Date.now(),
    };
    this.statusListeners.forEach((cb) => {
      try { cb({ ...this.monitoringStatus }); } catch (_) {}
    });
  }

  getMonitoringStatus() {
    return { ...this.monitoringStatus };
  }

  getCurrentSpeedMs() {
    return this.currentSpeedMs;
  }

  updateActiveSite(site, assignment, assignedSitesList = null) {
    if (!this.activeSession) return;
    if (site) this.activeSession.site = site;
    if (assignment) this.activeSession.assignment = assignment;
    if (Array.isArray(assignedSitesList)) this.activeSession.assignedSitesList = assignedSitesList;
    this.cachedSiteGeofence = null;
  }

  /**
   * Check whether the active shift's monitoring period has ended.
   * When it ends, automatically turn off GPS tracking, background monitoring,
   * and geofence checks without disabling Clock Out (Requirement 10).
   */
  async enforceMonitoringPeriodWindow() {
    if (!this.isRecording || !this.activeSession) return false;
    const { employee, assignment } = this.activeSession;
    const shiftStr = resolveShift(assignment, employee);
    const endCheck = isScheduledShiftEnded(shiftStr);
    if (endCheck.ended) {
      await this.stopPeriodicLogging({
        monitoringEnded: true,
        shiftEndStr: endCheck.shiftEndStr,
        employee,
        reason: 'shift_ended',
      });
      return true;
    }
    return false;
  }

  /**
   * Schedule an exact timer so location tracking turns OFF immediately
   * at the scheduled shift end timestamp (without waiting for the next poll tick).
   */
  scheduleShiftEndAutoStop(shiftEndDt, shiftEndStr) {
    if (this.shiftEndTimeoutId) {
      clearTimeout(this.shiftEndTimeoutId);
      this.shiftEndTimeoutId = null;
    }
    if (!shiftEndDt || typeof shiftEndDt.getTime !== 'function') return;
    const msUntilEnd = shiftEndDt.getTime() - Date.now();
    if (msUntilEnd <= 0) {
      this.enforceMonitoringPeriodWindow().catch(() => {});
      return;
    }
    // Guard against JS setTimeout overflow (>24h shifts will still be caught by periodic checks)
    const maxSafeDelay = 24 * 60 * 60 * 1000;
    if (msUntilEnd <= maxSafeDelay) {
      this.shiftEndTimeoutId = setTimeout(() => {
        this.shiftEndTimeoutId = null;
        if (this.isRecording && this.activeSession) {
          this.stopPeriodicLogging({
            monitoringEnded: true,
            shiftEndStr: shiftEndStr || this.monitoringStatus.shiftEndStr,
            employee: this.activeSession.employee,
            reason: 'shift_ended',
          }).catch(() => {});
        }
      }, msUntilEnd + 500);
    }
  }

  /**
   * Unified handler when phone GPS / Location Services are turned OFF or permission revoked.
   * Works both during active shift monitoring AND while employee is logged into the app,
   * guaranteeing exactly ONE factual LOCATION_TRACKING_DISABLED anomaly per outage episode.
   */
  async reportLocationUnavailable({ employee = null, assignment = null, attendanceId = null, reason = 'Location services unavailable' } = {}) {
    const session = this.activeSession;
    const resolvedEmployee = session?.employee || employee || null;
    const resolvedAssignment = session?.assignment || assignment || null;
    const resolvedAttendanceId = session?.attendanceId || attendanceId || null;
    const companyId = resolvedEmployee?.companyId || resolvedAssignment?.companyId || 'company_default';

    this.emitStatus({
      monitoringActive: Boolean(this.isRecording && session),
      locationUnavailable: true,
      reason,
      message: LOCATION_UNAVAILABLE_MESSAGE,
    });

    if (this.locationDisabledLoggedForEpisode) {
      return { logged: false, alreadyLogged: true };
    }

    if (!resolvedEmployee) {
      return { logged: false, alreadyLogged: false };
    }

    this.locationDisabledLoggedForEpisode = true;

    const lastLoc = this.lastKnownCoords || {
      latitude: resolvedEmployee?.lat ?? resolvedEmployee?.latitude ?? null,
      longitude: resolvedEmployee?.lng ?? resolvedEmployee?.longitude ?? null,
    };
    const lastLocText =
      lastLoc?.latitude != null && lastLoc?.longitude != null
        ? `${Number(lastLoc.latitude).toFixed(5)}, ${Number(lastLoc.longitude).toFixed(5)}`
        : 'No prior GPS fix recorded';

    let isOfflineNow = false;
    try {
      const net = await Network.getNetworkStateAsync();
      if (net && (net.isConnected === false || net.isInternetReachable === false)) {
        isOfflineNow = true;
      }
    } catch (_) {}

    const siteNameForLog = resolvedAssignment?.siteName || resolvedAssignment?.site || resolvedEmployee?.assignedSite || 'Assigned Worksite';

    if (isOfflineNow) {
      await queueOfflineRecord('ai_analysis', {
        companyId,
        employeeId: resolvedEmployee?.id || resolvedEmployee?.uid || null,
        employeeName: resolvedEmployee?.name || 'Employee',
        employeeEmail: resolvedEmployee?.email || '',
        siteName: siteNameForLog,
        eventType: 'LOCATION_TRACKING_DISABLED',
        anomalyType: 'Location Tracking Disabled',
        severity: 'Medium',
        status: 'Active',
        description: `${reason}. Last known location: ${lastLocText}. (Recorded while offline)`,
        relatedAttendanceId: resolvedAttendanceId,
        recordedAt: new Date().toISOString(),
      });
      await queueOfflineRecord('ActivityLogs', {
        companyId,
        employee_id: resolvedEmployee?.id || null,
        employeeName: resolvedEmployee?.name || 'Employee',
        employeeEmail: resolvedEmployee?.email || '',
        siteName: siteNameForLog,
        action: 'Location Services Turned Off (Interruption Detected)',
        module: 'Offline Sync',
        type: 'Location Interruption',
        status: 'Warning',
        details: `${reason}. Last known location: ${lastLocText}.`,
        recordedAt: new Date().toISOString(),
      });
    } else {
      try {
        await syncEmployeeUserProfile({ ...resolvedEmployee, companyId }).catch(() => {});
        await writeSecurityEvent({
          eventType: 'LOCATION_TRACKING_DISABLED',
          employee: { ...resolvedEmployee, companyId },
          assignment: { ...(resolvedAssignment || {}), companyId },
          coords: {
            latitude: lastLoc?.latitude ?? null,
            longitude: lastLoc?.longitude ?? null,
            accuracy: lastLoc?.accuracy ?? null,
          },
          relatedAttendanceId: resolvedAttendanceId,
          customDescription: `${reason}. Last known location: ${lastLocText}.`,
          extra: {
            reason,
            lastKnownLocation: lastLocText,
            eventStatus: 'Active',
          },
        });
      } catch (err) {
        console.warn('[locationLogService] Failed to log LOCATION_TRACKING_DISABLED:', err?.message);
        await queueOfflineRecord('ai_analysis', {
          companyId,
          employeeId: resolvedEmployee?.id || resolvedEmployee?.uid || null,
          employeeName: resolvedEmployee?.name || 'Employee',
          employeeEmail: resolvedEmployee?.email || '',
          siteName: siteNameForLog,
          eventType: 'LOCATION_TRACKING_DISABLED',
          anomalyType: 'Location Tracking Disabled',
          severity: 'Medium',
          status: 'Active',
          description: `${reason}. Last known location: ${lastLocText}.`,
          recordedAt: new Date().toISOString(),
        });
      }
    }

    if (resolvedEmployee?.id && !String(resolvedEmployee.id).startsWith('emp_current')) {
      updateDoc(doc(db, 'employees', resolvedEmployee.id), {
        gpsDisabled: true,
        locationEnabled: false,
        isLocationTrackingActive: false,
        locationTrackingStatus: 'Location Tracking Disabled',
        locationTrackingReason: reason,
        locationUnavailableSince: new Date().toISOString(),
        lastActive: Date.now(),
      }).catch(() => {});
    }

    return { logged: true, alreadyLogged: false };
  }

  /**
   * Unified handler when employee re-enables phone Location Services / permission.
   */
  async reportLocationRestored({ employee = null } = {}) {
    const session = this.activeSession;
    const resolvedEmployee = session?.employee || employee || null;

    if (this.locationDisabledLoggedForEpisode || this.monitoringStatus.locationUnavailable) {
      this.locationDisabledLoggedForEpisode = false;
      this.emitStatus({
        monitoringActive: Boolean(this.isRecording && session),
        locationUnavailable: false,
        reason: null,
        message: null,
      });

      if (resolvedEmployee?.id && !String(resolvedEmployee.id).startsWith('emp_current')) {
        updateDoc(doc(db, 'employees', resolvedEmployee.id), {
          gpsDisabled: false,
          locationEnabled: true,
          isLocationTrackingActive: Boolean(this.isRecording && session),
          locationTrackingStatus: 'Active',
          locationTrackingReason: null,
          locationUnavailableSince: null,
          lastActive: Date.now(),
        }).catch(() => {});
      }

      // Restart GPS watcher automatically if an active shift session is running
      if (!this.locationWatcher && this.isRecording && this.activeSession) {
        this.startGpsWatcher().catch(() => {});
      }
    }
  }

  /**
   * Detect GPS disabled / location permission revoked during active monitoring (Req 11).
   * Never monitors or logs outside active monitoring period.
   */
  async checkLocationAvailability() {
    if (!this.isRecording || !this.activeSession) return { available: true };

    // Do NOT check or log outside the scheduled monitoring period
    const ended = await this.enforceMonitoringPeriodWindow();
    if (ended) return { available: false, monitoringEnded: true };

    let servicesEnabled = true;
    let permissionStatus = 'granted';
    try {
      servicesEnabled = await Location.hasServicesEnabledAsync();
    } catch (_) {
      servicesEnabled = false;
    }
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      permissionStatus = perm?.status || 'denied';
    } catch (_) {
      permissionStatus = 'denied';
    }

    const unavailable = !servicesEnabled || permissionStatus !== 'granted';
    const session = this.activeSession;
    if (!this.isRecording || !session) return { available: false };
    const { employee, assignment, attendanceId } = session;

    if (unavailable) {
      const reason = !servicesEnabled
        ? 'Location services turned off during active monitoring'
        : 'Location permission disabled during active monitoring';

      await this.reportLocationUnavailable({
        employee,
        assignment,
        attendanceId,
        reason,
      });

      return { available: false, reason };
    }

    await this.reportLocationRestored({ employee });
    return { available: true };
  }

  /**
   * Resolve complete site coordinates and perimeter radius strictly from Firestore Sites
   * or assignment data (no hardcoded fallback coordinates).
   */
  async getResolvedSiteGeofence() {
    if (
      this.cachedSiteGeofence &&
      this.cachedSiteGeofence.fromFirestore &&
      (this.cachedSiteGeofence.lat != null || this.cachedSiteGeofence.polygon)
    ) {
      return this.cachedSiteGeofence;
    }

    const session = this.activeSession;
    if (!session) return null;

    const { site, assignment, employee } = session;
    const companyId = employee?.companyId || assignment?.companyId || 'company_default';

    let name = (
      assignment?.siteName ||
      assignment?.site ||
      site?.name ||
      site?.siteName ||
      employee?.assignedSite ||
      'Assigned Worksite'
    ).toString().trim();
    if (name.includes(',')) {
      name = name.split(',')[0].trim();
    }

    let siteId = site?.id ?? assignment?.siteId ?? employee?.assignedSiteId ?? null;
    let lat = null;
    let lng = null;
    let polygon = site?.polygon ?? null;
    let fromFirestore = false;

    const siteRadiusVal = site?.radius ? parseRadius(site.radius) : (site?.geofenceRadius ? parseRadius(site.geofenceRadius) : 0);
    const empRadiusVal = employee?.geofenceRadius ? parseRadius(employee.geofenceRadius) : 0;
    const asgRadiusVal = (assignment?.geofenceRadius || assignment?.radius) ? parseRadius(assignment.geofenceRadius ?? assignment.radius) : 0;
    let radius = Math.max(asgRadiusVal, siteRadiusVal, empRadiusVal) || 100;

    // 1. Authoritative source: Firestore 'Sites' (and 'sites') filtered by companyId
    try {
      let docs = [];
      const upperSnap = await getDocs(collection(db, 'Sites')).catch(() => null);
      if (upperSnap && !upperSnap.empty) {
        docs = upperSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      }
      const lowerSnap = await getDocs(collection(db, 'sites')).catch(() => null);
      if (lowerSnap && !lowerSnap.empty) {
        docs = [...docs, ...lowerSnap.docs.map(d => ({ id: d.id, ...d.data() }))];
      }

      // Filter to employee's company (including legacy un-tagged docs for company_default)
      docs = docs.filter(d => (d.companyId || 'company_default') === companyId);

      if (docs.length > 0) {
        const targetName = (name || '').trim().toLowerCase();
        const targetId = (siteId || '').toString().trim().toLowerCase();

        const matched =
          docs.find(d => targetId && (d.id || '').toLowerCase() === targetId) ||
          docs.find(d => targetName && (d.name || '').trim().toLowerCase() === targetName) ||
          docs.find(d => {
            const sName = (d.name || '').trim().toLowerCase();
            return targetName && sName && (sName.includes(targetName) || targetName.includes(sName));
          });

        if (matched) {
          lat = matched.lat ?? matched.latitude ?? null;
          lng = matched.lng ?? matched.longitude ?? null;
          const dbRadius = (matched.radius || matched.geofenceRadius) ? parseRadius(matched.radius ?? matched.geofenceRadius) : 0;
          radius = Math.max(asgRadiusVal, dbRadius, empRadiusVal, siteRadiusVal) || 100;
          if (matched.polygon) polygon = matched.polygon;
          siteId = matched.id || siteId;
          name = matched.name || name;
          fromFirestore = true;
        }
      }
    } catch (err) {
      console.warn('[locationLogService] Site lookup warning:', err?.message);
    }

    // 2. Direct coordinates on site or assignment object from Firestore
    if (lat == null || lng == null) {
      const candidateLat = site?.lat ?? site?.latitude ?? assignment?.latitude ?? assignment?.lat ?? null;
      const candidateLng = site?.lng ?? site?.longitude ?? assignment?.longitude ?? assignment?.lng ?? null;
      if (candidateLat != null && candidateLng != null && !isNaN(Number(candidateLat)) && !isNaN(Number(candidateLng))) {
        lat = Number(candidateLat);
        lng = Number(candidateLng);
      }
    }

    if (lat == null && lng == null && !polygon) {
      return null;
    }

    this.cachedSiteGeofence = {
      id: siteId,
      name,
      lat: lat != null ? Number(lat) : null,
      lng: lng != null ? Number(lng) : null,
      latitude: lat != null ? Number(lat) : null,
      longitude: lng != null ? Number(lng) : null,
      radius,
      polygon,
      fromFirestore,
    };

    return this.cachedSiteGeofence;
  }

  /**
   * Continuous shift monitoring: evaluates geofence breach for Fixed Site Employees,
   * and feeds GPS ticks into travelMonitorService for Mobile Field Employees.
   */
  async checkGeofenceBreach({ latitude, longitude, accuracy = null, speed = 0 }) {
    if (!this.isRecording || !this.activeSession) return null;
    if (latitude == null || longitude == null || isNaN(latitude) || isNaN(longitude)) return null;

    // Stop if scheduled shift monitoring period has ended (Requirement 10)
    if (await this.enforceMonitoringPeriodWindow()) {
      return null;
    }

    this.lastKnownCoords = { latitude: Number(latitude), longitude: Number(longitude), accuracy };
    this.currentSpeedMs = Number(speed) || 0;

    const session = this.activeSession;
    if (!this.isRecording || !session) return null;
    const { employee, assignment, attendanceId } = session;
    const companyId = employee?.companyId || assignment?.companyId || 'company_default';

    const isFieldEmp = isMobileFieldEmployee(employee, assignment, session.assignedSitesList);

    // For Mobile Field Employees: NEVER trigger Geofence Boundary Violation anomalies; delegate to travelMonitorService
    if (isFieldEmp) {
      await travelMonitorService.processLocation({ latitude, longitude, accuracy });
      return null;
    }

    const siteGeofence = await this.getResolvedSiteGeofence();
    if (!siteGeofence || (siteGeofence.lat == null && !siteGeofence.polygon)) {
      return null;
    }

    const accuracyMargin = Math.min(Math.max(Number(accuracy) || 0, 0), 40);
    const effectiveSiteGeofence = {
      ...siteGeofence,
      radius: (siteGeofence.radius || 100) + accuracyMargin,
    };

    const geoResult = evaluateGeofence(Number(latitude), Number(longitude), effectiveSiteGeofence);

    if (!geoResult.inside) {
      const rawDistance = geoResult.distanceToBoundary > 0
        ? geoResult.distanceToBoundary
        : (geoResult.distanceToCenter || 0);
      const distMeters = Math.max(1, Math.round(rawDistance));

      const now = Date.now();
      const wasAlreadyOut = this.lastOutOfFenceState;
      const shouldTriggerAnomaly = (now - this.lastGeofenceAlertTime) > ALERT_COOLDOWN_MS;

      if (shouldTriggerAnomaly) {
        this.lastGeofenceAlertTime = now;
        this.lastOutOfFenceState = true;

        try {
          await writeSecurityEvent({
            eventType: 'UNAUTHORIZED_LOCATION',
            employee: {
              ...employee,
              companyId,
              workType: employee?.workType || 'Fixed Site Employee',
              employeeType: employee?.employeeType || 'Fixed Site Employee',
            },
            assignment: {
              ...(assignment || {}),
              companyId,
              siteId: siteGeofence.id,
              siteName: siteGeofence.name,
            },
            coords: {
              latitude: Number(latitude),
              longitude: Number(longitude),
              accuracy: accuracy !== null ? Number(accuracy) : null,
            },
            relatedAttendanceId: attendanceId || null,
            extra: { distance: distMeters },
          });
        } catch (err) {
          console.warn('[locationLogService] Error triggering anomaly alert:', err?.message);
        }
      }

      if (!wasAlreadyOut) {
        this.lastOutOfFenceState = true;
        const empId = employee?.id || employee?.uid;
        if (empId && !String(empId).startsWith('emp_current')) {
          await updateDoc(doc(db, 'employees', empId), {
            geofenceStatus: 'Outside Assigned Site',
            inFence: false,
            lastOutOfFenceDistance: distMeters,
            lastOutOfFenceAt: serverTimestamp(),
            lat: Number(latitude),
            lng: Number(longitude),
            latitude: Number(latitude),
            longitude: Number(longitude),
            lastActive: Date.now(),
          }).catch(() => {});
        }

        if (attendanceId) {
          const attPatch = {
            inFence: false,
            status: 'Flagged',
            lastOutOfFenceDistance: distMeters,
            lastOutOfFenceAt: serverTimestamp(),
          };
          await updateDoc(doc(db, 'Attendance', attendanceId), attPatch).catch(() => {});
          await updateDoc(doc(db, 'attendance', attendanceId), attPatch).catch(() => {});
        }
      }

      return { breached: true, distance: distMeters, site: siteGeofence };
    } else {
      if (this.lastOutOfFenceState || !this.hasConfirmedInsideOnce) {
        this.lastOutOfFenceState = false;
        this.hasConfirmedInsideOnce = true;

        const empId = employee?.id || employee?.uid;
        if (empId && !String(empId).startsWith('emp_current')) {
          await updateDoc(doc(db, 'employees', empId), {
            geofenceStatus: 'Inside Assigned Site',
            inFence: true,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }

        if (attendanceId) {
          const attPatch = { inFence: true, status: 'On Site' };
          await updateDoc(doc(db, 'Attendance', attendanceId), attPatch).catch(() => {});
          await updateDoc(doc(db, 'attendance', attendanceId), attPatch).catch(() => {});
        }
      }

      return { breached: false, distance: 0, site: siteGeofence };
    }
  }

  async onLocationUpdate(coords) {
    if (!this.isRecording || !this.activeSession || !coords) return;
    const lat = coords.latitude ?? coords.lat;
    const lng = coords.longitude ?? coords.lng;
    const accuracy = coords.accuracy ?? null;
    const speed = coords.speed ?? 0;

    if (lat != null && lng != null) {
      await this.checkGeofenceBreach({ latitude: lat, longitude: lng, accuracy, speed });
    }
  }

  async saveLocationLogEntry({
    employee,
    site,
    assignment,
    attendanceId,
    latitude,
    longitude,
    accuracy = null,
    speed = 0,
    trigger = 'check_in',
  }) {
    if (latitude == null || longitude == null || isNaN(latitude) || isNaN(longitude)) {
      return null;
    }

    try {
      await ensureAuthenticatedSession();
    } catch (_) {}

    const companyId = employee?.companyId || assignment?.companyId || 'company_default';
    const empId = employee?.id || employee?.uid || employee?.employeeId || null;
    const empName = employee?.name || employee?.employeeName || 'Employee';
    const empEmail = employee?.email || employee?.employeeEmail || '';
    const siteId = site?.id || assignment?.siteId || null;
    const siteName = site?.name || site?.siteName || assignment?.siteName || assignment?.site || 'Assigned Worksite';

    this.lastKnownCoords = { latitude: Number(latitude), longitude: Number(longitude), accuracy };
    this.currentSpeedMs = Number(speed) || 0;

    const actionText = trigger === 'check_in'
      ? 'Check-In Location Captured'
      : 'Continuous Shift GPS Telemetry Logged';

    const eventText = trigger === 'check_in'
      ? 'Check-In Location'
      : 'Shift GPS Telemetry';

    const logData = {
      companyId,
      employee_id: empId,
      employeeId: empId,
      employeeName: empName,
      employeeEmail: empEmail,
      site_id: siteId,
      siteId: siteId,
      siteName: siteName,
      site: siteName,
      attendanceId: attendanceId || null,
      latitude: Number(latitude),
      longitude: Number(longitude),
      lat: Number(latitude),
      lng: Number(longitude),
      accuracy: accuracy !== null && !isNaN(accuracy) ? Number(accuracy) : null,
      speed: speed !== null && !isNaN(speed) ? Number(speed) : 0,
      trigger,
      action: actionText,
      event: eventText,
      trackingType: 'location_log',
      recordedAt: new Date().toISOString(),
      timestamp: serverTimestamp(),
      createdAt: serverTimestamp(),
    };

    let isOfflineForSave = false;
    try {
      const net = await Network.getNetworkStateAsync();
      if (net && (net.isConnected === false || net.isInternetReachable === false)) {
        isOfflineForSave = true;
      }
    } catch (_) {}

    if (isOfflineForSave) {
      await queueOfflineRecord('tracking_logs', {
        ...logData,
        empId,
        empName,
        module: 'Offline Sync',
        action: `${actionText} (Offline)`,
        timestamp: Date.now(),
        createdAt: Date.now(),
      });
      return logData;
    }

    try {
      await addDoc(collection(db, 'LocationLogs'), logData).catch(() => {});
      await addDoc(collection(db, 'location_logs'), logData).catch(() => {});
      await addDoc(collection(db, 'tracking_logs'), {
        ...logData,
        empId,
        empName,
      }).catch(async () => {
        await queueOfflineRecord('tracking_logs', {
          ...logData,
          empId,
          empName,
          module: 'Offline Sync',
          action: `${actionText} (Offline)`,
          timestamp: Date.now(),
          createdAt: Date.now(),
        });
      });

      if (empId && !String(empId).startsWith('emp_current')) {
        await updateDoc(doc(db, 'employees', empId), {
          lat: Number(latitude),
          lng: Number(longitude),
          latitude: Number(latitude),
          longitude: Number(longitude),
          speed: Number(speed) || 0,
          locationTrackingStatus: 'Active',
          lastActive: Date.now(),
          lastLocationUpdate: serverTimestamp(),
        }).catch(() => {});
      }

      this.lastSavedLogTime = Date.now();
      return logData;
    } catch (err) {
      console.warn('[locationLogService] Error saving location log entry:', err?.message);
      return null;
    }
  }

  async captureAndSaveCurrentLocation({
    employee,
    site,
    assignment,
    attendanceId,
    trigger = 'check_in',
    coords = null,
  }) {
    if (trigger !== 'check_in') {
      const avail = await this.checkLocationAvailability();
      if (!avail.available) return null;
    }

    let lat = coords?.latitude ?? coords?.lat;
    let lng = coords?.longitude ?? coords?.lng;
    let accuracy = coords?.accuracy ?? null;
    let speed = coords?.speed ?? 0;

    if (lat == null || lng == null) {
      try {
        const servicesEnabled = await Location.hasServicesEnabledAsync();
        const { status } = await Location.getForegroundPermissionsAsync();
        if (!servicesEnabled || status !== 'granted') {
          await this.checkLocationAvailability();
          return null;
        }
        const loc = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (loc?.coords) {
          lat = loc.coords.latitude;
          lng = loc.coords.longitude;
          accuracy = loc.coords.accuracy;
          speed = loc.coords.speed || 0;
        }
      } catch (e) {
        console.warn('[locationLogService] Failed to acquire GPS location:', e?.message);
        await this.checkLocationAvailability();
        return null;
      }
    }

    if (lat != null && lng != null) {
      const saved = await this.saveLocationLogEntry({
        employee,
        site,
        assignment,
        attendanceId,
        latitude: lat,
        longitude: lng,
        accuracy,
        speed,
        trigger,
      });

      await this.checkGeofenceBreach({
        latitude: lat,
        longitude: lng,
        accuracy,
        speed,
      });

      return saved;
    }

    return null;
  }

  async startGpsWatcher() {
    if (!this.isRecording || !this.activeSession) return;
    if (this.locationWatcher) {
      try { this.locationWatcher.remove(); } catch (_) {}
      this.locationWatcher = null;
    }

    const syncIntervalSec = Math.min(
      300,
      Math.max(10, Number(this.activeSession.assignment?.locationSyncInterval) || 30)
    );

    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      const { status } = await Location.getForegroundPermissionsAsync();
      if (!servicesEnabled || status !== 'granted') {
        await this.checkLocationAvailability();
        return;
      }

      this.locationWatcher = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: syncIntervalSec * 1000,
          distanceInterval: 15,
        },
        async (loc) => {
          try {
            if (!this.isRecording || !this.activeSession || !loc?.coords) return;
            if (await this.enforceMonitoringPeriodWindow()) return;
            if (!this.isRecording || !this.activeSession) return;

            const { latitude, longitude, accuracy, speed } = loc.coords;
            this.currentSpeedMs = Number(speed) || 0;
            this.lastKnownCoords = { latitude, longitude, accuracy };

            if (this.monitoringStatus.locationUnavailable) {
              this.locationDisabledLoggedForEpisode = false;
              this.emitStatus({
                monitoringActive: true,
                locationUnavailable: false,
                reason: null,
                message: null,
              });
            } else {
              this.emitStatus({ monitoringActive: true });
            }

            await this.checkGeofenceBreach({ latitude, longitude, accuracy, speed });

            const session = this.activeSession;
            if (!this.isRecording || !session) return;

            if (Date.now() - this.lastSavedLogTime > Math.max(syncIntervalSec * 1000, 120 * 1000)) {
              await this.saveLocationLogEntry({
                employee: session.employee,
                site: session.site,
                assignment: session.assignment,
                attendanceId: session.attendanceId,
                latitude,
                longitude,
                accuracy,
                speed,
                trigger: 'live_tracking_shift',
              });
            }
          } catch (watchErr) {
            console.warn('[locationLogService] watchPosition callback notice:', watchErr?.message);
          }
        },
        (watchErrorReason) => {
          console.warn('[locationLogService] watchPosition provider error:', watchErrorReason);
          this.checkLocationAvailability().catch(() => {});
        }
      );
    } catch (err) {
      console.warn('[locationLogService] Failed to start Location.watchPositionAsync:', err?.message);
      await this.checkLocationAvailability();
    }
  }

  async startPeriodicLogging({ employee, site, assignment, assignedSitesList = [], attendanceId, initialSiteVisits = null }) {
    await this.stopPeriodicLogging({ silent: true });

    // Requirement 10: Do not start active location monitoring if scheduled shift has already ended
    const shiftStr = resolveShift(assignment, employee);
    const endCheck = isScheduledShiftEnded(shiftStr);
    if (endCheck.ended) {
      this.emitStatus({
        monitoringActive: false,
        monitoringEnded: true,
        checkedOut: false,
        trackingOffReason: 'shift_ended',
        shiftEndStr: endCheck.shiftEndStr,
        locationUnavailable: false,
        reason: null,
        message: null,
      });
      if (employee?.id && !String(employee.id).startsWith('emp_current')) {
        updateDoc(doc(db, 'employees', employee.id), {
          isLocationTrackingActive: false,
          locationTrackingStatus: 'Off (Shift Ended)',
          locationTrackingReason: `Location tracking automatically turned off after scheduled shift end (${endCheck.shiftEndStr || 'Scheduled End'})`,
          locationTrackingStoppedAt: new Date().toISOString(),
          locationUnavailableSince: null,
          speed: 0,
          lastActive: Date.now(),
        }).catch(() => {});
      }
      await stopBackgroundMonitoring().catch(() => {});
      return;
    }

    this.activeSession = {
      employee,
      site,
      assignment,
      assignedSitesList,
      attendanceId,
      startedAt: Date.now(),
    };
    this.isRecording = true;
    this.cachedSiteGeofence = null;
    this.lastGeofenceAlertTime = 0;
    this.lastOutOfFenceState = false;
    this.hasConfirmedInsideOnce = false;
    this.locationDisabledLoggedForEpisode = false;

    this.emitStatus({
      monitoringActive: true,
      monitoringEnded: false,
      checkedOut: false,
      trackingOffReason: null,
      shiftEndStr: endCheck.shiftEndStr,
      locationUnavailable: false,
      reason: null,
      message: null,
    });

    if (employee?.id && !String(employee.id).startsWith('emp_current')) {
      updateDoc(doc(db, 'employees', employee.id), {
        isLocationTrackingActive: true,
        locationTrackingStatus: 'Active',
        locationTrackingReason: null,
        locationTrackingStoppedAt: null,
        lastActive: Date.now(),
      }).catch(() => {});
    }

    // Automatically turn off location tracking at the exact scheduled shift end time
    this.scheduleShiftEndAutoStop(endCheck.shiftEndDt, endCheck.shiftEndStr);

    await this.getResolvedSiteGeofence();

    // Start Site Visit Verification & Travel Time monitor
    await travelMonitorService.start({
      employee,
      assignment,
      assignedSitesList,
      attendanceId,
      initialSiteVisits,
    });

    try {
      await AsyncStorage.setItem(
        ASG_LOG_SESSION_KEY,
        JSON.stringify({
          employeeId: employee?.id,
          siteId: site?.id,
          attendanceId,
          startedAt: Date.now(),
        })
      );
    } catch (_) {}

    await this.checkLocationAvailability();
    await this.startGpsWatcher();

    // Fast lightweight GPS-enabled health poll (5s) so turning off Location is caught immediately
    if (this.locationHealthIntervalId) {
      clearInterval(this.locationHealthIntervalId);
    }
    this.locationHealthIntervalId = setInterval(() => {
      if (!this.isRecording || !this.activeSession) return;
      this.checkLocationAvailability().catch(() => {});
    }, LOCATION_HEALTH_POLL_MS);

    this.intervalId = setInterval(async () => {
      try {
        if (!this.isRecording || !this.activeSession) return;

        // Requirement 10: Stop automatically once monitoring window ends
        if (await this.enforceMonitoringPeriodWindow()) return;
        if (!this.isRecording || !this.activeSession) return;

        // Requirement 11: Check GPS / location permission health
        const avail = await this.checkLocationAvailability();
        if (!avail.available) return;

        const session = this.activeSession;
        if (!this.isRecording || !session) return;

        await this.captureAndSaveCurrentLocation({
          employee: session.employee,
          site: session.site,
          assignment: session.assignment,
          attendanceId: session.attendanceId,
          trigger: 'periodic_shift_check',
        });

        // Also check travel timeout on every periodic tick (even if phone is stationary)
        await travelMonitorService.checkTravelTimeout(this.lastKnownCoords).catch(() => {});
      } catch (tickErr) {
        console.warn('[locationLogService] periodic check notice:', tickErr?.message);
      }
    }, PERIODIC_TIMER_MS);
  }

  async stopPeriodicLogging({
    monitoringEnded = false,
    checkedOut = false,
    shiftEndStr = null,
    employee = null,
    reason = null,
    silent = false,
  } = {}) {
    const prevSession = this.activeSession;
    const hadActiveSession = Boolean(this.isRecording || prevSession || this.locationWatcher || this.intervalId);
    const targetEmp = employee || prevSession?.employee || null;
    const targetAsg = prevSession?.assignment || null;
    const targetSite = prevSession?.site || null;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.locationHealthIntervalId) {
      clearInterval(this.locationHealthIntervalId);
      this.locationHealthIntervalId = null;
    }

    if (this.shiftEndTimeoutId) {
      clearTimeout(this.shiftEndTimeoutId);
      this.shiftEndTimeoutId = null;
    }

    if (this.locationWatcher) {
      try {
        if (typeof this.locationWatcher.remove === 'function') {
          this.locationWatcher.remove();
        }
      } catch (_) {}
      this.locationWatcher = null;
    }

    this.activeSession = null;
    this.isRecording = false;
    this.cachedSiteGeofence = null;
    this.lastOutOfFenceState = false;
    this.locationDisabledLoggedForEpisode = false;
    this.currentSpeedMs = 0;

    travelMonitorService.stop();
    await stopBackgroundMonitoring().catch(() => {});

    const effectiveShiftEnd = shiftEndStr || this.monitoringStatus.shiftEndStr || null;
    const trackingOffReason = checkedOut
      ? 'checked_out'
      : (monitoringEnded ? 'shift_ended' : (reason || (silent ? null : 'stopped')));

    this.emitStatus({
      monitoringActive: false,
      monitoringEnded: Boolean(monitoringEnded),
      checkedOut: Boolean(checkedOut),
      trackingOffReason,
      shiftEndStr: effectiveShiftEnd,
      locationUnavailable: false,
      reason: null,
      message: null,
    });

    // Persist explicit tracking-off state to Firestore when stopping on Check-Out or Shift End
    if (!silent && (checkedOut || monitoringEnded || hadActiveSession) && targetEmp?.id && !String(targetEmp.id).startsWith('emp_current')) {
      const trackingStatusLabel = checkedOut
        ? 'Off (Checked Out)'
        : (monitoringEnded ? 'Off (Shift Ended)' : 'Off');
      const trackingReasonText = checkedOut
        ? 'Location tracking automatically turned off after check-out'
        : (monitoringEnded
          ? `Location tracking automatically turned off at shift end (${effectiveShiftEnd || 'Scheduled End'})`
          : 'Location tracking turned off');

      updateDoc(doc(db, 'employees', targetEmp.id), {
        isLocationTrackingActive: false,
        locationTrackingStatus: trackingStatusLabel,
        locationTrackingReason: trackingReasonText,
        locationTrackingStoppedAt: new Date().toISOString(),
        locationUnavailableSince: null,
        speed: 0,
        lastActive: Date.now(),
      }).catch(() => {});

      if (monitoringEnded && hadActiveSession) {
        const companyId = targetEmp?.companyId || targetAsg?.companyId || 'company_default';
        addDoc(collection(db, 'ActivityLogs'), {
          companyId,
          employee_id: targetEmp.id,
          employeeName: targetEmp.name || 'Employee',
          site_id: targetSite?.id || targetAsg?.siteId || null,
          siteName: targetSite?.name || targetAsg?.siteName || targetAsg?.site || targetEmp.assignedSite || 'Assigned Worksite',
          action: 'Location Tracking Automatically Turned Off',
          type: 'Location',
          status: 'Normal',
          details: `Shift ended (${effectiveShiftEnd || 'Scheduled End'}) — GPS location tracking stopped automatically`,
          timestamp: serverTimestamp(),
        }).catch(() => {});
      }
    }

    try {
      await AsyncStorage.removeItem(ASG_LOG_SESSION_KEY);
    } catch (_) {}
  }

  isPeriodicLoggingActive() {
    return this.isRecording && (this.intervalId !== null || this.locationWatcher !== null);
  }

  isTrackingRequired() {
    return this.isPeriodicLoggingActive();
  }
}

const locationLogService = new LocationLogService();

try {
  subscribeToLogout(() => {
    locationLogService.stopPeriodicLogging();
  });
} catch (_) {}

export default locationLogService;
