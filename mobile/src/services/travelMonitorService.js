// ──────────────────────────────────────────────────────────────────────────
// travelMonitorService.js
//
// Site Visit Verification ("Arrived" & "Departure") + Travel Time Monitor:
//  1. Geofence Validation – employees can only mark Arrived or Departure when
//     physically inside the assigned site's geofence (with non-mocked GPS).
//  2. Travel Time Monitoring – tracks origin -> next unvisited site using
//     configured estimatedTravelTimeMinutes + travelGracePeriodMinutes;
//     triggers TRAVEL_TIME_EXCEEDED ONLY when the allowed window is exceeded.
//  3. Site Visit Verification – Arrived & Departure taps confirm verified
//     physical visits and persist across restarts (AsyncStorage + Firestore).
//  4. Incomplete Site Detection – evaluates visited vs unvisited assigned
//     sites at check-out so Admin receives instant alerts & unvisited site logs.
// ──────────────────────────────────────────────────────────────────────────
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  db,
  collection,
  addDoc,
  doc,
  setDoc,
  updateDoc,
  serverTimestamp,
  ensureAuthenticatedSession,
  syncEmployeeUserProfile,
} from '../firebase';
import { evaluateGeofence, parseRadius } from '../utils/geo';
import { writeSecurityEvent } from './securityLogger';

const SITE_VISITS_STORAGE_PREFIX = '@subai_site_visits_';

/**
 * Normalize a site object or site name into a consistent lookup key.
 */
export function normalizeSiteKey(siteOrName) {
  if (!siteOrName) return '';
  if (typeof siteOrName === 'string') {
    return siteOrName.trim().toLowerCase();
  }
  const name = (siteOrName.name || siteOrName.siteName || siteOrName.site || '').toString().trim().toLowerCase();
  if (name) return name;
  const id = (siteOrName.id || siteOrName.siteId || '').toString().trim().toLowerCase();
  return id;
}

/**
 * Pure geofence & state validation for tapping "Mark Arrived" or "Mark Departure & Complete".
 * Exported for deterministic unit testing.
 */
export function validateSiteVisitAction({
  action = 'arrive', // 'arrive' | 'depart'
  site,
  coords,
  currentVisit = null,
  isCheckedIn = true,
}) {
  if (!isCheckedIn) {
    return {
      allowed: false,
      code: 'NOT_CHECKED_IN',
      reason: 'Please Check In first before recording site arrival or departure.',
      distanceMeters: null,
      radiusMeters: null,
    };
  }

  if (!site) {
    return {
      allowed: false,
      code: 'MISSING_SITE',
      reason: 'Assigned site details could not be found.',
      distanceMeters: null,
      radiusMeters: null,
    };
  }

  const visitStatus = String(currentVisit?.status || 'Pending');
  if (action === 'arrive') {
    if (visitStatus === 'Completed') {
      return {
        allowed: false,
        code: 'ALREADY_COMPLETED',
        reason: `${site.name || site.siteName || 'This site'} is already marked Completed.`,
        distanceMeters: 0,
        radiusMeters: parseRadius(site.radius ?? site.geofenceRadius ?? 100),
      };
    }
    if (visitStatus === 'Arrived') {
      return {
        allowed: false,
        code: 'ALREADY_ARRIVED',
        reason: `You already marked Arrived at ${site.name || site.siteName || 'this site'}. Tap Departure once finished.`,
        distanceMeters: 0,
        radiusMeters: parseRadius(site.radius ?? site.geofenceRadius ?? 100),
      };
    }
  } else if (action === 'depart') {
    if (visitStatus === 'Completed') {
      return {
        allowed: false,
        code: 'ALREADY_COMPLETED',
        reason: `${site.name || site.siteName || 'This site'} is already completed.`,
        distanceMeters: 0,
        radiusMeters: parseRadius(site.radius ?? site.geofenceRadius ?? 100),
      };
    }
    if (visitStatus !== 'Arrived') {
      return {
        allowed: false,
        code: 'NOT_ARRIVED_YET',
        reason: `Please tap "Mark Arrived" at ${site.name || site.siteName || 'this site'} before marking Departure.`,
        distanceMeters: null,
        radiusMeters: parseRadius(site.radius ?? site.geofenceRadius ?? 100),
      };
    }
  }

  if (!coords || coords.latitude == null || coords.longitude == null || isNaN(Number(coords.latitude)) || isNaN(Number(coords.longitude))) {
    return {
      allowed: false,
      code: 'NO_GPS',
      reason: 'Unable to acquire your current GPS location. Ensure Location Services are enabled and try again.',
      distanceMeters: null,
      radiusMeters: null,
    };
  }

  if (coords.mocked === true) {
    return {
      allowed: false,
      code: 'MOCK_GPS',
      reason: 'Mock / simulated GPS detected. Disable mock location apps to verify your site visit.',
      distanceMeters: null,
      radiusMeters: null,
    };
  }

  const lat = site.lat ?? site.latitude ?? null;
  const lng = site.lng ?? site.longitude ?? null;
  const polygon = site.polygon || null;
  const baseRadius = parseRadius(site.radius ?? site.geofenceRadius ?? 100);

  if ((lat == null || lng == null || isNaN(Number(lat)) || isNaN(Number(lng))) && !polygon) {
    return {
      allowed: false,
      code: 'NO_SITE_COORDS',
      reason: `No geofence coordinates are configured for ${site.name || site.siteName || 'this site'}. Contact your administrator.`,
      distanceMeters: null,
      radiusMeters: baseRadius,
    };
  }

  // Requirement 7D: Strict designated geofence validation — no +40m accuracy grace buffer
  // so employees can ONLY mark Arrived/Departure when physically inside the designated geofence radius
  const geo = evaluateGeofence(Number(coords.latitude), Number(coords.longitude), {
    ...site,
    lat: lat != null ? Number(lat) : null,
    lng: lng != null ? Number(lng) : null,
    radius: baseRadius,
    polygon,
  });

  if (!geo.inside) {
    const distOutside = Math.max(1, Math.round(geo.distanceToBoundary || geo.distanceToCenter || 0));
    const actionLabel = action === 'depart' ? 'mark Departure / Complete' : 'mark Arrived';
    return {
      allowed: false,
      code: 'OUTSIDE_GEOFENCE',
      reason: `You must be physically inside ${site.name || site.siteName || 'the assigned site'}'s geofence (${baseRadius}m radius) to ${actionLabel}. You are currently ${distOutside}m outside the boundary.`,
      distanceMeters: distOutside,
      distanceToCenter: Math.round(geo.distanceToCenter || 0),
      radiusMeters: baseRadius,
    };
  }

  return {
    allowed: true,
    code: 'VERIFIED_INSIDE_GEOFENCE',
    reason: null,
    distanceMeters: 0,
    distanceToCenter: Math.round(geo.distanceToCenter || 0),
    radiusMeters: baseRadius,
  };
}

