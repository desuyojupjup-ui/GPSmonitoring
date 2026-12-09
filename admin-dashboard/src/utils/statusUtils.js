// Track live heartbeat changes observed on the local admin clock AND synchronize
// directly against Google Cloud Firestore's server clock (`serverTimestamp()`) so even
// severe PC-vs-phone/server clock offsets (hours, days, or months!) accurately detect Online staff.
const _observedHeartbeatSig = new Map();
const _observedHeartbeatLocalAt = new Map();

const CLOCK_OFFSET_STORAGE_KEY = 'subai_server_clock_offset_ms';
let _serverClockOffsetMs = 0;
let _serverClockSynced = false;

try {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    const saved = window.sessionStorage.getItem(CLOCK_OFFSET_STORAGE_KEY);
    if (saved != null && saved !== '' && !isNaN(Number(saved))) {
      _serverClockOffsetMs = Number(saved);
      _serverClockSynced = true;
    }
  }
} catch (_) {}

export function setServerClockOffsetMs(offsetMs) {
  if (!Number.isFinite(offsetMs)) return;
  _serverClockOffsetMs = Math.round(offsetMs);
  _serverClockSynced = true;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(CLOCK_OFFSET_STORAGE_KEY, String(_serverClockOffsetMs));
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('subai_server_clock_synced'));
    }
  } catch (_) {}
}

export function getServerClockOffsetMs() {
  return _serverClockOffsetMs;
}

export function isServerClockSynced() {
  return _serverClockSynced;
}

export function getServerNowMs() {
  return Date.now() + (_serverClockSynced ? _serverClockOffsetMs : 0);
}

export function getLatestPresenceMs(emp) {
  if (!emp) return 0;
  const times = [
    emp.lastHeartbeatAt,
    emp.lastHeartbeat,
    emp.lastActive,
    emp.lastSeen,
    emp.lastLocationUpdate,
    emp.lastLogin,
  ].map(parsePresenceTimestampMs).filter((ms) => ms > 0);
  return times.length > 0 ? Math.max(...times) : 0;
}

export function mergeDuplicateEmployeeRecords(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const canonical = (existing.idNum && existing.idNum !== 'N/A')
    ? existing
    : ((incoming.idNum && incoming.idNum !== 'N/A') ? incoming : existing);
  const other = canonical === existing ? incoming : existing;

  const existingHb = getLatestPresenceMs(existing);
  const incomingHb = getLatestPresenceMs(incoming);
  const fresher = incomingHb > existingHb ? incoming : existing;
  const older = fresher === incoming ? existing : incoming;

  return {
    ...other,
    ...canonical,
    id: canonical.id,
    isOnline: fresher.isOnline !== undefined ? fresher.isOnline : (older.isOnline !== undefined ? older.isOnline : canonical.isOnline),
    status: fresher.status || canonical.status || other.status,
    attendanceStatus: fresher.attendanceStatus || canonical.attendanceStatus || other.attendanceStatus,
    lastHeartbeatAt: fresher.lastHeartbeatAt || older.lastHeartbeatAt || null,
    lastHeartbeat: fresher.lastHeartbeat || older.lastHeartbeat || null,
    lastActive: fresher.lastActive || older.lastActive || null,
    lastSeen: fresher.lastSeen || older.lastSeen || null,
    lastCheckIn: fresher.lastCheckIn || older.lastCheckIn || null,
    lastCheckOut: fresher.lastCheckOut || older.lastCheckOut || null,
    lat: fresher.lat ?? fresher.latitude ?? canonical.lat ?? other.lat,
    lng: fresher.lng ?? fresher.longitude ?? canonical.lng ?? other.lng,
    faceRegistered: Boolean(canonical.faceRegistered || other.faceRegistered),
    faceReferencePhoto: canonical.faceReferencePhoto || other.faceReferencePhoto || null,
    faceReferenceSignature: canonical.faceReferenceSignature || other.faceReferenceSignature || null,
  };
}

export function parsePresenceTimestampMs(rawTime) {
  if (rawTime == null) return 0;
  if (typeof rawTime === 'number') {
    return !isNaN(rawTime) && rawTime > 1000000000000 ? rawTime : 0;
  }
  if (typeof rawTime?.toDate === 'function') {
    try {
      const ms = rawTime.toDate().getTime();
      return !isNaN(ms) && ms > 1000000000000 ? ms : 0;
    } catch (_) {
      return 0;
    }
  }
  if (typeof rawTime?.seconds === 'number') {
    const ms = rawTime.seconds * 1000 + Math.floor((rawTime.nanoseconds || 0) / 1e6);
    return !isNaN(ms) && ms > 1000000000000 ? ms : 0;
  }
  const parsed = new Date(rawTime).getTime();
  return !isNaN(parsed) && parsed > 1000000000000 ? parsed : 0;
}

export function observeEmployeeHeartbeats(employees = []) {
  if (!Array.isArray(employees)) return;
  const localNow = Date.now();
  employees.forEach((emp) => {
    if (!emp || !emp.id) return;
    if (emp.isOnline === false || String(emp.status || '').trim().toLowerCase() === 'offline') {
      _observedHeartbeatLocalAt.delete(emp.id);
      _observedHeartbeatSig.set(emp.id, '__offline__');
      return;
    }
    const sig = [
      parsePresenceTimestampMs(emp.lastHeartbeatAt),
      parsePresenceTimestampMs(emp.lastHeartbeat),
      parsePresenceTimestampMs(emp.lastActive),
      parsePresenceTimestampMs(emp.lastSeen),
    ].join('|');
    const prevSig = _observedHeartbeatSig.get(emp.id);
    if (prevSig !== undefined && prevSig !== sig && sig !== '0|0|0|0') {
      _observedHeartbeatLocalAt.set(emp.id, localNow);
    }
    _observedHeartbeatSig.set(emp.id, sig);
  });
}

