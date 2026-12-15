import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, Plus, Edit2, Trash2, X, ClipboardList, Clock, CheckCircle, XCircle, AlertTriangle, PieChart as PieIcon, BarChart3, Activity, Calendar, Sun, Moon, ShieldAlert, User, Building2, IdCard, Truck, MapPin, ArrowRight } from 'lucide-react';
import Swal from 'sweetalert2';
import { db, collection, onSnapshot, addDoc, updateDoc, deleteDoc, doc, setDoc, query, getDocs, syncFirestoreServerClock } from '../firebase';
import { showToast, showConfirmDelete } from '../utils/toast';
import { useCompany, DEFAULT_COMPANY_ID } from '../utils/companyContext';
import { isEmployeeOnline, observeEmployeeHeartbeats, mergeDuplicateEmployeeRecords, isServerClockSynced, parsePresenceTimestampMs } from '../utils/statusUtils';
import { sanitizeIntegerInput, blockLettersKeyDown } from '../utils/inputValidation';
import { ResponsiveContainer, PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';

const CustomPieTooltip = ({ active, payload }) => {
  if (active && payload && payload.length) {
    const data = payload[0];
    return (
      <div style={{
        background: '#FFFFFF',
        border: '1px solid #E2E8F0',
        borderRadius: '10px',
        padding: '8px 12px',
        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1)',
        fontSize: '12px',
        fontWeight: '600',
        zIndex: 99
      }}>
        <div style={{ color: data.payload.color || '#0F172A', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: data.payload.color }}></span>
          {data.name}: <strong style={{ color: '#0F172A' }}>{data.value}</strong> ({data.payload.pct}%)
        </div>
      </div>
    );
  }
  return null;
};

const CustomBarTooltip = ({ active, payload }) => {
  if (active && payload && payload.length) {
    const data = payload[0];
    return (
      <div style={{
        background: '#FFFFFF',
        border: '1px solid #E2E8F0',
        borderRadius: '10px',
        padding: '8px 12px',
        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1)',
        fontSize: '12px',
        fontWeight: '600',
        zIndex: 99
      }}>
        <div style={{ color: data.payload.fill || '#0F172A', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: data.payload.fill }}></span>
          {data.payload.name}: <strong style={{ color: '#0F172A' }}>{data.value}</strong> assignment(s)
        </div>
      </div>
    );
  }
  return null;
};

function Toast({ toasts }) {
  return (
    <div style={{ position: 'fixed', top: 76, right: 24, zIndex: 20000, display: 'flex', flexDirection: 'column', gap: 10, pointerEvents: 'none' }}>
      {toasts.map(t => (
        <div key={t.id} style={{
          display: 'flex', alignItems: 'center', gap: 14,
          background: 'white', borderRadius: 14, padding: '14px 20px',
          boxShadow: '0 8px 30px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)',
          border: `1.5px solid ${ t.type === 'success' ? '#D1FAE5' : t.type === 'error' ? '#FEE2E2' : '#FEF3C7' }`,
          minWidth: 260, maxWidth: 360,
          animation: 'toastIn 0.3s cubic-bezier(0.175,0.885,0.32,1.275)',
          pointerEvents: 'auto',
        }}>
          <div style={{ width: 38, height: 38, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: t.type === 'success' ? '#D1FAE5' : t.type === 'error' ? '#FEE2E2' : '#FEF3C7' }}>
            { t.type === 'success' ? <CheckCircle size={20} color="#10B981" strokeWidth={2.5} /> : t.type === 'error' ? <XCircle size={20} color="#EF4444" strokeWidth={2.5} /> : <AlertTriangle size={20} color="#F59E0B" strokeWidth={2.5} /> }
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: '#111827', marginBottom: 2 }}>{t.title}</div>
            {t.text && <div style={{ fontSize: 12, color: '#6B7280', fontWeight: 500 }}>{t.text}</div>}
          </div>
        </div>
      ))}
      <style>{`
        @keyframes toastIn {
          from { opacity: 0; transform: translateX(40px) scale(0.95); }
          to   { opacity: 1; transform: translateX(0)   scale(1);    }
        }
      `}</style>
    </div>
  );
}