/**
 * Pure audit helper that evaluates which assigned sites were completed, arrived-only, or unvisited.
 * Exported for deterministic unit testing and Check-Out verification.
 */
export function evaluateSiteVisitCompletion({ destinations = [], siteVisits = {} }) {
  const list = Array.isArray(destinations) ? destinations : [];
  const visitsMap = siteVisits && typeof siteVisits === 'object' ? siteVisits : {};

  const assignedSiteNames = [];
  const visitedSites = [];
  const completedSites = [];
  const arrivedNotDepartedSites = [];
  const unvisitedSites = [];
  const incompleteSites = [];
  const siteVisitDetails = [];

  list.forEach((dest, idx) => {
    const siteName = (dest?.name || dest?.siteName || dest?.site || `Site ${idx + 1}`).toString().trim();
    const key = normalizeSiteKey(dest);
    const v = visitsMap[key] || visitsMap[siteName.toLowerCase()] || null;
    const status = String(v?.status || 'Pending');

    assignedSiteNames.push(siteName);

    if (status === 'Completed') {
      visitedSites.push(siteName);
      completedSites.push(siteName);
    } else if (status === 'Arrived') {
      visitedSites.push(siteName);
      arrivedNotDepartedSites.push(siteName);
      incompleteSites.push(siteName);
    } else {
      unvisitedSites.push(siteName);
      incompleteSites.push(siteName);
    }

    siteVisitDetails.push({
      order: dest?.order || idx + 1,
      siteId: dest?.id || dest?.siteId || null,
      siteName,
      status,
      verifiedByGeofence: Boolean(v?.verifiedByGeofence),
      arrivedAt: v?.arrivedAt || null,
      departedAt: v?.departedAt || null,
      dwellMinutes: v?.dwellMinutes ?? null,
      arrivedLat: v?.arrivedCoords?.latitude ?? null,
      arrivedLng: v?.arrivedCoords?.longitude ?? null,
      departedLat: v?.departedCoords?.latitude ?? null,
      departedLng: v?.departedCoords?.longitude ?? null,
    });
  });

  const totalAssigned = assignedSiteNames.length;
  const visitedCount = visitedSites.length;
  const completedCount = completedSites.length;
  const unvisitedCount = unvisitedSites.length;
  const allCompleted = totalAssigned > 0 && incompleteSites.length === 0;
  const hasIncompleteVisits = totalAssigned > 0 && incompleteSites.length > 0;

  const parts = [];
  if (unvisitedSites.length > 0) {
    parts.push(`Unvisited: ${unvisitedSites.join(', ')}`);
  }
  if (arrivedNotDepartedSites.length > 0) {
    parts.push(`No Departure Logged: ${arrivedNotDepartedSites.join(', ')}`);
  }

  const summaryMessage = totalAssigned === 0
    ? 'No assigned sites'
    : allCompleted
      ? `All ${totalAssigned}/${totalAssigned} assigned site(s) verified & completed.`
      : `${completedCount}/${totalAssigned} assigned site(s) completed (${parts.join(' | ')}).`;

  return {
    totalAssigned,
    assignedSiteNames,
    visitedSites,
    completedSites,
    arrivedNotDepartedSites,
    unvisitedSites,
    incompleteSites,
    visitedCount,
    completedCount,
    unvisitedCount,
    allCompleted,
    hasIncompleteVisits,
    summaryMessage,
    siteVisitDetails,
  };
}

/**
 * Pure travel window evaluator (exported for deterministic unit testing).
 */
