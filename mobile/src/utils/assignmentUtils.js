import { auth, db, collection, getDocs } from '../firebase';

function parseTimeToHoursMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const str = timeStr.trim();
  if (!str) return null;

  const ampmMatch = str.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = parseInt(ampmMatch[2], 10);
    const s = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
    const ampm = ampmMatch[4].toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return { hours: h, minutes: m, seconds: s };
  }

  const h24Match = str.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (h24Match) {
    const h = parseInt(h24Match[1], 10);
    const m = parseInt(h24Match[2], 10);
    const s = h24Match[3] ? parseInt(h24Match[3], 10) : 0;
    return { hours: h, minutes: m, seconds: s };
  }

  return null;
}

export function extractAssignmentDateParts(rawDate) {
  if (!rawDate) return null;
  let y, m, d;
  if (rawDate?.toDate && typeof rawDate.toDate === 'function') {
    try { const dt = rawDate.toDate(); y = dt.getFullYear(); m = dt.getMonth(); d = dt.getDate(); } catch (_) {}
  } else if (typeof rawDate?.seconds === 'number') {
    const dt = new Date(rawDate.seconds * 1000); y = dt.getFullYear(); m = dt.getMonth(); d = dt.getDate();
  } else if (typeof rawDate === 'number') {
    const dt = new Date(rawDate); y = dt.getFullYear(); m = dt.getMonth(); d = dt.getDate();
  } else if (typeof rawDate === 'string') {
    const trimmed = rawDate.trim();
    const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymdMatch) {
      y = parseInt(ymdMatch[1], 10);
      m = parseInt(ymdMatch[2], 10) - 1;
      d = parseInt(ymdMatch[3], 10);
    } else {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        y = parsed.getFullYear();
        m = parsed.getMonth();
        d = parsed.getDate();
      }
    }
  }

  if (y === undefined || m === undefined || d === undefined) return null;
  return { year: y, month: m, day: d };
}

/**
 * Authoritative helper: returns true if an employee/assignment is a Mobile Field Employee.
 * Geofence Boundary Violation anomalies apply ONLY to Fixed Site Employees — NEVER to Mobile Field Employees
 * during check-in, check-out, or active travel.
 */
export function isMobileFieldEmployee(employee = null, assignment = null, site = null) {
  const empWt = (employee?.workType || '').toString().trim().toLowerCase();
  const empExtra = `${employee?.employeeType || ''} ${employee?.type || ''} ${employee?.role || ''}`.toLowerCase();
  const asgWt = `${assignment?.workType || ''} ${assignment?.employeeType || ''}`.toLowerCase();

  const hasMultiSiteRouting =
    (Array.isArray(employee?.assignedSites) && employee.assignedSites.length > 1) ||
    (Array.isArray(employee?.assignedDestinations) && employee.assignedDestinations.length > 1) ||
    (Array.isArray(employee?.destinationSchedule) && employee.destinationSchedule.length > 1) ||
    Boolean(employee?.assignedSite && String(employee.assignedSite).includes(',')) ||
    (Array.isArray(assignment?.assignedSites) && assignment.assignedSites.length > 1) ||
    (Array.isArray(assignment?.destinationSchedule) && assignment.destinationSchedule.length > 1) ||
    (Array.isArray(site) && site.length > 1);

  // 1. Explicit assignment workType takes priority (supports both Fixed Site & Mobile Field docs in Assignments)
  if (asgWt.includes('mobile') || asgWt.includes('field')) return true;
  if (asgWt.includes('fixed') && !hasMultiSiteRouting) return false;

  // 2. Explicit employee workType
  if (empWt.includes('mobile') || empWt.includes('field')) return true;
  if (empWt.includes('fixed') && !hasMultiSiteRouting) return false;

  // 3. Fallback role/type indicators when workType is absent
  if (empExtra.includes('mobile') || empExtra.includes('field')) return true;

  // 4. Multi-site / route / destination schedules or untyped legacy Assignments docs
  const hasFieldRouting =
    hasMultiSiteRouting ||
    (Array.isArray(employee?.assignedDestinations) && employee.assignedDestinations.length > 0) ||
    (Array.isArray(employee?.destinationSchedule) && employee.destinationSchedule.length > 0) ||
    (Array.isArray(assignment?.destinationSchedule) && assignment.destinationSchedule.length > 0) ||
    Boolean(assignment && !assignment.isVirtualFromProfile && (assignment.originalId || assignment.id));
  if (hasFieldRouting) return true;

  return false;
}

/**
 * Checks if a specific day is included in the assignment workDays.
 */
export function isDayInWorkDays(workDays, targetDate = new Date()) {
  if (!Array.isArray(workDays) || workDays.length === 0) return false;
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayAbbrs = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayIdx = targetDate.getDay();
  const full = dayNames[dayIdx].toLowerCase();
  const abbr = dayAbbrs[dayIdx].toLowerCase();

  return workDays.some(w => {
    if (!w || typeof w !== 'string') return false;
    const clean = w.trim().toLowerCase();
    return clean === full || clean === abbr || full.startsWith(clean) || clean.startsWith(abbr);
  });
}

/**
 * Checks if an assignment's scheduled calendar date has strictly passed.
 * Note: An assignment scheduled for today remains valid throughout today so
 * employees can work and check out without having their worksite vanish.
 */
export function isAssignmentDatePassed(asg, targetDate = new Date()) {
  if (!asg) return false;

  const status = (asg.status || '').toString().trim().toLowerCase();
  if (
    status === 'completed' || 
    status === 'cancelled' || 
    status === 'archived' || 
    status === 'expired' || 
    status === 'inactive' ||
    status.includes('cancel') ||
    status.includes('expired')
  ) {
    return true;
  }

  // Recurring workDays schedule does NOT expire just because the initial assignDate was in the past
  const workDays = asg.workDays || asg.effectiveWorkDays;
  if (Array.isArray(workDays) && workDays.length > 0) {
    const endDateRaw = asg.endDate || asg.untilDate;
    if (endDateRaw) {
      const endParts = extractAssignmentDateParts(endDateRaw);
      if (endParts) {
        const endDt = new Date(endParts.year, endParts.month, endParts.day, 23, 59, 59);
        if (targetDate.getTime() > endDt.getTime()) return true;
      }
    }
    return false;
  }

  // Check scheduled assignment single date
  const rawDate = asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate || asg.scheduledDate || asg.endDate || asg.assignedOn || asg.assignedAt;
  if (!rawDate) return false;

  const dtParts = extractAssignmentDateParts(rawDate);
  if (!dtParts) return false;

  const { year: y, month: m, day: d } = dtParts;
  const now = targetDate;
  const nowY = now.getFullYear();
  const nowM = now.getMonth();
  const nowD = now.getDate();

  // 1. If scheduled assignment date is strictly before today's calendar date, it has PASSED
  if (y < nowY) return true;
  if (y === nowY && m < nowM) return true;
  if (y === nowY && m === nowM && d < nowD) return true;

  // 2. Scheduled for today: Remains valid for check-in and check-out during the entire day
  return false;
}

/**
 * Returns true if the assignment is scheduled and currently active for TODAY.
 * Properly checks recurring workDays (e.g. Mon-Fri fixed employees) as well as single-date shifts.
 */