function useToast() {
  const [toasts, setToasts] = useState([]);
  const show = useCallback((type, title, text = '') => {
    const id = Date.now();
    setToasts(prev => [...prev, { id, type, title, text }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 2500);
  }, []);
  return { toasts, show };
}

const STATUS_STYLE = {
  'On Duty':           { background: '#DCFCE7', color: '#166534', dot: '#16A34A' },
  'Online':            { background: '#CCFBF1', color: '#0F766E', dot: '#14B8A6' },
  'Offline':           { background: '#F3F4F6', color: '#374151', dot: '#9CA3AF' },
  'Active':            { background: '#D1FAE5', color: '#065F46', dot: '#10B981' },
  'Upcoming':          { background: '#FEF3C7', color: '#92400E', dot: '#F59E0B' },
  'Completed':         { background: '#DBEAFE', color: '#1E40AF', dot: '#3B82F6' },
  'Cancelled':         { background: '#FEE2E2', color: '#991B1B', dot: '#EF4444' },
  'Missed Shift':      { background: '#FEE2E2', color: '#B91C1C', dot: '#DC2626' },
  'Missed Check-Out':  { background: '#FEF3C7', color: '#B45309', dot: '#F59E0B' },
};

export function buildRouteLegs(assignedSites = [], existingLegs = [], defaultMinutes = '') {
  const sitesList = Array.isArray(assignedSites) ? assignedSites.filter(Boolean) : [];
  if (sitesList.length < 2) return [];
  const prevMap = new Map();
  if (Array.isArray(existingLegs)) {
    existingLegs.forEach((leg) => {
      if (leg?.fromSite && leg?.toSite) {
        const raw = leg.estimatedMinutes;
        prevMap.set(
          `${leg.fromSite}|||${leg.toSite}`,
          raw === '' || raw === null || raw === undefined ? '' : Number(raw)
        );
      }
    });
  }
  const legs = [];
  for (let i = 0; i < sitesList.length - 1; i++) {
    const fromSite = sitesList[i];
    const toSite = sitesList[i + 1];
    const key = `${fromSite}|||${toSite}`;
    const hasSaved = prevMap.has(key);
    const saved = prevMap.get(key);
    let minutesVal;
    if (hasSaved) {
      minutesVal = saved === '' ? '' : (Number.isFinite(saved) && saved >= 1 ? saved : '');
    } else if (defaultMinutes === '' || defaultMinutes === null || defaultMinutes === undefined) {
      minutesVal = '';
    } else {
      const defNum = Number(defaultMinutes);
      minutesVal = Number.isFinite(defNum) && defNum >= 1 ? defNum : '';
    }
    legs.push({
      legIndex: i,
      fromSite,
      toSite,
      estimatedMinutes: minutesVal,
    });
  }
  return legs;
}

export function parseTimeToHoursMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const str = timeStr.trim();
  if (!str) return null;

  const ampmMatch = str.match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([AP]M)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = ampmMatch[2] ? parseInt(ampmMatch[2], 10) : 0;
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

export function getAssignmentShiftTimes(asg) {
  let startStr = asg?.shiftStart || asg?.startTime || '';
  let endStr = asg?.shiftEnd || asg?.endTime || '';

  if ((!startStr || !endStr) && (asg?.shift || asg?.shiftTime)) {
    const combined = asg.shift || asg.shiftTime || '';
    const parts = combined.split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
    if (parts.length >= 2) {
      if (!startStr) startStr = parts[0].trim();
      if (!endStr) endStr = parts[1].trim();
    } else if (parts.length === 1 && !endStr) {
      endStr = parts[0].trim();
    }
  }

  const startParsed = parseTimeToHoursMinutes(startStr);
  const endParsed = parseTimeToHoursMinutes(endStr);

  return {
    start: startParsed,
    end: endParsed,
  };
}

export function classifyShiftPeriod(asg) {
  if (!asg) return 'Flexible';
  const labelText = `${asg.shiftType || ''} ${asg.shift || ''} ${asg.shiftTime || ''}`.toLowerCase();
  if (labelText.includes('night') || labelText.includes('graveyard')) return 'Night';
  if (labelText.includes('day') || labelText.includes('morning')) return 'Day';

  const { start, end } = getAssignmentShiftTimes(asg);
  const refTime = start || end;
  if (refTime && Number.isFinite(refTime.hours)) {
    const startHour = refTime.hours;
    // Day Shift: 06:00 AM (6) through 05:59 PM (17)
    // Night Shift: 06:00 PM (18) through 05:59 AM (5)
    if (startHour >= 18 || startHour < 6) {
      return 'Night';
    }
    return 'Day';
  }
  return 'Flexible';
}

export function getAssignmentScheduledDate(asg) {
  if (!asg) return null;
  const rawDate = asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate || asg.scheduledDate || asg.endDate;
  if (!rawDate) return null;

  let y, m, d;
  if (typeof rawDate === 'string') {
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
  } else if (rawDate?.toDate && typeof rawDate.toDate === 'function') {
    const dt = rawDate.toDate();
    y = dt.getFullYear();
    m = dt.getMonth();
    d = dt.getDate();
  } else if (typeof rawDate?.seconds === 'number') {
    const dt = new Date(rawDate.seconds * 1000);
    y = dt.getFullYear();
    m = dt.getMonth();
    d = dt.getDate();
  } else if (typeof rawDate === 'number') {
    const dt = new Date(rawDate);
    y = dt.getFullYear();
    m = dt.getMonth();
    d = dt.getDate();
  }

  if (y === undefined || m === undefined || d === undefined) return null;
  return { year: y, month: m, day: d };
}

export function extractDateString(val) {
  if (!val) return '';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return '';
  }
  if (val?.toDate && typeof val.toDate === 'function') {
    try {
      const d = val.toDate();
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    } catch (_) {}
  }
  if (typeof val?.seconds === 'number') {
    const d = new Date(val.seconds * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  if (typeof val === 'number') {
    const d = new Date(val);
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const day = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  return '';
}

export function matchesAssignmentEmployee(asg, att) {
  if (!asg || !att) return false;

  const asgId = (asg.empId || asg.employeeId || asg.employee_id || asg.guardId || '').toString().trim().toLowerCase();
  const attId = (att.employeeId || att.employee_id || att.empId || att.employeeUid || att.uid || att.userId || '').toString().trim().toLowerCase();
  if (asgId && attId && asgId === attId) return true;

  const asgEmail = (asg.empEmail || asg.employeeEmail || asg.email || '').trim().toLowerCase();
  const attEmail = (att.email || att.employeeEmail || '').trim().toLowerCase();
  if (asgEmail && attEmail && asgEmail === attEmail) return true;
  if (asgEmail && attEmail) {
    const asgPrefix = asgEmail.split('@')[0];
    const attPrefix = attEmail.split('@')[0];
    if (asgPrefix && attPrefix && asgPrefix === attPrefix) return true;
  }

  const asgName = (asg.empName || asg.employeeName || asg.assignedTo || asg.guard || '').trim().toLowerCase();
  const attName = (att.employeeName || att.employee_name || att.name || att.emp || '').trim().toLowerCase();
  if (asgName && attName) {
    if (asgName === attName) return true;
    if (asgName.length >= 3 && attName.length >= 3) {
      if (asgName.includes(attName) || attName.includes(asgName)) return true;
    }
  }

  return false;
}

export function getAssignmentAttendanceInfo(asg, attendanceList = []) {
  if (!asg) {
    return { hasCheckIn: false, hasCheckOut: false, record: null };
  }

  if (asg.hasCheckIn !== undefined && asg.hasCheckOut !== undefined) {
    return {
      hasCheckIn: Boolean(asg.hasCheckIn),
      hasCheckOut: Boolean(asg.hasCheckOut),
      record: null
    };
  }

  if (!Array.isArray(attendanceList) || attendanceList.length === 0) {
    const checkedIn = Boolean(asg.checkIn || asg.timeIn || asg.checkedIn || asg.lastCheckIn);
    const checkedOut = Boolean(asg.checkOut || asg.timeOut || asg.checkedOut || asg.lastCheckOut);
    return { hasCheckIn: checkedIn, hasCheckOut: checkedOut, record: null };
  }

  const dateObj = getAssignmentScheduledDate(asg);
  const asgDateStr = extractDateString(asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate) ||
    (dateObj ? `${dateObj.year}-${String(dateObj.month + 1).padStart(2, '0')}-${String(dateObj.day).padStart(2, '0')}` : '');

  const asgVersionMs = Number(asg.assignmentVersion || asg.createdAt || 0) || 0;
  const parseAttMs = (val) => {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    if (typeof val?.toDate === 'function') { try { return val.toDate().getTime(); } catch (_) { return 0; } }
    if (typeof val?.seconds === 'number') return val.seconds * 1000;
    const p = new Date(val).getTime();
    return isNaN(p) ? 0 : p;
  };

  const matchingRecords = attendanceList.filter(att => {
    if (!matchesAssignmentEmployee(asg, att)) return false;
    // Never attribute an attendance record explicitly tied to a DIFFERENT assignment doc
    if (att.assignmentId && asg.id && String(att.assignmentId) !== String(asg.id)) return false;
    if (asgDateStr) {
      const attDateStr = extractDateString(att.date || att.checkInDate || att.timeIn || att.checkIn || att.check_in || att.timestamp || att.createdAt);
      if (attDateStr && attDateStr !== asgDateStr) return false;
    }
    // If an earlier shift on the same day was already checked out BEFORE this new/edited assignment was scheduled, ignore it
    if (asgVersionMs > 0) {
      const stLower = (att.status || '').toString().trim().toLowerCase();
      const recHasOut = Boolean(att.timeOut || att.checkOut || att.check_out || att.out) || stLower === 'completed' || stLower === 'late checkout' || stLower === 'checked out';
      if (recHasOut) {
        const outMs = parseAttMs(att.actualCheckOut || att.timeOut || att.checkOut || att.check_out || att.updatedAt || att.createdAt);
        if (outMs > 0 && outMs < asgVersionMs) return false;
        if (att.assignmentVersion && Number(att.assignmentVersion) < asgVersionMs) return false;
      }
    }
    return true;
  });

  if (matchingRecords.length === 0) {
    return { hasCheckIn: false, hasCheckOut: false, record: null };
  }

  let hasCheckIn = false;
  let hasCheckOut = false;
  let matchedRecord = matchingRecords[0];

  for (const rec of matchingRecords) {
    const rawIn = rec.timeIn || rec.checkIn || rec.check_in || rec.in;
    const rawOut = rec.timeOut || rec.checkOut || rec.check_out || rec.out;
    const status = (rec.status || '').toString().trim().toLowerCase();

    const recordHasIn = Boolean(rawIn) || ['present', 'on site', 'on duty', 'checked in', 'completed'].includes(status);
    const recordHasOut = Boolean(rawOut) || status === 'completed';

    if (recordHasIn) {
      hasCheckIn = true;
      matchedRecord = rec;
    }
    if (recordHasOut) {
      hasCheckOut = true;
      matchedRecord = rec;
    }
  }

  return { hasCheckIn, hasCheckOut, record: matchedRecord };
}

export function isAssignmentEnded(asg, now = new Date()) {
  if (!asg) return false;
  const status = (asg.status || '').toString().trim().toLowerCase();
  if (status === 'completed' || status === 'cancelled' || status === 'archived' || status === 'expired' || status === 'missed shift' || status === 'missed check-out') {
    return true;
  }

  // Recurring Fixed Site workDays schedules do NOT expire after the first day unless an explicit endDate has passed
  const isFixedAsg = String(asg.workType || '').toLowerCase().includes('fixed');
  const workDays = asg.workDays || asg.effectiveWorkDays;
  if (isFixedAsg && Array.isArray(workDays) && workDays.length > 0) {
    const endDateRaw = asg.endDate || asg.untilDate;
    if (endDateRaw) {
      const endParts = getAssignmentScheduledDate({ assignDate: endDateRaw });
      if (endParts) {
        const endDt = new Date(endParts.year, endParts.month, endParts.day, 23, 59, 59, 999);
        return now.getTime() >= endDt.getTime();
      }
    }
    return false;
  }

  const dateParts = getAssignmentScheduledDate(asg);
  if (!dateParts) return false;

  const { year, month, day } = dateParts;
  const shiftTimes = getAssignmentShiftTimes(asg);

  let endHour = 23;
  let endMin = 59;
  let endSec = 59;
  let isNextDay = false;

  if (shiftTimes.end) {
    endHour = shiftTimes.end.hours;
    endMin = shiftTimes.end.minutes;
    endSec = shiftTimes.end.seconds || 0;

    if (shiftTimes.start && shiftTimes.end.hours < shiftTimes.start.hours) {
      isNextDay = true;
    }
  }

  const endDateTime = new Date(year, month, isNextDay ? day + 1 : day, endHour, endMin, endSec, 999);
  return now.getTime() >= endDateTime.getTime();
}

export function isAssignmentUpcoming(asg, now = new Date()) {
  if (!asg) return false;
  const status = (asg.status || '').toString().trim().toLowerCase();
  if (status === 'completed' || status === 'cancelled' || status === 'missed shift') return false;

  const dateParts = getAssignmentScheduledDate(asg);
  if (!dateParts) return false;

  const { year, month, day } = dateParts;
  const shiftTimes = getAssignmentShiftTimes(asg);

  let startHour = 0;
  let startMin = 0;
  if (shiftTimes.start) {
    startHour = shiftTimes.start.hours;
    startMin = shiftTimes.start.minutes;
  }

  const startDateTime = new Date(year, month, day, startHour, startMin, 0, 0);
  return now.getTime() < startDateTime.getTime();
}

export function resolveAssignmentStatus(asg, attendanceList = [], now = new Date()) {
  if (!asg) return 'Completed';

  let attList = attendanceList;
  let currentTime = now;
  if (attendanceList instanceof Date) {
    currentTime = attendanceList;
    attList = [];
  }

  const raw = (asg.status || 'Active').trim();
  const rawLower = raw.toLowerCase();

  if (rawLower === 'cancelled') return 'Cancelled';

  const ended = isAssignmentEnded(asg, currentTime);
  const upcoming = isAssignmentUpcoming(asg, currentTime);
  const attInfo = getAssignmentAttendanceInfo(asg, attList);

  if (ended) {
    // If and ONLY if the employee checked in AND checked out, mark Completed
    if (attInfo.hasCheckIn && attInfo.hasCheckOut) {
      return 'Completed';
    }
    // If employee checked in but did not check out after shift ended
    if (attInfo.hasCheckIn && !attInfo.hasCheckOut) {
      return 'Missed Check-Out';
    }
    // If employee did NOT check in within shift schedule date and time
    return 'Missed Shift';
  }

  if (upcoming) {
    return 'Upcoming';
  }

  // Active shift
  if (attInfo.hasCheckIn && attInfo.hasCheckOut) {
    return 'Completed';
  }

  return 'Active';
}

export function resolveLiveAssignmentStatus(asg, attendanceList = [], employeesList = [], customNow = null) {
  if (!asg) return 'Offline';
  const hasExplicitNow = customNow instanceof Date && !isNaN(customNow.getTime());
  const effectiveNow = hasExplicitNow ? customNow : new Date();
  const rawLower = (asg.status || '').toString().trim().toLowerCase();
  const attInfo = getAssignmentAttendanceInfo(asg, attendanceList);

  const sitesList = Array.isArray(asg.assignedSites)
    ? asg.assignedSites.map(s => String(s || '').trim()).filter(Boolean)
    : (asg.site ? String(asg.site).split(',').map(s => s.trim()).filter(Boolean) : []);
  const completedSitesSet = new Set(
    (Array.isArray(asg.completedSites) ? asg.completedSites : [])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const allSitesDone = sitesList.length > 0 && sitesList.every(s => completedSitesSet.has(s.toLowerCase()));

  if (rawLower === 'completed' || allSitesDone || (attInfo.hasCheckIn && attInfo.hasCheckOut)) {
    return 'Completed';
  }

  if (isAssignmentUpcoming(asg, effectiveNow)) {
    return 'Upcoming';
  }

  const matchedEmp = Array.isArray(employeesList)
    ? employeesList.find((e) => {
        const asgId = String(asg.empId || asg.employeeId || '').trim().toLowerCase();
        const asgEmail = String(asg.empEmail || asg.employeeEmail || '').trim().toLowerCase();
        const asgName = String(asg.empName || asg.employeeName || '').trim().toLowerCase();
        const eId = String(e.idNum || e.id || e.uid || '').trim().toLowerCase();
        const eEmail = String(e.email || '').trim().toLowerCase();
        const eName = String(e.name || '').trim().toLowerCase();
        if (asgEmail && eEmail && asgEmail === eEmail) return true;
        if (asgId && eId && asgId === eId) return true;
        if (asgName && eName && asgName === eName) return true;
        return false;
      })
    : null;

  const empOnline = matchedEmp ? isEmployeeOnline(matchedEmp, hasExplicitNow ? effectiveNow.getTime() : undefined) : false;
  const ended = isAssignmentEnded(asg, effectiveNow);

  // Checked-in & not yet checked-out -> On Duty (even if employee closed/minimized the mobile app)
  if (attInfo.hasCheckIn && !attInfo.hasCheckOut) {
    return 'On Duty';
  }

  // Fallback for active (non-ended) shift when employee doc reflects active duty check-in (e.g. phone-vs-PC date skew)
  if (!ended && matchedEmp) {
    const empSt = String(matchedEmp.status || '').trim().toLowerCase();
    const empAttSt = String(matchedEmp.attendanceStatus || '').trim().toLowerCase();
    const empInDuty =
      empSt === 'on duty' || empSt === 'on site' || empSt === 'in transit' ||
      empAttSt === 'on duty' || empAttSt === 'on site' || empAttSt === 'present';
    const inMs = parsePresenceTimestampMs(matchedEmp.lastCheckIn);
    const outMs = parsePresenceTimestampMs(matchedEmp.lastCheckOut);
    const notCheckedOut = !(outMs > 0 && outMs >= inMs);
    if (empInDuty && notCheckedOut) {
      return 'On Duty';
    }
  }

  if (ended) {
    return 'Offline';
  }

  if (empOnline) {
    return 'Online';
  }
  return 'Offline';
}

const EMPTY = {
  empName: '',
  empId: '',
  workType: 'Fixed Site Employee',
  site: '',
  assignedSites: [],
  assignDate: new Date().toISOString().split('T')[0],
  shiftStart: '08:00',
  shiftEnd: '17:00',
  shift: '08:00 AM - 05:00 PM',
  workDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  geofenceRadius: 100,
  locationSyncInterval: 30,
  estimatedTravelTimeMinutes: '',
  routeTravelTimes: [],
};

export function isFixedEmployeeAssignment(asg, employeesList = []) {
  if (!asg) return false;
  const asgWorkType = (asg.workType || '').toString().trim().toLowerCase();
  if (asgWorkType.includes('fixed')) return true;
  if (asgWorkType.includes('mobile') || asgWorkType.includes('field')) return false;

  if (Array.isArray(employeesList) && employeesList.length > 0) {
    const asgId = (asg.empId || asg.employeeId || asg.employeeUid || '').toString().trim().toLowerCase();
    const asgEmail = (asg.empEmail || asg.employeeEmail || asg.email || '').toString().trim().toLowerCase();
    const asgName = (asg.empName || asg.employeeName || '').toString().trim().toLowerCase();

    const matchedEmp = employeesList.find(e => {
      const eId = (e.idNum || e.id || e.uid || '').toString().trim().toLowerCase();
      const eEmail = (e.email || e.empEmail || '').toString().trim().toLowerCase();
      const eName = (e.name || '').toString().trim().toLowerCase();

      if (asgId && eId && asgId === eId) return true;
      if (asgEmail && eEmail && asgEmail === eEmail) return true;
      if (asgName && eName && asgName === eName) return true;
      return false;
    });

    if (matchedEmp) {
      const empWt = (matchedEmp.workType || 'Fixed Site Employee').toString().trim().toLowerCase();
      return !empWt.includes('mobile') && !empWt.includes('field');
    }
  }

  return false;
}

const selStyle = { width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #E5E7EB', fontSize: 13, outline: 'none', background: 'white', fontFamily: 'Inter, sans-serif' };
const inpStyle = { width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #E5E7EB', fontSize: 13, outline: 'none', fontFamily: 'Inter, sans-serif' };

export default function Assignments() {
  const { matchesCompany, stampCompany } = useCompany();
  const [rawData, setRawData] = useState([]);
  const [rawEmployees, setRawEmployees] = useState([]);
  const [rawSites, setRawSites] = useState([]);
  const [rawAttendance, setRawAttendance] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All'); // 'All' | 'Fixed Site Employee' | 'Mobile Field Employee'
  const [statusFilter, setStatusFilter] = useState('All'); // 'All' | 'On Duty' | 'Online' | 'Upcoming' | 'Completed' | 'Offline'
  const [dateFilter, setDateFilter] = useState('today'); // 'today' | 'yesterday' | 'this_month' | 'specific_month'
  const [specificMonth, setSpecificMonth] = useState(() => {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
  });
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [editId, setEditId] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const { toasts, show } = useToast();

  const employees = React.useMemo(() => rawEmployees.filter(matchesCompany), [rawEmployees, matchesCompany]);
  const sites = React.useMemo(() => rawSites.filter(matchesCompany), [rawSites, matchesCompany]);
  const attendance = React.useMemo(() => rawAttendance.filter(matchesCompany), [rawAttendance, matchesCompany]);
  const scopedRawData = React.useMemo(() => rawData.filter(matchesCompany), [rawData, matchesCompany]);

  // Unified Assignments: manage BOTH Fixed Site Employee and Mobile Field Employee assignments here
  // Include legacy/profile-backed Fixed Site employee schedules so Fixed Site tab always shows all scheduled fixed staff
  const fixedEmployees = React.useMemo(() => employees.filter(e => {
    const wt = (e.workType || 'Fixed Site Employee').toString().trim().toLowerCase();
    return !wt.includes('mobile') && !wt.includes('field');
  }), [employees]);
  const fieldEmployees = React.useMemo(() => employees.filter(e => {
    const wt = (e.workType || '').toString().trim().toLowerCase();
    return wt.includes('mobile') || wt.includes('field');
  }), [employees]);

  const data = React.useMemo(() => {
    const todayIso = new Date().toISOString().split('T')[0];
    const profileFixedRows = [];

    fixedEmployees.forEach((emp) => {
      if (!emp || !emp.id) return;
      const empIdKey = String(emp.idNum || emp.id || '').trim().toLowerCase();
      const empEmailKey = String(emp.email || '').trim().toLowerCase();
      const empNameKey = String(emp.name || '').trim().toLowerCase();

      // Skip if this fixed employee already has a non-cancelled record in Assignments collection
      const alreadyHasAsg = scopedRawData.some((a) => {
        if (!a) return false;
        const st = String(a.status || '').trim().toLowerCase();
        if (st === 'cancelled') return false;
        const aId = String(a.empId || a.employeeId || a.employeeUid || '').trim().toLowerCase();
        const aEmail = String(a.empEmail || a.employeeEmail || a.email || '').trim().toLowerCase();
        const aName = String(a.empName || a.employeeName || '').trim().toLowerCase();
        if (empEmailKey && aEmail && empEmailKey === aEmail) return true;
        if (empIdKey && aId && empIdKey === aId) return true;
        if (empNameKey && aName && empNameKey === aName) return true;
        return false;
      });
      if (alreadyHasAsg) return;

      const rawSite = String(emp.assignedSite || emp.site || '').trim();
      const rawSiteLower = rawSite.toLowerCase();
      const hasRawSite = Boolean(rawSite && rawSiteLower !== 'unassigned' && rawSiteLower !== 'none' && rawSiteLower !== 'no site assigned');
      const matchedSite = sites.find((s) =>
        (emp.assignedSiteId && s.id === emp.assignedSiteId) ||
        (hasRawSite && (s.id === rawSite || String(s.name || '').trim().toLowerCase() === rawSiteLower))
      );
      const resolvedSiteName = matchedSite?.name || (hasRawSite ? rawSite : (Array.isArray(emp.assignedSites) && emp.assignedSites[0] ? String(emp.assignedSites[0]).trim() : ''));

      const rawShift = String(emp.shift || emp.shiftTime || '').trim();
      const rawShiftLower = rawShift.toLowerCase();
      const hasRawShift = Boolean(rawShift && rawShiftLower !== 'unassigned' && rawShiftLower !== 'none' && rawShiftLower !== 'flexible');

      if (!resolvedSiteName && !hasRawShift) return;

      const resolvedDate =
        extractDateString(emp.assignDate || emp.assignmentUpdatedAt || emp.createdAt || emp.dateRegistered) ||
        todayIso;

      profileFixedRows.push({
        id: `emp_fixed_${emp.id}`,
        isFromEmployeeProfile: true,
        sourceEmployeeDocId: emp.id,
        empId: emp.idNum || emp.id || '',
        employeeId: emp.idNum || emp.id || '',
        employeeUid: emp.uid || emp.id || '',
        empName: emp.name || 'Fixed Employee',
        employeeName: emp.name || 'Fixed Employee',
        empEmail: emp.email || '',
        employeeEmail: emp.email || '',
        workType: 'Fixed Site Employee',
        site: resolvedSiteName || 'Assigned Worksite',
        siteId: emp.assignedSiteId || matchedSite?.id || '',
        assignedSites: resolvedSiteName ? [resolvedSiteName] : [],
        shift: hasRawShift ? rawShift : '08:00 AM - 05:00 PM',
        shiftTime: hasRawShift ? rawShift : '08:00 AM - 05:00 PM',
        shiftStart: emp.shiftStart || '',
        shiftEnd: emp.shiftEnd || '',
        workDays: Array.isArray(emp.workDays) && emp.workDays.length > 0 ? emp.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        geofenceRadius: Number(emp.geofenceRadius) || Number(matchedSite?.radius) || 20,
        locationSyncInterval: Number(emp.locationSyncInterval) || 30,
        assignDate: resolvedDate,
        status: 'Active',
        companyId: emp.companyId || '',
        createdAt: emp.createdAt || 0,
        updatedAt: emp.updatedAt || emp.assignmentUpdatedAt || 0,
      });
    });

    return [...scopedRawData, ...profileFixedRows];
  }, [scopedRawData, fixedEmployees, sites]);

  const fixedAssignmentsCount = data.filter(d => isFixedEmployeeAssignment(d, employees)).length;
  const mobileAssignmentsCount = data.length - fixedAssignmentsCount;

  // Pagination & Bulk Selection state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState([]);

  useEffect(() => {
    setLoading(true);
    try {
      let docs1 = [], docs2 = [];
      const updateMerged = () => {
        const merged = [...docs1, ...docs2];
        const uniqueData = Array.from(new Map(merged.map(item => [item.id, item])).values());
        setRawData(uniqueData);
        setLoading(false);
      };

      const unsub1 = onSnapshot(query(collection(db, 'Assignments')), (snapshot) => {
        docs1 = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        updateMerged();
      }, () => setLoading(false));

      const unsub2 = onSnapshot(query(collection(db, 'assignments')), (snapshot) => {
        docs2 = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        updateMerged();
      }, () => setLoading(false));

      const qEmp = query(collection(db, 'employees'));
      const unsubEmp = onSnapshot(qEmp, (snapshot) => {
        const rawList = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        const empByEmail = new Map();
        rawList.forEach(item => {
          if (!item) return;
          const key = (item.email || item.empEmail || item.id || '').trim().toLowerCase();
          if (!key) return;
          empByEmail.set(key, empByEmail.has(key) ? mergeDuplicateEmployeeRecords(empByEmail.get(key), item) : item);
        });
        const list = Array.from(empByEmail.values());
        observeEmployeeHeartbeats(list);
        setRawEmployees(list);
      });

      const qSites = query(collection(db, 'Sites'));
      const unsubSites = onSnapshot(qSites, (snapshot) => {
        setRawSites(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      });

      let attDocs1 = [], attDocs2 = [];
      const updateAttendance = () => {
        const merged = [...attDocs1, ...attDocs2];
        const unique = Array.from(new Map(merged.map(item => [item.id, item])).values());
        setRawAttendance(unique);
      };

      const unsubAtt1 = onSnapshot(query(collection(db, 'attendance')), (snap) => {
        attDocs1 = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        updateAttendance();
      }, () => {});

      const unsubAtt2 = onSnapshot(query(collection(db, 'Attendance')), (snap) => {
        attDocs2 = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        updateAttendance();
      }, () => {});

      return () => { unsub1(); unsub2(); unsubEmp(); unsubSites(); unsubAtt1(); unsubAtt2(); };
    } catch (e) {
      setLoading(false);
    }
  }, []);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isServerClockSynced()) {
      syncFirestoreServerClock().catch(() => {});
    }
    const timer = setInterval(() => setTick(t => t + 1), 30000);
    const onClockSync = () => setTick(t => t + 1);
    window.addEventListener('subai_server_clock_synced', onClockSync);
    return () => {
      clearInterval(timer);
      window.removeEventListener('subai_server_clock_synced', onClockSync);
    };
  }, []);

  const dataRef = useRef(data);
  dataRef.current = data;
  const attendanceRef = useRef(attendance);
  attendanceRef.current = attendance;

  const syncedMissedAttRef = useRef(new Set());
  const syncedAsgStatusRef = useRef(new Map());
  const syncedAlertsRef = useRef(new Set());
  const resolvedAlertsRef = useRef(new Set());

  // Background auto-sync & AI Anomaly Detection:
  // Evaluates assignments whose shift schedule has passed or is ongoing.
  // 1. If employee did NOT check in: Status is 'Missed Shift', generates High severity Anomaly Alert.
  // 2. If employee checked in but did NOT check out after shift ended: Status is 'Missed Check-Out', generates Medium severity Anomaly Alert.
  // 3. Only if checked in AND checked out: Status is 'Completed'.
  useEffect(() => {
    const currentData = dataRef.current;
    const currentAttendance = attendanceRef.current;
    if (!currentData || !currentData.length) return;
    const now = new Date();

    currentData.forEach(async (asg) => {
      try {
        if (!asg || !asg.id || asg.isFromEmployeeProfile) return;
        const rawStatus = (asg.status || '').toLowerCase();
        if (rawStatus === 'cancelled') return;

        const attInfo = getAssignmentAttendanceInfo(asg, currentAttendance);
        const ended = isAssignmentEnded(asg, now);
        const upcoming = isAssignmentUpcoming(asg, now);

        const dateObj = getAssignmentScheduledDate(asg);
        const dateStr = extractDateString(asg.assignDate || asg.scheduleDate || asg.date || asg.assignmentDate) ||
          (dateObj ? `${dateObj.year}-${String(dateObj.month + 1).padStart(2, '0')}-${String(dateObj.day).padStart(2, '0')}` : '');

        const empName = asg.empName || asg.employeeName || 'Assigned Employee';
        const empId = asg.empId || asg.employeeId || '';
        const empEmail = asg.empEmail || asg.employeeEmail || '';
        const siteName = asg.site || asg.siteName || 'Assigned Site';
        const shiftStr = asg.shift || asg.shiftTime || 'Scheduled Shift';

        // ── 1. Shift has ENDED ──
        if (ended) {
          let targetStatus = 'Completed';
          if (!attInfo.hasCheckIn) {
            targetStatus = 'Missed Shift';
          } else if (!attInfo.hasCheckOut) {
            targetStatus = 'Missed Check-Out';
          }

          // If Missed Shift, create record in Attendance only once
          if (targetStatus === 'Missed Shift') {
            const missedAttId = `att_missed_${asg.id}`;
            const alreadyInAttendance = currentAttendance.some(a => a && (a.id === missedAttId || a.attendanceId === missedAttId || (a.assignmentId === asg.id && a.isMissedShift)));
            if (!alreadyInAttendance && !syncedMissedAttRef.current.has(missedAttId)) {
              syncedMissedAttRef.current.add(missedAttId);
              const missedAttDoc = {
                id: missedAttId,
                companyId: asg.companyId || DEFAULT_COMPANY_ID,
                attendanceId: missedAttId,
                assignmentId: asg.id,
                employee_name: empName,
                employeeName: empName,
                employee_id: empId,
                employeeId: empId,
                email: empEmail,
                site_name: siteName,
                siteName: siteName,
                site: siteName,
                date: dateStr,
                check_in: 'Missed (No Check-in)',
                check_out: '—',
                timeIn: null,
                timeOut: null,
                duration: '0m',
                status: 'Missed Shift',
                verification: 'No Show',
                shift: shiftStr,
                inFence: false,
                isMissedShift: true,
                createdAt: asg.createdAt || Date.now(),
                updatedAt: Date.now()
              };
              setDoc(doc(db, 'Attendance', missedAttId), missedAttDoc, { merge: true }).catch(() => {});
              setDoc(doc(db, 'attendance', missedAttId), missedAttDoc, { merge: true }).catch(() => {});
            }
          }

          // Persistently sync status in Firestore if needed (guarded against duplicate writes)
          if (asg.status !== targetStatus && syncedAsgStatusRef.current.get(asg.id) !== targetStatus) {
            syncedAsgStatusRef.current.set(asg.id, targetStatus);
            await updateDoc(doc(db, 'Assignments', asg.id), {
              status: targetStatus,
              hasCheckIn: attInfo.hasCheckIn,
              hasCheckOut: attInfo.hasCheckOut,
              updatedAt: Date.now()
            }).catch(() => {});
            await updateDoc(doc(db, 'assignments', asg.id), {
              status: targetStatus,
              hasCheckIn: attInfo.hasCheckIn,
              hasCheckOut: attInfo.hasCheckOut,
              updatedAt: Date.now()
            }).catch(() => {});

            // If employee has no other active assignment, clear assigned sites from profile
            const hasOtherActiveAsg = currentData.some(other => {
              if (!other || other.id === asg.id) return false;
              if (other.status === 'Cancelled' || other.status === 'Completed' || other.status === 'Missed Shift') return false;
              if (isAssignmentEnded(other, now)) return false;
              return matchesAssignmentEmployee(asg, other);
            });

            // Only clear assigned sites if employee has NOT remained clocked in without checking out
            if (!hasOtherActiveAsg && (!attInfo.hasCheckIn || attInfo.hasCheckOut) && (empId || empEmail || empName)) {
              try {
                const empSnap = await getDocs(collection(db, 'employees')).catch(() => null);
                if (empSnap && !empSnap.empty) {
                  for (const empDoc of empSnap.docs) {
                    const eData = empDoc.data();
                    if ((eData.workType || 'Fixed Site Employee') === 'Fixed Site Employee') continue;
                    const eMail = (eData.email || '').toLowerCase();
                    const eName = (eData.name || '').toLowerCase();
                    const eId = (eData.idNum || eData.id || empDoc.id || '').toString().toLowerCase();

                    const isMatch = (empId && eId && eId === empId.toString().toLowerCase()) ||
                                    (empEmail && eMail && eMail === empEmail.toLowerCase()) ||
                                    (empName && eName && (eName === empName.toLowerCase() || eName.includes(empName.toLowerCase())));

                    if (isMatch && (eData.assignedSite !== 'Unassigned' || (eData.assignedSites && eData.assignedSites.length > 0))) {
                      await updateDoc(doc(db, 'employees', empDoc.id), {
                        assignedSite: 'Unassigned',
                        assignedSiteId: '',
                        assignedSites: [],
                        assignedDestinations: [],
                        updatedAt: Date.now()
                      }).catch(() => {});
                    }
                  }
                }
              } catch (_) {}
            }
          }

          // AI Anomaly Alert: No Shift Check-In Detected
          if (!attInfo.hasCheckIn && dateStr) {
            const alertId = `anomaly_no_checkin_${asg.id}_${dateStr}`;
            if (!syncedAlertsRef.current.has(alertId)) {
              syncedAlertsRef.current.add(alertId);
              const anomalyDoc = {
                id: alertId,
                companyId: asg.companyId || DEFAULT_COMPANY_ID,
                anomalyId: alertId,
                type: 'Missed Shift Check-In',
                eventType: 'MISSED_CHECK_IN',
                category: 'Attendance Anomaly',
                title: 'AI Anomaly: No Shift Check-In Detected',
                description: `Employee ${empName} did not check in for assigned shift (${shiftStr}) on ${dateStr} at ${siteName} within the shift schedule.`,
                employeeName: empName,
                employeeId: empId,
                employeeEmail: empEmail,
                siteName: siteName,
                location: siteName,
                shift: shiftStr,
                date: dateStr,
                assignmentId: asg.id,
                severity: 'High',
                confidence: '96%',
                status: 'Active',
                createdAt: Date.now(),
                timestamp: new Date().toISOString(),
                sourceCollection: 'ai_analysis'
              };
              await setDoc(doc(db, 'ai_analysis', alertId), anomalyDoc, { merge: true }).catch(() => {});
              await setDoc(doc(db, 'notifications', alertId), {
                id: alertId,
                companyId: asg.companyId || DEFAULT_COMPANY_ID,
                title: 'Schedule Exceeded: Missing Check-Out',
                message: `${empName} exceeded their assigned shift (${shiftStr}) at ${siteName} without checking out.`,
                type: 'Alert',
                category: 'Schedule Exceeded',
                employeeName: empName,
                employeeId: empId,
                employeeEmail: empEmail,
                siteName,
                status: 'Unread',
                read: false,
                persistent: true,
                createdAt: Date.now(),
                timestamp: new Date().toISOString(),
              }, { merge: true }).catch(() => {});
              await setDoc(doc(db, 'ActivityLogs', alertId), {
                ...anomalyDoc,
                action: 'Anomaly Detected',
                type: 'Security Anomaly'
              }, { merge: true }).catch(() => {});
            }
          }

          // AI Anomaly Alert: Missing Shift Check-Out
          if (attInfo.hasCheckIn && !attInfo.hasCheckOut && dateStr) {
            const alertId = `anomaly_no_checkout_${asg.id}_${dateStr}`;
            if (!syncedAlertsRef.current.has(alertId)) {
              syncedAlertsRef.current.add(alertId);
              const anomalyDoc = {
                id: alertId,
                companyId: asg.companyId || DEFAULT_COMPANY_ID,
                anomalyId: alertId,
                type: 'Missing Shift Check-Out',
                eventType: 'MISSING_CHECK_OUT',
                category: 'Attendance Anomaly',
                title: 'AI Anomaly: Missing Shift Check-Out',
                description: `Employee ${empName} checked in but failed to check out after assigned shift (${shiftStr}) ended on ${dateStr} at ${siteName}.`,
                employeeName: empName,
                employeeId: empId,
                employeeEmail: empEmail,
                siteName: siteName,
                location: siteName,
                shift: shiftStr,
                date: dateStr,
                assignmentId: asg.id,
                severity: 'Medium',
                confidence: '95%',
                status: 'Active',
                createdAt: Date.now(),
                timestamp: new Date().toISOString(),
                sourceCollection: 'ai_analysis'
              };
              await setDoc(doc(db, 'ai_analysis', alertId), anomalyDoc, { merge: true }).catch(() => {});
              await setDoc(doc(db, 'notifications', alertId), {
                id: alertId,
                companyId: asg.companyId || DEFAULT_COMPANY_ID,
                title: 'Schedule Exceeded: Missing Check-Out',
                message: `${empName} exceeded their assigned shift (${shiftStr}) at ${siteName} without checking out.`,
                type: 'Alert',
                category: 'Schedule Exceeded',
                employeeName: empName,
                employeeId: empId,
                employeeEmail: empEmail,
                siteName,
                status: 'Unread',
                read: false,
                persistent: true,
                createdAt: Date.now(),
                timestamp: new Date().toISOString(),
              }, { merge: true }).catch(() => {});
              await setDoc(doc(db, 'ActivityLogs', alertId), {
                ...anomalyDoc,
                action: 'Anomaly Detected',
                type: 'Security Anomaly'
              }, { merge: true }).catch(() => {});
            }
          }
        } else if (!upcoming) {
          // ── 2. Shift is ONGOING (past start time) ──
          const shiftTimes = getAssignmentShiftTimes(asg);
          if (shiftTimes.start && dateObj) {
            const startDateTime = new Date(dateObj.year, dateObj.month, dateObj.day, shiftTimes.start.hours, shiftTimes.start.minutes, 0, 0);
            const gracePeriodMs = 15 * 60 * 1000; // 15 minutes
            if (now.getTime() > startDateTime.getTime() + gracePeriodMs && !attInfo.hasCheckIn && dateStr) {
              const alertId = `anomaly_no_checkin_${asg.id}_${dateStr}`;
              if (!syncedAlertsRef.current.has(alertId)) {
                syncedAlertsRef.current.add(alertId);
                const anomalyDoc = {
                  id: alertId,
                  anomalyId: alertId,
                  type: 'Missed Shift Check-In',
                  eventType: 'MISSED_CHECK_IN',
                  category: 'Attendance Anomaly',
                  title: 'AI Anomaly: No Shift Check-In Detected',
                  description: `Employee ${empName} has not checked in for assigned shift (${shiftStr}) on ${dateStr} at ${siteName} within the scheduled start time.`,
                  employeeName: empName,
                  employeeId: empId,
                  employeeEmail: empEmail,
                  siteName: siteName,
                  location: siteName,
                  shift: shiftStr,
                  date: dateStr,
                  assignmentId: asg.id,
                  severity: 'High',
                  confidence: '94%',
                  status: 'Active',
                  createdAt: Date.now(),
                  timestamp: new Date().toISOString(),
                  sourceCollection: 'ai_analysis'
                };
                await setDoc(doc(db, 'ai_analysis', alertId), anomalyDoc, { merge: true }).catch(() => {});
                await setDoc(doc(db, 'ActivityLogs', alertId), {
                  ...anomalyDoc,
                  action: 'Anomaly Detected',
                  type: 'Security Anomaly'
                }, { merge: true }).catch(() => {});
              }
            }
          }
        }

        // ── 3. Auto-resolve anomalies if employee checks in / checks out ──
        if (attInfo.hasCheckIn && dateStr) {
          const checkInAlertId = `anomaly_no_checkin_${asg.id}_${dateStr}`;
          if (syncedAlertsRef.current.has(checkInAlertId) && !resolvedAlertsRef.current.has(checkInAlertId)) {
            resolvedAlertsRef.current.add(checkInAlertId);
            updateDoc(doc(db, 'ai_analysis', checkInAlertId), {
              status: 'Resolved',
              resolvedAt: Date.now(),
              resolutionNote: 'Check-in recorded'
            }).catch(() => {});
          }
        }
        if (attInfo.hasCheckOut && dateStr) {
          const checkOutAlertId = `anomaly_no_checkout_${asg.id}_${dateStr}`;
          if (syncedAlertsRef.current.has(checkOutAlertId) && !resolvedAlertsRef.current.has(checkOutAlertId)) {
            resolvedAlertsRef.current.add(checkOutAlertId);
            updateDoc(doc(db, 'ai_analysis', checkOutAlertId), {
              status: 'Resolved',
              resolvedAt: Date.now(),
              resolutionNote: 'Check-out recorded'
            }).catch(() => {});
          }
        }
      } catch (err) {
        console.warn('Assignment anomaly check error:', err);
      }
    });
  }, [tick, data.length]);

  const totalAssignments = data.length || 1;

  // Chart 1: Auto-Detected Assignment Status Breakdown (On Duty, Online, Upcoming, Completed, Offline)
  const onDutyAsgCount    = data.filter(d => resolveLiveAssignmentStatus(d, attendance, employees) === 'On Duty').length;
  const onlineAsgCount    = data.filter(d => resolveLiveAssignmentStatus(d, attendance, employees) === 'Online').length;
  const upcomingCount     = data.filter(d => resolveLiveAssignmentStatus(d, attendance, employees) === 'Upcoming').length;
  const completedCount    = data.filter(d => resolveLiveAssignmentStatus(d, attendance, employees) === 'Completed').length;
  const offlineAsgCount   = data.filter(d => resolveLiveAssignmentStatus(d, attendance, employees) === 'Offline').length;

  const asgStatusChartData = [
    { name: 'On Duty', value: onDutyAsgCount, color: '#16A34A', pct: ((onDutyAsgCount / totalAssignments) * 100).toFixed(0) },
    { name: 'Online', value: onlineAsgCount, color: '#14B8A6', pct: ((onlineAsgCount / totalAssignments) * 100).toFixed(0) },
    { name: 'Upcoming', value: upcomingCount, color: '#F59E0B', pct: ((upcomingCount / totalAssignments) * 100).toFixed(0) },
    { name: 'Completed', value: completedCount, color: '#3B82F6', pct: ((completedCount / totalAssignments) * 100).toFixed(0) },
    { name: 'Offline', value: offlineAsgCount, color: '#9CA3AF', pct: ((offlineAsgCount / totalAssignments) * 100).toFixed(0) },
  ];

  // Chart 2: Assignment Category Breakdown (Fixed Site vs Mobile Field)
  const categoryChartData = [
    { name: 'Fixed Site', count: fixedAssignmentsCount, fill: '#1E5ADB' },
    { name: 'Mobile Field', count: mobileAssignmentsCount, fill: '#D97706' },
  ];

  // Chart 3: Shift Type Breakdown Donut Data (handles 12h AM/PM & 24h shift times accurately)
  const shiftCountDenom  = data.length || 1;
  const dayShiftCount    = data.filter(d => classifyShiftPeriod(d) === 'Day').length;
  const nightShiftCount  = data.filter(d => classifyShiftPeriod(d) === 'Night').length;
  const customShiftCount = Math.max(0, data.length - (dayShiftCount + nightShiftCount));

  const dayShiftPct    = data.length > 0 ? Math.round((dayShiftCount / shiftCountDenom) * 100) : 0;
  const nightShiftPct  = data.length > 0 ? Math.round((nightShiftCount / shiftCountDenom) * 100) : 0;
  const customShiftPct = data.length > 0 ? Math.round((customShiftCount / shiftCountDenom) * 100) : 0;

  const shiftChartData = data.length === 0
    ? [{ name: 'No Shifts', value: 1, color: '#E2E8F0', pct: '0' }]
    : [
        ...(dayShiftCount > 0 ? [{ name: 'Day Shift', value: dayShiftCount, color: '#F59E0B', pct: String(dayShiftPct) }] : []),
        ...(nightShiftCount > 0 ? [{ name: 'Night Shift', value: nightShiftCount, color: '#6366F1', pct: String(nightShiftPct) }] : []),
        ...(customShiftCount > 0 ? [{ name: 'Flexible', value: customShiftCount, color: '#10B981', pct: String(customShiftPct) }] : [])
      ];

  const dominantShift = data.length === 0
    ? { pct: 0, label: 'No Shifts', color: '#94A3B8' }
    : nightShiftCount > dayShiftCount
      ? { pct: nightShiftPct, label: 'Night Shift', color: '#6366F1' }
      : dayShiftCount > 0
        ? { pct: dayShiftPct, label: 'Day Shift', color: '#F59E0B' }
        : { pct: customShiftPct, label: 'Flexible', color: '#10B981' };

  const dateFilteredData = React.useMemo(() => {
    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yestStr = `${yest.getFullYear()}-${pad2(yest.getMonth() + 1)}-${pad2(yest.getDate())}`;
    const thisMonthPrefix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;

    return data.filter((d) => {
      if (dateFilter === 'all') return true;
      const dateStr = extractDateString(d.assignDate || d.scheduleDate || d.date || d.assignmentDate || d.createdAt);
      if (!dateStr) return false;
      if (dateFilter === 'today') return dateStr === todayStr;
      if (dateFilter === 'yesterday') return dateStr === yestStr;
      if (dateFilter === 'this_month') return dateStr.startsWith(thisMonthPrefix);
      if (dateFilter === 'specific_month') {
        if (!specificMonth || !/^\d{4}-\d{2}$/.test(specificMonth)) return true;
        return dateStr.startsWith(specificMonth);
      }
      return true;
    });
  }, [data, dateFilter, specificMonth]);

  const dateFilteredFixedCount = dateFilteredData.filter(d => isFixedEmployeeAssignment(d, employees)).length;
  const dateFilteredMobileCount = dateFilteredData.length - dateFilteredFixedCount;

  const filtered = dateFilteredData
    .filter(d => {
      const isFixedRow = isFixedEmployeeAssignment(d, employees);
      if (categoryFilter === 'Fixed Site Employee' && !isFixedRow) return false;
      if (categoryFilter === 'Mobile Field Employee' && isFixedRow) return false;
      const liveSt = resolveLiveAssignmentStatus(d, attendance, employees);
      if (statusFilter !== 'All' && liveSt !== statusFilter) return false;
      const q = search.toLowerCase();
      return (
        (d.empName || '').toLowerCase().includes(q) ||
        (d.site || '').toLowerCase().includes(q) ||
        (isFixedRow ? 'fixed site' : 'mobile field').includes(q) ||
        (liveSt || '').toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      // Show On Duty, Online, Upcoming & newest scheduled dates first, pushing older Completed shifts below
      const rank = { 'On Duty': 0, Online: 1, Upcoming: 2, Offline: 3, Completed: 4 };
      const ra = rank[resolveLiveAssignmentStatus(a, attendance, employees)] ?? 3;
      const rb = rank[resolveLiveAssignmentStatus(b, attendance, employees)] ?? 3;
      if (ra !== rb) return ra - rb;
      const da = extractDateString(a.assignDate || a.scheduleDate || a.date) || '';
      const dbStr = extractDateString(b.assignDate || b.scheduleDate || b.date) || '';
      if (da !== dbStr) return dbStr.localeCompare(da);
      return Number(b.assignmentVersion || b.updatedAt || b.createdAt || 0) - Number(a.assignmentVersion || a.updatedAt || a.createdAt || 0);
    });

  // Pagination metrics
  const totalItems = filtered.length;
  const totalPages = Math.ceil(totalItems / pageSize) || 1;
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const currentPageItems = filtered.slice(startIndex, startIndex + pageSize);
  const emptyRowsCount = loading ? 0 : Math.max(0, Math.min(pageSize, 8) - currentPageItems.length);

  // Bulk Selection Logic
  const isAllSelected = currentPageItems.length > 0 && currentPageItems.every(d => selectedIds.includes(d.id));

  const toggleSelectAll = () => {
    if (isAllSelected) {
      const currentItemIds = new Set(currentPageItems.map(item => item.id));
      setSelectedIds(prev => prev.filter(id => !currentItemIds.has(id)));
    } else {
      const currentItemIds = currentPageItems.map(item => item.id);
      setSelectedIds(prev => Array.from(new Set([...prev, ...currentItemIds])));
    }
  };

  const toggleSelectOne = (id) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    const confirmed = await showConfirmDelete(
      `Delete ${selectedIds.length} Selected Assignments?`,
      `Are you sure you want to remove ${selectedIds.length} assignment record(s)? This action cannot be undone.`
    );
    if (confirmed) {
      try {
        const itemsToDelete = data.filter(d => selectedIds.includes(d.id));
        const realIdsToDelete = itemsToDelete.filter(d => !d.isFromEmployeeProfile).map(d => d.id);
        await Promise.all(realIdsToDelete.flatMap(id => [
          deleteDoc(doc(db, 'Assignments', id)).catch(() => {}),
          deleteDoc(doc(db, 'assignments', id)).catch(() => {})
        ]));

        // Clear assignedSite on matching employee docs when no other active assignment remains
        const remainingIds = new Set(selectedIds);
        const empSnap = await getDocs(collection(db, 'employees')).catch(() => null);
        if (empSnap && !empSnap.empty) {
          for (const item of itemsToDelete) {
            if (item.isFromEmployeeProfile && item.sourceEmployeeDocId) {
              await updateDoc(doc(db, 'employees', item.sourceEmployeeDocId), {
                assignedSite: 'Unassigned',
                assignedSiteId: '',
                assignedSites: [],
                assignedDestinations: [],
                destinationSchedule: [],
                shift: 'Unassigned',
                shiftTime: '',
                workDays: [],
                updatedAt: Date.now()
              }).catch(() => {});
              continue;
            }
            const hasAnotherActive = data.some(other =>
              other && !remainingIds.has(other.id) &&
              other.status !== 'Cancelled' && other.status !== 'Completed' &&
              matchesAssignmentEmployee(item, other)
            );
            if (hasAnotherActive) continue;
            const empIdToClear = (item.employeeId || item.empId || item.employeeUid || '').toString().toLowerCase();
            const empNameToClear = (item.employeeName || item.empName || '').toLowerCase();
            for (const empDoc of empSnap.docs) {
              const ed = empDoc.data();
              const eId = (ed.idNum || ed.id || ed.uid || '').toString().toLowerCase();
              const eName = (ed.name || '').toLowerCase();
              const isMatch = (empIdToClear && eId && (eId === empIdToClear || eId.includes(empIdToClear))) ||
                              (empNameToClear && eName && (eName === empNameToClear || eName.includes(empNameToClear)));
              if (isMatch) {
                await updateDoc(doc(db, 'employees', empDoc.id), {
                  assignedSite: 'Unassigned',
                  assignedSiteId: '',
                  assignedSites: [],
                  assignedDestinations: [],
                  destinationSchedule: [],
                  shift: 'Unassigned',
                  shiftTime: '',
                  workDays: [],
                  updatedAt: Date.now()
                }).catch(() => {});
              }
            }
          }
        }

        showToast('success', 'Bulk Delete Successful', `${selectedIds.length} assignment(s) deleted.`);
        setSelectedIds([]);
      } catch (err) {
        console.error('Bulk delete error:', err);
        showToast('error', 'Bulk Delete Failed', err.message || 'Error deleting selected assignments.');
      }
    }
  };

  const location = useLocation();

  const openAdd  = (preferredCategory = null) => {
    const defaultCategory = (preferredCategory === 'Fixed Site Employee' || preferredCategory === 'Mobile Field Employee')
      ? preferredCategory
      : (categoryFilter !== 'All' ? categoryFilter : 'Fixed Site Employee');
    setForm({
      ...EMPTY,
      workType: defaultCategory,
      geofenceRadius: defaultCategory === 'Fixed Site Employee' ? 20 : 100,
      assignDate: new Date().toISOString().split('T')[0],
    });
    setEditId(null);
    setModal(true);
  };
  const openEdit = (row) => {
    const isFixedRow = isFixedEmployeeAssignment(row, employees);
    let sitesArray = Array.isArray(row.assignedSites) ? row.assignedSites : [];
    if (sitesArray.length === 0 && row.site) {
      sitesArray = row.site.split(',').map(s => s.trim()).filter(Boolean);
    }
    if (isFixedRow && sitesArray.length > 1) {
      sitesArray = [sitesArray[0]];
    }
    const to24 = (t, fallback) => {
      if (!t) return fallback;
      const m = String(t).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i);
      if (!m) return fallback;
      let h = parseInt(m[1], 10);
      const min = m[2];
      if (m[3]) {
        const ap = m[3].toUpperCase();
        if (ap === 'PM' && h < 12) h += 12;
        if (ap === 'AM' && h === 12) h = 0;
      }
      return `${String(h).padStart(2, '0')}:${min}`;
    };
    const shiftParts = (row.shift || row.shiftTime || '').split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
    const existingWorkDays = Array.isArray(row.workDays) && row.workDays.length > 0
      ? row.workDays
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const existingLegs = Array.isArray(row.routeTravelTimes) && row.routeTravelTimes.length > 0
      ? row.routeTravelTimes
      : buildRouteLegs(sitesArray, [], Number(row.estimatedTravelTimeMinutes) || 30);
    const {
      status: _oldStatus,
      completedSites: _oldCompletedSites,
      siteVisits: _oldSiteVisits,
      completedAt: _oldCompletedAt,
      hasCheckIn: _oldHasCheckIn,
      hasCheckOut: _oldHasCheckOut,
      ...cleanRow
    } = row;
    setForm({
      ...EMPTY,
      ...cleanRow,
      workType: isFixedRow ? 'Fixed Site Employee' : 'Mobile Field Employee',
      assignedSites: sitesArray,
      site: isFixedRow ? (sitesArray[0] || row.site || '') : (row.site || sitesArray.join(', ')),
      workDays: existingWorkDays,
      assignDate: extractDateString(row.assignDate || row.scheduleDate || row.date) || new Date().toISOString().split('T')[0],
      shiftStart: to24(row.shiftStart || row.startTime || shiftParts[0], '08:00'),
      shiftEnd: to24(row.shiftEnd || row.endTime || shiftParts[1], '17:00'),
      geofenceRadius: Number(row.geofenceRadius) || (isFixedRow ? 20 : 100),
      locationSyncInterval: Number(row.locationSyncInterval) || 30,
      estimatedTravelTimeMinutes: Number(row.estimatedTravelTimeMinutes) || 30,
      routeTravelTimes: isFixedRow ? [] : buildRouteLegs(sitesArray, existingLegs, Number(row.estimatedTravelTimeMinutes) || 30),
    });
    setEditId(row.isFromEmployeeProfile ? null : row.id);
    setModal(true);
  };

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get('search');
    if (q !== null) {
      setSearch(q);
    }
    if (params.get('action') === 'add') {
      openAdd();
    }
  }, [location.search]);

  useEffect(() => {
    const handleOpenAdd = () => openAdd();
    window.addEventListener('subai_open_add_assignment', handleOpenAdd);
    return () => window.removeEventListener('subai_open_add_assignment', handleOpenAdd);
  }, []);

  const handleDelete = async (id) => {
    const itemToDelete = data.find(d => d.id === id);
    const confirmed = await showConfirmDelete(
      'Delete Assignment?',
      'Are you sure you want to remove this site assignment?'
    );
    if (confirmed) {
      try {
        if (!itemToDelete?.isFromEmployeeProfile) {
          await deleteDoc(doc(db, 'Assignments', id)).catch(() => {});
          await deleteDoc(doc(db, 'assignments', id)).catch(() => {});
        }

        if (itemToDelete) {
          if (itemToDelete.isFromEmployeeProfile && itemToDelete.sourceEmployeeDocId) {
            await updateDoc(doc(db, 'employees', itemToDelete.sourceEmployeeDocId), {
              assignedSite: 'Unassigned',
              assignedSiteId: '',
              assignedSites: [],
              assignedDestinations: [],
              destinationSchedule: [],
              shift: 'Unassigned',
              shiftTime: '',
              workDays: [],
              updatedAt: Date.now()
            }).catch(() => {});
          } else {
            const hasAnotherActive = data.some(other =>
              other && other.id !== id &&
              other.status !== 'Cancelled' && other.status !== 'Completed' &&
              matchesAssignmentEmployee(itemToDelete, other)
            );
            if (!hasAnotherActive) {
              const empIdToClear = (itemToDelete.employeeId || itemToDelete.empId || itemToDelete.employeeUid || '').toString().toLowerCase();
              const empNameToClear = (itemToDelete.employeeName || itemToDelete.empName || '').toLowerCase();
              const empSnap = await getDocs(collection(db, 'employees')).catch(() => null);
              if (empSnap && !empSnap.empty) {
                for (const empDoc of empSnap.docs) {
                  const ed = empDoc.data();
                  const eId = (ed.idNum || ed.id || ed.uid || '').toString().toLowerCase();
                  const eName = (ed.name || '').toLowerCase();
                  const isMatch = (empIdToClear && eId && (eId === empIdToClear || eId.includes(empIdToClear))) ||
                                  (empNameToClear && eName && (eName === empNameToClear || eName.includes(empNameToClear)));
                  if (isMatch) {
                    await updateDoc(doc(db, 'employees', empDoc.id), {
                      assignedSite: 'Unassigned',
                      assignedSiteId: '',
                      assignedSites: [],
                      assignedDestinations: [],
                      destinationSchedule: [],
                      shift: 'Unassigned',
                      shiftTime: '',
                      workDays: [],
                      updatedAt: Date.now()
                    }).catch(() => {});
                  }
                }
              }
            }
          }
        }

        showToast('success', 'Assignment Deleted', 'The assignment record was removed.');
      } catch (e) {
        console.warn('Delete error:', e);
        showToast('error', 'Delete Failed', e.message || 'Could not delete assignment');
      }
    }
  };

  const handleCategoryChange = (nextCategory) => {
    const isNextFixed = nextCategory === 'Fixed Site Employee';
    setForm(prev => {
      const currSites = Array.isArray(prev.assignedSites) && prev.assignedSites.length > 0
        ? prev.assignedSites
        : (prev.site ? prev.site.split(',').map(s => s.trim()).filter(Boolean) : []);
      const nextSites = isNextFixed ? (currSites.length > 0 ? [currSites[0]] : []) : currSites;
      const firstMatched = nextSites[0] ? sites.find(s => (s.name || s.id) === nextSites[0]) : null;
      const siteRad = firstMatched?.radius ? (typeof firstMatched.radius === 'number' ? firstMatched.radius : parseInt(firstMatched.radius)) : null;

      // In New Assignment mode, clear selected employee if they don't belong to the newly chosen category
      let nextEmpName = prev.empName;
      let nextEmpId = prev.empId;
      let nextEmpEmail = prev.empEmail;
      if (!editId && prev.empName) {
        const matchedEmp = employees.find(em => em.name === prev.empName || (prev.empId && (em.idNum === prev.empId || em.id === prev.empId)));
        const matchedIsFixed = (matchedEmp?.workType || 'Fixed Site Employee') !== 'Mobile Field Employee';
        if (matchedEmp && matchedIsFixed !== isNextFixed) {
          nextEmpName = '';
          nextEmpId = '';
          nextEmpEmail = '';
        }
      }

      return {
        ...prev,
        workType: nextCategory,
        empName: nextEmpName,
        empId: nextEmpId,
        empEmail: nextEmpEmail,
        assignedSites: nextSites,
        site: isNextFixed ? (nextSites[0] || '') : nextSites.join(', '),
        routeTravelTimes: isNextFixed ? [] : buildRouteLegs(nextSites, prev.routeTravelTimes, prev.estimatedTravelTimeMinutes || 30),
        geofenceRadius: isNextFixed ? (siteRad || prev.geofenceRadius || 20) : (prev.geofenceRadius || 100),
        workDays: Array.isArray(prev.workDays) && prev.workDays.length > 0 ? prev.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      };
    });
  };

  const handleEmpSelect = (e) => {
    const empName = e.target.value;
    const emp = employees.find(em => em.name === empName);
    const rawDefaultSites = Array.isArray(emp?.assignedSites) && emp.assignedSites.length > 0
      ? emp.assignedSites
      : (emp?.assignedSite && emp.assignedSite !== 'Unassigned' ? emp.assignedSite.split(',').map(s => s.trim()).filter(Boolean) : []);

    setForm(prev => {
      const isFixedTarget = prev.workType === 'Fixed Site Employee';
      const chosenSites = rawDefaultSites.length > 0
        ? (isFixedTarget ? [rawDefaultSites[0]] : rawDefaultSites)
        : (prev.assignedSites || []);
      const empWorkDays = Array.isArray(emp?.workDays) && emp.workDays.length > 0
        ? emp.workDays
        : (prev.workDays && prev.workDays.length > 0 ? prev.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
      return {
        ...prev,
        empName: empName,
        empId: emp?.idNum || emp?.id || '',
        empEmail: emp?.email || '',
        assignedSites: chosenSites,
        site: isFixedTarget ? (chosenSites[0] || '') : chosenSites.join(', '),
        routeTravelTimes: isFixedTarget ? [] : buildRouteLegs(chosenSites, emp?.routeTravelTimes || prev.routeTravelTimes, prev.estimatedTravelTimeMinutes || 30),
        workDays: empWorkDays,
      };
    });
  };

  const handleSave = async () => {
    if (!form.empName) return showToast('error', 'Missing Fields', 'Please select an employee.');

    const isFixedAssignment = form.workType === 'Fixed Site Employee';
    const targetWorkType = isFixedAssignment ? 'Fixed Site Employee' : 'Mobile Field Employee';

    const cleanFormName = (form.empName || '').trim().toLowerCase();
    const empToUpdate = employees.find(em => {
      const emName = (em.name || '').trim().toLowerCase();
      const emEmail = (em.email || '').trim().toLowerCase();
      const emId = (em.idNum || em.id || em.uid || '').toString().trim().toLowerCase();
      const formId = (form.empId || '').toString().trim().toLowerCase();

      if (emName && cleanFormName && (emName === cleanFormName || emName.includes(cleanFormName) || cleanFormName.includes(emName))) return true;
      if (emEmail && cleanFormName && emEmail.includes(cleanFormName)) return true;
      if (emId && formId && (emId === formId || emId.includes(formId))) return true;

      const formTokens = cleanFormName.split(/\s+/).filter(t => t.length > 1);
      const emTokens = emName.split(/\s+/).filter(t => t.length > 1);
      if (formTokens.some(ft => emTokens.some(et => ft.includes(et) || et.includes(ft)))) return true;

      return false;
    });

    const previousWorkType = empToUpdate?.workType || 'Fixed Site Employee';
    const workTypeSwitched = Boolean(empToUpdate && previousWorkType !== targetWorkType);

    let siteId = '';
    let siteName = form.site || '';
    let siteAddress = '';
    let latitude = null;
    let longitude = null;
    let geofenceRadius = Number(form.geofenceRadius) || (isFixedAssignment ? 20 : 100);
    let assignedSitesList = isFixedAssignment
      ? (form.site ? [form.site.split(',')[0].trim()].filter(Boolean) : (form.assignedSites?.[0] ? [form.assignedSites[0]] : []))
      : ((form.assignedSites && form.assignedSites.length > 0)
          ? form.assignedSites
          : (form.site ? form.site.split(',').map(s => s.trim()).filter(Boolean) : []));

    if (assignedSitesList.length === 0) {
      return showToast(
        'error',
        'Missing Assigned Site',
        isFixedAssignment
          ? 'Please select an assigned worksite for this Fixed Site Employee.'
          : 'Please select at least one worksite or destination for this Mobile Field Employee.'
      );
    }

    siteName = isFixedAssignment ? assignedSitesList[0] : assignedSitesList.join(', ');
    // Preserve admin's selected destination order for travel time sequencing
    const matchedSites = assignedSitesList
      .map(nameOrId => sites.find(s => (s.name || s.id) === nameOrId))
      .filter(Boolean);

    // Always inherit geofence radius from the Site configured in Sites page
    if (matchedSites[0]?.radius != null) {
      const siteRad = typeof matchedSites[0].radius === 'string'
        ? parseInt(matchedSites[0].radius.replace('m', ''), 10)
        : Number(matchedSites[0].radius);
      if (Number.isFinite(siteRad) && siteRad > 0) {
        geofenceRadius = siteRad;
      }
    }

    const estimatedTravelTimeMinutes = Math.max(1, Number(form.estimatedTravelTimeMinutes) || 30);
    const configuredRouteLegs = isFixedAssignment
      ? []
      : buildRouteLegs(assignedSitesList, form.routeTravelTimes, estimatedTravelTimeMinutes).map((leg) => {
          const fromObj = matchedSites.find(s => (s.name || s.id) === leg.fromSite);
          const toObj = matchedSites.find(s => (s.name || s.id) === leg.toSite);
          return {
            ...leg,
            fromSiteId: fromObj?.id || '',
            toSiteId: toObj?.id || '',
            estimatedMinutes: Math.max(1, Number(leg.estimatedMinutes) || estimatedTravelTimeMinutes),
          };
        });

    const destinationSchedule = isFixedAssignment
      ? []
      : matchedSites.map((s, idx) => {
          const prevSiteName = idx > 0 ? (matchedSites[idx - 1].name || matchedSites[idx - 1].id) : null;
          const thisSiteName = s.name || s.id;
          const matchedLeg = prevSiteName
            ? configuredRouteLegs.find(l => l.fromSite === prevSiteName && l.toSite === thisSiteName)
            : null;
          return {
            order: idx + 1,
            siteId: s.id,
            name: thisSiteName,
            address: s.address || s.location || '',
            latitude: Number(s.latitude ?? s.lat ?? 0) || null,
            longitude: Number(s.longitude ?? s.lng ?? 0) || null,
            radius: Number(String(s.geofenceRadius ?? s.radius ?? geofenceRadius).replace(/[^0-9.]/g, '')) || geofenceRadius,
            estimatedTravelMinutes: matchedLeg ? matchedLeg.estimatedMinutes : estimatedTravelTimeMinutes,
          };
        });

    if (matchedSites.length > 0) {
      siteId = isFixedAssignment ? matchedSites[0].id : matchedSites.map(s => s.id).join(', ');
      siteAddress = isFixedAssignment
        ? (matchedSites[0].address || matchedSites[0].location || matchedSites[0].name)
        : matchedSites.map(s => s.address || s.location || s.name).join(' | ');
      latitude = Number(matchedSites[0].latitude ?? matchedSites[0].lat) || null;
      longitude = Number(matchedSites[0].longitude ?? matchedSites[0].lng) || null;
      if (!form.geofenceRadius) {
        geofenceRadius = Number(String(matchedSites[0].geofenceRadius ?? matchedSites[0].radius ?? (isFixedAssignment ? 20 : 100)).replace(/[^0-9.]/g, '')) || (isFixedAssignment ? 20 : 100);
      }
    }

    const todayStr = new Date().toISOString().split('T')[0];
    if (!editId && form.assignDate && form.assignDate < todayStr) {
      return showToast('error', 'Invalid Date', 'Schedule Assignment Date cannot be in the past. Please select today or a future date.');
    }

    setIsSaving(true);
    
    try {
      const to12h = (t) => {
        if (!t || typeof t !== 'string') return t;
        const m = t.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?$/i);
        if (!m) return t;
        let h = parseInt(m[1], 10);
        const min = m[2];
        const ampm = m[3] ? m[3].toUpperCase() : (h >= 12 ? 'PM' : 'AM');
        h = h % 12 || 12;
        return `${String(h).padStart(2, '0')}:${min} ${ampm}`;
      };

      const sStartFormatted = to12h(form.shiftStart || '08:00');
      const sEndFormatted = to12h(form.shiftEnd || '17:00');
      const computedShift = (form.shiftStart && form.shiftEnd)
        ? `${sStartFormatted} - ${sEndFormatted}`
        : form.shift || form.shiftTime || '08:00 AM - 05:00 PM';

      const targetDateStr = form.assignDate || todayStr;
      const travelGracePeriodMinutes = 0;
      const locationSyncInterval = Math.max(10, Number(form.locationSyncInterval) || 30);

      // Auto-detect status from schedule window (manual Assignment Status selector removed)
      const isRescheduledActive = Boolean(editId);
      const computedStatus = resolveAssignmentStatus({
        assignDate: targetDateStr,
        scheduleDate: targetDateStr,
        shiftStart: sStartFormatted,
        shiftEnd: sEndFormatted,
        shift: computedShift,
        shiftTime: computedShift,
        status: 'Active',
        hasCheckIn: false,
        hasCheckOut: false,
      }, []);

      const effectiveWorkDays = isFixedAssignment
        ? (Array.isArray(form.workDays) && form.workDays.length > 0 ? form.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])
        : [];

      const nowTs = Date.now();
      const {
        priority: _removedPriority,
        travelGracePeriodMinutes: _removedGrace,
        completedSites: _removedCompletedSites,
        siteVisits: _removedSiteVisits,
        completedAt: _removedCompletedAt,
        hasCheckIn: _removedCheckIn,
        hasCheckOut: _removedCheckOut,
        status: _removedStatus,
        ...cleanFormFields
      } = form;
      const finalForm = stampCompany({
        ...cleanFormFields,
        companyId: empToUpdate?.companyId || form.companyId || undefined,
        employeeId: empToUpdate?.idNum || empToUpdate?.id || empToUpdate?.uid || form.empId || '',
        employeeUid: empToUpdate?.uid || empToUpdate?.id || '',
        employeeName: empToUpdate?.name || form.empName || '',
        employeeEmail: empToUpdate?.email || form.empEmail || '',
        employeeType: targetWorkType,
        workType: targetWorkType,
        empName: empToUpdate?.name || form.empName || '',
        empEmail: empToUpdate?.email || form.empEmail || '',
        empId: empToUpdate?.idNum || empToUpdate?.id || form.empId || '',
        siteId,
        siteName,
        site: siteName,
        assignedSites: assignedSitesList,
        assignedDestinations: isFixedAssignment ? [] : assignedSitesList,
        destinationSchedule,
        routeTravelTimes: configuredRouteLegs,
        siteAddress,
        address: siteAddress,
        latitude,
        longitude,
        geofenceRadius,
        locationSyncInterval,
        estimatedTravelTimeMinutes: isFixedAssignment ? null : estimatedTravelTimeMinutes,
        travelGracePeriodMinutes: 0,
        workDays: effectiveWorkDays,
        schedule: isFixedAssignment ? `${computedShift} (${effectiveWorkDays.join(', ')})` : computedShift,
        scheduleDate: targetDateStr,
        assignDate: targetDateStr,
        startTime: sStartFormatted,
        endTime: sEndFormatted,
        shiftStart: sStartFormatted,
        shiftEnd: sEndFormatted,
        shift: computedShift,
        shiftTime: computedShift,
        status: computedStatus,
        completedSites: [],
        siteVisits: [],
        completedAt: null,
        hasCheckIn: false,
        hasCheckOut: false,
        assignmentVersion: nowTs,
        updatedAt: nowTs,
      });

      if (!editId && empToUpdate) {
        // Supersede older active/upcoming assignments for this employee on the same date (or active shifts) so sites never duplicate on mobile
        try {
          const collectionsToCheck = ['Assignments', 'assignments'];
          for (const colName of collectionsToCheck) {
            const oldSnaps = await getDocs(query(collection(db, colName))).catch(() => null);
            if (oldSnaps && !oldSnaps.empty) {
              const eMail = (empToUpdate.email || '').toLowerCase();
              const eName = (empToUpdate.name || '').toLowerCase();
              const eId   = (empToUpdate.idNum || empToUpdate.id || empToUpdate.uid || '').toString().toLowerCase();

              for (const dDoc of oldSnaps.docs) {
                const dData = dDoc.data();
                const st = (dData.status || '').toLowerCase();
                if (st === 'active' || st === 'upcoming') {
                  const asgEmail = (dData.employeeEmail || dData.empEmail || dData.email || '').toLowerCase();
                  const asgName  = (dData.employeeName || dData.empName || dData.name || '').toLowerCase();
                  const asgId    = (dData.employeeId || dData.employeeUid || dData.empId || '').toString().toLowerCase();
                  const oldDate  = extractDateString(dData.assignDate || dData.scheduleDate || dData.date);

                  const isMatch = (eMail && asgEmail && eMail === asgEmail) ||
                                  (eId && asgId && eId === asgId) ||
                                  (eName && asgName && (eName === asgName || eName.includes(asgName) || asgName.includes(eName)));

                  const isSameDayOrActive =
                    (finalForm.status === 'Active' || finalForm.status === 'active') ||
                    (oldDate && targetDateStr && oldDate === targetDateStr);

                  if (isMatch && isSameDayOrActive) {
                    await updateDoc(doc(db, colName, dDoc.id), { status: 'Cancelled', updatedAt: nowTs }).catch(() => {});
                  }
                }
              }
            }
          }
        } catch (err) {
          console.warn('Deactivating old active assignments warning:', err);
        }
      }

      if (editId) {
        syncedAsgStatusRef.current.delete(editId);
        await setDoc(doc(db, 'Assignments', editId), finalForm, { merge: true });
        await setDoc(doc(db, 'assignments', editId), { ...finalForm, id: editId, assignmentId: editId }, { merge: true }).catch(() => {});
        showToast(
          'success',
          workTypeSwitched ? 'Assignment & Work Type Updated' : 'Assignment Updated',
          workTypeSwitched
            ? `${empToUpdate.name} automatically switched to ${targetWorkType} and synced in real time.`
            : 'Updated assignment synced to Cloud Firestore and mobile devices.'
        );
      } else {
        const nowStr = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric', hour12: true });
        const newAsg = { ...finalForm, assignedAt: nowStr.replace(', ', '\n'), createdAt: nowTs };
        
        const newRef1 = await addDoc(collection(db, 'Assignments'), newAsg);
        await setDoc(doc(db, 'assignments', newRef1.id), { ...newAsg, id: newRef1.id, assignmentId: newRef1.id }, { merge: true }).catch(() => {});
        
        showToast(
          'success',
          workTypeSwitched ? 'Assignment Created & Work Type Switched' : 'Assignment Created',
          workTypeSwitched
            ? `${empToUpdate.name} automatically switched to ${targetWorkType} and assigned in real time.`
            : 'New assignment saved and synced in real time.'
        );
      }

      // Sync site assignment & workType directly to matching employee profile in Firestore
      // Always clear stale Completed / Checked Out flags on BOTH new and edited assignments!
      if (empToUpdate?.id) {
        const empStLower = String(empToUpdate.status || '').trim().toLowerCase();
        const resetStaleStatus = (empStLower === 'completed' || empStLower === 'checked out')
          ? { status: isEmployeeOnline(empToUpdate) ? 'Online' : 'Offline' }
          : {};
        const empUpdateData = isFixedAssignment
          ? {
              workType: 'Fixed Site Employee',
              employeeType: 'Fixed Site Employee',
              assignedSite: siteName,
              assignedSiteId: siteId,
              assignedSites: assignedSitesList,
              assignedDestinations: [],
              destinationSchedule: [],
              completedSites: [],
              travelStatus: null,
              geofenceRadius,
              locationSyncInterval,
              shiftStart: form.shiftStart || '08:00',
              shiftEnd: form.shiftEnd || '17:00',
              shift: computedShift,
              shiftTime: computedShift,
              workDays: effectiveWorkDays,
              schedule: `${computedShift} (${effectiveWorkDays.join(', ')})`,
              lastCheckOut: null,
              lastCheckOutAssignmentId: null,
              lastCheckOutAssignmentVersion: null,
              attendanceStatus: 'Assigned',
              ...resetStaleStatus,
              assignmentUpdatedAt: nowTs,
              updatedAt: nowTs,
            }
          : {
              workType: 'Mobile Field Employee',
              employeeType: 'Mobile Field Employee',
              geofenceStatus: null,
              assignedSite: siteName,
              assignedSiteId: siteId,
              assignedSites: assignedSitesList,
              assignedDestinations: assignedSitesList,
              destinationSchedule,
              completedSites: [],
              routeTravelTimes: configuredRouteLegs,
              geofenceRadius,
              locationSyncInterval,
              estimatedTravelTimeMinutes,
              travelGracePeriodMinutes: 0,
              shiftStart: form.shiftStart || '08:00',
              shiftEnd: form.shiftEnd || '17:00',
              shift: computedShift,
              shiftTime: computedShift,
              workDays: [],
              schedule: computedShift,
              lastCheckOut: null,
              lastCheckOutAssignmentId: null,
              lastCheckOutAssignmentVersion: null,
              attendanceStatus: 'Assigned',
              ...resetStaleStatus,
              assignmentUpdatedAt: nowTs,
              updatedAt: nowTs,
            };
        await updateDoc(doc(db, 'employees', empToUpdate.id), empUpdateData).catch(console.warn);
      }

      setModal(false);
    } catch (e) {
      console.warn('Save error:', e);
      showToast('error', 'Save Failed', e.message || 'Failed to save assignment');
    } finally {
      setIsSaving(false);
    }
  };

  const stats = [
    { label: 'Active', icon: <ClipboardList size={14}/> },
    { label: 'Upcoming', icon: <Clock size={14}/> },
    { label: 'Completed', icon: <CheckCircle size={14}/> },
    { label: 'Missed Shift', icon: <AlertTriangle size={14}/> },
    { label: 'Missed Check-Out', icon: <Clock size={14}/> },
    { label: 'Cancelled', icon: <XCircle size={14}/> },
  ].map(({ label, icon }) => {
    const count = data.filter(d => resolveAssignmentStatus(d, attendance) === label).length;
    return {
      label,
      count,
      pct: data.length ? ((count / data.length) * 100).toFixed(1) + '%' : '0.0%',
      color: STATUS_STYLE[label]?.dot || '#9CA3AF',
      bg: STATUS_STYLE[label]?.background || '#F3F4F6',
      icon
    };
  });

  return (
    <>
      <Toast toasts={toasts} />
      <div className="page-body responsive-split-layout" style={{ '--sidebar-col': '320px', gap: 20, alignItems: 'flex-start' }}>
        <div className="widget" style={{ padding: 0, overflow: 'hidden' }}>
          {/* Date Category Filter Bar: Today / Yesterday / This Month / Specific Month */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #F1F5F9', background: '#FFFFFF', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', background: '#F8FAFC', padding: '5px 7px', borderRadius: 12, border: '1px solid #E2E8F0' }}>
              <Calendar size={15} color="#4F46E5" style={{ marginLeft: 4 }} />
              {[
                { id: 'today', label: 'Today' },
                { id: 'yesterday', label: 'Yesterday' },
                { id: 'this_month', label: 'This Month' },
                { id: 'specific_month', label: 'Specific Month' },
              ].map(opt => {
                const active = dateFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => { setDateFilter(opt.id); setPage(1); }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 8,
                      border: 'none',
                      background: active ? '#4F46E5' : 'transparent',
                      color: active ? '#FFFFFF' : '#475569',
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
              {dateFilter === 'specific_month' && (
                <input
                  type="month"
                  value={specificMonth}
                  onChange={(e) => { setSpecificMonth(e.target.value); setPage(1); }}
                  style={{
                    padding: '5px 9px',
                    borderRadius: 8,
                    border: '1.5px solid #C7D2FE',
                    background: '#EEF2FF',
                    color: '#1E1B4B',
                    fontSize: 12,
                    fontWeight: 700,
                    outline: 'none',
                    cursor: 'pointer',
                  }}
                />
              )}
            </div>
            <div style={{ fontSize: 11.5, color: '#64748B', fontWeight: 500 }}>
              Manage Fixed &amp; Mobile deployments and switch work types in one place
            </div>
          </div>

          {/* Category Filter Tabs: All / Fixed Site / Mobile Field */}
          <div style={{ display: 'flex', gap: 8, padding: '12px 16px 10px', borderBottom: '1px solid #F1F5F9', background: '#FAFBFC', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[
                { key: 'All', label: 'All Assignments', count: dateFilteredData.length, icon: ClipboardList, activeBg: '#1E5ADB', activeText: '#FFFFFF', inactiveBg: '#FFFFFF', inactiveBorder: '#E2E8F0' },
                { key: 'Fixed Site Employee', label: 'Fixed Site', count: dateFilteredFixedCount, icon: Building2, activeBg: '#1E40AF', activeText: '#FFFFFF', inactiveBg: '#EFF6FF', inactiveBorder: '#BFDBFE' },
                { key: 'Mobile Field Employee', label: 'Mobile Field', count: dateFilteredMobileCount, icon: Truck, activeBg: '#D97706', activeText: '#FFFFFF', inactiveBg: '#FFFBEB', inactiveBorder: '#FDE68A' },
              ].map((tab) => {
                const IconComp = tab.icon;
                const isActive = categoryFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => { setCategoryFilter(tab.key); setPage(1); }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '7px 13px',
                      borderRadius: 10,
                      border: isActive ? `1.5px solid ${tab.activeBg}` : `1px solid ${tab.inactiveBorder}`,
                      background: isActive ? tab.activeBg : tab.inactiveBg,
                      color: isActive ? tab.activeText : '#334155',
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                      boxShadow: isActive ? '0 2px 8px rgba(30, 64, 175, 0.18)' : 'none',
                    }}
                  >
                    <IconComp size={14} />
                    <span>{tab.label}</span>
                    <span style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '1px 7px',
                      borderRadius: 20,
                      background: isActive ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.08)',
                      color: isActive ? '#FFFFFF' : '#334155',
                    }}>
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, padding: 16, borderBottom: '1px solid #F3F4F6', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200, display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #E5E7EB', borderRadius: 6, padding: '8px 12px' }}>
              <Search size={14} color="#9CA3AF" />
              <input placeholder="Search by employee, category, or site..." value={search} onChange={e => setSearch(e.target.value)} style={{ border: 'none', outline: 'none', width: '100%', fontSize: 13, color: '#374151' }} />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              aria-label="Filter by assignment status"
              style={{ padding: '8px 12px', borderRadius: 6, border: '1px solid #E5E7EB', fontSize: 13, fontWeight: 600, color: '#374151', background: 'white', outline: 'none', cursor: 'pointer' }}
            >
              <option value="All">All Statuses</option>
              <option value="On Duty">On Duty ({onDutyAsgCount})</option>
              <option value="Online">Online ({onlineAsgCount})</option>
              <option value="Upcoming">Upcoming ({upcomingCount})</option>
              <option value="Completed">Completed ({completedCount})</option>
              <option value="Offline">Offline ({offlineAsgCount})</option>
            </select>

            {selectedIds.length > 0 && (
              <button
                onClick={handleBulkDelete}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: '#DC2626',
                  color: 'white',
                  border: 'none',
                  borderRadius: 6,
                  padding: '9px 14px',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(220, 38, 38, 0.25)',
                  transition: 'all 0.15s ease'
                }}
              >
                <Trash2 size={14} /> Delete Selected ({selectedIds.length})
              </button>
            )}

            <button onClick={() => openAdd()} style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#1E5ADB', color: 'white', border: 'none', borderRadius: 6, padding: '9px 16px', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
              <Plus size={14} /> New Assignment
            </button>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead style={{ background: '#F9FAFB' }}>
                <tr>
                  <th style={{ width: 40, padding: '12px 16px', textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={isAllSelected}
                      onChange={toggleSelectAll}
                      style={{ cursor: 'pointer', accentColor: '#1E5ADB', width: 15, height: 15 }}
                    />
                  </th>
                  {['EMPLOYEE','CATEGORY','ASSIGNED SITE','SHIFT TIME','STATUS','ASSIGNED ON','ACTIONS'].map(h => (
                    <th key={h} style={{ padding: '12px 16px', textAlign: 'left', color: '#6B7280', fontWeight: 700, fontSize: 10, letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {currentPageItems.map(row => {
                  const isSelected = selectedIds.includes(row.id);
                  const isFixedRow = isFixedEmployeeAssignment(row, employees);
                  return (
                    <tr key={row.id} style={{ borderBottom: '1px solid #F3F4F6', background: isSelected ? '#EFF6FF' : 'transparent' }}>
                      <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectOne(row.id)}
                          style={{ cursor: 'pointer', accentColor: '#1E5ADB', width: 15, height: 15 }}
                        />
                      </td>
                      <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div style={{ width: 36, height: 36, borderRadius: 8, background: isFixedRow ? '#EFF6FF' : '#FFFBEB', display: 'flex', alignItems: 'center', justifyContent: 'center', color: isFixedRow ? '#1E5ADB' : '#D97706', flexShrink: 0 }}>
                            {isFixedRow ? <Building2 size={18} /> : <Truck size={18} />}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, color: '#111827' }}>{row.empName}</div>
                            <div style={{ fontSize: 11, color: '#6B7280' }}>ID: {row.empId || 'N/A'}</div>
                          </div>
                        </div>
                      </td>
                      <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '4px 9px',
                          borderRadius: 20,
                          fontSize: 11,
                          fontWeight: 700,
                          background: isFixedRow ? '#EFF6FF' : '#FEF3C7',
                          color: isFixedRow ? '#1E40AF' : '#92400E',
                          border: isFixedRow ? '1px solid #BFDBFE' : '1px solid #FDE68A',
                        }}>
                          {isFixedRow ? <Building2 size={11} /> : <Truck size={11} />}
                          {isFixedRow ? 'Fixed Site' : 'Mobile Field'}
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', color: '#374151', fontWeight: 600 }}>
                        {(() => {
                          const sitesList = Array.isArray(row.assignedSites) && row.assignedSites.length > 0
                            ? row.assignedSites
                            : (row.site ? row.site.split(',').map(s => s.trim()).filter(Boolean) : []);
                          if (!isFixedRow && sitesList.length > 1) {
                            return (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span style={{ fontSize: 10, fontWeight: 700, background: '#FEF3C7', color: '#92400E', padding: '2px 6px', borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                  <Truck size={10} color="#D97706" /> {sitesList.length} Sites
                                </span>
                                <span style={{ fontSize: 12, color: '#1E293B' }}>{row.site}</span>
                              </div>
                            );
                          }
                          return <span style={{ whiteSpace: 'nowrap' }}>{row.site || '—'}</span>;
                        })()}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#6B7280', whiteSpace: 'nowrap' }}>
                        <div>{row.shift || '—'}</div>
                        {isFixedRow && Array.isArray(row.workDays) && row.workDays.length > 0 && (
                          <div style={{ fontSize: 10.5, color: '#1E5ADB', fontWeight: 600, marginTop: 2 }}>
                            {row.workDays.join(', ')}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                        {(() => {
                          const status = resolveLiveAssignmentStatus(row, attendance, employees);
                          const style = STATUS_STYLE[status] || STATUS_STYLE.Offline;
                          return (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: style.background, color: style.color, padding: '4px 10px', borderRadius: 20, fontWeight: 600, fontSize: 11 }}>
                              <div style={{ width: 6, height: 6, borderRadius: '50%', background: style.dot }}></div>
                              {status}
                            </div>
                          );
                        })()}
                      </td>
                      <td style={{ padding: '12px 16px', color: '#6B7280', fontSize: 11, whiteSpace: 'nowrap' }}>
                        {row.assignDate && <div style={{ fontWeight: 600, color: '#374151', marginBottom: 2 }}>📅 {row.assignDate}</div>}
                        <div style={{ color: '#9CA3AF' }}>{row.created}</div>
                      </td>
                      <td style={{ padding: '10px 16px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <button
                            onClick={() => openEdit(row)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              padding: '4px 10px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #DBEAFE',
                              backgroundColor: '#FFFFFF',
                              color: '#1E5ADB',
                              fontWeight: '700',
                              fontSize: '11px',
                              cursor: 'pointer',
                              boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            <Edit2 size={13} color="#1E5ADB" /> Edit
                          </button>
                          <button
                            onClick={() => handleDelete(row.id)}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #FCA5A5',
                              backgroundColor: '#FEF2F2',
                              color: '#DC2626',
                              cursor: 'pointer',
                              boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            <Trash2 size={13} color="#DC2626" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {/* Empty Filler Rows */}
                {emptyRowsCount > 0 && Array.from({ length: emptyRowsCount }).map((_, idx) => (
                  <tr key={`empty-row-${idx}`} style={{ height: 38, borderBottom: '1px dashed #F8FAFC' }}>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11, textAlign: 'center' }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                    <td style={{ padding: '8px 16px', color: '#E2E8F0', fontSize: 11 }}>—</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Datatable Footer */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '14px 18px',
            borderTop: '1px solid #F1F5F9',
            background: '#FFFFFF',
            flexWrap: 'wrap',
            gap: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <div style={{ fontSize: 13, color: '#64748B', fontWeight: 500 }}>
                Showing <strong style={{ color: '#0F172A' }}>{totalItems === 0 ? 0 : startIndex + 1}</strong> to <strong style={{ color: '#0F172A' }}>{Math.min(startIndex + pageSize, totalItems)}</strong> of <strong style={{ color: '#0F172A' }}>{totalItems}</strong> entries
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#64748B', fontWeight: 500 }}>
                <span>Show</span>
                <select
                  value={pageSize}
                  onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}
                  style={{ padding: '5px 10px', border: '1px solid #E2E8F0', borderRadius: 8, fontSize: 12, fontWeight: 600, color: '#0F172A', background: '#F8FAFC', outline: 'none', cursor: 'pointer' }}
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={30}>30</option>
                  <option value={50}>50</option>
                </select>
                <span>per page</span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                disabled={safePage <= 1}
                onClick={() => setPage(p => Math.max(p - 1, 1))}
                style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid #E2E8F0', background: safePage <= 1 ? '#F8FAFC' : '#FFFFFF', color: safePage <= 1 ? '#94A3B8' : '#334155', fontSize: 12, fontWeight: 600, cursor: safePage <= 1 ? 'not-allowed' : 'pointer' }}
              >
                Previous
              </button>

              {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                <button
                  key={p}
                  onClick={() => setPage(p)}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: 'none',
                    background: safePage === p ? '#1E5ADB' : 'transparent',
                    color: safePage === p ? '#FFFFFF' : '#334155',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    boxShadow: safePage === p ? '0 2px 6px rgba(30, 90, 219, 0.3)' : 'none'
                  }}
                >
                  {p}
                </button>
              ))}

            <button
              disabled={safePage >= totalPages}
              onClick={() => setPage(p => Math.min(p + 1, totalPages))}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid #E2E8F0', background: safePage >= totalPages ? '#F8FAFC' : '#FFFFFF', color: safePage >= totalPages ? '#94A3B8' : '#334155', fontSize: 12, fontWeight: 600, cursor: safePage >= totalPages ? 'not-allowed' : 'pointer' }}
            >
              Next
            </button>
          </div>
        </div>
      </div>

        {/* Right Column: Single Unified Card with 3 Assignment Charts */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div className="widget" style={{ padding: 20 }}>
            
            {/* Main Card Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, borderBottom: '1px solid #F1F5F9', paddingBottom: 12 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ClipboardList size={18} color="#1E5ADB" /> Shift & Duty Analytics
                </div>
                <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>Schedule execution & deployment insights</div>
              </div>
              <span style={{ fontSize: 11, fontWeight: 700, background: '#EFF6FF', color: '#1E5ADB', padding: '4px 10px', borderRadius: 12 }}>
                3 Charts
              </span>
            </div>

            {/* CHART 1: Assignment Status Lifecycle (Donut Chart) */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <PieIcon size={14} color="#3B82F6" /> 1. Status Breakdown
                </div>
                <span style={{ fontSize: 10, fontWeight: 600, color: '#64748B' }}>Lifecycle State</span>
              </div>

              <div style={{ position: 'relative', width: '100%', height: 135 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={asgStatusChartData}
                      cx="50%"
                      cy="50%"
                      innerRadius={36}
                      outerRadius={54}
                      paddingAngle={4}
                      dataKey="value"
                      stroke="none"
                    >
                      {asgStatusChartData.map((entry, index) => (
                        <Cell key={`cell-asg-status-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip content={<CustomPieTooltip />} />
                  </PieChart>
                </ResponsiveContainer>

                <div style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  textAlign: 'center',
                  pointerEvents: 'none'
                }}>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#0F172A', lineHeight: 1 }}>{data.length}</div>
                  <div style={{ fontSize: 9, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', marginTop: 2 }}>Shifts</div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 4 }}>
                {asgStatusChartData.map(s => (
                  <div key={s.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#F8FAFC', padding: '5px 8px', borderRadius: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: '#475569', fontWeight: 600 }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: s.color }}></span> {s.name}
                    </div>
                    <span style={{ fontSize: 11, fontWeight: 800, color: '#0F172A' }}>{s.value}</span>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ height: 1, background: '#F1F5F9', margin: '14px 0' }} />

            {/* CHART 2: Assignment Category Breakdown (Bar Chart) */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <BarChart3 size={14} color="#1E5ADB" /> 2. Deployment Category
                </div>
                <span style={{ fontSize: 10, fontWeight: 600, color: '#64748B' }}>Fixed vs Mobile</span>
              </div>

              <div style={{ width: '100%', height: 135 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={categoryChartData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 9, fill: '#64748B', fontWeight: 600 }} />
                    <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fontSize: 9, fill: '#94A3B8' }} />
                    <Tooltip content={<CustomBarTooltip />} cursor={{ fill: '#F8FAFC' }} />
                    <Bar dataKey="count" radius={[5, 5, 0, 0]} barSize={28}>
                      {categoryChartData.map((entry, index) => (
                        <Cell key={`bar-cell-cat-${index}`} fill={entry.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginTop: 8 }}>
                {categoryChartData.map(c => (
                  <div key={c.name} style={{ background: '#F8FAFC', padding: '5px 8px', borderRadius: 6, textAlign: 'center', border: '1px solid #F1F5F9' }}>
                    <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600 }}>{c.name}</div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: c.fill, marginTop: 1 }}>{c.count}</div>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ height: 1, background: '#F1F5F9', margin: '14px 0' }} />

            {/* CHART 3: Shift Schedule Distribution (Day vs Night Shift Donut Chart) */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Clock size={14} color="#F59E0B" /> 3. Day vs Night Shift Profile
                </div>
                <span style={{ fontSize: 10, fontWeight: 700, background: '#FEF3C7', color: '#92400E', padding: '2px 7px', borderRadius: 10 }}>
                  Time Ratio
                </span>
              </div>

              <div style={{ position: 'relative', width: '100%', height: 135 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={shiftChartData}
                      cx="50%"
                      cy="50%"
                      innerRadius={36}
                      outerRadius={54}
                      paddingAngle={shiftChartData.length > 1 ? 4 : 0}
                      dataKey="value"
                      stroke="none"
                    >
                      {shiftChartData.map((entry, index) => (
                        <Cell key={`cell-shift-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip content={<CustomPieTooltip />} />
                  </PieChart>
                </ResponsiveContainer>

                <div style={{
                  position: 'absolute',
                  top: '50%',
                  left: '50%',
                  transform: 'translate(-50%, -50%)',
                  textAlign: 'center',
                  pointerEvents: 'none'
                }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: dominantShift.color, lineHeight: 1 }}>
                    {dominantShift.pct}%
                  </div>
                  <div style={{ fontSize: 8, fontWeight: 700, color: '#64748B', textTransform: 'uppercase', marginTop: 2 }}>{dominantShift.label}</div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
                <div style={{ background: '#F8FAFC', borderRadius: 8, padding: '7px 10px', border: '1px solid #F1F5F9' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: '#64748B', fontWeight: 600 }}>
                    <Sun size={12} color="#F59E0B" /> Day Shift
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                    {dayShiftCount} <span style={{ fontSize: 10, fontWeight: 600, color: '#F59E0B' }}>({dayShiftPct}%)</span>
                  </div>
                </div>

                <div style={{ background: '#F8FAFC', borderRadius: 8, padding: '7px 10px', border: '1px solid #F1F5F9' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: '#64748B', fontWeight: 600 }}>
                    <Moon size={12} color="#6366F1" /> Night Shift
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>
                    {nightShiftCount} <span style={{ fontSize: 10, fontWeight: 600, color: '#6366F1' }}>({nightShiftPct}%)</span>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </div>
      </div>

      {/* ── Modern Add/Edit Assignment Modal ── */}
      {modal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: 20
        }}>
          <div style={{
            background: '#FFFFFF',
            borderRadius: 24,
            width: 540,
            maxWidth: '92vw',
            boxShadow: '0 25px 60px -15px rgba(30, 90, 219, 0.25), 0 0 0 1px rgba(226, 232, 240, 0.8)',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column'
          }}>

            {/* Modal Header */}
            <div style={{
              background: 'linear-gradient(135deg, #EFF6FF 0%, #EEF2FF 50%, #F5F3FF 100%)',
              padding: '22px 28px',
              borderBottom: '1px solid #E2E8F0',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <div style={{
                  width: 44,
                  height: 44,
                  borderRadius: 14,
                  background: '#FFFFFF',
                  color: '#1E5ADB',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 6px 16px rgba(30, 90, 219, 0.15)'
                }}>
                  <ClipboardList size={22} />
                </div>
                <div>
                  <div style={{ fontSize: 18, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {editId ? 'Edit Staff Duty Assignment' : 'New Staff Assignment'}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748B', marginTop: 2, fontWeight: 500 }}>
                    Shift Schedule & Site Deployment Configuration
                  </div>
                </div>
              </div>

              <button
                onClick={() => setModal(false)}
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  border: '1px solid #CBD5E1',
                  background: '#FFFFFF',
                  color: '#64748B',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Form Content */}
            <div style={{ padding: '22px 28px', display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '72vh', overflowY: 'auto' }}>

              {(() => {
                const isFixedCategory = form.workType === 'Fixed Site Employee';
                const selectedEmp = employees.find(em => em.name === form.empName || (form.empId && (em.idNum === form.empId || em.id === form.empId)));
                const selectedEmpWorkType = selectedEmp?.workType || 'Fixed Site Employee';
                const willSwitchWorkType = Boolean(selectedEmp && selectedEmpWorkType !== form.workType);
                return (
                  <>
                    {/* Assignment Category Selector (Fixed Site vs Mobile Field) */}
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                        Assignment Category *
                      </label>
                      <div className="responsive-form-grid-2" style={{ gap: 10 }}>
                        {[
                          {
                            value: 'Fixed Site Employee',
                            title: 'Fixed Site Employee',
                            subtitle: 'Single worksite, geofence & working days',
                            icon: Building2,
                            accent: '#1E5ADB',
                            bg: '#EFF6FF',
                            border: '#93C5FD',
                          },
                          {
                            value: 'Mobile Field Employee',
                            title: 'Mobile Field Employee',
                            subtitle: 'Multi-site patrol, visits & travel time',
                            icon: Truck,
                            accent: '#D97706',
                            bg: '#FFFBEB',
                            border: '#FCD34D',
                          },
                        ].map((cat) => {
                          const CatIcon = cat.icon;
                          const active = form.workType === cat.value;
                          return (
                            <button
                              key={cat.value}
                              type="button"
                              onClick={() => handleCategoryChange(cat.value)}
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 10,
                                padding: '11px 12px',
                                borderRadius: 12,
                                border: active ? `2px solid ${cat.accent}` : '1.5px solid #E2E8F0',
                                background: active ? cat.bg : '#FFFFFF',
                                cursor: 'pointer',
                                textAlign: 'left',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              <div style={{
                                width: 32,
                                height: 32,
                                borderRadius: 9,
                                background: active ? cat.accent : '#F1F5F9',
                                color: active ? '#FFFFFF' : '#64748B',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                              }}>
                                <CatIcon size={16} />
                              </div>
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontSize: 12.5, fontWeight: 800, color: active ? '#0F172A' : '#334155' }}>
                                  {cat.title}
                                </div>
                                <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 2, lineHeight: 1.35 }}>
                                  {cat.subtitle}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Employee Selection (strictly filtered to the selected Assignment Category) */}
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                        {isFixedCategory ? 'Select Fixed Site Employee *' : 'Select Mobile Field Employee *'}
                      </label>
                      <div style={{ position: 'relative' }}>
                        <User size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: 12 }} />
                        {(() => {
                          const baseList = isFixedCategory ? fixedEmployees : fieldEmployees;
                          const dropdownEmployees = (editId && selectedEmp && !baseList.some(e => e.id === selectedEmp.id))
                            ? [selectedEmp, ...baseList]
                            : baseList;
                          return (
                            <select
                              value={form.empName}
                              onChange={handleEmpSelect}
                              style={{
                                width: '100%',
                                padding: '10px 14px 10px 38px',
                                borderRadius: 12,
                                border: '1.5px solid #E2E8F0',
                                fontSize: 13,
                                outline: 'none',
                                background: '#FFFFFF',
                                boxSizing: 'border-box',
                                color: '#0F172A',
                                fontWeight: 600,
                                cursor: 'pointer'
                              }}
                            >
                              <option value="">
                                {isFixedCategory ? '— Select Fixed Site Employee —' : '— Select Mobile Field Employee —'}
                              </option>
                              {dropdownEmployees.length === 0 ? (
                                <option value="" disabled>
                                  {isFixedCategory
                                    ? 'No Fixed Site Employees available'
                                    : 'No Mobile Field Employees available'}
                                </option>
                              ) : (
                                dropdownEmployees.map(e => (
                                  <option key={e.id} value={e.name}>
                                    {e.name} ({e.email || (isFixedCategory ? 'Fixed Site' : 'Mobile Field')})
                                  </option>
                                ))
                              )}
                            </select>
                          );
                        })()}
                      </div>
                      {form.empName && selectedEmp && (
                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span style={{
                              fontSize: 11,
                              fontWeight: 700,
                              padding: '3px 8px',
                              borderRadius: 6,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              background: selectedEmpWorkType === 'Fixed Site Employee' ? '#EFF6FF' : '#FEF3C7',
                              color: selectedEmpWorkType === 'Fixed Site Employee' ? '#1E40AF' : '#92400E',
                              border: selectedEmpWorkType === 'Fixed Site Employee' ? '1px solid #BFDBFE' : '1px solid #FDE68A'
                            }}>
                              {selectedEmpWorkType === 'Fixed Site Employee' ? <Building2 size={12} color="#1E5ADB" /> : <Truck size={12} color="#D97706" />}
                              Current: {selectedEmpWorkType}
                            </span>
                          </div>
                          {willSwitchWorkType && (
                            <div style={{
                              background: '#EEF2FF',
                              border: '1px solid #C7D2FE',
                              borderRadius: 10,
                              padding: '8px 11px',
                              fontSize: 11.5,
                              color: '#312E81',
                              fontWeight: 600,
                              lineHeight: 1.4,
                            }}>
                              Auto Work Type Switch: Saving this assignment will automatically switch <strong>{selectedEmp.name}</strong> from <strong>{selectedEmpWorkType}</strong> to <strong>{form.workType}</strong> — no need to edit the Employees page separately.
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Employee ID (Auto-filled) */}
                    <div>
                      <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                        Employee ID (Auto-filled)
                      </label>
                      <div style={{ position: 'relative' }}>
                        <IdCard size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: 12 }} />
                        <input
                          readOnly
                          value={form.empId || ''}
                          placeholder="Auto-filled upon employee selection"
                          style={{
                            width: '100%',
                            padding: '10px 14px 10px 38px',
                            borderRadius: 12,
                            border: '1.5px solid #E2E8F0',
                            fontSize: 13,
                            outline: 'none',
                            background: '#F8FAFC',
                            boxSizing: 'border-box',
                            color: '#64748B',
                            fontWeight: 600
                          }}
                        />
                      </div>
                    </div>

                    {/* Category-Specific Site Selection */}
                    {isFixedCategory ? (
                      <div style={{ background: '#F8FAFC', borderRadius: 14, padding: 16, border: '1.5px solid #BFDBFE', display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: '#1E3A8A', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Building2 size={15} color="#1E5ADB" /> Assigned Fixed Worksite *
                          </div>
                          <span style={{ fontSize: 10.5, fontWeight: 700, background: '#DBEAFE', color: '#1E40AF', padding: '2px 8px', borderRadius: 6 }}>
                            Fixed Site Policy
                          </span>
                        </div>

                        <select
                          value={form.site || form.assignedSites?.[0] || ''}
                          onChange={e => {
                            const selSite = e.target.value;
                            const matched = sites.find(s => (s.name || s.id) === selSite);
                            const rad = matched?.radius ? (typeof matched.radius === 'number' ? matched.radius : parseInt(matched.radius)) : null;
                            setForm(p => ({
                              ...p,
                              site: selSite,
                              assignedSites: selSite ? [selSite] : [],
                              geofenceRadius: rad || p.geofenceRadius || 20,
                            }));
                          }}
                          style={{
                            width: '100%',
                            padding: '10px 12px',
                            borderRadius: 10,
                            border: '1.5px solid #CBD5E1',
                            fontSize: 13,
                            background: '#FFFFFF',
                            boxSizing: 'border-box',
                            color: '#0F172A',
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          <option value="">— Select Assigned Worksite —</option>
                          {sites.map(s => (
                            <option key={s.id} value={s.name || s.id}>
                              {s.name || s.id} ({typeof s.radius === 'number' ? s.radius : (parseInt(s.radius) || 20)}m geofence)
                            </option>
                          ))}
                        </select>

                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                            Scheduled Working Days
                          </label>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6 }}>
                            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => {
                              const isDayActive = Array.isArray(form.workDays) ? form.workDays.includes(day) : false;
                              return (
                                <button
                                  key={day}
                                  type="button"
                                  onClick={() => {
                                    setForm(p => {
                                      const curr = Array.isArray(p.workDays) ? [...p.workDays] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
                                      return { ...p, workDays: curr.includes(day) ? curr.filter(d => d !== day) : [...curr, day] };
                                    });
                                  }}
                                  style={{
                                    padding: '6px 0', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                    border: isDayActive ? '1.5px solid #1E5ADB' : '1px solid #E2E8F0',
                                    background: isDayActive ? '#1E5ADB' : '#FFFFFF',
                                    color: isDayActive ? '#FFFFFF' : '#475569',
                                  }}
                                >
                                  {day}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div style={{ fontSize: 11, color: '#1E40AF' }}>
                          ✓ Strict geofence boundary monitoring enforced for this fixed worksite during shift hours.
                        </div>
                      </div>
                    ) : (
                      <div style={{ background: '#F8FAFC', borderRadius: 14, padding: 16, border: '1.5px solid #FDE68A' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: '#92400E', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Truck size={15} color="#D97706" /> Assigned Site(s) (Field Patrol / Visit) *
                          </div>
                          <span style={{ fontSize: 11, fontWeight: 700, background: '#FEF3C7', color: '#92400E', padding: '2px 8px', borderRadius: 6 }}>
                            {(form.assignedSites || []).length} Selected
                          </span>
                        </div>

                        <p style={{ margin: '0 0 10px', fontSize: 11, color: '#64748B' }}>
                          Select all worksites this mobile field employee is authorized to patrol or visit (can assign one or multiple sites):
                        </p>

                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
                          gap: 8,
                          maxHeight: 180,
                          overflowY: 'auto',
                          padding: 8,
                          background: '#FFFFFF',
                          borderRadius: 10,
                          border: '1px solid #E2E8F0'
                        }}>
                          {sites.length === 0 ? (
                            <div style={{ fontSize: 12, color: '#94A3B8', padding: 12, gridColumn: '1 / -1', textAlign: 'center' }}>
                              No sites configured in system yet.
                            </div>
                          ) : (
                            sites.map(s => {
                              const siteName = s.name || s.id;
                              const isSelected = (form.assignedSites || []).includes(siteName);
                              return (
                                <label
                                  key={s.id}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 8,
                                    padding: '8px 10px',
                                    borderRadius: 8,
                                    border: isSelected ? '1.5px solid #D97706' : '1px solid #E2E8F0',
                                    background: isSelected ? '#FFFBEB' : '#FFFFFF',
                                    cursor: 'pointer',
                                    transition: 'all 0.15s ease'
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={e => {
                                      const current = form.assignedSites || [];
                                      const next = e.target.checked
                                        ? [...current, siteName]
                                        : current.filter(n => n !== siteName);
                                      setForm(p => ({
                                        ...p,
                                        assignedSites: next,
                                        site: next.join(', '),
                                        routeTravelTimes: buildRouteLegs(next, p.routeTravelTimes, ''),
                                      }));
                                    }}
                                    style={{ accentColor: '#D97706', width: 15, height: 15, cursor: 'pointer' }}
                                  />
                                  <div style={{ minWidth: 0, flex: 1 }}>
                                    <div style={{ fontSize: 12, fontWeight: isSelected ? 700 : 500, color: isSelected ? '#92400E' : '#334155', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                      {siteName}
                                    </div>
                                    <div style={{ fontSize: 10, color: '#94A3B8' }}>
                                      {typeof s.radius === 'number' ? s.radius : (parseInt(s.radius) || 20)}m perimeter
                                    </div>
                                  </div>
                                </label>
                              );
                            })
                          )}
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                          <span style={{ fontSize: 11, color: '#64748B' }}>
                            ✓ Mobile employee marks Arrived/Departure inside each assigned site geofence.
                          </span>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              type="button"
                              onClick={() => {
                                const allNames = sites.map(s => s.name || s.id);
                                setForm(p => ({
                                  ...p,
                                  assignedSites: allNames,
                                  site: allNames.join(', '),
                                  routeTravelTimes: buildRouteLegs(allNames, p.routeTravelTimes, ''),
                                }));
                              }}
                              style={{ fontSize: 11, fontWeight: 600, color: '#1E5ADB', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                            >
                              Select All
                            </button>
                            <span style={{ color: '#CBD5E1' }}>•</span>
                            <button
                              type="button"
                              onClick={() => {
                                setForm(p => ({
                                  ...p,
                                  assignedSites: [],
                                  site: '',
                                  routeTravelTimes: [],
                                }));
                              }}
                              style={{ fontSize: 11, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                            >
                              Clear All
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Assign Date */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                  Schedule Assignment Date *
                </label>
                <div style={{ position: 'relative' }}>
                  <Calendar size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: 12 }} />
                  <input
                    type="date"
                    min={new Date().toISOString().split('T')[0]}
                    value={form.assignDate || ''}
                    onChange={e => {
                      const val = e.target.value;
                      const today = new Date().toISOString().split('T')[0];
                      if (val && val < today) {
                        showToast('warning', 'Past Date Not Allowed', 'Please select today or a future date.');
                        return;
                      }
                      setForm(p => ({ ...p, assignDate: val }));
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 14px 10px 38px',
                      borderRadius: 12,
                      border: '1.5px solid #E2E8F0',
                      fontSize: 13,
                      outline: 'none',
                      background: '#FFFFFF',
                      boxSizing: 'border-box',
                      color: '#0F172A',
                      fontWeight: 600
                    }}
                  />
                </div>
              </div>

              {/* Shift Start & End Time */}
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 6 }}>
                  Shift Time Range *
                </label>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <div style={{ flex: 1, position: 'relative' }}>
                    <Clock size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: 12 }} />
                    <input
                      type="time"
                      value={form.shiftStart || ''}
                      onChange={e => setForm(p => ({ ...p, shiftStart: e.target.value, shift: `${e.target.value} - ${p.shiftEnd || ''}` }))}
                      style={{
                        width: '100%',
                        padding: '10px 14px 10px 38px',
                        borderRadius: 12,
                        border: '1.5px solid #E2E8F0',
                        fontSize: 13,
                        outline: 'none',
                        background: '#FFFFFF',
                        boxSizing: 'border-box',
                        color: '#0F172A',
                        fontWeight: 600
                      }}
                    />
                  </div>

                  <span style={{ fontSize: 12, fontWeight: 800, color: '#64748B', background: '#F1F5F9', padding: '6px 12px', borderRadius: 10 }}>
                    TO
                  </span>

                  <div style={{ flex: 1, position: 'relative' }}>
                    <Clock size={15} color="#94A3B8" style={{ position: 'absolute', left: 12, top: 12 }} />
                    <input
                      type="time"
                      value={form.shiftEnd || ''}
                      onChange={e => setForm(p => ({ ...p, shiftEnd: e.target.value, shift: `${p.shiftStart || ''} - ${e.target.value}` }))}
                      style={{
                        width: '100%',
                        padding: '10px 14px 10px 38px',
                        borderRadius: 12,
                        border: '1.5px solid #E2E8F0',
                        fontSize: 13,
                        outline: 'none',
                        background: '#FFFFFF',
                        boxSizing: 'border-box',
                        color: '#0F172A',
                        fontWeight: 600
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Location Sync Interval & Per-Route Travel Time Settings (Geofence Radius inherited from Sites) */}
              <div className="responsive-form-grid-2" style={{ background: '#F8FAFC', borderRadius: 12, padding: 14, border: '1px solid #E2E8F0' }}>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 5 }}>
                    Location Sync Interval (sec)
                  </label>
                  <select
                    value={form.locationSyncInterval ?? 30}
                    onChange={e => setForm(p => ({ ...p, locationSyncInterval: Number(e.target.value) || 30 }))}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: 10, border: '1.5px solid #E2E8F0', fontSize: 13, outline: 'none', background: '#FFFFFF', boxSizing: 'border-box', fontWeight: 600 }}
                  >
                    <option value={15}>Every 15 seconds</option>
                    <option value={30}>Every 30 seconds</option>
                    <option value={60}>Every 60 seconds</option>
                    <option value={120}>Every 2 minutes</option>
                  </select>
                </div>

                {form.workType !== 'Fixed Site Employee' && (() => {
                  const legs = buildRouteLegs(form.assignedSites, form.routeTravelTimes, '');
                  if (legs.length === 0) {
                    return (
                      <div style={{ gridColumn: '1 / -1' }}>
                        <label style={{ fontSize: 11, fontWeight: 700, color: '#475569', display: 'block', marginBottom: 5 }}>
                          Est. Travel Time (min) — Optional / Any Duration
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          placeholder="Any minutes (e.g. 15, 45, 90)"
                          value={form.estimatedTravelTimeMinutes ?? ''}
                          onKeyDown={blockLettersKeyDown}
                          onChange={e => {
                            const clean = sanitizeIntegerInput(e.target.value);
                            setForm(p => ({ ...p, estimatedTravelTimeMinutes: clean === '' ? '' : Number(clean) }));
                          }}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: 10, border: '1.5px solid #E2E8F0', fontSize: 13, outline: 'none', background: '#FFFFFF', boxSizing: 'border-box', fontWeight: 600 }}
                        />
                        <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 4 }}>
                          Select 2 or more sites above to configure custom travel times for each route leg (or leave blank for flexible travel time).
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div style={{ gridColumn: '1 / -1', marginTop: 4 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <label style={{ fontSize: 11, fontWeight: 800, color: '#92400E', display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Truck size={13} color="#D97706" /> Separate Travel Time Per Route (minutes)
                        </label>
                        <span style={{ fontSize: 10, fontWeight: 700, color: '#64748B' }}>
                          {legs.length} route {legs.length === 1 ? 'leg' : 'legs'} &bull; flexible
                        </span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {legs.map((leg, idx) => (
                          <div key={`${leg.fromSite}|||${leg.toSite}`} style={{ display: 'flex', alignItems: 'center', gap: 10, background: '#FFFFFF', padding: '8px 11px', borderRadius: 10, border: '1px solid #FDE68A' }}>
                            <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, fontWeight: 700, color: '#0F172A' }}>
                              <span style={{ fontSize: 10, fontWeight: 800, background: '#FEF3C7', color: '#92400E', padding: '2px 6px', borderRadius: 6 }}>
                                Route {idx + 1}
                              </span>
                              <span>{leg.fromSite}</span>
                              <ArrowRight size={13} color="#D97706" />
                              <span>{leg.toSite}</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                              <input
                                type="text"
                                inputMode="numeric"
                                placeholder="Any"
                                value={leg.estimatedMinutes ?? ''}
                                onKeyDown={blockLettersKeyDown}
                                onChange={e => {
                                  const clean = sanitizeIntegerInput(e.target.value);
                                  const mins = clean === '' ? '' : Number(clean);
                                  setForm(p => {
                                    const currentLegs = buildRouteLegs(p.assignedSites, p.routeTravelTimes, '');
                                    const updatedLegs = currentLegs.map((item, i) => i === idx ? { ...item, estimatedMinutes: mins } : item);
                                    return { ...p, routeTravelTimes: updatedLegs };
                                  });
                                }}
                                style={{ width: 72, padding: '6px 8px', borderRadius: 8, border: '1.5px solid #E2E8F0', fontSize: 13, fontWeight: 700, textAlign: 'center', outline: 'none', color: '#0F172A' }}
                              />
                              <span style={{ fontSize: 11, fontWeight: 600, color: '#64748B' }}>min</span>
                            </div>
                          </div>
                        ))}
                      </div>
                      <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 5 }}>
                        Enter any custom minutes per route (e.g. 15, 45, 90) or leave blank for flexible travel time during traffic or emergencies.
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Automatic Status Detection Info */}
              <div style={{ background: '#EFF6FF', borderRadius: 10, padding: '9px 12px', border: '1px solid #BFDBFE', fontSize: 11.5, color: '#1E40AF', fontWeight: 600 }}>
                Assignment status is detected automatically (<strong>Online</strong>, <strong>Offline</strong>, <strong>Upcoming</strong>, or <strong>Completed</strong>) based on live schedule and attendance activity.
              </div>

            </div>

            {/* Modal Bottom Action Bar */}
            <div style={{
              padding: '16px 28px 22px 28px',
              borderTop: '1px solid #F1F5F9',
              background: '#FAFAFA',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div style={{ fontSize: 11, color: '#64748B', fontWeight: 500 }}>
                * All scheduled assignments and statuses sync automatically in real-time
              </div>

              <div style={{ display: 'flex', gap: 12 }}>
                <button
                  onClick={() => setModal(false)}
                  disabled={isSaving}
                  style={{
                    padding: '9px 20px',
                    borderRadius: 12,
                    border: '1px solid #CBD5E1',
                    background: '#FFFFFF',
                    color: '#334155',
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: isSaving ? 'not-allowed' : 'pointer'
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleSave}
                  disabled={isSaving}
                  style={{
                    padding: '9px 24px',
                    borderRadius: 12,
                    border: 'none',
                    background: 'linear-gradient(135deg, #1E5ADB 0%, #1E40AF 100%)',
                    color: '#FFFFFF',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: isSaving ? 'not-allowed' : 'pointer',
                    boxShadow: '0 4px 14px rgba(30, 90, 219, 0.35)',
                    opacity: isSaving ? 0.7 : 1
                  }}
                >
                  {isSaving ? 'Saving...' : 'Save Assignment'}
                </button>
              </div>
            </div>

          </div>
        </div>
      )}
    </>
  );
}