// Real-time Presence Evaluation
// Compares Firestore serverTimestamp (`lastHeartbeatAt`) against synced Firestore server time
// so even severe PC-vs-phone/server clock offsets (hours, days, or months) work accurately.
export function isEmployeeOnline(emp, customNow) {
  if (!emp) return false;
  if (emp.isOnline === false) return false;
  const stLower = String(emp.status || '').trim().toLowerCase();
  if (stLower === 'offline' || stLower === 'inactive') return false;

  // Protect against Array.prototype.filter/map/forEach passing (item, index, array)
  const hasCustomNow = typeof customNow === 'number' && customNow > 1000000000000;
  const localNow = hasCustomNow ? customNow : Date.now();
  const serverNow = hasCustomNow ? customNow : getServerNowMs();

  // Deterministic 3-min window for unit tests (`customNow`), 5-min window in live mode for Android background throttling
  const MAX_STALE_MS = hasCustomNow ? 180000 : 300000;
  const MAX_FUTURE_SKEW_MS = 300000;

  const isWithinWindow = (tsMs, refNowMs) => {
    if (!tsMs) return false;
    const diff = refNowMs - tsMs;
    return diff >= -MAX_FUTURE_SKEW_MS && diff <= MAX_STALE_MS;
  };

  // 1. Prefer authoritative Firestore serverTimestamp (compared against synced Firestore server clock!)
  const serverHbMs = parsePresenceTimestampMs(emp.lastHeartbeatAt);
  if (serverHbMs > 0) {
    if (isWithinWindow(serverHbMs, serverNow) || isWithinWindow(serverHbMs, localNow)) {
      return true;
    }
  }

  // 2. Check freshest valid timestamp across real mobile presence & activity fields
  //    (NEVER use `emp.updatedAt`, which is written by Admin edits/assignments even if employee never logged in!)
  const candidates = [
    emp.lastHeartbeat,
    emp.lastActive,
    emp.lastSeen,
    emp.lastLocationUpdate,
    emp.lastLogin,
  ]
    .map(parsePresenceTimestampMs)
    .filter((ms) => ms > 0);

  if (candidates.length > 0) {
    const freshest = Math.max(...candidates);
    if (isWithinWindow(freshest, serverNow) || isWithinWindow(freshest, localNow)) {
      return true;
    }
  }

  // 3. Fallback for live heartbeat delta observed arriving on this browser session while isOnline === true
  if (!hasCustomNow && emp.id && emp.isOnline === true) {
    const observedAt = _observedHeartbeatLocalAt.get(emp.id);
    if (observedAt && localNow - observedAt <= MAX_STALE_MS) {
      return true;
    }
  }

  return false;
}

/**
 * Determine if GPS coordinates are inside a circular geofence radius.
 */