export function evaluateTravelWindow({
  departureTimeMs,
  nowMs = Date.now(),
  estimatedTravelMinutes = 30,
  gracePeriodMinutes = 10,
  arrived = false,
}) {
  const estMins = Math.max(1, Number(estimatedTravelMinutes) || 30);
  const graceMins = Math.max(0, Number(gracePeriodMinutes) || 0);
  const allowedWindowMinutes = estMins + graceMins;

  if (!departureTimeMs || !Number.isFinite(departureTimeMs)) {
    return {
      travelStatus: arrived ? 'Arrived' : 'Idle',
      elapsedMinutes: 0,
      allowedWindowMinutes,
      expectedArrivalMs: null,
      deadlineArrivalMs: null,
      inGracePeriod: false,
      exceeded: false,
      exceededMinutes: 0,
      suppressAnomaly: false,
    };
  }

  const expectedArrivalMs = departureTimeMs + estMins * 60 * 1000;
  const deadlineArrivalMs = departureTimeMs + allowedWindowMinutes * 60 * 1000;
  const elapsedMinutes = Math.max(0, Math.round((nowMs - departureTimeMs) / 60000));

  if (arrived) {
    return {
      travelStatus: 'Arrived',
      elapsedMinutes,
      allowedWindowMinutes,
      expectedArrivalMs,
      deadlineArrivalMs,
      inGracePeriod: false,
      exceeded: false,
      exceededMinutes: 0,
      suppressAnomaly: false,
    };
  }

  if (nowMs <= expectedArrivalMs) {
    return {
      travelStatus: 'In Transit',
      elapsedMinutes,
      allowedWindowMinutes,
      expectedArrivalMs,
      deadlineArrivalMs,
      inGracePeriod: false,
      exceeded: false,
      exceededMinutes: 0,
      suppressAnomaly: true,
    };
  }

  if (nowMs <= deadlineArrivalMs) {
    return {
      travelStatus: 'In Transit',
      elapsedMinutes,
      allowedWindowMinutes,
      expectedArrivalMs,
      deadlineArrivalMs,
      inGracePeriod: true,
      exceeded: false,
      exceededMinutes: 0,
      suppressAnomaly: true,
    };
  }

  const exceededMinutes = Math.max(1, Math.round((nowMs - deadlineArrivalMs) / 60000));
  return {
    travelStatus: 'Exceeded',
    elapsedMinutes,
    allowedWindowMinutes,
    expectedArrivalMs,
    deadlineArrivalMs,
    inGracePeriod: false,
    exceeded: true,
    exceededMinutes,
    suppressAnomaly: false,
  };
}

class TravelMonitorService {
  constructor() {
    this.active = false;
    this.isMobileField = false;
    this.employee = null;
    this.assignment = null;
    this.attendanceId = null;
    this.destinations = [];
    this.siteVisits = {}; // key -> visit object
    this.currentDestIndex = 0;
    this.previousDestination = null;
    this.departureTimeMs = null;
    this.actualArrivalTimeMs = null;
    this.travelStatus = 'Idle';
    this.exceededLoggedForLeg = new Set();
    this.visitedDestinations = [];
    this.lastKnownCoords = null;
    this.listeners = new Set();
    this.lastState = this.getSnapshot();
  }

  subscribe(callback) {
    if (typeof callback === 'function') {
      this.listeners.add(callback);
      try { callback(this.getSnapshot()); } catch (_) {}
    }
    return () => this.listeners.delete(callback);
  }

  emit() {
    this.lastState = this.getSnapshot();
    this.listeners.forEach((cb) => {
      try { cb(this.lastState); } catch (_) {}
    });
  }

  getStorageKey() {
    if (!this.attendanceId) return null;
    return `${SITE_VISITS_STORAGE_PREFIX}${this.attendanceId}`;
  }

  async persistVisitsLocally() {
    const key = this.getStorageKey();
    if (!key) return;
    try {
      await AsyncStorage.setItem(key, JSON.stringify({
        attendanceId: this.attendanceId,
        siteVisits: this.siteVisits,
        currentDestIndex: this.currentDestIndex,
        previousDestination: this.previousDestination,
        departureTimeMs: this.departureTimeMs,
        travelStatus: this.travelStatus,
        updatedAt: Date.now(),
      }));
    } catch (_) {}
  }