export function isAssignmentActiveToday(asg, targetDate = new Date()) {
  if (!asg) return false;
  if (isAssignmentDatePassed(asg, targetDate)) return false;

  // 0. If this is an explicit (non-virtual) assignment scheduled specifically for TODAY's date,
  // it is active today regardless of any default Mon-Fri workDays array.
  if (!asg.isVirtualFromProfile) {
    const explicitDateRaw = asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate || asg.scheduledDate;
    if (explicitDateRaw) {
      const explicitParts = extractAssignmentDateParts(explicitDateRaw);
      if (
        explicitParts &&
        explicitParts.year === targetDate.getFullYear() &&
        explicitParts.month === targetDate.getMonth() &&
        explicitParts.day === targetDate.getDate()
      ) {
        return true;
      }
    }
  }

  // 1. Check recurring workDays array
  const workDays = asg.workDays || asg.effectiveWorkDays;
  if (Array.isArray(workDays) && workDays.length > 0) {
    if (isDayInWorkDays(workDays, targetDate)) {
      const startDateRaw = asg.assignDate || asg.startDate || asg.assignedDate;
      if (startDateRaw) {
        const startParts = extractAssignmentDateParts(startDateRaw);
        if (startParts) {
          const startDt = new Date(startParts.year, startParts.month, startParts.day, 0, 0, 0);
          if (targetDate.getTime() < startDt.getTime()) return false;
        }
      }
      return true;
    }
    return false;
  }

  // 2. Check schedule string for day names if workDays array is not explicitly present
  if (typeof asg.schedule === 'string' && (asg.schedule.includes('(') || asg.schedule.includes(','))) {
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const todayAbbr = dayNames[targetDate.getDay()].toLowerCase();
    if (asg.schedule.toLowerCase().includes(todayAbbr)) {
      return true;
    }
  }

  // 3. Fallback to specific single-date match
  const rawDate = asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate || asg.scheduledDate || asg.endDate || asg.assignedOn || asg.assignedAt;
  if (!rawDate) return true;

  const dtParts = extractAssignmentDateParts(rawDate);
  if (!dtParts) return true;

  const now = targetDate;
  return dtParts.year === now.getFullYear() && dtParts.month === now.getMonth() && dtParts.day === now.getDate();
}

/**
 * Determines whether an employee has an explicit, active scheduled shift for today.
 * Returns false if:
 * - Schedule is 'Flexible', 'Unassigned', 'None', or 'No Shift Scheduled'
 * - Assignment has passed or is completed/cancelled
 * - Recurring workDays array is specified and today is NOT one of the scheduled workDays
 * - No assignment and no shift time is assigned to the employee
 *
 * @param {object} [assignment]
 * @param {object} [employee]
 * @param {Date} [targetDate=new Date()]
 * @returns {boolean}
 */
export function hasActiveShiftSchedule(assignment, employee, targetDate = new Date()) {
  const shiftStr = (
    assignment?.shift ||
    assignment?.shiftTime ||
    assignment?.scheduledShift ||
    assignment?.schedule ||
    (assignment?.shiftStart && assignment?.shiftEnd ? `${assignment.shiftStart} - ${assignment.shiftEnd}` : '') ||
    (assignment?.startTime && assignment?.endTime ? `${assignment.startTime} - ${assignment.endTime}` : '') ||
    employee?.shift ||
    employee?.scheduledShift ||
    employee?.shiftTime ||
    (employee?.shiftStart && employee?.shiftEnd ? `${employee.shiftStart} - ${employee.shiftEnd}` : '') ||
    ''
  ).toString().trim();

  if (!shiftStr) return false;

  const sLower = shiftStr.toLowerCase();
  if (
    sLower === 'flexible' ||
    sLower === 'unassigned' ||
    sLower === 'none' ||
    sLower === 'no shift scheduled'
  ) {
    return false;
  }

  // If an explicit assignment is provided, its own date / workDays governs today's schedule.
  // Do NOT override an explicit single-date assignment (e.g., Sunday shift) with employee.workDays.
  if (assignment) {
    if (isAssignmentDatePassed(assignment, targetDate)) {
      return false;
    }
    if (!isAssignmentActiveToday(assignment, targetDate)) {
      return false;
    }
    return true;
  }

  // Fallback for profile-based schedules (Fixed Site Employees without an assignment doc)
  const workDays = employee?.workDays;
  if (Array.isArray(workDays) && workDays.length > 0) {
    if (!isDayInWorkDays(workDays, targetDate)) {
      return false; // Today is not a scheduled workday
    }
  }

  return true;
}

/**
 * Determines whether an employee has an active site assignment for today.
 * Returns false if:
 * - Assignment or profile site is empty, 'Unassigned', 'None', or 'No site assigned'
 * - Assignment date has passed or is inactive
 * - Recurring workDays array is specified and today is NOT one of the scheduled workDays
 *
 * @param {object} [assignment]
 * @param {object} [employee]
 * @param {Date} [targetDate=new Date()]
 * @returns {boolean}
 */