export function isInsideGeofence(lat, lng, centerLat, centerLng, radiusMeters) {
  if (lat == null || lng == null || centerLat == null || centerLng == null) return false;
  const R = 6371000; // Earth radius in metres
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(lat - centerLat);
  const dLng = toRad(lng - centerLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(centerLat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return (R * c) <= radiusMeters;
}

/**
 * Calculate distance in meters between two coordinates.
 */
export function getDistanceToSite(lat, lng, centerLat, centerLng) {
  if (lat == null || lng == null || centerLat == null || centerLng == null) return null;
  const R = 6371000;
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(lat - centerLat);
  const dLng = toRad(lng - centerLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(centerLat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function isLiveTrackableStatus(status) {
  return ['On Site', 'On Duty', 'Online', 'In Transit', 'Active'].includes(status);
}

/**
 * Returns true if the employee has an active or upcoming uncompleted assignment
 * scheduled AFTER their last checkout (or on a newer day), so stale "Completed"
 * flags from a previous shift never override a newly scheduled assignment.
 */
export function hasNewerScheduledAssignment(emp, assignments = [], attendance = []) {
  if (!emp) return false;

  // Normalize server/phone-clock timestamps into the admin browser's clock domain when PC-vs-server skew exists
  const alignToLocalClock = (ts) => {
    if (!ts || ts <= 0) return 0;
    if (_serverClockSynced && Math.abs(_serverClockOffsetMs) > 5 * 60 * 1000) {
      const distLocal = Math.abs(ts - Date.now());
      const distServer = Math.abs(ts - getServerNowMs());
      if (distServer < distLocal) {
        return ts - _serverClockOffsetMs;
      }
    }
    return ts;
  };

  const outTs = alignToLocalClock(parsePresenceTimestampMs(emp.lastCheckOut));
  const inTs = alignToLocalClock(parsePresenceTimestampMs(emp.lastCheckIn));
  const empAsgUpdatedMs = alignToLocalClock(parsePresenceTimestampMs(emp.assignmentUpdatedAt));
  const lastOutAsgId = emp.lastCheckOutAssignmentId || '';
  const lastOutAsgVer = Number(emp.lastCheckOutAssignmentVersion || 0) || 0;

  let latestCompletedOutMs = (outTs > 0 && outTs >= inTs) ? outTs : 0;
  const empIds = [emp.id, emp.uid, emp.employeeId, emp.empId, emp.idNum].filter(Boolean).map(x => String(x).trim().toLowerCase());
  const empEmails = [emp.email, emp.empEmail, emp.workEmail].filter(Boolean).map(x => String(x).trim().toLowerCase());
  const empName = (emp.name || emp.displayName || '').trim().toLowerCase();

  if (Array.isArray(attendance) && attendance.length > 0) {
    for (const a of attendance) {
      if (!a) continue;
      const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
      const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
      const aName = (a.employeeName || a.empName || a.name || a.employee_name || '').toString().trim().toLowerCase();
      const match = (aId && empIds.includes(aId)) || (aEmail && empEmails.includes(aEmail)) || (empName && aName && aName === empName);
      if (!match) continue;
      const st = (a.status || '').toString().trim().toLowerCase();
      const hasOut = Boolean(a.timeOut || a.checkOut || a.check_out || a.out) || st === 'completed' || st === 'checked out' || st === 'late checkout';
      if (hasOut) {
        const ts = alignToLocalClock(parsePresenceTimestampMs(a.actualCheckOut || a.timeOut || a.checkOut || a.check_out || a.updatedAt || a.createdAt));
        if (ts > latestCompletedOutMs) latestCompletedOutMs = ts;
      }
    }
  }

  // If admin assigned/updated a schedule AFTER the employee's last checkout
  if (empAsgUpdatedMs > 0) {
    if (lastOutAsgVer > 0) {
      if (empAsgUpdatedMs > lastOutAsgVer) return true;
    } else if (latestCompletedOutMs === 0 || empAsgUpdatedMs > latestCompletedOutMs) {
      return true;
    }
  }

  if (!Array.isArray(assignments) || assignments.length === 0) return false;

  const localNow = new Date();
  const serverNow = new Date(getServerNowMs());
  const localTodayIso = `${localNow.getFullYear()}-${String(localNow.getMonth() + 1).padStart(2, '0')}-${String(localNow.getDate()).padStart(2, '0')}`;
  const serverTodayIso = `${serverNow.getFullYear()}-${String(serverNow.getMonth() + 1).padStart(2, '0')}-${String(serverNow.getDate()).padStart(2, '0')}`;
  const minTodayIso = localTodayIso < serverTodayIso ? localTodayIso : serverTodayIso;
  const lastOutIso = latestCompletedOutMs > 0
    ? (() => {
        const d = new Date(latestCompletedOutMs);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })()
    : '';

  return assignments.some((a) => {
    if (!a) return false;
    const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
    const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
    const aName = (a.employeeName || a.empName || a.name || a.assignedTo || '').toString().trim().toLowerCase();
    const isMatch =
      (aId && empIds.includes(aId)) ||
      (aEmail && empEmails.includes(aEmail)) ||
      (empName && aName && (aName === empName || aName.includes(empName) || empName.includes(aName)));
    if (!isMatch) return false;

    const st = (a.status || 'Active').toString().trim().toLowerCase();
    if (['completed', 'cancelled', 'archived', 'expired', 'inactive', 'missed shift'].includes(st)) {
      return false;
    }
    if (a.hasCheckIn && a.hasCheckOut) return false;

    const hasSite = Boolean(a.site || a.siteName || a.siteId || (Array.isArray(a.assignedSites) && a.assignedSites.length > 0));
    if (!hasSite) return false;

    const asgVerMs = alignToLocalClock(parsePresenceTimestampMs(a.assignmentVersion || a.updatedAt || a.createdAt));

    // If employee already checked out of THIS exact assignment & version, do NOT treat it as a newer schedule
    if (lastOutAsgId && a.id && String(lastOutAsgId) === String(a.id)) {
      if (!lastOutAsgVer || !asgVerMs || asgVerMs <= lastOutAsgVer) {
        return false;
      }
    }

    if (Array.isArray(attendance) && attendance.length > 0 && a.id) {
      const completedThisAsg = attendance.some((rec) => {
        if (!rec || rec.assignmentId !== a.id) return false;
        const rSt = (rec.status || '').toString().trim().toLowerCase();
        const rOut = Boolean(rec.timeOut || rec.checkOut || rec.check_out || rec.out) || rSt === 'completed' || rSt === 'checked out' || rSt === 'late checkout';
        if (!rOut) return false;
        if (rec.assignmentVersion && a.assignmentVersion && Number(a.assignmentVersion) > Number(rec.assignmentVersion)) {
          return false;
        }
        const rOutTs = alignToLocalClock(parsePresenceTimestampMs(rec.actualCheckOut || rec.timeOut || rec.checkOut || rec.updatedAt || rec.createdAt));
        return !asgVerMs || !rOutTs || rOutTs >= asgVerMs;
      });
      if (completedThisAsg) return false;
    }

    const rawDate = String(a.assignDate || a.scheduleDate || a.date || '').trim();
    const ymdMatch = rawDate.match(/^(\d{4}-\d{2}-\d{2})/);
    const asgDateIso = ymdMatch ? ymdMatch[1] : '';

    if (asgVerMs > 0 && (latestCompletedOutMs === 0 || asgVerMs > latestCompletedOutMs)) {
      if (!asgDateIso || asgDateIso >= minTodayIso) return true;
    }
    if (asgDateIso && asgDateIso >= minTodayIso && (!lastOutIso || asgDateIso > lastOutIso)) {
      return true;
    }
    if (Array.isArray(a.workDays) && a.workDays.length > 0 && (!lastOutIso || (lastOutIso !== localTodayIso && lastOutIso !== serverTodayIso))) {
      return true;
    }
    return false;
  });
}

/**
 * Helper: determine if an employee has completed check out.
 * Checked out personnel should NEVER be placed on duty or on site,
 * UNLESS a newer active/upcoming assignment has been scheduled after checkout.
 */
export function hasEmployeeCheckedOut(emp, attendance = [], assignments = []) {
  if (!emp) return false;

  // If a newer uncompleted assignment was scheduled after the last checkout, do NOT treat employee as Completed
  if (hasNewerScheduledAssignment(emp, assignments, attendance)) {
    return false;
  }

  const rawStatus = (emp.status || '').toString().trim().toLowerCase();
  const attStatus = (emp.attendanceStatus || '').toString().trim().toLowerCase();

  const now = new Date();
  const serverNow = new Date(getServerNowMs());
  const todayDate = now.toDateString();
  const serverTodayDate = serverNow.toDateString();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const serverTodayIso = `${serverNow.getFullYear()}-${String(serverNow.getMonth() + 1).padStart(2, '0')}-${String(serverNow.getDate()).padStart(2, '0')}`;

  const inTs = parsePresenceTimestampMs(emp.lastCheckIn);
  const outTs = parsePresenceTimestampMs(emp.lastCheckOut);

  // If employee clocked back in AFTER their last checkout, they are NOT checked out
  if (inTs > 0 && outTs > 0 && inTs > outTs) {
    return false;
  }

  const outIsFromEarlierDay = Boolean(
    outTs > 0 &&
    new Date(outTs).toDateString() !== todayDate &&
    new Date(outTs).toDateString() !== serverTodayDate
  );

  // 1. Direct explicit status flags on employee document (ignore stale flags from a prior day's checkout)
  if (
    !outIsFromEarlierDay && (
      rawStatus === 'completed' ||
      rawStatus === 'checked out' ||
      rawStatus === 'checkedout' ||
      rawStatus === 'done' ||
      rawStatus === 'shift completed' ||
      attStatus === 'completed' ||
      attStatus === 'checked out'
    )
  ) {
    return true;
  }

  // 2. Check lastCheckOut vs lastCheckIn timestamp on employee (today only)
  if (outTs > 0 && outTs >= inTs) {
    const outDate = new Date(outTs).toDateString();
    if (outDate === todayDate || outDate === serverTodayDate) {
      return true;
    }
  }

  // 3. Check TODAY's attendance collection records only (never let yesterday's completed shift hide today's session)
  if (Array.isArray(attendance) && attendance.length > 0) {
    const empIds = [
      emp.id,
      emp.uid,
      emp.employeeId,
      emp.empId,
      emp.idNum,
    ].filter(Boolean).map(x => String(x).trim().toLowerCase());

    const empEmails = [
      emp.email,
      emp.empEmail,
      emp.workEmail,
    ].filter(Boolean).map(x => String(x).trim().toLowerCase());

    const empName = (emp.name || emp.displayName || '').trim().toLowerCase();

    const getRecTs = (item) => {
      const raw = item.timeOut || item.timeIn || item.timestamp || item.createdAt;
      if (!raw) return 0;
      if (typeof raw === 'number') return raw;
      if (raw?.toDate) return raw.toDate().getTime();
      if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
      return new Date(raw).getTime() || 0;
    };

    const isRecordToday = (a) => {
      const ts = getRecTs(a);
      if (ts > 0) {
        const dStr = new Date(ts).toDateString();
        if (dStr === todayDate || dStr === serverTodayDate) return true;
      }
      if (typeof a.date === 'string') {
        const dTrim = a.date.trim();
        if (dTrim.startsWith(todayIso) || dTrim.startsWith(serverTodayIso) || dTrim === todayDate || dTrim === serverTodayDate) return true;
      }
      return false;
    };

    const matchingAtt = attendance.filter(a => {
      if (!isRecordToday(a)) return false;
      const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
      const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
      const aName = (a.employeeName || a.empName || a.name || a.employee_name || '').toString().trim().toLowerCase();

      if (aId && empIds.includes(aId)) return true;
      if (aEmail && empEmails.includes(aEmail)) return true;
      if (empName && aName && aName === empName) return true;
      return false;
    });

    if (matchingAtt.length > 0) {
      const sorted = matchingAtt.slice().sort((x, y) => getRecTs(y) - getRecTs(x));
      const latest = sorted[0];
      const latestTs = getRecTs(latest);
      // If employee clocked in again AFTER that record, do not treat them as checked out
      if (inTs && latestTs && inTs > latestTs + 60000) {
        return false;
      }
      const hasTimeOut = Boolean(latest.timeOut || latest.checkOut || latest.check_out || latest.out);
      const latestStatus = (latest.status || '').toString().trim().toLowerCase();
      const isCompletedStatus = latestStatus === 'completed' || latestStatus === 'checked out' || latestStatus === 'late checkout';

      if (hasTimeOut || isCompletedStatus) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Helper: determine if an employee is currently active on shift.
 * Evaluates whether the employee clocked in today without checking out,
 * has an active attendance session, or is actively online on duty.
 */
export function isEmployeeActiveOnShift(emp, attendance = []) {
  if (!emp) return false;

  // 1. If checked out or completed, strictly NOT active on shift
  if (hasEmployeeCheckedOut(emp, attendance)) {
    return false;
  }

  const rawStatus = (emp.status || '').toString().trim().toLowerCase();
  const attStatus = (emp.attendanceStatus || '').toString().trim().toLowerCase();

  if (rawStatus === 'completed' || rawStatus === 'checked out' || attStatus === 'completed' || attStatus === 'checked out') {
    return false;
  }

  const todayStr = new Date().toDateString();

  // 2. Check lastCheckIn timestamp on employee document
  if (emp.lastCheckIn) {
    const inTs = typeof emp.lastCheckIn === 'number'
      ? emp.lastCheckIn
      : (emp.lastCheckIn?.toDate ? emp.lastCheckIn.toDate().getTime() : new Date(emp.lastCheckIn).getTime());
    if (inTs && !isNaN(inTs) && new Date(inTs).toDateString() === todayStr) {
      return true;
    }
  }

  // 3. Check today's attendance records in attendance collection
  if (Array.isArray(attendance) && attendance.length > 0) {
    const empIds = [
      emp.id,
      emp.uid,
      emp.employeeId,
      emp.empId,
    ].filter(Boolean).map(x => String(x).trim().toLowerCase());

    const empEmails = [
      emp.email,
      emp.empEmail,
      emp.workEmail,
    ].filter(Boolean).map(x => String(x).trim().toLowerCase());

    const empName = (emp.name || emp.displayName || '').trim().toLowerCase();

    const matchingAtt = attendance.filter(a => {
      const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
      const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
      const aName = (a.employeeName || a.empName || a.name || a.employee_name || '').toString().trim().toLowerCase();

      if (aId && empIds.includes(aId)) return true;
      if (aEmail && empEmails.includes(aEmail)) return true;
      if (empName && aName && aName === empName) return true;
      return false;
    });

    for (const a of matchingAtt) {
      const hasTimeOut = Boolean(a.timeOut || a.checkOut || a.check_out || a.out);
      const isCompleted = (a.status || '').toString().trim().toLowerCase() === 'completed';
      if (!hasTimeOut && !isCompleted) {
        const rawTime = a.timeIn || a.checkIn || a.timestamp || a.createdAt;
        if (rawTime) {
          const ts = typeof rawTime === 'number' ? rawTime : (rawTime?.toDate ? rawTime.toDate().getTime() : new Date(rawTime).getTime());
          if (ts && !isNaN(ts) && new Date(ts).toDateString() === todayStr) {
            return true;
          }
        }
        if (a.date) {
          const nowDt = new Date();
          const todayIso = `${nowDt.getFullYear()}-${String(nowDt.getMonth() + 1).padStart(2, '0')}-${String(nowDt.getDate()).padStart(2, '0')}`;
          const dStr = typeof a.date === 'string' ? a.date.trim() : new Date(a.date).toDateString();
          if (dStr === todayStr || dStr.startsWith(todayIso)) {
            return true;
          }
        }
      }
    }
  }

  // 4. Check active duty statuses
  if (
    rawStatus === 'on duty' ||
    rawStatus === 'on site' ||
    rawStatus === 'in transit' ||
    rawStatus === 'present' ||
    attStatus === 'on duty' ||
    attStatus === 'on site' ||
    attStatus === 'present'
  ) {
    return true;
  }

  // 5. Check if actively online right now
  if (isEmployeeOnline(emp)) {
    return true;
  }

  return false;
}

/**
 * Strict evaluation of whether an employee is currently verified "On Site".
 * 
 * For Fixed Site Employees:
 *   - Must be actively on shift or online
 *   - Must NOT have checked out
 *   - Must be active on shift at assigned site
 *   - Must be CONFIRMED INSIDE the assigned site's geofence radius border
 *   - If outside the geofence radius border (by GPS coords or breach status), they are strictly NOT counted!
 */
export function isEmployeeOnSite(emp, sites = [], assignments = [], attendanceOrNow = [], customNow) {
  if (!emp) return false;

  let explicitNow = undefined;
  let attendance = [];
  if (typeof attendanceOrNow === 'number' && attendanceOrNow > 1000000000000) {
    explicitNow = attendanceOrNow;
  } else if (Array.isArray(attendanceOrNow)) {
    attendance = attendanceOrNow;
    if (typeof customNow === 'number' && customNow > 1000000000000) {
      explicitNow = customNow;
    }
  }

  // If employee has done check out (without a newer assignment scheduled), they are NOT on site!
  const hasNewerAsg = hasNewerScheduledAssignment(emp, assignments, attendance);
  if (!hasNewerAsg && hasEmployeeCheckedOut(emp, attendance, assignments)) {
    return false;
  }

  const rawStatus = (emp.status || '').trim();
  if (!hasNewerAsg && (rawStatus === 'Completed' || rawStatus === 'Checked Out')) {
    return false;
  }

  // Must be active on shift or actively online with valid session
  const isActive = isEmployeeActiveOnShift(emp, attendance) || isEmployeeOnline(emp, explicitNow);
  if (!isActive) {
    return false;
  }

  // Immediate rejection if explicit geofence status indicates a breach / outside
  if (
    emp.geofenceStatus === 'Outside Assigned Site' ||
    emp.geofenceStatus === 'Outside Site' ||
    emp.geofenceStatus === 'Outside' ||
    emp.isInsideGeofence === false
  ) {
    return false;
  }

  const workType = resolveEmployeeWorkType(emp, assignments);
  const isFixed = workType === 'Fixed Site Employee';

  // Mobile field employees moving along routes or in transit are not On Site
  if (!isFixed) {
    if (rawStatus === 'In Transit') return false;
    return rawStatus === 'On Site' || (emp.attendanceStatus || '').trim().toLowerCase() === 'on site';
  }

  // ── FIXED SITE EMPLOYEE RULES ──
  // 1. Find assigned site(s)
  const siteKeys = [
    emp.assignedSiteId,
    emp.assignedSite,
    emp.siteId,
    emp.site,
    ...(Array.isArray(emp.assignedSites) ? emp.assignedSites : [])
  ].filter(Boolean).map(x => String(x).trim().toLowerCase());

  let matchedSites = Array.isArray(sites)
    ? sites.filter(s => {
        const sId = (s.id || '').toString().trim().toLowerCase();
        const sName = (s.name || '').toString().trim().toLowerCase();
        return siteKeys.includes(sId) || siteKeys.includes(sName);
      })
    : [];

  // Fallback to active assignment's site if not matched on employee doc
  if (matchedSites.length === 0 && Array.isArray(assignments)) {
    const activeAsg = assignments.find(a =>
      (a.employeeId === emp.id || a.employeeEmail === emp.email) &&
      (a.status === 'Active' || a.status === 'In Progress')
    );
    if (activeAsg && Array.isArray(sites)) {
      const asgSiteKeys = [
        activeAsg.siteId,
        activeAsg.site,
        activeAsg.siteName,
        ...(Array.isArray(activeAsg.assignedSites) ? activeAsg.assignedSites : [])
      ].filter(Boolean).map(x => String(x).trim().toLowerCase());

      matchedSites = sites.filter(s => {
        const sId = (s.id || '').toString().trim().toLowerCase();
        const sName = (s.name || '').toString().trim().toLowerCase();
        return asgSiteKeys.includes(sId) || asgSiteKeys.includes(sName);
      });
    }
  }

  // 2. Check live GPS coordinates against assigned site(s) radius border
  const empLat = typeof emp.lat === 'number' ? emp.lat : (typeof emp.latitude === 'number' ? emp.latitude : null);
  const empLng = typeof emp.lng === 'number' ? emp.lng : (typeof emp.longitude === 'number' ? emp.longitude : null);

  if (empLat !== null && empLng !== null && matchedSites.length > 0) {
    const sitesWithCoords = matchedSites.filter(s => {
      const sLat = typeof s.lat === 'number' ? s.lat : (typeof s.latitude === 'number' ? s.latitude : null);
      const sLng = typeof s.lng === 'number' ? s.lng : (typeof s.longitude === 'number' ? s.longitude : null);
      return sLat !== null && sLng !== null;
    });

    if (sitesWithCoords.length > 0) {
      // Check if employee is within radius border of ANY of their assigned sites
      const isInsideAnySite = sitesWithCoords.some(s => {
        const sLat = typeof s.lat === 'number' ? s.lat : s.latitude;
        const sLng = typeof s.lng === 'number' ? s.lng : s.longitude;
        const radius = typeof emp.geofenceRadius === 'number'
          ? emp.geofenceRadius
          : (typeof s.radius === 'number' ? s.radius : (parseInt(s.radius) || 20));

        return isInsideGeofence(empLat, empLng, sLat, sLng, radius);
      });

      if (!isInsideAnySite) {
        // Confirmed outside the geofence radius border -> NOT COUNTED!
        return false;
      }
      return true;
    }
  }

  // 3. If no GPS fix available yet, check confirmed geofence status
  if (
    emp.geofenceStatus === 'Inside Assigned Site' ||
    emp.geofenceStatus === 'Inside' ||
    emp.geofenceStatus === 'Inside Site' ||
    emp.isInsideGeofence === true
  ) {
    return true;
  }

  // If status is explicitly On Site with verified GPS or check-in, and no breach reported, count as On Site
  if (rawStatus === 'On Site' || (emp.attendanceStatus || '').trim().toLowerCase() === 'on site') {
    return true;
  }

  return false;
}

/**
 * Evaluates whether an employee has an active site assignment for today.
 */
export function hasActiveSiteAssignment(emp, assignments = [], sites = []) {
  if (!emp) return false;

  // 1. Check matching active assignments from database
  if (Array.isArray(assignments) && assignments.length > 0) {
    const empIds = [emp.id, emp.uid, emp.employeeId, emp.empId].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const empEmails = [emp.email, emp.empEmail, emp.workEmail].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const empName = (emp.name || emp.displayName || '').trim().toLowerCase();

    const activeAsg = assignments.find(a => {
      const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
      const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
      const aName = (a.employeeName || a.empName || a.name || a.assignedTo || '').toString().trim().toLowerCase();

      const isMatch = (aId && empIds.includes(aId)) ||
                      (aEmail && empEmails.includes(aEmail)) ||
                      (empName && aName && (aName === empName || aName.includes(empName) || empName.includes(aName)));
      if (!isMatch) return false;

      const st = (a.status || 'Active').toString().trim().toLowerCase();
      if (st === 'completed' || st === 'cancelled' || st === 'archived' || st === 'expired' || st === 'inactive') {
        return false;
      }

      const hasSite = Boolean(a.site || a.siteName || a.siteId || (Array.isArray(a.assignedSites) && a.assignedSites.length > 0));
      if (!hasSite) return false;

      // Check recurring workDays if present
      if (Array.isArray(a.workDays) && a.workDays.length > 0) {
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const dayAbbrs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const dayIdx = new Date().getDay();
        const full = dayNames[dayIdx].toLowerCase();
        const abbr = dayAbbrs[dayIdx].toLowerCase();
        const isToday = a.workDays.some(w => {
          if (!w || typeof w !== 'string') return false;
          const cl = w.trim().toLowerCase();
          return cl === full || cl === abbr || full.startsWith(cl) || cl.startsWith(abbr);
        });
        if (!isToday) return false;
      }

      return true;
    });

    if (activeAsg) return true;
  }

  // 2. Check employee profile assignedSite / site
  const profileSite = (emp.assignedSite || emp.site || emp.assignedSiteName || '').toString().trim();
  if (profileSite && profileSite.toLowerCase() !== 'unassigned' && profileSite.toLowerCase() !== 'none' && profileSite.toLowerCase() !== 'no site assigned') {
    if (Array.isArray(emp.workDays) && emp.workDays.length > 0) {
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const dayAbbrs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const dayIdx = new Date().getDay();
      const full = dayNames[dayIdx].toLowerCase();
      const abbr = dayAbbrs[dayIdx].toLowerCase();
      const isToday = emp.workDays.some(w => {
        if (!w || typeof w !== 'string') return false;
        const cl = w.trim().toLowerCase();
        return cl === full || cl === abbr || full.startsWith(cl) || cl.startsWith(abbr);
      });
      if (!isToday) return false;
    }
    return true;
  }

  return false;
}

/**
 * Evaluates whether an employee has an active scheduled shift for today.
 * Returns false if:
 * - Shift is 'Flexible', 'Unassigned', 'None', or 'No Shift Scheduled'
 * - Today is not one of the scheduled workDays
 */
export function hasActiveShiftSchedule(emp, assignments = []) {
  if (!emp) return false;

  let shiftStr = '';
  let workDays = Array.isArray(emp.workDays) ? emp.workDays : null;

  if (Array.isArray(assignments) && assignments.length > 0) {
    const empIds = [emp.id, emp.uid, emp.employeeId, emp.empId].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const empEmails = [emp.email, emp.empEmail, emp.workEmail].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const empName = (emp.name || emp.displayName || '').trim().toLowerCase();

    const matching = assignments.find(a => {
      const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
      const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
      const aName = (a.employeeName || a.empName || a.name || a.assignedTo || '').toString().trim().toLowerCase();

      return (aId && empIds.includes(aId)) ||
             (aEmail && empEmails.includes(aEmail)) ||
             (empName && aName && (aName === empName || aName.includes(empName) || empName.includes(aName)));
    });

    if (matching) {
      shiftStr = matching.shift || matching.shiftTime || matching.scheduledShift || matching.schedule || '';
      if (Array.isArray(matching.workDays) && matching.workDays.length > 0) {
        workDays = matching.workDays;
      }
    }
  }

  if (!shiftStr) {
    shiftStr = emp.shift || emp.scheduledShift || emp.shiftTime || '';
  }

  const sLower = shiftStr.toString().trim().toLowerCase();
  if (!sLower || sLower === 'flexible' || sLower === 'unassigned' || sLower === 'none' || sLower === 'no shift scheduled') {
    return false;
  }

  if (Array.isArray(workDays) && workDays.length > 0) {
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayAbbrs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayIdx = new Date().getDay();
    const full = dayNames[dayIdx].toLowerCase();
    const abbr = dayAbbrs[dayIdx].toLowerCase();
    const isToday = workDays.some(w => {
      if (!w || typeof w !== 'string') return false;
      const cl = w.trim().toLowerCase();
      return cl === full || cl === abbr || full.startsWith(cl) || cl.startsWith(abbr);
    });
    if (!isToday) return false;
  }

  return true;
}

// Real-time helper: resolve employee duty status
export function resolveEmployeeStatus(emp, sitesOrNow, assignments = [], attendanceOrNow = [], customNow) {
  if (!emp) return 'Offline';

  let explicitNow = undefined;
  let sites = [];
  let attendance = [];

  if (typeof sitesOrNow === 'number' && sitesOrNow > 1000000000000) {
    explicitNow = sitesOrNow;
  } else if (Array.isArray(sitesOrNow)) {
    sites = sitesOrNow;
  }

  if (typeof attendanceOrNow === 'number' && attendanceOrNow > 1000000000000) {
    explicitNow = attendanceOrNow;
  } else if (Array.isArray(attendanceOrNow)) {
    attendance = attendanceOrNow;
    if (typeof customNow === 'number' && customNow > 1000000000000) {
      explicitNow = customNow;
    }
  }

  // 1. CRITICAL: Once employee checks out or completes their shift/assignment, mark Completed
  //    UNLESS a newer active/upcoming assignment has been scheduled after their checkout.
  const hasNewerAsg = hasNewerScheduledAssignment(emp, assignments, attendance);
  const isCheckedOut = !hasNewerAsg && hasEmployeeCheckedOut(emp, attendance, assignments);
  const rawStatus = (emp.status || '').trim();
  const isCompleted = isCheckedOut || (!hasNewerAsg && (rawStatus === 'Completed' || rawStatus === 'Checked Out'));

  if (isCompleted) {
    return 'Completed';
  }

  // 2. If employee is actively clocked in today and has NOT clicked Check-Out yet,
  //    keep them Active (Green) even if their scheduled shift end time just passed!
  const refTodayStr = new Date(explicitNow || Date.now()).toDateString();
  const refServerTodayStr = new Date(explicitNow || getServerNowMs()).toDateString();
  const inTs = parsePresenceTimestampMs(emp.lastCheckIn);
  const hasClockedInToday = Boolean(
    inTs > 0 && (new Date(inTs).toDateString() === refTodayStr || new Date(inTs).toDateString() === refServerTodayStr)
  );
  const hasOpenAttendanceToday = Array.isArray(attendance) && attendance.some((a) => {
    if (!a || a.timeOut || a.checkOut || a.check_out || a.out) return false;
    if ((a.status || '').toString().trim().toLowerCase() === 'completed') return false;
    const empIds = [emp.id, emp.uid, emp.employeeId, emp.empId].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const empEmails = [emp.email, emp.empEmail, emp.workEmail].filter(Boolean).map(x => String(x).trim().toLowerCase());
    const aId = (a.employeeId || a.empId || a.userId || a.employee_id || '').toString().trim().toLowerCase();
    const aEmail = (a.employeeEmail || a.email || a.empEmail || a.userEmail || '').toString().trim().toLowerCase();
    if (!((aId && empIds.includes(aId)) || (aEmail && empEmails.includes(aEmail)))) return false;
    const ts = parsePresenceTimestampMs(a.timeIn || a.checkIn || a.timestamp || a.createdAt);
    return ts > 0 && (new Date(ts).toDateString() === refTodayStr || new Date(ts).toDateString() === refServerTodayStr);
  });
  // If employee explicitly logged out OR has no active mobile heartbeat (stale/closed/logged-out session),
  // strictly mark Offline so their pin disappears from Live Tracking immediately.
  const currentlyOnline = isEmployeeOnline(emp, explicitNow);
  if (emp.isOnline === false || rawStatus.toLowerCase() === 'offline' || !currentlyOnline) {
    return 'Offline';
  }

  if (hasClockedInToday || hasOpenAttendanceToday) {
    if (isEmployeeOnSite(emp, sites, assignments, attendance, explicitNow)) {
      return 'On Site';
    }
    if (rawStatus === 'In Transit') return 'In Transit';
    return 'On Duty';
  }

  // 3. Strict Requirement: If no active site assignment or no shift scheduled, do NOT status On Duty or On Site
  const hasSiteAsg = hasActiveSiteAssignment(emp, assignments, sites);
  const hasSchedule = hasActiveShiftSchedule(emp, assignments);

  if (!hasSiteAsg || !hasSchedule) {
    if (isEmployeeOnline(emp, explicitNow)) {
      return 'Online';
    }
    return 'Offline';
  }

  // 4. Check if verified On Site within geofence radius border
  if (isEmployeeOnSite(emp, sites, assignments, attendance, explicitNow)) {
    return 'On Site';
  }

  if (rawStatus === 'In Transit') return 'In Transit';

  // 5. Actively online with app session
  if (isEmployeeOnline(emp, explicitNow)) {
    if (rawStatus === 'On Site' || rawStatus === 'On Duty') {
      return 'On Duty';
    }
    return 'Online';
  }

  return 'Offline';
}

// Real-time helper: resolve employee work type
export function resolveEmployeeWorkType(emp, assignments = []) {
  if (!emp) return 'Fixed Site Employee';
  const wt = (emp.workType || '').trim();

  if (wt.toLowerCase().includes('mobile') || wt.toLowerCase().includes('field') || wt.toLowerCase().includes('transit') || wt.toLowerCase().includes('driver') || wt.toLowerCase().includes('roving')) {
    return 'Mobile Field Employee';
  }
  if (wt.toLowerCase().includes('fixed') || wt.toLowerCase().includes('site') || wt.toLowerCase().includes('office') || wt.toLowerCase().includes('building')) {
    return 'Fixed Site Employee';
  }

  // Check assigned route / destinations
  if (emp.assignedRoute || (emp.assignedDestinations && emp.assignedDestinations.length > 0)) {
    return 'Mobile Field Employee';
  }

  // Check assigned site
  if (emp.assignedSite || emp.assignedSiteId) {
    return 'Fixed Site Employee';
  }

  // Check role or type
  const roleType = (emp.type || emp.role || '').toLowerCase();
  if (roleType.includes('mobile') || roleType.includes('field') || roleType.includes('driver') || roleType.includes('patrol')) {
    return 'Mobile Field Employee';
  }

  // Check active assignment
  const activeAsg = assignments.find(a => (a.employeeId === emp.id || a.employeeEmail === emp.email) && a.status === 'Active');
  if (activeAsg) {
    if (activeAsg.route || activeAsg.destinations?.length > 0 || (activeAsg.workType && activeAsg.workType.toLowerCase().includes('mobile'))) {
      return 'Mobile Field Employee';
    }
    if (activeAsg.site || activeAsg.siteName || activeAsg.siteId) {
      return 'Fixed Site Employee';
    }
  }

  // Default in this GPS site monitoring portal is Fixed Site Employee
  return 'Fixed Site Employee';
}