  async hydrateVisitsLocally(attendanceId, initialSiteVisits = null) {
    const hydrated = {};
    if (Array.isArray(initialSiteVisits)) {
      initialSiteVisits.forEach((v) => {
        const k = normalizeSiteKey(v?.siteName || v?.siteId);
        if (k) hydrated[k] = v;
      });
    }
    if (attendanceId) {
      try {
        const raw = await AsyncStorage.getItem(`${SITE_VISITS_STORAGE_PREFIX}${attendanceId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.siteVisits && typeof parsed.siteVisits === 'object') {
            Object.entries(parsed.siteVisits).forEach(([k, v]) => {
              hydrated[k] = v;
            });
          }
          if (typeof parsed?.departureTimeMs === 'number') {
            this.departureTimeMs = parsed.departureTimeMs;
          }
          if (parsed?.previousDestination) {
            this.previousDestination = parsed.previousDestination;
          }
          if (parsed?.travelStatus) {
            this.travelStatus = parsed.travelStatus;
          }
          if (typeof parsed?.currentDestIndex === 'number') {
            this.currentDestIndex = parsed.currentDestIndex;
          }
        }
      } catch (_) {}
    }
    return hydrated;
  }

  getCurrentTargetDestination() {
    return this.destinations[this.currentDestIndex] || null;
  }

  findDestination(siteOrName) {
    const key = normalizeSiteKey(siteOrName);
    if (!key) return null;
    return this.destinations.find((d) => {
      const dk = normalizeSiteKey(d);
      const idMatch = typeof siteOrName === 'object' && siteOrName?.id && d.id && String(d.id) === String(siteOrName.id);
      return idMatch || dk === key || dk.includes(key) || key.includes(dk);
    }) || null;
  }

  getSiteVisit(siteOrName) {
    const key = normalizeSiteKey(siteOrName);
    if (!key) return null;
    return this.siteVisits[key] || null;
  }

  getNextUnvisitedDestinationIndex() {
    for (let i = 0; i < this.destinations.length; i++) {
      const k = normalizeSiteKey(this.destinations[i]);
      const st = this.siteVisits[k]?.status || 'Pending';
      if (st === 'Pending') return i;
    }
    return -1;
  }

  getCompletionAudit(fallbackAssignedSitesList = null) {
    let destinationsToAudit = this.destinations;
    if ((!destinationsToAudit || destinationsToAudit.length === 0) && Array.isArray(fallbackAssignedSitesList) && fallbackAssignedSitesList.length > 0) {
      destinationsToAudit = fallbackAssignedSitesList.map((item, idx) => ({
        order: idx + 1,
        id: item?.site?.id || item?.id || `dest_${idx + 1}`,
        name: item?.siteName || item?.site?.name || `Site ${idx + 1}`,
      }));
    }
    return evaluateSiteVisitCompletion({
      destinations: destinationsToAudit,
      siteVisits: this.siteVisits,
    });
  }

  getEstimatedMinutesForCurrentLeg() {
    const dest = this.getCurrentTargetDestination();
    const prevName = String(this.previousDestination?.name || '').trim().toLowerCase();
    const destName = String(dest?.name || '').trim().toLowerCase();

    // Check explicit per-route travel times (Location A -> Location B) first
    const routeLegs = Array.isArray(this.assignment?.routeTravelTimes) && this.assignment.routeTravelTimes.length > 0
      ? this.assignment.routeTravelTimes
      : (Array.isArray(this.employee?.routeTravelTimes) ? this.employee.routeTravelTimes : []);
    if (prevName && destName && routeLegs.length > 0) {
      const matchedLeg = routeLegs.find((leg) =>
        String(leg?.fromSite || '').trim().toLowerCase() === prevName &&
        String(leg?.toSite || '').trim().toLowerCase() === destName
      );
      if (matchedLeg && Number(matchedLeg.estimatedMinutes) > 0) {
        return Number(matchedLeg.estimatedMinutes);
      }
    }

    return Number(
      dest?.estimatedTravelMinutes ??
      this.assignment?.estimatedTravelTimeMinutes ??
      this.assignment?.travelTimeMinutes ??
      30
    ) || 30;
  }

  getGraceMinutesForCurrentLeg() {
    // Requirement 3B: Travel Grace removed — evaluate strictly against each route's configured travel time
    return 0;
  }

  getSnapshot() {
    const nextDest = this.getCurrentTargetDestination();
    const estMins = this.getEstimatedMinutesForCurrentLeg();
    const graceMins = this.getGraceMinutesForCurrentLeg();
    const audit = this.getCompletionAudit();
    const evalRes = evaluateTravelWindow({
      departureTimeMs: this.isMobileField ? this.departureTimeMs : null,
      nowMs: Date.now(),
      estimatedTravelMinutes: estMins,
      gracePeriodMinutes: graceMins,
      arrived: this.travelStatus === 'Arrived' || this.travelStatus === 'At Destination' || audit.allCompleted,
    });

    const computedStatus = !this.active
      ? 'Idle'
      : audit.allCompleted
        ? 'Arrived'
        : this.travelStatus === 'At Destination'
          ? 'At Destination'
          : this.isMobileField
            ? evalRes.travelStatus
            : 'At Destination';

    return {
      active: this.active,
      isMobileField: this.isMobileField,
      attendanceId: this.attendanceId,
      previousDestination: this.previousDestination?.name || null,
      nextDestination: nextDest?.name || null,
      destinationIndex: this.currentDestIndex,
      totalDestinations: this.destinations.length,
      destinations: [...this.destinations],
      siteVisits: { ...this.siteVisits },
      visitedDestinations: [...audit.visitedSites],
      completedSites: [...audit.completedSites],
      unvisitedSites: [...audit.unvisitedSites],
      incompleteSites: [...audit.incompleteSites],
      completedCount: audit.completedCount,
      visitedCount: audit.visitedCount,
      unvisitedCount: audit.unvisitedCount,
      allCompleted: audit.allCompleted,
      departureTime: this.departureTimeMs ? new Date(this.departureTimeMs).toISOString() : null,
      expectedArrivalTime: evalRes.expectedArrivalMs ? new Date(evalRes.expectedArrivalMs).toISOString() : null,
      deadlineArrivalTime: evalRes.deadlineArrivalMs ? new Date(evalRes.deadlineArrivalMs).toISOString() : null,
      actualArrivalTime: this.actualArrivalTimeMs ? new Date(this.actualArrivalTimeMs).toISOString() : null,
      estimatedTravelMinutes: estMins,
      allowedGracePeriod: graceMins,
      allowedWindowMinutes: evalRes.allowedWindowMinutes,
      elapsedMinutes: evalRes.elapsedMinutes,
      exceededMinutes: evalRes.exceededMinutes,
      inGracePeriod: evalRes.inGracePeriod,
      travelStatus: computedStatus,
      lastKnownCoords: this.lastKnownCoords,
    };
  }

  /**
   * Returns true if the employee is currently within their authorized travel window
   * between destinations (used to prevent false geofence/travel anomalies during transit).
   */
  isWithinAllowedTravelWindow(nowMs = Date.now()) {
    if (!this.active || !this.isMobileField || !this.departureTimeMs) return false;
    if (this.travelStatus === 'At Destination' || this.travelStatus === 'Arrived') return false;
    const evalRes = evaluateTravelWindow({
      departureTimeMs: this.departureTimeMs,
      nowMs,
      estimatedTravelMinutes: this.getEstimatedMinutesForCurrentLeg(),
      gracePeriodMinutes: this.getGraceMinutesForCurrentLeg(),
      arrived: false,
    });
    return evalRes.suppressAnomaly;
  }

  /**
   * Initialize site visit verification & travel monitoring for an active checked-in shift.
   */
  async start({ employee, assignment, assignedSitesList = [], attendanceId = null, initialSiteVisits = null }) {
    const wt = (employee?.workType || employee?.employeeType || assignment?.employeeType || '').toLowerCase();
    const isMobileField = wt.includes('mobile') || wt.includes('field');

    // Build ordered destinations from assignment.destinationSchedule + assignedSitesList
    const schedArr = Array.isArray(assignment?.destinationSchedule) ? assignment.destinationSchedule : [];
    const built = [];

    if (assignedSitesList.length > 0) {
      assignedSitesList.forEach((item, idx) => {
        const sObj = item.site || {};
        const schedMatch = schedArr[idx] || schedArr.find(
          (sc) => String(sc.siteName || sc.name || '').trim().toLowerCase() === String(item.siteName || '').trim().toLowerCase()
        );
        built.push({
          order: idx + 1,
          id: sObj.id || item.id || `dest_${idx + 1}`,
          name: item.siteName || sObj.name || `Destination ${idx + 1}`,
          address: item.address || sObj.address || '',
          lat: sObj.lat ?? sObj.latitude ?? item.latitude ?? schedMatch?.latitude ?? schedMatch?.lat ?? null,
          lng: sObj.lng ?? sObj.longitude ?? item.longitude ?? schedMatch?.longitude ?? schedMatch?.lng ?? null,
          radius: parseRadius(sObj.radius ?? item.radius ?? schedMatch?.radius ?? assignment?.geofenceRadius ?? 100),
          polygon: sObj.polygon || null,
          estimatedTravelMinutes: Number(schedMatch?.estimatedTravelMinutes ?? assignment?.estimatedTravelTimeMinutes ?? 30) || 30,
          gracePeriodMinutes: 0,
        });
      });
    } else if (schedArr.length > 0) {
      schedArr.forEach((sc, idx) => {
        built.push({
          order: sc.order || idx + 1,
          id: sc.siteId || `dest_${idx + 1}`,
          name: sc.siteName || sc.name || `Destination ${idx + 1}`,
          address: sc.address || '',
          lat: sc.lat ?? sc.latitude ?? null,
          lng: sc.lng ?? sc.longitude ?? null,
          radius: parseRadius(sc.radius ?? assignment?.geofenceRadius ?? 100),
          polygon: null,
          estimatedTravelMinutes: Number(sc.estimatedTravelMinutes ?? assignment?.estimatedTravelTimeMinutes ?? 30) || 30,
          gracePeriodMinutes: 0,
        });
      });
    }

    if (built.length === 0) {
      this.stop();
      return;
    }

    const sameAttendance = this.active && attendanceId && this.attendanceId === attendanceId;

    this.active = true;
    this.isMobileField = isMobileField;
    this.employee = employee;
    this.assignment = assignment;
    this.attendanceId = attendanceId;
    this.destinations = built;

    if (!sameAttendance) {
      this.currentDestIndex = 0;
      this.previousDestination = { name: 'Shift Start / Origin' };
      this.departureTimeMs = isMobileField ? Date.now() : null;
      this.actualArrivalTimeMs = null;
      this.travelStatus = isMobileField ? 'In Transit' : 'At Destination';
      this.exceededLoggedForLeg = new Set();
      this.siteVisits = {};

      // Restore any persisted visits for this attendanceId (e.g. after app reopen)
      const hydrated = await this.hydrateVisitsLocally(attendanceId, initialSiteVisits);
      built.forEach((d) => {
        const k = normalizeSiteKey(d);
        if (hydrated[k]) {
          this.siteVisits[k] = hydrated[k];
        } else {
          this.siteVisits[k] = {
            order: d.order,
            siteId: d.id,
            siteName: d.name,
            status: 'Pending',
            verifiedByGeofence: false,
            arrivedAt: null,
            arrivedAtMs: null,
            departedAt: null,
            departedAtMs: null,
            dwellMinutes: null,
          };
        }
      });

      const nextPendingIdx = this.getNextUnvisitedDestinationIndex();
      if (nextPendingIdx >= 0) {
        this.currentDestIndex = nextPendingIdx;
      }
    } else {
      // Merge newly added destinations without wiping existing visits
      built.forEach((d) => {
        const k = normalizeSiteKey(d);
        if (!this.siteVisits[k]) {
          this.siteVisits[k] = {
            order: d.order,
            siteId: d.id,
            siteName: d.name,
            status: 'Pending',
            verifiedByGeofence: false,
            arrivedAt: null,
            arrivedAtMs: null,
            departedAt: null,
            departedAtMs: null,
            dwellMinutes: null,
          };
        }
      });
    }

    this.visitedDestinations = this.getCompletionAudit().visitedSites;
    this.emit();
  }

  /**
   * Geofence-validated "Mark Arrived" action tapped by the employee.
   */
  async recordSiteArrival({ site, coords, nowMs = Date.now(), isCheckedIn = true }) {
    const resolvedDest = this.findDestination(site) || {
      id: site?.id || site?.siteId || null,
      name: site?.name || site?.siteName || 'Assigned Site',
      lat: site?.lat ?? site?.latitude ?? null,
      lng: site?.lng ?? site?.longitude ?? null,
      radius: parseRadius(site?.radius ?? site?.geofenceRadius ?? this.assignment?.geofenceRadius ?? 100),
      polygon: site?.polygon || null,
      order: 1,
    };

    const key = normalizeSiteKey(resolvedDest);
    const currentVisit = this.siteVisits[key] || null;

    const validation = validateSiteVisitAction({
      action: 'arrive',
      site: resolvedDest,
      coords,
      currentVisit,
      isCheckedIn,
    });

    if (!validation.allowed) {
      return { ok: false, ...validation };
    }

    const arrivedAtIso = new Date(nowMs).toISOString();
    const updatedVisit = {
      order: resolvedDest.order || 1,
      siteId: resolvedDest.id || null,
      siteName: resolvedDest.name,
      status: 'Arrived',
      verifiedByGeofence: true,
      arrivedAt: arrivedAtIso,
      arrivedAtMs: nowMs,
      arrivedCoords: {
        latitude: Number(coords.latitude),
        longitude: Number(coords.longitude),
        accuracy: coords.accuracy ?? null,
      },
      arrivedDistanceM: validation.distanceToCenter ?? 0,
      departedAt: null,
      departedAtMs: null,
      dwellMinutes: null,
    };

    this.siteVisits[key] = updatedVisit;
    this.actualArrivalTimeMs = nowMs;
    this.previousDestination = resolvedDest;
    this.departureTimeMs = null; // Stop travel timer while employee is verified on-site
    this.travelStatus = 'At Destination';
    this.visitedDestinations = this.getCompletionAudit().visitedSites;
    this.lastKnownCoords = { latitude: Number(coords.latitude), longitude: Number(coords.longitude), accuracy: coords.accuracy ?? null };

    await this.persistVisitsLocally();
    this.syncSiteVisitsToFirestore({
      eventType: 'Site Visit Arrival',
      actionText: `Arrived at ${resolvedDest.name} (Geofence Verified)`,
      site: resolvedDest,
      coords,
      nowMs,
    }).catch(() => {});
    this.syncTravelStateToEmployee(coords).catch(() => {});
    this.emit();

    return { ok: true, visit: updatedVisit, audit: this.getCompletionAudit() };
  }

  /**
   * Geofence-validated "Mark Departure & Complete" action tapped by the employee.
   * Starts Travel Time monitoring to the next unvisited assigned site (if any remain).
   */
  async recordSiteDeparture({ site, coords, nowMs = Date.now(), isCheckedIn = true }) {
    const resolvedDest = this.findDestination(site) || {
      id: site?.id || site?.siteId || null,
      name: site?.name || site?.siteName || 'Assigned Site',
      lat: site?.lat ?? site?.latitude ?? null,
      lng: site?.lng ?? site?.longitude ?? null,
      radius: parseRadius(site?.radius ?? site?.geofenceRadius ?? this.assignment?.geofenceRadius ?? 100),
      polygon: site?.polygon || null,
      order: 1,
    };

    const key = normalizeSiteKey(resolvedDest);
    const currentVisit = this.siteVisits[key] || null;

    const validation = validateSiteVisitAction({
      action: 'depart',
      site: resolvedDest,
      coords,
      currentVisit,
      isCheckedIn,
    });

    if (!validation.allowed) {
      return { ok: false, ...validation };
    }

    const departedAtIso = new Date(nowMs).toISOString();
    const dwellMinutes = currentVisit?.arrivedAtMs
      ? Math.max(0, Math.round((nowMs - currentVisit.arrivedAtMs) / 60000))
      : 0;

    const updatedVisit = {
      ...currentVisit,
      order: resolvedDest.order || currentVisit?.order || 1,
      siteId: resolvedDest.id || currentVisit?.siteId || null,
      siteName: resolvedDest.name,
      status: 'Completed',
      completed: true,
      verifiedByGeofence: true,
      departedAt: departedAtIso,
      departedAtMs: nowMs,
      departedCoords: {
        latitude: Number(coords.latitude),
        longitude: Number(coords.longitude),
        accuracy: coords.accuracy ?? null,
      },
      departedDistanceM: validation.distanceToCenter ?? 0,
      dwellMinutes,
    };

    this.siteVisits[key] = updatedVisit;
    this.previousDestination = resolvedDest;
    this.lastKnownCoords = { latitude: Number(coords.latitude), longitude: Number(coords.longitude), accuracy: coords.accuracy ?? null };

    const nextPendingIdx = this.getNextUnvisitedDestinationIndex();
    let nextSiteName = null;
    if (nextPendingIdx >= 0) {
      this.currentDestIndex = nextPendingIdx;
      nextSiteName = this.destinations[nextPendingIdx]?.name || null;
      if (this.isMobileField) {
        // Begin travel timer for next assigned site
        this.departureTimeMs = nowMs;
        this.actualArrivalTimeMs = null;
        this.travelStatus = 'In Transit';
      } else {
        this.departureTimeMs = null;
        this.travelStatus = 'At Destination';
      }
    } else {
      // All assigned sites completed!
      this.departureTimeMs = null;
      this.travelStatus = 'Arrived';
    }

    const audit = this.getCompletionAudit();
    this.visitedDestinations = audit.visitedSites;

    await this.persistVisitsLocally();
    this.syncSiteVisitsToFirestore({
      eventType: 'Site Visit Departure',
      actionText: `Completed & Departed ${resolvedDest.name} (${dwellMinutes}m on site, Geofence Verified)`,
      site: resolvedDest,
      coords,
      nowMs,
      nextSiteName,
    }).catch(() => {});
    this.syncTravelStateToEmployee(coords).catch(() => {});
    this.emit();

    return { ok: true, visit: updatedVisit, nextSiteName, audit };
  }

  /**
   * Process live GPS coordinates during an active shift.
   * Note: Passive GPS prevents false travel-timeout anomalies once physically inside
   * the target site, while NEVER prematurely marking a site Completed (the employee
   * must tap the geofence-verified Arrived & Departure buttons).
   */
  async processLocation({ latitude, longitude, accuracy = 0, nowMs = Date.now() }) {
    if (!this.active || !this.destinations.length) return this.getSnapshot();
    if (latitude == null || longitude == null || isNaN(latitude) || isNaN(longitude)) {
      return this.getSnapshot();
    }

    this.lastKnownCoords = { latitude: Number(latitude), longitude: Number(longitude), accuracy };

    if (!this.isMobileField) {
      this.emit();
      return this.getSnapshot();
    }

    const accuracyBuffer = Math.min(Math.max(Number(accuracy) || 0, 0), 40);
    const currentTarget = this.getCurrentTargetDestination();

    // If In Transit toward an unvisited target destination, evaluate arrival at geofence or timeout
    if ((this.travelStatus === 'In Transit' || this.travelStatus === 'Exceeded') && currentTarget && this.departureTimeMs) {
      let insideTargetGeofence = false;
      if (currentTarget.lat != null && currentTarget.lng != null) {
        const targetEval = evaluateGeofence(Number(latitude), Number(longitude), {
          ...currentTarget,
          radius: (currentTarget.radius || 100) + accuracyBuffer,
        });
        insideTargetGeofence = targetEval.inside;
      }

      if (insideTargetGeofence) {
        // Employee physically reached the target site's geofence -> stop travel timeout timer
        // (Employee still confirms visit by tapping "Mark Arrived" & "Mark Departure")
        this.actualArrivalTimeMs = nowMs;
        this.departureTimeMs = null;
        this.travelStatus = 'At Destination';
        this.syncTravelStateToEmployee({ latitude, longitude }).catch(() => {});
        this.emit();
        return this.getSnapshot();
      }

      await this.evaluateAndLogTravelTimeout({ latitude, longitude, accuracy, nowMs });
    } else {
      this.emit();
    }

    return this.getSnapshot();
  }

  /**
   * Periodic timeout check (runs even if phone is stationary and GPS distance filter doesn't fire).
   */
  async checkTravelTimeout(fallbackCoords = null, nowMs = Date.now()) {
    if (!this.active || !this.isMobileField || !this.departureTimeMs) return this.getSnapshot();
    if (this.travelStatus !== 'In Transit' && this.travelStatus !== 'Exceeded') return this.getSnapshot();
    const coords = fallbackCoords || this.lastKnownCoords || { latitude: null, longitude: null, accuracy: null };
    await this.evaluateAndLogTravelTimeout({
      latitude: coords?.latitude ?? null,
      longitude: coords?.longitude ?? null,
      accuracy: coords?.accuracy ?? null,
      nowMs,
    });
    return this.getSnapshot();
  }

  async evaluateAndLogTravelTimeout({ latitude = null, longitude = null, accuracy = null, nowMs = Date.now() }) {
    const currentTarget = this.getCurrentTargetDestination();
    if (!currentTarget || !this.departureTimeMs) return;

    const estMins = this.getEstimatedMinutesForCurrentLeg();
    const graceMins = this.getGraceMinutesForCurrentLeg();
    const evalRes = evaluateTravelWindow({
      departureTimeMs: this.departureTimeMs,
      nowMs,
      estimatedTravelMinutes: estMins,
      gracePeriodMinutes: graceMins,
      arrived: false,
    });

    if (evalRes.exceeded) {
      this.travelStatus = 'Exceeded';
      const legKey = `${this.previousDestination?.name || 'Origin'}__${currentTarget.name}`;
      if (!this.exceededLoggedForLeg.has(legKey)) {
        this.exceededLoggedForLeg.add(legKey);
        const expectedArrivalStr = new Date(evalRes.expectedArrivalMs).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
        const actualNowStr = new Date(nowMs).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
        const originName = this.previousDestination?.name || 'Previous Destination';
        const desc = graceMins > 0
          ? `Travel time exceeded from ${originName} to ${currentTarget.name}. Expected arrival: ${expectedArrivalStr} (allowed ${evalRes.allowedWindowMinutes}m incl. ${graceMins}m grace); still not arrived at ${actualNowStr} (${evalRes.elapsedMinutes}m elapsed).`
          : `Travel time exceeded from ${originName} to ${currentTarget.name}. Expected arrival: ${expectedArrivalStr} (configured route time: ${estMins}m); still not arrived at ${actualNowStr} (${evalRes.elapsedMinutes}m elapsed).`;

        try {
          await writeSecurityEvent({
            eventType: 'TRAVEL_TIME_EXCEEDED',
            employee: this.employee || {},
            assignment: {
              ...(this.assignment || {}),
              siteId: currentTarget.id,
              siteName: currentTarget.name,
              destinationId: currentTarget.id,
            },
            coords: {
              latitude: latitude != null ? Number(latitude) : null,
              longitude: longitude != null ? Number(longitude) : null,
              accuracy,
            },
            relatedAttendanceId: this.attendanceId,
            customDescription: desc,
            extra: {
              origin: originName,
              destination: currentTarget.name,
              expectedArrival: new Date(evalRes.expectedArrivalMs).toISOString(),
              actualCurrentTime: new Date(nowMs).toISOString(),
              elapsedMinutes: evalRes.elapsedMinutes,
              allowedWindowMinutes: evalRes.allowedWindowMinutes,
              estimatedTravelMinutes: estMins,
              gracePeriodMinutes: graceMins,
            },
          });
        } catch (err) {
          console.warn('[travelMonitorService] Failed to log TRAVEL_TIME_EXCEEDED:', err?.message);
        }
      }
      this.syncTravelStateToEmployee({ latitude, longitude }).catch(() => {});
      this.emit();
    }
  }

  async syncSiteVisitsToFirestore({ eventType, actionText, site, coords, nowMs, nextSiteName = null }) {
    try {
      await ensureAuthenticatedSession();
      const companyId = this.employee?.companyId || this.assignment?.companyId || 'company_default';
      await syncEmployeeUserProfile({ ...(this.employee || {}), companyId }).catch(() => {});

      const audit = this.getCompletionAudit();
      const attPatch = {
        siteVisits: audit.siteVisitDetails,
        assignedSiteNames: audit.assignedSiteNames,
        visitedSites: audit.visitedSites,
        completedSites: audit.completedSites,
        unvisitedSites: audit.unvisitedSites,
        incompleteSites: audit.incompleteSites,
        totalAssignedSites: audit.totalAssigned,
        visitedSiteCount: audit.visitedCount,
        completedSiteCount: audit.completedCount,
        unvisitedSiteCount: audit.unvisitedCount,
        siteVisitStatus: audit.allCompleted ? 'All Sites Completed' : `${audit.completedCount}/${audit.totalAssigned} Completed`,
        updatedAt: Date.now(),
      };

      if (this.attendanceId) {
        await updateDoc(doc(db, 'Attendance', this.attendanceId), attPatch).catch(() => {});
        await setDoc(doc(db, 'attendance', this.attendanceId), attPatch, { merge: true }).catch(() => {});
      }

      await addDoc(collection(db, 'tracking_logs'), {
        trackingType: 'site_visit',
        event: eventType,
        action: actionText,
        companyId,
        employeeId: this.employee?.id || null,
        employeeDocId: this.employee?.id || null,
        employeeEmail: this.employee?.email || null,
        employeeName: this.employee?.name || 'Employee',
        assignmentId: this.assignment?.originalId || this.assignment?.id || null,
        siteId: site?.id || null,
        siteName: site?.name || 'Assigned Site',
        nextDestination: nextSiteName,
        verifiedByGeofence: true,
        recordedAt: new Date(nowMs).toISOString(),
        latitude: coords?.latitude != null ? Number(coords.latitude) : null,
        longitude: coords?.longitude != null ? Number(coords.longitude) : null,
        accuracy: coords?.accuracy ?? null,
        attendanceId: this.attendanceId || null,
        timestamp: serverTimestamp(),
      }).catch(() => {});

      await addDoc(collection(db, 'ActivityLogs'), {
        companyId,
        type: 'Site Visit',
        action: eventType,
        title: actionText,
        description: `${this.employee?.name || 'Employee'}: ${actionText}`,
        employeeId: this.employee?.id || null,
        employee_id: this.employee?.id || null,
        employeeDocId: this.employee?.id || null,
        employeeEmail: this.employee?.email || null,
        employeeName: this.employee?.name || 'Employee',
        siteId: site?.id || null,
        siteName: site?.name || 'Assigned Site',
        latitude: coords?.latitude != null ? Number(coords.latitude) : null,
        longitude: coords?.longitude != null ? Number(coords.longitude) : null,
        status: 'Normal',
        timestamp: serverTimestamp(),
        createdAt: serverTimestamp(),
      }).catch(() => {});
    } catch (err) {
      console.warn('[travelMonitorService] Site visit Firestore sync warning:', err?.message);
    }
  }

  async syncTravelStateToEmployee(coords = {}) {
    const empId = this.employee?.id;
    if (!empId || String(empId).startsWith('emp_current')) return;
    const snap = this.getSnapshot();
    try {
      await updateDoc(doc(db, 'employees', empId), {
        travelStatus: snap.travelStatus,
        previousDestination: snap.previousDestination,
        nextDestination: snap.nextDestination,
        expectedArrivalTime: snap.expectedArrivalTime,
        visitedDestinations: snap.visitedDestinations,
        completedSites: snap.completedSites,
        unvisitedSites: snap.unvisitedSites,
        siteVisitProgress: `${snap.completedCount}/${snap.totalDestinations}`,
        ...(coords?.latitude != null && coords?.longitude != null ? {
          lat: Number(coords.latitude),
          lng: Number(coords.longitude),
        } : {}),
        lastActive: Date.now(),
      }).catch(() => {});
    } catch (_) {}
  }

  async clearPersistedVisits(attendanceId = null) {
    const targetId = attendanceId || this.attendanceId;
    if (!targetId) return;
    try {
      await AsyncStorage.removeItem(`${SITE_VISITS_STORAGE_PREFIX}${targetId}`);
    } catch (_) {}
  }

  stop() {
    this.active = false;
    this.isMobileField = false;
    this.employee = null;
    this.assignment = null;
    this.attendanceId = null;
    this.destinations = [];
    this.siteVisits = {};
    this.currentDestIndex = 0;
    this.previousDestination = null;
    this.departureTimeMs = null;
    this.actualArrivalTimeMs = null;
    this.travelStatus = 'Idle';
    this.exceededLoggedForLeg = new Set();
    this.visitedDestinations = [];
    this.lastKnownCoords = null;
    this.emit();
  }
}

const travelMonitorService = new TravelMonitorService();
export default travelMonitorService;