export function hasActiveSiteAssignment(assignment, employee, targetDate = new Date()) {
  if (assignment) {
    const site = (assignment.site || assignment.siteName || '').toString().trim();
    if (site && site.toLowerCase() !== 'unassigned' && site.toLowerCase() !== 'none' && site.toLowerCase() !== 'no site assigned') {
      if (!isAssignmentDatePassed(assignment, targetDate) && isAssignmentActiveToday(assignment, targetDate)) {
        return true;
      }
    }
  }

  const empSite = (employee?.assignedSite || employee?.site || employee?.assignedSiteName || '').toString().trim();
  if (empSite && empSite.toLowerCase() !== 'unassigned' && empSite.toLowerCase() !== 'none' && empSite.toLowerCase() !== 'no site assigned') {
    const workDays = employee?.workDays;
    if (Array.isArray(workDays) && workDays.length > 0) {
      if (!isDayInWorkDays(workDays, targetDate)) {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * Format a single time string (e.g. "08:00", "17:00", "17:00:00", "8:00 AM") into 12-hour format "hh:mm AM/PM"
 */
export function formatSingleTimeToken(t) {
  if (!t || typeof t !== 'string') return '';
  const str = t.trim();
  if (!str) return '';

  const ampmMatch = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const min = ampmMatch[2];
    const ampm = ampmMatch[3].toUpperCase();
    if (h > 12) h = h % 12 || 12;
    if (h === 0) h = 12;
    return `${String(h).padStart(2, '0')}:${min} ${ampm}`;
  }

  const h24Match = str.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24Match) {
    let h = parseInt(h24Match[1], 10);
    const min = h24Match[2];
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${String(h).padStart(2, '0')}:${min} ${ampm}`;
  }

  return str;
}

/**
 * Resolves a unified 12-hour shift string from an assignment or employee object.
 */
export function resolveShift(asg, emp) {
  if (!asg && !emp) return 'Unassigned';

  const raw =
    (asg?.shift && asg.shift.trim())                                     ? asg.shift.trim() :
    (asg?.shiftTime && asg.shiftTime.trim())                             ? asg.shiftTime.trim() :
    (asg?.shiftStart && asg?.shiftEnd)                                   ? `${asg.shiftStart} - ${asg.shiftEnd}` :
    (asg?.startTime && asg?.endTime)                                     ? `${asg.startTime} - ${asg.endTime}` :
    (asg?.shiftStart || asg?.shiftEnd || asg?.startTime || asg?.endTime) ? (asg?.shiftStart || asg?.shiftEnd || asg?.startTime || asg?.endTime) :
    (emp?.shift && emp.shift.trim() && emp.shift !== 'Unassigned')       ? emp.shift.trim() :
    (emp?.shiftTime && emp.shiftTime.trim() && emp.shiftTime !== 'Unassigned') ? emp.shiftTime.trim() :
    (emp?.shiftStart && emp?.shiftEnd)                                   ? `${emp.shiftStart} - ${emp.shiftEnd}` :
    'Unassigned';

  if (!raw || raw === 'Unassigned') return 'Unassigned';

  const parts = raw.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
  if (parts.length === 2) {
    const startFormatted = formatSingleTimeToken(parts[0]);
    const endFormatted = formatSingleTimeToken(parts[1]);
    if (startFormatted && endFormatted) {
      return `${startFormatted} - ${endFormatted}`;
    }
  }

  if (parts.length === 1) {
    const single = formatSingleTimeToken(parts[0]);
    if (single) return single;
  }

  return raw;
}

/**
 * Computes Shift Time Schedule, Working Hours, Shift Start/End Time, and Scheduled Working Days
 * from an assignment or Fixed Site Employee profile.
 */
export function getShiftScheduleDetails(asg, emp) {
  const shiftSchedule = resolveShift(asg, emp);
  let startRaw = asg?.shiftStart || asg?.startTime || emp?.shiftStart || emp?.startTime || '';
  let endRaw = asg?.shiftEnd || asg?.endTime || emp?.shiftEnd || emp?.endTime || '';

  if ((!startRaw || !endRaw) && shiftSchedule && shiftSchedule !== 'Unassigned') {
    const parts = shiftSchedule.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
    if (parts.length >= 2) {
      if (!startRaw) startRaw = parts[0];
      if (!endRaw) endRaw = parts[1];
    }
  }

  const shiftStartTime = formatSingleTimeToken(startRaw) || '08:00 AM';
  const shiftEndTime = formatSingleTimeToken(endRaw) || '05:00 PM';

  const parsedStart = parseTimeToHoursMinutes(startRaw) || parseTimeToHoursMinutes(shiftStartTime);
  const parsedEnd = parseTimeToHoursMinutes(endRaw) || parseTimeToHoursMinutes(shiftEndTime);

  let workingHours = '';
  if (parsedStart && parsedEnd) {
    const startMins = parsedStart.hours * 60 + parsedStart.minutes;
    let endMins = parsedEnd.hours * 60 + parsedEnd.minutes;
    const isOvernight = endMins <= startMins;
    if (isOvernight) {
      endMins += 24 * 60;
    }
    const diffMins = endMins - startMins;
    const hrs = Math.floor(diffMins / 60);
    const mins = diffMins % 60;
    const timeStr = mins === 0 ? `${hrs} hrs` : `${hrs}h ${mins}m`;
    workingHours = isOvernight ? `${timeStr} (overnight)` : timeStr;
  }

  const rawWorkDays =
    (Array.isArray(asg?.workDays) && asg.workDays.length > 0 ? asg.workDays : null) ||
    (Array.isArray(asg?.effectiveWorkDays) && asg.effectiveWorkDays.length > 0 ? asg.effectiveWorkDays : null) ||
    (Array.isArray(emp?.workDays) && emp.workDays.length > 0 ? emp.workDays : null) ||
    (Array.isArray(emp?.scheduleDays) && emp.scheduleDays.length > 0 ? emp.scheduleDays : null) ||
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

  const scheduledWorkingDays = rawWorkDays.join(', ');
  const effectiveSchedule = shiftSchedule && shiftSchedule !== 'Unassigned'
    ? shiftSchedule
    : `${shiftStartTime} - ${shiftEndTime}`;

  return {
    shiftSchedule: effectiveSchedule,
    workingHours: workingHours || '9 hrs',
    shiftTimeAndHours: workingHours ? `${effectiveSchedule} (${workingHours})` : effectiveSchedule,
    shiftStartTime,
    shiftEndTime,
    workDays: rawWorkDays,
    scheduledWorkingDays,
  };
}

/**
 * STRICT: Returns true ONLY if the assignment explicitly belongs to this employee
 * via email, employee ID, or name match.
 * 
 * Removed the "site fallback" that was incorrectly showing any assignment for a site
 * to ALL employees at that site, even if the assignment was for a different employee.
 */
export function isAssignmentForEmployee(asg, empData, userEmail, userName) {
  if (!asg) return false;

  const currentAuthUid = auth?.currentUser?.uid || '';

  // ── Build employee identity sets ──────────────────────────────────────────
  const empIds = [
    empData?.idNum,
    empData?.empId,
    empData?.employeeId,
    empData?.uid,
    currentAuthUid,
    empData?.id,
  ].filter(x => x && x.toString().trim() !== '' && x.toString().trim() !== 'emp_fallback')
   .map(x => x.toString().trim().toLowerCase());

  const userMailClean  = (userEmail || '').trim().toLowerCase();
  const empMailClean   = (empData?.email || '').trim().toLowerCase();
  const rawAuthMail    = (auth?.currentUser?.email || '').trim().toLowerCase();
  const authMailClean  = rawAuthMail && !rawAuthMail.includes('admin@') ? rawAuthMail : '';
  const empEmails      = [...new Set([userMailClean, empMailClean, authMailClean].filter(Boolean))];
  const emailPrefixes  = empEmails.map(e => e.split('@')[0].trim().toLowerCase()).filter(Boolean);

  const empNameClean   = (empData?.name || '').trim().toLowerCase();
  const rawAuthName    = (auth?.currentUser?.displayName || '').trim().toLowerCase();
  const authNameClean  = (rawAuthMail && rawAuthMail.includes('admin@')) ? '' : rawAuthName;
  const passedNameClean = (userName || '').trim().toLowerCase();
  const empNames = [...new Set([empNameClean, authNameClean, passedNameClean].filter(Boolean))];

  // ── Assignment identity fields ─────────────────────────────────────────────
  const asgEmail = (asg.employeeEmail || asg.empEmail || asg.email || asg.userEmail || '').trim().toLowerCase();
  const asgName  = (asg.employeeName  || asg.empName  || asg.assignedTo || asg.assignedEmployee || asg.guard || asg.employee || '').trim().toLowerCase();
  const asgId    = (asg.employeeId    || asg.empId     || asg.employee_id || asg.guardId || '').toString().trim().toLowerCase();
  const asgUid   = (asg.employeeUid   || asg.firebaseUid || asg.uid || asg.userUid || '').toString().trim().toLowerCase();

  // ── 1. UID match ────────────────────────────────────────────────────────────
  if (asgUid && currentAuthUid && asgUid === currentAuthUid.toLowerCase()) return true;
  if (asgUid && empIds.includes(asgUid)) return true;

  // ── 2. Employee ID match ────────────────────────────────────────────────────
  if (asgId && empIds.some(id => id === asgId)) return true;

  // ── 3. Email exact match ────────────────────────────────────────────────────
  if (asgEmail && empEmails.includes(asgEmail)) return true;

  // ── 4. Email prefix match (e.g. "jupiter" matches "jupiter@gmail.com") ─────
  if (asgEmail) {
    const asgEmailPrefix = asgEmail.split('@')[0];
    if (asgEmailPrefix && emailPrefixes.includes(asgEmailPrefix)) return true;
    // Also check if any employee email starts with the assignment email prefix
    if (asgEmailPrefix && empEmails.some(e => e.startsWith(asgEmailPrefix + '@') || e === asgEmail)) return true;
  }

  // ── 5. Name exact match ─────────────────────────────────────────────────────
  if (asgName) {
    if (empNames.some(n => n && n === asgName)) return true;
  }

  // ── 6. Name token overlap (only meaningful tokens, min length 3) ────────────
  // Both sides must have a meaningful name assigned — skip if asgName is blank
  if (asgName && asgName.length > 2) {
    const stopWords = new Set(['employee', 'guard', 'staff', 'user', 'admin', 'security', 'officer', 'unassigned', 'worker']);
    const asgTokens = asgName.split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));

    for (const n of empNames) {
      if (!n || n.length < 2) continue;
      const empTokens = n.split(/\s+/).filter(w => w.length >= 3 && !stopWords.has(w));
      if (empTokens.length > 0 && asgTokens.length > 0) {
        // Require at least one token to match exactly (not just substring)
        if (empTokens.some(et => asgTokens.some(at => et === at))) return true;
      }
    }
  }

  // ── 7. Assigned site match (ONLY if the assignment has NO explicit owner identity) ──
  // Never steal another employee's assignment just because two employees share a site name (e.g., SM Mabolo)!
  const hasExplicitOwner = Boolean(asgUid || asgId || asgEmail || asgName);
  if (!hasExplicitOwner && empData?.assignedSite && empData.assignedSite !== 'Unassigned' && empData.assignedSite !== 'None') {
    const asgSite = (asg.site || asg.siteName || '').trim().toLowerCase();
    const empSite = empData.assignedSite.trim().toLowerCase();
    if (asgSite && empSite && (asgSite === empSite || asgSite.includes(empSite) || empSite.includes(asgSite))) {
      return true;
    }
  }

  return false;
}

/**
 * Deduplicates assignments by both document ID and content key.
 */
export function deduplicateAssignments(assignments) {
  if (!Array.isArray(assignments)) return [];
  const map = new Map();
  for (const item of assignments) {
    if (!item) continue;

    const primaryKey = item.assignmentId || item.id;
    const contentKey = [
      (item.employeeId || item.empId || item.employeeEmail || item.empEmail || item.employeeName || item.empName || '').toString().trim().toLowerCase(),
      (item.site || item.siteName || '').toString().trim().toLowerCase(),
      (item.assignDate || item.scheduleDate || '').toString().trim().toLowerCase(),
      (item.shift || item.shiftTime || '').toString().trim().toLowerCase(),
    ].filter(Boolean).join('__');

    const key = primaryKey || contentKey || Math.random().toString();
    if (!map.has(key)) {
      map.set(key, item);
    } else {
      const existing = map.get(key);
      map.set(key, { ...existing, ...item });
    }
  }
  return Array.from(map.values());
}

/**
 * Checks if an employee is a Mobile Field Employee who does not have an assigned site.
 * Mobile Field Employees cannot check in or check out if they do not have at least one assigned site.
 *
 * @param {object} emp Employee profile object
 * @param {object} [asg] Active assignment object (optional)
 * @param {object} [site] Active site object (optional)
 * @returns {boolean} true if employee is Mobile Field Employee and has NO assigned sites
 */
export function isMobileFieldWithoutSite(emp, asg, site) {
  if (!emp) return false;
  
  const wt = (emp.workType || emp.employeeType || emp.role || '').toString().trim().toLowerCase();
  const isMobile = wt === 'mobile field employee' || wt.includes('mobile');
  if (!isMobile) return false;

  // If the assignment is passed, completed, or missed, it does NOT count as an active worksite
  if (asg && isAssignmentDatePassed(asg)) {
    return true;
  }

  // 1. Check assignedSites array on active assignment
  if (Array.isArray(asg?.assignedSites) && asg.assignedSites.length > 0) {
    const valid = asg.assignedSites.filter(s => s && typeof s === 'string' && s.trim() && s.trim().toLowerCase() !== 'unassigned' && s.trim().toLowerCase() !== 'none');
    if (valid.length > 0) return false;
  }

  // 2. Check active assignment site string or site object
  const asgSite = (asg?.site || asg?.siteName || site?.name || '').toString().trim();
  if (asgSite && asgSite.toLowerCase() !== 'unassigned' && asgSite.toLowerCase() !== 'none') {
    return false;
  }

  // 3. Check site array
  if (Array.isArray(site) && site.length > 0) {
    return false;
  }

  // If no active valid assignment or site is currently scheduled, mobile field employee is blocked
  return true;
}

/**
 * Resolves the scheduled shift end time details.
 */
export function getShiftEndInfo(asgOrShiftStr) {
  let shiftStr = typeof asgOrShiftStr === 'string'
    ? asgOrShiftStr
    : (asgOrShiftStr?.shift || asgOrShiftStr?.shiftTime || asgOrShiftStr?.scheduledShift || '');
  let startStr = typeof asgOrShiftStr === 'object'
    ? (asgOrShiftStr?.shiftStart || asgOrShiftStr?.startTime || '')
    : '';
  let endStr = typeof asgOrShiftStr === 'object'
    ? (asgOrShiftStr?.shiftEnd || asgOrShiftStr?.endTime || '')
    : '';

  if ((!startStr || !endStr) && shiftStr) {
    const parts = shiftStr.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
    if (parts.length >= 2) {
      if (!startStr) startStr = parts[0].trim();
      if (!endStr) endStr = parts[1].trim();
    } else if (parts.length === 1 && !endStr) {
      endStr = parts[0].trim();
    }
  }

  if (!endStr || endStr.toLowerCase() === 'flexible' || endStr.toLowerCase() === 'unassigned' || endStr.toLowerCase() === 'no shift scheduled') {
    return {
      raw: 'Flexible',
      startRaw: startStr || 'Flexible',
      hour: null,
      minute: null,
      seconds: null,
    };
  }

  const parsed = parseTimeToHoursMinutes(endStr);
  return {
    raw: endStr,
    startRaw: startStr,
    hour: parsed?.hours ?? null,
    minute: parsed?.minutes ?? null,
    seconds: parsed?.seconds ?? 0,
  };
}

/**
 * Checks if current check-out time is earlier than the scheduled shift end.
 * @param {object|string} asgOrShift
 * @param {Date|number} [checkTime=new Date()]
 * @param {number} [graceMinutes=15]
 * @returns {{ isEarly: boolean, minutesEarly: number, shiftEndStr: string, shiftEndDt: Date|null }}
 */
export function checkEarlyCheckout(asgOrShift, checkTime = new Date(), graceMinutes = 15) {
  if (!asgOrShift) {
    return {
      isEarly: false,
      minutesEarly: 0,
      shiftEndStr: 'Flexible',
      shiftEndDt: null,
    };
  }

  const endInfo = getShiftEndInfo(asgOrShift);
  if (!endInfo || endInfo.hour === null || endInfo.raw === 'Flexible') {
    return {
      isEarly: false,
      minutesEarly: 0,
      shiftEndStr: 'Flexible',
      shiftEndDt: null,
    };
  }

  const now = checkTime instanceof Date ? checkTime : new Date(checkTime);
  const shiftEndDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endInfo.hour, endInfo.minute, endInfo.seconds || 0);
  const diffMs = shiftEndDt.getTime() - now.getTime();
  const minutesEarly = Math.round(diffMs / 60000);

  return {
    isEarly: minutesEarly >= graceMinutes,
    minutesEarly: Math.max(0, minutesEarly),
    shiftEndStr: endInfo.raw,
    shiftEndDt,
  };
}

/**
 * Checks if current check-out time is later than the scheduled shift end (overtime / late check-out).
 * Handles overnight shifts (where start > end) so evening check-outs before next-day end are not flagged.
 * @param {object|string} asgOrShift
 * @param {Date|number} [checkTime=new Date()]
 * @param {number} [graceMinutes=15]
 * @returns {{ isLateOut: boolean, minutesLateOut: number, shiftEndStr: string, shiftEndDt: Date|null }}
 */
export function checkLateCheckout(asgOrShift, checkTime = new Date(), graceMinutes = 15) {
  if (!asgOrShift) {
    return { isLateOut: false, minutesLateOut: 0, shiftEndStr: 'Flexible', shiftEndDt: null };
  }

  const endInfo = getShiftEndInfo(asgOrShift);
  if (!endInfo || endInfo.hour === null || endInfo.raw === 'Flexible') {
    return { isLateOut: false, minutesLateOut: 0, shiftEndStr: 'Flexible', shiftEndDt: null };
  }

  const now = checkTime instanceof Date ? checkTime : new Date(checkTime);
  const startParsed = endInfo.startRaw ? parseTimeToHoursMinutes(endInfo.startRaw) : null;
  const isOvernight = Boolean(
    startParsed &&
    (endInfo.hour < startParsed.hours || (endInfo.hour === startParsed.hours && endInfo.minute < startParsed.minutes))
  );

  let shiftEndDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endInfo.hour, endInfo.minute, endInfo.seconds || 0);
  if (isOvernight && now.getHours() >= startParsed.hours) {
    // Still on the starting evening of an overnight shift — shift ends tomorrow
    shiftEndDt = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, endInfo.hour, endInfo.minute, endInfo.seconds || 0);
  }

  const diffMs = now.getTime() - shiftEndDt.getTime();
  const minutesLateOut = Math.round(diffMs / 60000);

  return {
    isLateOut: minutesLateOut >= graceMinutes,
    minutesLateOut: Math.max(0, minutesLateOut),
    shiftEndStr: endInfo.raw,
    shiftEndDt,
  };
}

/**
 * Checks whether the scheduled shift's end time has already passed for today.
 * Properly handles overnight shifts (e.g. 09:30 PM - 05:00 AM) so evening check-ins
 * on the starting date are NOT treated as ended.
 * @param {object|string} asgOrShift
 * @param {Date|number} [checkTime=new Date()]
 * @returns {{ ended: boolean, shiftEndStr: string, shiftEndDt: Date|null }}
 */
export function isScheduledShiftEnded(asgOrShift, checkTime = new Date()) {
  if (!asgOrShift) {
    return { ended: false, shiftEndStr: 'Flexible', shiftEndDt: null };
  }

  const endInfo = getShiftEndInfo(asgOrShift);
  if (!endInfo || endInfo.hour === null || endInfo.raw === 'Flexible') {
    return { ended: false, shiftEndStr: 'Flexible', shiftEndDt: null };
  }

  const now = checkTime instanceof Date ? checkTime : new Date(checkTime);
  const startParsed = endInfo.startRaw ? parseTimeToHoursMinutes(endInfo.startRaw) : null;
  const isOvernight = Boolean(
    startParsed &&
    (endInfo.hour < startParsed.hours || (endInfo.hour === startParsed.hours && endInfo.minute < startParsed.minutes))
  );

  if (isOvernight) {
    const startMins = startParsed.hours * 60 + startParsed.minutes;
    const endMins = endInfo.hour * 60 + endInfo.minute;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    // Active overnight window: from startMins until midnight, OR from midnight until endMins
    const inOvernightWindow = nowMins >= startMins || nowMins <= endMins;
    const shiftEndDt = new Date(
      now.getFullYear(),
      now.getMonth(),
      nowMins >= startMins ? now.getDate() + 1 : now.getDate(),
      endInfo.hour,
      endInfo.minute,
      endInfo.seconds || 0
    );
    return { ended: !inOvernightWindow, shiftEndStr: endInfo.raw, shiftEndDt };
  }

  const shiftEndDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endInfo.hour, endInfo.minute, endInfo.seconds || 0);
  return {
    ended: now.getTime() > shiftEndDt.getTime(),
    shiftEndStr: endInfo.raw,
    shiftEndDt,
  };
}

export function parseAttendanceTimestamp(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return isNaN(ts.getTime()) ? null : ts;
  if (typeof ts?.toDate === 'function') {
    try { const d = ts.toDate(); if (d instanceof Date && !isNaN(d.getTime())) return d; } catch (_) {}
  }
  if (typeof ts === 'number') {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof ts === 'object' && ts !== null) {
    if (typeof ts.seconds === 'number') {
      return new Date(ts.seconds * 1000 + (ts.nanoseconds ? Math.floor(ts.nanoseconds / 1e6) : 0));
    }
    if (typeof ts._seconds === 'number') {
      return new Date(ts._seconds * 1000 + (ts._nanoseconds ? Math.floor(ts._nanoseconds / 1e6) : 0));
    }
  }
  if (typeof ts === 'string') {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function checkLateCheckIn(asgOrShift, checkTime = new Date(), graceMinutes = 0) {
  let shiftStr = typeof asgOrShift === 'string' ? asgOrShift : (asgOrShift?.shift || asgOrShift?.shiftTime || asgOrShift?.scheduledShift || '');
  let startStr = typeof asgOrShift === 'object' ? (asgOrShift?.shiftStart || asgOrShift?.startTime || '') : '';
  if (!startStr && shiftStr) {
    const parts = shiftStr.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
    if (parts.length >= 1) {
      startStr = parts[0].trim();
    }
  }

  // If no shift was ever assigned or scheduled, the employee is on a flexible schedule and cannot be late!
  if (!startStr && !shiftStr) {
    return {
      isLate: false,
      minutesLate: 0,
      shiftStartStr: 'Flexible',
      shiftStartDt: null,
    };
  }

  if (startStr.toLowerCase() === 'flexible' || startStr.toLowerCase() === 'unassigned' || startStr.toLowerCase() === 'no shift scheduled') {
    return {
      isLate: false,
      minutesLate: 0,
      shiftStartStr: 'Flexible',
      shiftStartDt: null,
    };
  }

  const parsed = parseTimeToHoursMinutes(startStr);
  if (!parsed) {
    return {
      isLate: false,
      minutesLate: 0,
      shiftStartStr: startStr,
      shiftStartDt: null,
    };
  }

  const now = checkTime instanceof Date ? checkTime : (parseAttendanceTimestamp(checkTime) || new Date(checkTime));
  const shiftStartDt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.hours, parsed.minutes, parsed.seconds);
  const diffMs = now.getTime() - shiftStartDt.getTime();
  const minutesLate = Math.floor(diffMs / 60000);
  const threshold = Math.max(1, Number(graceMinutes) || 0);

  return {
    isLate: minutesLate >= threshold,
    minutesLate: Math.max(0, minutesLate),
    shiftStartStr: startStr,
    shiftStartDt,
  };
}

export function isAttendanceRecordFlagged(r, employeeOrAssignmentShift = null) {
  if (!r) return false;

  // 1. Explicit early check-out flags (only if departure was early by at least 15 mins)
  if (r.earlyCheckOut === true || r.earlyDeparture === true) return true;
  if (typeof r.minutesEarly === 'number' && r.minutesEarly >= 15) return true;

  // 2. Explicit status indicating absence or missed shift
  const st = (r.status || '').toString().trim().toLowerCase();
  if (st === 'missed shift' || st === 'missed' || st === 'absent') {
    return true;
  }

  // 3. Anomaly flags specific to unexcused tardiness or absence
  const aFlag = (r.anomalyFlag || '').toString().toLowerCase();
  if (aFlag.includes('unauthorized absence') || aFlag.includes('late')) {
    return true;
  }

  // 4. Explicit late status saved during check-in
  if (st === 'late' || r.isLate === true || r.late === true) {
    if (typeof r.minutesLate !== 'number' || r.minutesLate >= 15 || r.minutesLate > 0) {
      return true;
    }
  }

  // 5. Resolve effective shift for this record
  const effectiveShift = (
    (r.shift && r.shift !== 'Unassigned' && r.shift !== 'Flexible' && r.shift !== 'No Shift Scheduled' && r.shift !== '08:00 AM - 05:00 PM')
      ? r.shift
      : (employeeOrAssignmentShift && employeeOrAssignmentShift !== 'Unassigned' && employeeOrAssignmentShift !== 'Flexible' && employeeOrAssignmentShift !== 'No Shift Scheduled')
        ? employeeOrAssignmentShift
        : (r.shift && r.shift !== 'Unassigned' && r.shift !== 'Flexible' && r.shift !== 'No Shift Scheduled')
          ? r.shift
          : null
  );

  // If no explicit shift was scheduled for this employee or record, they are on a flexible schedule and cannot be late!
  if (!effectiveShift) {
    return false;
  }

  // 6. If an explicit shift WAS assigned, check if check-in was actually late (>= 15 mins after shift start)
  const rawTimeIn = r.timeIn || r.checkIn || r.check_in;
  if (rawTimeIn) {
    const timeInDate = parseAttendanceTimestamp(rawTimeIn);
    if (timeInDate) {
      const lateCheck = checkLateCheckIn(effectiveShift, timeInDate, 0);
      if (lateCheck.isLate) return true;
    }
  }

  return false;
}

export function getShiftDurationMinutes(shiftStr) {
  if (!shiftStr || typeof shiftStr !== 'string') return 480;
  const parts = shiftStr.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
  if (parts.length < 2) return 480;
  const start = parseTimeToHoursMinutes(parts[0].trim());
  const end = parseTimeToHoursMinutes(parts[1].trim());
  if (!start || !end) return 480;
  let diff = (end.hours * 60 + end.minutes) - (start.hours * 60 + start.minutes);
  if (diff <= 0) diff += 1440;
  return diff >= 60 && diff <= 1440 ? diff : 480;
}

export function calculateRecordPunctualityScore(r, employeeOrAssignmentShift = null) {
  if (!r) return 1;
  const st = (r.status || '').toString().trim().toLowerCase();
  const aFlag = (r.anomalyFlag || '').toString().toLowerCase();

  // Absent / Missed Shift gets 0% credit
  if (st === 'missed shift' || st === 'missed' || st === 'absent' || aFlag.includes('unauthorized absence')) {
    return 0;
  }

  // On-time attended shift gets 100% credit
  if (!isAttendanceRecordFlagged(r, employeeOrAssignmentShift)) {
    return 1;
  }

  // Attended shift with Late Check-In or Early Check-Out gets partial punctuality credit
  // proportional to the scheduled shift duration so an attended late check-in never drops to 0.0%
  const effectiveShift = (
    (r.shift && r.shift !== 'Unassigned' && r.shift !== 'Flexible' && r.shift !== 'No Shift Scheduled')
      ? r.shift
      : (employeeOrAssignmentShift && employeeOrAssignmentShift !== 'Unassigned' && employeeOrAssignmentShift !== 'Flexible' && employeeOrAssignmentShift !== 'No Shift Scheduled')
        ? employeeOrAssignmentShift
        : '08:00 AM - 05:00 PM'
  );

  const shiftDurationMins = getShiftDurationMinutes(effectiveShift);

  let minsLate = typeof r.minutesLate === 'number' && r.minutesLate > 0 ? r.minutesLate : 0;
  if (!minsLate) {
    const rawTimeIn = r.timeIn || r.checkIn || r.check_in;
    const timeInDate = parseAttendanceTimestamp(rawTimeIn);
    if (timeInDate && effectiveShift) {
      const lateCheck = checkLateCheckIn(effectiveShift, timeInDate, 0);
      if (lateCheck.isLate) minsLate = lateCheck.minutesLate;
    }
  }
  if (!minsLate && (st === 'late' || r.isLate === true || r.late === true || aFlag.includes('late'))) {
    minsLate = 15;
  }

  const minsEarly = typeof r.minutesEarly === 'number' && r.minutesEarly >= 15 ? r.minutesEarly : 0;
  const totalPenaltyMins = minsLate + minsEarly;
  const rawScore = 1 - (totalPenaltyMins / shiftDurationMins);

  return Math.max(0.5, Math.min(0.95, rawScore));
}

export function calculateMonthlyAttendanceMetrics(records = [], employeeOrAssignmentShift = null) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      daysWorked: 0,
      missedCount: 0,
      flaggedCount: 0,
      onTimeCount: 0,
      totalShifts: 0,
      monthlyRate: '100.0',
      monthRateRounded: 100,
    };
  }

  // Deduplicate records across 'Attendance' and 'attendance' collections
  const uniqueMap = new Map();
  records.forEach((r, idx) => {
    if (!r) return;
    const rawIn = r.timeIn || r.checkIn || r.check_in || r.date || r.createdAt;
    const dt = parseAttendanceTimestamp(rawIn);
    const dayKey = dt ? `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}_${Math.floor(dt.getTime() / 60000)}` : null;
    const key = r.id || dayKey || `rec_${idx}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, r);
    }
  });

  const uniqueRecords = Array.from(uniqueMap.values());
  const isMissedRec = (r) => {
    const st = (r.status || '').toString().trim().toLowerCase();
    return st === 'missed shift' || st === 'absent' || st === 'missed';
  };

  const workedRecords = uniqueRecords.filter(r => !isMissedRec(r));
  const missedRecords = uniqueRecords.filter(r => isMissedRec(r));

  const daysWorked = workedRecords.length;
  const missedCount = missedRecords.length;
  const flaggedCount = uniqueRecords.filter(r => isAttendanceRecordFlagged(r, employeeOrAssignmentShift)).length;
  const lateWorkedCount = workedRecords.filter(r => isAttendanceRecordFlagged(r, employeeOrAssignmentShift)).length;
  const onTimeCount = Math.max(0, daysWorked - lateWorkedCount);
  const totalShifts = daysWorked + missedCount;

  if (totalShifts === 0) {
    return {
      daysWorked: 0,
      missedCount: 0,
      flaggedCount: 0,
      onTimeCount: 0,
      totalShifts: 0,
      monthlyRate: '100.0',
      monthRateRounded: 100,
    };
  }

  const totalScore = uniqueRecords.reduce(
    (sum, r) => sum + calculateRecordPunctualityScore(r, employeeOrAssignmentShift),
    0
  );
  const pct = Math.max(0, Math.min(100, (totalScore / totalShifts) * 100));

  return {
    daysWorked,
    missedCount,
    flaggedCount,
    onTimeCount,
    totalShifts,
    monthlyRate: pct.toFixed(1),
    monthRateRounded: Math.round(pct),
  };
}

/**
 * Resolves current assignment, site, shift, and today's attendance for Chatbot queries.
 * Handles cases where employee has checked in, has an active assignment, or has site from profile.
 */
export async function getChatbotAssignmentContext(emp, userEmail, propUser) {
  const currentUserName = (
    emp?.name ||
    propUser?.name ||
    propUser?.displayName ||
    auth.currentUser?.displayName ||
    ''
  ).trim();

  // 1. Fetch Today's Attendance record
  let todayRecord = null;
  try {
    const qAtt1 = await getDocs(collection(db, 'Attendance')).catch(() => null);
    const qAtt2 = await getDocs(collection(db, 'attendance')).catch(() => null);
    const allAtt = [...(qAtt1?.docs || []), ...(qAtt2?.docs || [])].map(d => ({ id: d.id, ...d.data() }));

    const myEmail = (userEmail || emp?.email || '').toLowerCase();
    const myName = currentUserName.toLowerCase();
    const myId = (emp?.id || emp?.idNum || emp?.empId || '').toLowerCase();

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    todayRecord = allAtt.find(att => {
      const aMail = (att.email || '').toLowerCase();
      const aName = (att.employeeName || '').toLowerCase();
      const aId = (att.employee_id || att.employeeId || '').toLowerCase();

      const isMatch = (myEmail && aMail === myEmail) ||
                      (myName && (aName === myName || aName.includes(myName) || myName.includes(aName))) ||
                      (myId && aId === myId);
      if (!isMatch) return false;

      const raw = att.date || att.timeIn || att.checkIn || att.createdAt;
      if (!raw) return false;
      const d = parseAttendanceTimestamp(raw);
      return Boolean(d && !isNaN(d.getTime()) && d >= today);
    });
  } catch (e) {}

  // 2. Fetch Assignments from database
  let cleanDocs = [];
  try {
    const q1 = await getDocs(collection(db, 'Assignments')).catch(() => null);
    const q2 = await getDocs(collection(db, 'assignments')).catch(() => null);
    const all = [...(q1?.docs || []), ...(q2?.docs || [])].map(d => ({ id: d.id, ...d.data() }));
    cleanDocs = all.filter(a => isAssignmentForEmployee(a, emp, userEmail, currentUserName));
  } catch (e) {}

  // Find active assignment strictly for TODAY or active non-passed shifts
  let activeAsg = cleanDocs.find(a => isAssignmentActiveToday(a));
  if (!activeAsg && cleanDocs.length > 0) {
    activeAsg = cleanDocs.find(a => {
      const st = (a.status || 'Active').toLowerCase();
      const isActiveStatus = st === 'active' || st === 'in progress' || st === 'ongoing' || st === 'assigned' || st === 'on duty' || st === 'upcoming';
      return isActiveStatus && !isAssignmentDatePassed(a);
    }) || null;
  }

  // 3. Resolve Site Name
  let siteName = activeAsg?.site || activeAsg?.siteName || todayRecord?.siteName || todayRecord?.assignedSite || emp?.assignedSite || emp?.site;
  if (siteName && typeof siteName === 'string' && siteName.includes(',')) {
    siteName = siteName.split(',')[0].trim();
  }

  // 4. Resolve Shift
  let shift = resolveShift(activeAsg, emp) || todayRecord?.shift || emp?.shift || '08:00 AM - 05:00 PM';
  if (!shift || shift === 'Unassigned') shift = '08:00 AM - 05:00 PM';

  // 5. Resolve Date
  let dateStr = activeAsg?.assignDate || activeAsg?.date || 'Today';

  // 6. Resolve Address
  let address = activeAsg?.siteAddress || activeAsg?.address || todayRecord?.locationAddress || todayRecord?.actualLocation;
  if (!address && siteName) {
    try {
      const qSites = await getDocs(collection(db, 'Sites')).catch(() => null);
      if (qSites && !qSites.empty) {
        const sMatch = qSites.docs.find(d => {
          const sData = d.data();
          const sN = (sData.name || d.id || '').toLowerCase();
          return sN === siteName.toLowerCase() || sN.includes(siteName.toLowerCase()) || siteName.toLowerCase().includes(sN);
        });
        if (sMatch) {
          address = sMatch.data().address;
        }
      }
    } catch (_) {}
  }
  if (!address) address = 'Registered Worksite Address';

  // 7. Format Status
  let statusText = 'Active';
  let checkInTimeStr = '';
  let checkOutTimeStr = '';

  if (todayRecord?.timeIn || todayRecord?.checkIn) {
    const rawIn = todayRecord.timeIn || todayRecord.checkIn;
    const inD = parseAttendanceTimestamp(rawIn);
    if (inD && !isNaN(inD.getTime())) {
      checkInTimeStr = inD.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
    }
  }

  if (todayRecord?.timeOut || todayRecord?.checkOut) {
    const rawOut = todayRecord.timeOut || todayRecord.checkOut;
    const outD = parseAttendanceTimestamp(rawOut);
    if (outD && !isNaN(outD.getTime())) {
      checkOutTimeStr = outD.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
    }
  }

  const isCheckedOut = Boolean(
    checkOutTimeStr ||
    todayRecord?.timeOut ||
    todayRecord?.checkOut ||
    String(todayRecord?.status || '').toLowerCase() === 'completed'
  );
  const isCheckedIn = Boolean(checkInTimeStr && !isCheckedOut);
  const hasAssignment = Boolean(
    siteName &&
    typeof siteName === 'string' &&
    siteName.trim().toLowerCase() !== 'unassigned' &&
    siteName.trim().toLowerCase() !== 'none'
  );

  const hasSchedule = hasActiveShiftSchedule(activeAsg, emp);
  const hasValidSiteAsg = hasActiveSiteAssignment(activeAsg, emp);

  if (isCheckedOut) {
    statusText = `Completed (Checked out at ${checkOutTimeStr})`;
  } else if (isCheckedIn && hasValidSiteAsg && hasSchedule) {
    statusText = `On Duty (Checked in at ${checkInTimeStr})`;
  } else if (isCheckedIn) {
    statusText = `Online (Checked in at ${checkInTimeStr})`;
  } else if (activeAsg?.status) {
    statusText = activeAsg.status;
  }

  return {
    hasAssignment,
    siteName: siteName || 'Unassigned Site',
    address,
    shift,
    dateStr,
    statusText,
    checkInTimeStr,
    checkOutTimeStr,
    isCheckedIn,
    isCheckedOut,
    todayRecord,
    assignment: activeAsg,
  };
}

/**
 * Personalize anomaly alert text for mobile employee view.
 * Converts 3rd person reports ("Employee Juan Dela Cruz did not check in...")
 * into 2nd person statements ("You did not check in...") for the logged-in employee's cards.
 */
export function personalizeAnomalyDescription(text, empNames = []) {
  if (!text || typeof text !== 'string') return text || '';
  let out = text;

  // 0. "Employee [Name] checked out early / departed early / left early" -> "You checked out early..."
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+checked out early/gi, 'You checked out early');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+checked out/gi, 'You checked out');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+clocked out early/gi, 'You clocked out early');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+clocked out/gi, 'You clocked out');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+departed early/gi, 'You departed early');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+departed/gi, 'You departed');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+left early/gi, 'You left early');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+left/gi, 'You left');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+is still clocked in/gi, 'You are still clocked in');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+clocked in/gi, 'You clocked in');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+stepped outside/gi, 'You stepped outside');

  // 1. "Employee <Name> did not check in" -> "You did not check in"
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+did not check in/gi, 'You did not check in');
  out = out.replace(/Employee\s+did not check in/gi, 'You did not check in');

  // 2. "Employee <Name> checked in but failed to check out" -> "You checked in but failed to check out"
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+checked in but failed to check out/gi, 'You checked in but failed to check out');
  out = out.replace(/Employee\s+checked in but failed to check out/gi, 'You checked in but failed to check out');

  // 3. "Employee <Name> failed to check in / check out"
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+failed to check in/gi, 'You failed to check in');
  out = out.replace(/Employee\s+failed to check in/gi, 'You failed to check in');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+failed to check out/gi, 'You failed to check out');
  out = out.replace(/Employee\s+failed to check out/gi, 'You failed to check out');

  // 4. "Employee <Name> has not checked in / checked out"
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+has not checked in/gi, 'You have not checked in');
  out = out.replace(/Employee\s+has not checked in/gi, 'You have not checked in');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+has not checked out/gi, 'You have not checked out');
  out = out.replace(/Employee\s+has not checked out/gi, 'You have not checked out');

  // 5. "Employee <Name> is/was outside the assigned geofence" -> "You are/were outside the assigned geofence"
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+is outside/gi, 'You are outside');
  out = out.replace(/Employee\s+is outside/gi, 'You are outside');
  out = out.replace(/Employee(?:\s+[A-Za-z0-9\s,\.\-']+?)?\s+was outside/gi, 'You were outside');
  out = out.replace(/Employee\s+was outside/gi, 'You were outside');

  // 6. Replace specific employee names if present
  const names = Array.isArray(empNames) ? empNames.filter(Boolean) : [empNames].filter(Boolean);
  names.forEach((name) => {
    if (!name || name.length < 2) return;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`flagged for (?:Employee\\s+)?${escaped}`, 'gi'), 'flagged for your shift');
    out = out.replace(new RegExp(`detected for (?:Employee\\s+)?${escaped}`, 'gi'), 'detected on your device');
    out = out.replace(new RegExp(`assigned to (?:Employee\\s+)?${escaped}`, 'gi'), 'assigned to you');
    out = out.replace(new RegExp(`^${escaped}\\s+did not check in`, 'gi'), 'You did not check in');
    out = out.replace(new RegExp(`^${escaped}\\s+checked in but failed to check out`, 'gi'), 'You checked in but failed to check out');
    out = out.replace(new RegExp(`^${escaped}\\s+checked out early`, 'gi'), 'You checked out early');
    out = out.replace(new RegExp(`^${escaped}\\s+checked out`, 'gi'), 'You checked out');
    out = out.replace(new RegExp(`^${escaped}\\s+departed early`, 'gi'), 'You departed early');
    out = out.replace(new RegExp(`^${escaped}\\s+left early`, 'gi'), 'You left early');
    out = out.replace(new RegExp(`^${escaped}\\s+is still clocked in`, 'gi'), 'You are still clocked in');
    out = out.replace(new RegExp(`^${escaped}\\s+clocked out`, 'gi'), 'You clocked out');
    out = out.replace(new RegExp(`^${escaped}\\s+stepped outside`, 'gi'), 'You stepped outside');
    out = out.replace(new RegExp(`^${escaped}\\s+is outside`, 'gi'), 'You are outside');
    out = out.replace(new RegExp(`^${escaped}\\s+was outside`, 'gi'), 'You were outside');
  });

  out = out.replace(/flagged for (?:Field |Fixed |Fixed Site )?Employee/gi, 'flagged for your shift');
  out = out.replace(/detected for (?:Field |Fixed |Fixed Site )?Employee/gi, 'detected on your device');

  // 7. Adjust pronouns
  out = out.replace(/\bfor his assignment\b/gi, 'for your assignment');
  out = out.replace(/\bfor her assignment\b/gi, 'for your assignment');
  out = out.replace(/\bfor his shift\b/gi, 'for your shift');
  out = out.replace(/\bfor her shift\b/gi, 'for your shift');
  out = out.replace(/\bhis assigned shift\b/gi, 'your assigned shift');
  out = out.replace(/\bher assigned shift\b/gi, 'your assigned shift');
  out = out.replace(/\bhis assigned worksite\b/gi, 'your assigned worksite');
  out = out.replace(/\bher assigned worksite\b/gi, 'your assigned worksite');
  out = out.replace(/\bhis device\b/gi, 'your device');
  out = out.replace(/\bher device\b/gi, 'your device');
  out = out.replace(/\bhis location\b/gi, 'your location');
  out = out.replace(/\bher location\b/gi, 'your location');
  out = out.replace(/\bwithout an employee response\b/gi, 'without your response');

  // 8. Catch-all starting with generic "Employee "
  out = out.replace(/^Employee\s+checked\s+out\s+early/i, 'You checked out early');
  out = out.replace(/^Employee\s+checked\s+out/i, 'You checked out');
  out = out.replace(/^Employee\s+departed\s+early/i, 'You departed early');
  out = out.replace(/^Employee\s+left\s+early/i, 'You left early');
  out = out.replace(/^Employee\s+is\s+outside/i, 'You are outside');
  out = out.replace(/^Employee\s+was\s+outside/i, 'You were outside');

  if (out.length > 0) {
    out = out.charAt(0).toUpperCase() + out.slice(1);
  }
  return out;
}

export function personalizeAnomalyTitle(title, empNames = []) {
  if (!title || typeof title !== 'string') return title || 'Security Anomaly';
  let out = title;
  const names = Array.isArray(empNames) ? empNames.filter(Boolean) : [empNames].filter(Boolean);
  names.forEach((name) => {
    if (!name || name.length < 2) return;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\s+(?:for|-)\\s+(?:Employee\\s+)?${escaped}`, 'gi'), '');
    out = out.replace(new RegExp(`^${escaped}:?\\s*`, 'gi'), '');
  });
  out = out.replace(/\s+for\s+(?:Field\s+|Fixed\s+|Fixed\s+Site\s+)?Employee/gi, '');
  out = out.replace(/^(?:Field\s+|Fixed\s+|Fixed\s+Site\s+)?Employee\s+/i, '');
  out = out.replace(/^AI Anomaly:\s*/i, '');
  return out.trim();
}


