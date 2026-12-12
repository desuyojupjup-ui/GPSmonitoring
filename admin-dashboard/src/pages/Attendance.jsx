import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { Download, FileText, Calendar, Users, MapPin, CheckCircle, Search, Filter, ChevronDown, Clock, XCircle, StopCircle, RefreshCw, Trash2, Activity, ShieldCheck, TrendingUp, UserCheck, Smile, Award, AlertTriangle } from 'lucide-react';
import { db, collection, onSnapshot, query, limit, deleteDoc, doc } from '../firebase';
import { isAssignmentEnded } from './Assignments';
import { hasActiveSiteAssignment, hasActiveShiftSchedule, isEmployeeOnline, observeEmployeeHeartbeats } from '../utils/statusUtils';
import { showToast, showConfirmDelete } from '../utils/toast';
import { useCompany } from '../utils/companyContext';
import { ResponsiveContainer, PieChart, Pie, Cell, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';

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

const CustomAreaTooltip = ({ active, payload }) => {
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
        <div style={{ color: '#10B981', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981' }}></span>
          {data.payload.time}: <strong style={{ color: '#0F172A' }}>{data.value}% Check-ins</strong>
        </div>
      </div>
    );
  }
  return null;
};

const STATUS_STYLES = {
  'Completed':         { bg: '#F3E8FF', color: '#7E22CE', dot: '#A855F7' },
  'Late Checkout':     { bg: '#F5F3FF', color: '#6D28D9', dot: '#7C3AED' },
  'On Site':           { bg: '#D1FAE5', color: '#065F46', dot: '#10B981' },
  'On Duty':           { bg: '#DBEAFE', color: '#1E40AF', dot: '#3B82F6' },
  'Online':            { bg: '#CCFBF1', color: '#0F766E', dot: '#14B8A6' },
  'Upcoming':          { bg: '#FEF3C7', color: '#92400E', dot: '#F59E0B' },
  'Checked In':        { bg: '#DBEAFE', color: '#1E40AF', dot: '#3B82F6' },
  'In Transit':        { bg: '#FEF3C7', color: '#92400E', dot: '#F59E0B' },
  'Late':              { bg: '#FEF3C7', color: '#92400E', dot: '#F59E0B' },
  'Absent':            { bg: '#FEE2E2', color: '#991B1B', dot: '#EF4444' },
  'Missed Shift':      { bg: '#FEE2E2', color: '#B91C1C', dot: '#DC2626' },
  'Missed Check-Out':  { bg: '#FEF3C7', color: '#92400E', dot: '#F59E0B' },
  'Flagged':           { bg: '#FEE2E2', color: '#991B1B', dot: '#EF4444' },
  'Offline':           { bg: '#F1F5F9', color: '#475569', dot: '#64748B' },
};

function getInitials(name) {
  if (!name) return '??';
  return name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
}

function formatMinutesToHoursMins(val) {
  const mins = Math.round(Number(val) || 0);
  if (mins <= 0) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function getAttendanceTimestampMs(ts) {
  if (!ts) return 0;
  if (ts instanceof Date) return isNaN(ts.getTime()) ? 0 : ts.getTime();
  if (typeof ts?.toDate === 'function') {
    try { const d = ts.toDate(); return isNaN(d.getTime()) ? 0 : d.getTime(); } catch (_) {}
  }
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : 0;
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
  if (typeof ts?._seconds === 'number') return ts._seconds * 1000;
  if (typeof ts === 'string') {
    const parsed = new Date(ts);
    return isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }
  return 0;
}

function scoreAttendanceRecord(rec) {
  if (!rec) return 0;
  let score = 0;
  const raw = rec._raw || rec;
  const hasOut = Boolean(
    (rec.check_out && rec.check_out !== '—') ||
    raw.timeOut || raw.checkOut || raw.check_out || raw.actualCheckOut
  );
  const hasIn = Boolean(
    (rec.check_in && rec.check_in !== '—' && !String(rec.check_in).startsWith('Missed')) ||
    raw.timeIn || raw.checkIn || raw.check_in
  );
  const st = String(rec.status || raw.status || '').toLowerCase();
  if (hasOut) score += 100;
  if (st === 'completed' || st === 'late checkout') score += 35;
  if (hasIn) score += 20;
  if (rec.active_location || raw.actualLocation || raw.locationAddress) score += 12;
  if (rec.scheduledEnd || raw.scheduledEnd) score += 8;
  if (rec._source === 'Attendance') score += 10;
  if (rec.isSyntheticEmployeeRow || String(rec.id || '').startsWith('emp_auto_att_')) score -= 50;
  return score;
}

function getAttendanceSemanticKey(rec) {
  const raw = rec._raw || rec;
  const empKey = (
    raw.employeeId || raw.employee_id || raw.empId ||
    raw.employeeEmail || raw.email ||
    rec.employee_name || raw.employeeName || raw.employee_name || raw.name || ''
  ).toString().trim().toLowerCase();
  if (!empKey || empKey === '—') return null;

  const isMissed = String(rec.status || raw.status || '').toLowerCase() === 'missed shift' || Boolean(raw.isMissedShift);
  if (isMissed && (rec.assignmentId || raw.assignmentId)) {
    return `missed_${rec.assignmentId || raw.assignmentId}`;
  }

  const dateKey = (rec.check_in_date || '').toString().trim().toLowerCase();
  const timeKey = (rec.check_in_time || '').toString().trim().toLowerCase();
  if (dateKey && timeKey && timeKey !== '—') {
    return `emp_${empKey}_${dateKey}_${timeKey}`;
  }
  const inMs = getAttendanceTimestampMs(raw.timeIn || raw.checkIn || raw.check_in || raw.date || raw.createdAt);
  if (inMs > 0) {
    // Bucket to the same minute so dual-writes across Attendance & attendance always collapse
    const minuteBucket = Math.floor(inMs / 60000);
    return `emp_${empKey}_min_${minuteBucket}`;
  }
  return null;
}

export function deduplicateAttendanceRecords(records = []) {
  if (!Array.isArray(records) || records.length === 0) return [];

  const mergeTwo = (existing, incoming) => {
    const existingScore = scoreAttendanceRecord(existing);
    const incomingScore = scoreAttendanceRecord(incoming);
    const existingTs = getAttendanceTimestampMs(
      (existing._raw || existing).updatedAt || (existing._raw || existing).timeOut || (existing._raw || existing).timeIn || (existing._raw || existing).createdAt
    );
    const incomingTs = getAttendanceTimestampMs(
      (incoming._raw || incoming).updatedAt || (incoming._raw || incoming).timeOut || (incoming._raw || incoming).timeIn || (incoming._raw || incoming).createdAt
    );

    const winner = (incomingScore > existingScore || (incomingScore === existingScore && incomingTs > existingTs))
      ? incoming
      : existing;
    const loser = winner === incoming ? existing : incoming;

    const refs = new Map();
    [...(existing._docRefs || []), ...(incoming._docRefs || [])].forEach(r => {
      if (r?.collection && r?.docId) refs.set(`${r.collection}:${r.docId}`, r);
    });
    if (existing._source && (existing._firestoreDocId || existing.id)) {
      const docId = existing._firestoreDocId || existing.id;
      refs.set(`${existing._source}:${docId}`, { collection: existing._source, docId });
    }
    if (incoming._source && (incoming._firestoreDocId || incoming.id)) {
      const docId = incoming._firestoreDocId || incoming.id;
      refs.set(`${incoming._source}:${docId}`, { collection: incoming._source, docId });
    }

    return {
      ...loser,
      ...winner,
      assignmentId: winner.assignmentId || loser.assignmentId || null,
      scheduledEnd: winner.scheduledEnd || loser.scheduledEnd || null,
      active_location: winner.active_location || loser.active_location || null,
      _docRefs: Array.from(refs.values()),
    };
  };

  // Pass 1: Collapse records sharing the same canonical attendance ID across Attendance / attendance
  const byId = new Map();
  records.forEach(rec => {
    if (!rec) return;
    const raw = rec._raw || rec;
    const canonicalId = String(raw.attendanceId || rec.id || rec._firestoreDocId || '').trim();
    if (!canonicalId) return;
    const normalized = { ...rec, id: canonicalId };
    if (byId.has(canonicalId)) {
      byId.set(canonicalId, mergeTwo(byId.get(canonicalId), normalized));
    } else {
      byId.set(canonicalId, normalized);
    }
  });

  // Pass 2: Collapse legacy dual-written docs that got different random Firestore IDs
  const bySemantic = new Map();
  const result = [];
  for (const rec of byId.values()) {
    const semKey = getAttendanceSemanticKey(rec);
    if (semKey) {
      if (bySemantic.has(semKey)) {
        const idx = bySemantic.get(semKey);
        result[idx] = mergeTwo(result[idx], rec);
      } else {
        bySemantic.set(semKey, result.length);
        result.push(rec);
      }
    } else {
      result.push(rec);
    }
  }

  // Sort newest check-in / created first
  result.sort((a, b) => {
    const ra = a._raw || a;
    const rb = b._raw || b;
    const ta = getAttendanceTimestampMs(ra.timeIn || ra.checkIn || ra.check_in || ra.date || ra.createdAt);
    const tb = getAttendanceTimestampMs(rb.timeIn || rb.checkIn || rb.check_in || rb.date || rb.createdAt);
    return tb - ta;
  });

  return result;
}

export function shouldAddSyntheticEmployeeAttendance(emp, existingRecords = [], now = new Date()) {
  if (!emp) return false;
  const empStatus = String(emp.status || '').trim().toLowerCase();
  // Only actively checked-in duty states qualify — NEVER 'Online', 'Offline', 'Completed', or 'Idle'
  if (!['on duty', 'on site', 'checked in', 'in transit'].includes(empStatus)) return false;

  // Must have a real check-in timestamp from today
  const lastInMs = getAttendanceTimestampMs(emp.lastCheckIn);
  if (!lastInMs) return false;
  const lastInDate = new Date(lastInMs);
  if (
    lastInDate.getFullYear() !== now.getFullYear() ||
    lastInDate.getMonth() !== now.getMonth() ||
    lastInDate.getDate() !== now.getDate()
  ) {
    return false;
  }

  const todayFormatted = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toLowerCase();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const empIds = new Set(
    [emp.id, emp.idNum, emp.uid, emp.employeeId].filter(Boolean).map(v => String(v).trim().toLowerCase())
  );
  const empEmail = String(emp.email || emp.empEmail || '').trim().toLowerCase();
  const empName = String(emp.name || '').trim().toLowerCase();

  const alreadyHasRecordToday = existingRecords.some(rec => {
    if (!rec) return false;
    const raw = rec._raw || rec;
    const recDateStr = String(rec.check_in_date || '').trim().toLowerCase();
    const recRawDateMs = getAttendanceTimestampMs(raw.timeIn || raw.checkIn || raw.check_in || raw.date || raw.createdAt);
    const recDateObj = recRawDateMs ? new Date(recRawDateMs) : null;
    const isSameDay =
      recDateStr === todayFormatted ||
      recDateStr === todayIso ||
      (recDateObj &&
        recDateObj.getFullYear() === now.getFullYear() &&
        recDateObj.getMonth() === now.getMonth() &&
        recDateObj.getDate() === now.getDate());
    if (!isSameDay) return false;

    const recIds = [raw.employeeId, raw.employee_id, raw.empId, raw.employeeUid, raw.uid]
      .filter(Boolean).map(v => String(v).trim().toLowerCase());
    if (recIds.some(id => empIds.has(id))) return true;

    const recEmail = String(raw.employeeEmail || raw.email || '').trim().toLowerCase();
    if (empEmail && recEmail && empEmail === recEmail) return true;

    const recName = String(rec.employee_name || raw.employeeName || raw.employee_name || raw.name || '').trim().toLowerCase();
    if (empName && recName && empName === recName) return true;

    return false;
  });

  return !alreadyHasRecordToday;
}

export function getRecordDateObj(rec) {
  if (!rec) return null;
  const raw = rec._raw || rec;
  const ms = getAttendanceTimestampMs(
    raw.timeIn || raw.checkIn || raw.check_in || raw.date || rec.check_in_date || raw.createdAt
  );
  if (ms > 0) return new Date(ms);
  if (typeof rec.check_in_date === 'string' && rec.check_in_date.trim()) {
    const parsed = new Date(rec.check_in_date.trim());
    if (!isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

export function matchesAttendanceDateFilter(rec, dateFilter = 'today', specificMonth = '', now = new Date()) {
  if (!rec) return false;
  if (dateFilter === 'all') return true;
  const dt = getRecordDateObj(rec);
  if (!dt) return false;

  const y = dt.getFullYear();
  const m = dt.getMonth();
  const d = dt.getDate();

  if (dateFilter === 'today') {
    return y === now.getFullYear() && m === now.getMonth() && d === now.getDate();
  }
  if (dateFilter === 'yesterday') {
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return y === yest.getFullYear() && m === yest.getMonth() && d === yest.getDate();
  }
  if (dateFilter === 'this_month') {
    return y === now.getFullYear() && m === now.getMonth();
  }
  if (dateFilter === 'specific_month') {
    if (!specificMonth || !/^\d{4}-\d{2}$/.test(specificMonth)) return true;
    const [sy, sm] = specificMonth.split('-').map(Number);
    return y === sy && (m + 1) === sm;
  }
  return true;
}

export function matchesAttendanceStatusFilter(rec, statusFilter = 'all') {
  if (!rec || statusFilter === 'all') return true;
  const st = String(rec.status || '').trim().toLowerCase();
  const hasOut = Boolean(rec.check_out && rec.check_out !== '—');

  if (statusFilter === 'present') {
    return ['on site', 'checked in', 'on duty', 'completed', 'late checkout', 'present', 'missed check-out', 'late'].includes(st);
  }
  if (statusFilter === 'late') {
    return st === 'late' || Boolean(rec.isLateCheckIn);
  }
  if (statusFilter === 'absent') {
    return ['absent', 'missed shift', 'missed'].includes(st);
  }
  if (statusFilter === 'onsite') {
    return ['on site', 'checked in', 'on duty'].includes(st) && !hasOut;
  }
  if (statusFilter === 'checkedout') {
    return ['completed', 'late checkout'].includes(st) || hasOut;
  }
  return true;
}

export function matchesAttendanceLifecycleFilter(rec, lifecycleFilter = 'all') {
  if (!rec || lifecycleFilter === 'all') return true;
  const st = String(rec.status || '').trim().toLowerCase();
  const hasOut = Boolean(rec.check_out && rec.check_out !== '—');

  if (lifecycleFilter === 'upcoming') {
    return st === 'upcoming' || Boolean(rec.isUpcomingSchedule);
  }
  if (lifecycleFilter === 'onduty') {
    return ['on duty', 'on site', 'checked in', 'in transit'].includes(st) && !hasOut;
  }
  if (lifecycleFilter === 'completed') {
    return ['completed', 'late checkout'].includes(st) || hasOut;
  }
  if (lifecycleFilter === 'online') {
    return rec._isEmployeeOnline === true || st === 'online';
  }
  if (lifecycleFilter === 'offline') {
    return rec._isEmployeeOnline !== true || st === 'offline';
  }
  return true;
}

export default function Attendance() {
  const { matchesCompany } = useCompany();
  const [rawAttendance, setRawAttendance] = useState([]);
  const [rawAssignments, setRawAssignments] = useState([]);
  const [rawEmployees, setRawEmployees] = useState([]);
  const [rawSites, setRawSites] = useState([]);
  const [logs, setLogs] = useState([]);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('today'); // 'today' | 'yesterday' | 'this_month' | 'specific_month' | 'all'
  const [specificMonth, setSpecificMonth] = useState(() => {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
  });
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'present' | 'late' | 'absent' | 'onsite' | 'checkedout'
  const [lifecycleFilter, setLifecycleFilter] = useState('all'); // 'all' | 'upcoming' | 'onduty' | 'completed' | 'offline' | 'online'
  const [loading, setLoading] = useState(true);

  const attendance = React.useMemo(() => rawAttendance.filter(a => matchesCompany(a._raw || a)), [rawAttendance, matchesCompany]);
  const assignments = React.useMemo(() => rawAssignments.filter(matchesCompany), [rawAssignments, matchesCompany]);
  const employees = React.useMemo(() => rawEmployees.filter(matchesCompany), [rawEmployees, matchesCompany]);
  const sites = React.useMemo(() => rawSites.filter(matchesCompany), [rawSites, matchesCompany]);

  useEffect(() => {
    observeEmployeeHeartbeats(employees);
  }, [employees]);

  const location = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get('search');
    if (q !== null) {
      setSearch(q);
    }
  }, [location.search]);

  // Pagination & Bulk Select state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState([]);
  const [syncing, setSyncing] = useState(false);

  const handleRefresh = () => {
    setSyncing(true);
    setTimeout(() => setSyncing(false), 600);
  };

  const sitesRef = React.useRef([]);
  useEffect(() => {
    sitesRef.current = sites;
  }, [sites]);

  function normalizeRecord(raw) {
    const parseDate = (ts) => {
      if (!ts) return null;
      if (ts instanceof Date) return isNaN(ts.getTime()) ? null : ts;
      if (typeof ts?.toDate === 'function') {
        try { const d = ts.toDate(); if (d instanceof Date && !isNaN(d.getTime())) return d; } catch(e){}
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
        const parsed = new Date(ts);
        if (!isNaN(parsed.getTime())) return parsed;
      }
      return null;
    };

    const formatTsInfo = (ts) => {
      if (!ts) return { time: '—', date: '', full: '—' };
      if (typeof ts === 'string' && /^\d{1,2}:\d{2}(\s?[APap][Mm])?$/.test(ts.trim())) {
        return { time: ts.trim(), date: '', full: ts.trim() };
      }
      const d = parseDate(ts);
      if (d) {
        const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
        const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        return { time: timeStr, date: dateStr, full: `${dateStr}, ${timeStr}` };
      }
      return { time: typeof ts === 'string' && ts !== '—' ? ts : '—', date: '', full: typeof ts === 'string' && ts !== '—' ? ts : '—' };
    };

    const getDuration = (i, o) => {
      if (!i || !o) return null;
      const di = parseDate(i);
      const do_ = parseDate(o);
      if (!di || !do_) return null;
      const mins = Math.round((do_ - di) / 60000);
      if (isNaN(mins) || mins < 0) return null;
      const h = Math.floor(mins / 60); const m = mins % 60;
      return h > 0 ? `${h}h ${m}m` : `${m}m`;
    };

    const isMissed = raw.status === 'Missed Shift' || raw.isMissedShift;
    const hasExplicitShift = Boolean(
      raw.shift &&
      raw.shift !== 'Unassigned' &&
      raw.shift !== 'Flexible' &&
      raw.shift !== 'No Shift Scheduled'
    );
    const isEarlyCheckOut = Boolean(
      hasExplicitShift &&
      (raw.earlyCheckOut ||
       raw.earlyDeparture ||
       raw.anomalyFlag === 'Early Check-Out' ||
       (raw.minutesEarly && Number(raw.minutesEarly) >= 15))
    );

    const inInfo  = formatTsInfo(raw.timeIn  || raw.checkIn  || raw.check_in  || raw.in);
    const outInfo = formatTsInfo(raw.timeOut || raw.checkOut || raw.check_out || raw.out);

    // Calculate late check-in if shift start exists
    const checkInTimeVal = raw.timeIn || raw.checkIn || raw.check_in || raw.in;
    const checkInDate = parseDate(checkInTimeVal);
    let calcMinutesLate = 0;
    let isCalculatedLate = false;
    if (hasExplicitShift && checkInDate) {
      const shiftParts = String(raw.shift).split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
      const startToken = shiftParts[0]?.trim();
      if (startToken) {
        let sHour = null, sMin = null;
        const ampmM = startToken.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)$/i);
        if (ampmM) {
          let h = parseInt(ampmM[1], 10);
          const m = parseInt(ampmM[2], 10);
          const ap = ampmM[3].toUpperCase();
          if (ap === 'PM' && h < 12) h += 12;
          if (ap === 'AM' && h === 12) h = 0;
          sHour = h;
          sMin = m;
        } else {
          const h24M = startToken.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
          if (h24M) {
            sHour = parseInt(h24M[1], 10);
            sMin = parseInt(h24M[2], 10);
          }
        }
        if (sHour !== null && sMin !== null) {
          const shiftStartDt = new Date(
            checkInDate.getFullYear(),
            checkInDate.getMonth(),
            checkInDate.getDate(),
            sHour,
            sMin,
            0
          );
          const diffMs = checkInDate.getTime() - shiftStartDt.getTime();
          const mins = Math.floor(diffMs / 60000);
          if (mins >= 1) {
            isCalculatedLate = true;
            calcMinutesLate = mins;
          }
        }
      }
    }

    const isLateCheckIn = Boolean(
      hasExplicitShift &&
      (raw.isLate ||
       raw.late ||
       raw.anomalyFlag === 'Late Check-In' ||
       (typeof raw.anomalyFlag === 'string' && raw.anomalyFlag.toLowerCase().includes('late')) ||
       (typeof raw.status === 'string' && raw.status.toLowerCase() === 'late') ||
       (raw.minutesLate && Number(raw.minutesLate) >= 1) ||
       isCalculatedLate)
    );

    const minutesLate = (raw.minutesLate != null && Number(raw.minutesLate) > 0)
      ? Number(raw.minutesLate)
      : (calcMinutesLate > 0 ? calcMinutesLate : null);

    // Calculate late check-out (overtime beyond shift end) if shift end and timeOut exist
    const checkOutTimeVal = raw.timeOut || raw.checkOut || raw.check_out || raw.out;
    const checkOutDate = parseDate(checkOutTimeVal);
    let calcMinutesLateOut = 0;
    let isCalculatedLateOut = false;
    if (hasExplicitShift && checkOutDate) {
      const shiftParts = String(raw.shift).split(/\s*[-~]|(?:\s+to\s+)\s*/i).filter(Boolean);
      const endToken = shiftParts[1]?.trim();
      if (endToken) {
        let eHour = null, eMin = null;
        const ampmM = endToken.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)$/i);
        if (ampmM) {
          let h = parseInt(ampmM[1], 10);
          const m = parseInt(ampmM[2], 10);
          const ap = ampmM[3].toUpperCase();
          if (ap === 'PM' && h < 12) h += 12;
          if (ap === 'AM' && h === 12) h = 0;
          eHour = h;
          eMin = m;
        } else {
          const h24M = endToken.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
          if (h24M) {
            eHour = parseInt(h24M[1], 10);
            eMin = parseInt(h24M[2], 10);
          }
        }
        if (eHour !== null && eMin !== null) {
          const shiftEndDt = new Date(
            checkOutDate.getFullYear(),
            checkOutDate.getMonth(),
            checkOutDate.getDate(),
            eHour,
            eMin,
            0
          );
          const diffMs = checkOutDate.getTime() - shiftEndDt.getTime();
          const mins = Math.round(diffMs / 60000);
          if (mins >= 15) {
            isCalculatedLateOut = true;
            calcMinutesLateOut = mins;
          }
        }
      }
    }

    const isLateCheckOut = Boolean(
      hasExplicitShift &&
      !isEarlyCheckOut &&
      (raw.lateCheckOut ||
       raw.overtimeCheckOut ||
       raw.anomalyFlag === 'Late Check-Out' ||
       (raw.minutesLateOut && Number(raw.minutesLateOut) >= 15) ||
       isCalculatedLateOut)
    );

    const minutesLateOut = (raw.minutesLateOut != null && Number(raw.minutesLateOut) > 0)
      ? Number(raw.minutesLateOut)
      : (calcMinutesLateOut > 0 ? calcMinutesLateOut : null);

    // Resolve active physical location vs registered worksite:
    const lat = raw.latitude != null ? Number(raw.latitude) : null;
    const lng = raw.longitude != null ? Number(raw.longitude) : null;
    let matchedSiteName = null;

    if (lat != null && lng != null && Array.isArray(sitesRef.current) && sitesRef.current.length > 0) {
      for (const s of sitesRef.current) {
        const sLat = s.latitude != null ? Number(s.latitude) : (s.lat != null ? Number(s.lat) : null);
        const sLng = s.longitude != null ? Number(s.longitude) : (s.lng != null ? Number(s.lng) : null);
        const sRad = Number(s.radius || s.geofenceRadius || 200);
        if (sLat != null && sLng != null) {
          const R = 6371000;
          const dLat = ((lat - sLat) * Math.PI) / 180;
          const dLon = ((lng - sLng) * Math.PI) / 180;
          const a = Math.sin(dLat / 2) ** 2 + Math.cos((sLat * Math.PI) / 180) * Math.cos((lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
          const dist = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          if (dist <= sRad) {
            matchedSiteName = s.name;
            break;
          }
        }
      }
    }

    const activeAddress = raw.actualLocation || raw.locationAddress || raw.address;
    let displaySite = matchedSiteName || activeAddress || raw.siteName || raw.site_name || raw.site || '—';

    // If marked out of fence or if raw.siteName was set to assigned site but active location was logged:
    if (activeAddress && (raw.inFence === false || displaySite === 'Unassigned Site' || displaySite.toLowerCase() === 'uc banilad')) {
      displaySite = activeAddress;
    }

    return {
      id:            raw.id,
      assignmentId:  raw.assignmentId || null,
      employee_name: raw.employeeName || raw.employee_name || raw.name || raw.emp || '—',
      site_name:     displaySite,
      active_location: activeAddress || null,
      isEarlyCheckOut,
      minutesEarly:  raw.minutesEarly || null,
      isLateCheckOut,
      minutesLateOut,
      departureNote: raw.departureNote || null,
      isLateCheckIn,
      minutesLate,
      check_in:      isMissed ? 'Missed (No Check-in)' : inInfo.full,
      check_in_time: isMissed ? 'Missed' : inInfo.time,
      check_in_date: inInfo.date || (raw.date ? (typeof raw.date === 'string' ? raw.date : formatDate(raw.date)) : ''),
      check_out:     outInfo.full,
      check_out_time: outInfo.time,
      check_out_date: outInfo.date,
      duration:      raw.duration || (isMissed ? '0m' : getDuration(raw.timeIn || raw.checkIn || raw.check_in, raw.timeOut || raw.checkOut || raw.check_out)) || '—',
      scheduledEnd:  raw.scheduledEnd || null,
      status: (() => {
        const rawSt = raw.status || (isLateCheckOut ? 'Late Checkout' : 'On Site');
        const hasOut = Boolean(raw.timeOut || raw.checkOut || raw.check_out || raw.out);
        if (isLateCheckIn && !hasOut && ['on site', 'present', 'on duty', 'checked in'].includes(String(rawSt).trim().toLowerCase())) {
          return 'Late';
        }
        return rawSt;
      })(),
      verification:  raw.verification || (isMissed ? 'No Show' : (raw.inFence === false ? 'GPS Geofence' : 'GPS Check-In')),
      siteVisits:    Array.isArray(raw.siteVisits) ? raw.siteVisits : [],
      visitedSites:  Array.isArray(raw.visitedSites) ? raw.visitedSites : [],
      completedSites: Array.isArray(raw.completedSites) ? raw.completedSites : [],
      unvisitedSites: Array.isArray(raw.unvisitedSites) ? raw.unvisitedSites : [],
      incompleteSites: Array.isArray(raw.incompleteSites) ? raw.incompleteSites : [],
      totalAssignedSites: Number(raw.totalAssignedSites) || 0,
      hasIncompleteSiteVisits: Boolean(raw.hasIncompleteSiteVisits),
      siteVisitStatus: raw.siteVisitStatus || null,
      _raw:          raw,
    };
  }

  // Real-time Cloud Firestore listeners (single source of truth, cleanly deduplicated across Attendance & attendance)
  useEffect(() => {
    setLoading(true);
    try {
      const sourceBuckets = { Attendance: [], attendance: [] };
      const commitMerged = () => {
        const merged = deduplicateAttendanceRecords([
          ...sourceBuckets.Attendance,
          ...sourceBuckets.attendance,
        ]);
        setRawAttendance(merged);
        setLoading(false);
      };
      const mapDocs = (collKey, docs) =>
        docs.map(d => {
          const data = d.data() || {};
          const canonicalId = data.attendanceId || data.id || d.id;
          return {
            ...normalizeRecord({ ...data, id: canonicalId }),
            _source: collKey,
            _firestoreDocId: d.id,
            _docRefs: [{ collection: collKey, docId: d.id }],
          };
        });
      const unsubAtt1 = onSnapshot(query(collection(db, 'attendance')), snap => {
        sourceBuckets.attendance = mapDocs('attendance', snap.docs);
        commitMerged();
      }, () => setLoading(false));
      const unsubAtt2 = onSnapshot(query(collection(db, 'Attendance')), snap => {
        sourceBuckets.Attendance = mapDocs('Attendance', snap.docs);
        commitMerged();
      }, () => setLoading(false));
      const unsubAsg1 = onSnapshot(query(collection(db, 'Assignments')), snap => setRawAssignments(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
      const unsubAsg2 = onSnapshot(query(collection(db, 'assignments')), snap => {
        setRawAssignments(prev => {
          const map = new Map();
          prev.forEach(a => map.set(a.id, a));
          snap.docs.forEach(d => map.set(d.id, { id: d.id, ...d.data() }));
          return Array.from(map.values());
        });
      });
      const unsubEmp  = onSnapshot(query(collection(db, 'employees')), snap => setRawEmployees(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
      const unsubSites = onSnapshot(query(collection(db, 'Sites')), snap => setRawSites(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
      const unsubLogs  = onSnapshot(query(collection(db, 'tracking_logs'), limit(20)), snap => setLogs(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
      return () => { unsubAtt1(); unsubAtt2(); unsubAsg1(); unsubAsg2(); unsubEmp(); unsubSites(); unsubLogs(); };
    } catch (e) {
      console.warn('Attendance live error:', e);
      setLoading(false);
    }
  }, []);

  // Consolidate live Firestore attendance records with Missed Shifts and Active Workforce
  const combinedAttendance = React.useMemo(() => {
    const nowTs = new Date();
    const list = attendance
      .filter(a => a && a.id)
      .map(a => {
        let row = a;
        const rawRec = a._raw || {};
        const st = (row.status || '').toLowerCase();
        const hasIn = row.check_in && row.check_in !== '—' && !String(row.check_in).startsWith('Missed');
        const hasOut = row.check_out && row.check_out !== '—';

        // Match live assignment by assignmentId first, then by employee (newest non-cancelled assignment)
        const rEmail = String(rawRec.email || rawRec.employeeEmail || '').trim().toLowerCase();
        const rEmpId = String(rawRec.employeeId || rawRec.employee_id || rawRec.empId || '').trim().toLowerCase();
        const rName = String(row.employee_name || '').trim().toLowerCase();

        let matchedAsg = row.assignmentId
          ? assignments.find(x => x && (x.id === row.assignmentId || x.assignmentId === row.assignmentId))
          : null;
        if (!matchedAsg) {
          const empAsgs = assignments
            .filter(x => {
              if (!x) return false;
              const xSt = String(x.status || '').trim().toLowerCase();
              if (xSt === 'cancelled' || xSt === 'archived') return false;
              const xEmail = String(x.employeeEmail || x.empEmail || x.email || '').trim().toLowerCase();
              const xId = String(x.employeeId || x.empId || x.employeeUid || '').trim().toLowerCase();
              const xName = String(x.employeeName || x.empName || '').trim().toLowerCase();
              return (rEmail && xEmail && rEmail === xEmail) || (rEmpId && xId && rEmpId === xId) || (rName && xName && rName === xName);
            })
            .sort((x, y) => Number(y.assignmentVersion || y.updatedAt || y.createdAt || 0) - Number(x.assignmentVersion || x.updatedAt || x.createdAt || 0));
          matchedAsg = empAsgs[0] || null;
        }

        // Match employee doc once (used for live completedSites sync & Face ID verification check)
        const matchedEmp = employees.find(e => {
          if (!e) return false;
          const eEmail = String(e.email || '').trim().toLowerCase();
          const eIds = [e.id, e.idNum, e.uid].filter(Boolean).map(v => String(v).trim().toLowerCase());
          const eName = String(e.name || '').trim().toLowerCase();
          return (rEmail && eEmail && rEmail === eEmail) || (rEmpId && eIds.includes(rEmpId)) || (rName && eName && rName === eName);
        });

        // Sync live assigned sites count, completedSites & unvisitedSites from matched assignment + employee profile
        if (matchedAsg) {
          const rawAsgSites = Array.isArray(matchedAsg.assignedSites) && matchedAsg.assignedSites.length > 0
            ? matchedAsg.assignedSites
            : (matchedAsg.site ? String(matchedAsg.site).split(',') : []);
          const liveSites = [];
          const seenSiteLower = new Set();
          rawAsgSites.forEach(s => {
            const clean = String(s || '').trim();
            const low = clean.toLowerCase();
            if (clean && low !== 'unassigned' && low !== 'none' && !seenSiteLower.has(low)) {
              seenSiteLower.add(low);
              liveSites.push(clean);
            }
          });
          if (liveSites.length > 0) {
            const isTodayRow = Boolean(
              !hasOut ||
              (row.check_in_date && new Date(row.check_in_date).toDateString() === new Date().toDateString())
            );
            const completedFromVisits = Array.isArray(row.siteVisits)
              ? row.siteVisits
                  .filter(v => v && (String(v.status || '').toLowerCase() === 'completed' || v.departureTime || v.departedAt))
                  .map(v => v.siteName || v.site || v.name)
                  .filter(Boolean)
              : [];
            const empCompletedSites = (isTodayRow && Array.isArray(matchedEmp?.completedSites))
              ? matchedEmp.completedSites
              : [];
            const mergedCompletedRaw = [
              ...(Array.isArray(row.completedSites) ? row.completedSites : []),
              ...completedFromVisits,
              ...(Array.isArray(matchedAsg.completedSites) ? matchedAsg.completedSites : []),
              ...empCompletedSites,
            ];
            const completedLowerSet = new Set(
              mergedCompletedRaw.map(s => String(s || '').trim().toLowerCase()).filter(Boolean)
            );
            const completedList = liveSites.filter(s => completedLowerSet.has(s.toLowerCase()));
            const unvisitedList = liveSites.filter(s => !completedLowerSet.has(s.toLowerCase()));
            row = {
              ...row,
              totalAssignedSites: liveSites.length,
              completedSites: completedList,
              unvisitedSites: unvisitedList,
              hasIncompleteSiteVisits: unvisitedList.length > 0,
            };
          }
        }

        if (st === 'missed shift' && hasIn && !hasOut) {
          row = { ...row, status: 'Missed Check-Out', verification: row.verification === 'No Show' ? 'GPS Check-In' : row.verification };
        } else if (hasIn && !hasOut && ['on site', 'checked in', 'on duty', 'present', 'missed check-out'].includes(st)) {
          let ended = false;
          try { ended = matchedAsg ? isAssignmentEnded(matchedAsg, nowTs) : false; } catch (_) {}
          if (ended || st === 'missed check-out') row = { ...row, status: 'Missed Check-Out' };
        }

        // Requirement 4: Never display 'Verified' for an employee who has NOT completed Face ID registration
        if (row.verification === 'Verified') {
          const empHasFace = Boolean(matchedEmp?.faceRegistered && (matchedEmp?.faceReferencePhoto || matchedEmp?.faceReferenceSignature?.version === 2));
          if (matchedEmp && !empHasFace) {
            row = { ...row, verification: rawRec.inFence === false ? 'GPS Geofence' : 'GPS Check-In' };
          }
        }
        return {
          ...row,
          _isEmployeeOnline: matchedEmp ? isEmployeeOnline(matchedEmp) : false,
        };
      });
    const existingKeys = new Set();
    list.forEach(a => {
      const eName = (a.employee_name || a.employeeName || '').toLowerCase().trim();
      const date = (a.check_in_date || a.date || '').toString().toLowerCase().trim();
      if (a.assignmentId) existingKeys.add(`asg_${a.assignmentId}`);
      if (eName && date) existingKeys.add(`${eName}_${date}`);
      if (a.id) existingKeys.add(a.id);
    });

    const now = new Date();

    // 1. Process Missed Shifts from Assignments
    assignments.forEach(asg => {
      if (!asg || !asg.id) return;
      const rawStatus = (asg.status || '').trim().toLowerCase();
      if (rawStatus === 'cancelled') return;

      let ended = false;
      try {
        ended = isAssignmentEnded(asg, now);
      } catch (_) {}

      const isMissed = rawStatus === 'missed shift' || (ended && !asg.hasCheckIn && rawStatus !== 'completed');

      if (isMissed) {
        const asgId = asg.id;
        const autoId = `att_missed_${asgId}`;

        const eName = (asg.empName || asg.employeeName || '').trim();
        const eId = asg.empId || asg.employeeId || '';
        const eMail = asg.empEmail || asg.employeeEmail || '';
        const siteName = asg.site || asg.siteName || (Array.isArray(asg.assignedSites) ? asg.assignedSites.join(', ') : 'Assigned Site');
        const rawDate = asg.assignDate || asg.scheduleDate || asg.date || '';

        let formattedDate = rawDate;
        if (rawDate) {
          const d = new Date(rawDate);
          if (!isNaN(d.getTime())) {
            formattedDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          }
        }

        const matchKey1 = `asg_${asgId}`;

        const hasExistingCheckIn = list.some(a => {
          const aStatus = (a.status || '').toLowerCase();
          const isPresent = ['on site', 'checked in', 'on duty', 'completed', 'late checkout', 'present', 'missed check-out'].includes(aStatus);
          return (a.assignmentId === asgId || a.id === asgId) && isPresent;
        });

        if (!hasExistingCheckIn && !existingKeys.has(matchKey1) && !existingKeys.has(autoId)) {
          existingKeys.add(matchKey1);
          existingKeys.add(autoId);
          const matchedMissedEmp = employees.find(e => {
            if (!e) return false;
            const eEmail = String(e.email || '').trim().toLowerCase();
            const eIds = [e.id, e.idNum, e.uid].filter(Boolean).map(v => String(v).trim().toLowerCase());
            const eName = String(e.name || '').trim().toLowerCase();
            return (eMail && eEmail && eMail.toLowerCase() === eEmail) || (eId && eIds.includes(String(eId).trim().toLowerCase())) || (eName && eName && eName.toLowerCase() === eName);
          });
          list.push({
            ...normalizeRecord({
              id: autoId,
              assignmentId: asgId,
              employee_name: eName || '—',
              employeeName: eName || '—',
              employee_id: eId,
              employeeId: eId,
              email: eMail,
              site_name: siteName,
              siteName: siteName,
              site: siteName,
              check_in: 'Missed (No Check-in)',
              check_in_time: '—',
              check_in_date: formattedDate,
              check_out: '—',
              check_out_time: '—',
              check_out_date: '',
              duration: '0m',
              status: 'Missed Shift',
              verification: 'No Show',
              shift: asg.shift || asg.shiftTime || '',
              inFence: false,
              isMissedShift: true,
              createdAt: asg.createdAt || Date.now()
            }),
            _isEmployeeOnline: matchedMissedEmp ? isEmployeeOnline(matchedMissedEmp) : false,
          });
        }
      } else if (!ended && rawStatus !== 'completed' && !asg.hasCheckIn) {
        const asgId = asg.id;
        const upId = `att_upcoming_${asgId}`;
        const eName = (asg.empName || asg.employeeName || '').trim();
        const eId = asg.empId || asg.employeeId || '';
        const eMail = asg.empEmail || asg.employeeEmail || '';
        const siteName = asg.site || asg.siteName || (Array.isArray(asg.assignedSites) ? asg.assignedSites.join(', ') : 'Assigned Site');
        const rawDate = asg.assignDate || asg.scheduleDate || asg.date || '';

        let formattedDate = rawDate;
        if (rawDate) {
          const d = new Date(rawDate);
          if (!isNaN(d.getTime())) {
            formattedDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          }
        } else {
          formattedDate = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        }

        const hasExistingCheckIn = list.some(a => {
          const aStatus = (a.status || '').toLowerCase();
          const isPresent = ['on site', 'checked in', 'on duty', 'completed', 'late checkout', 'present', 'missed check-out'].includes(aStatus);
          const sameAsg = a.assignmentId === asgId || a.id === asgId;
          const sameEmpDay = eName && (a.employee_name || '').trim().toLowerCase() === eName.toLowerCase() &&
            String(a.check_in_date || '').trim().toLowerCase() === String(formattedDate || '').trim().toLowerCase();
          return (sameAsg || sameEmpDay) && isPresent;
        });

        const matchKey1 = `asg_${asgId}`;
        if (!hasExistingCheckIn && !existingKeys.has(matchKey1) && !existingKeys.has(upId)) {
          existingKeys.add(matchKey1);
          existingKeys.add(upId);
          const matchedUpEmp = employees.find(e => {
            if (!e) return false;
            const eEmail = String(e.email || '').trim().toLowerCase();
            const eIds = [e.id, e.idNum, e.uid].filter(Boolean).map(v => String(v).trim().toLowerCase());
            const eNm = String(e.name || '').trim().toLowerCase();
            return (eMail && eEmail && eMail.toLowerCase() === eEmail) || (eId && eIds.includes(String(eId).trim().toLowerCase())) || (eName && eNm && eName.toLowerCase() === eNm);
          });
          const shiftLabel = asg.shift || asg.shiftTime || (asg.shiftStart && asg.shiftEnd ? `${asg.shiftStart} - ${asg.shiftEnd}` : '');
          const startLabel = asg.shiftStart || (shiftLabel ? String(shiftLabel).split(/\s*[-~]|(?:\s+to\s+)\s*/i)[0]?.trim() : '') || 'Scheduled';
          list.push({
            ...normalizeRecord({
              id: upId,
              assignmentId: asgId,
              employee_name: eName || '—',
              employeeName: eName || '—',
              employee_id: eId,
              employeeId: eId,
              email: eMail,
              site_name: siteName,
              siteName: siteName,
              site: siteName,
              date: rawDate || now.toISOString(),
              check_in: startLabel,
              check_in_time: startLabel,
              check_in_date: formattedDate,
              check_out: '—',
              check_out_time: '—',
              check_out_date: '',
              duration: '—',
              status: 'Upcoming',
              verification: 'Scheduled',
              shift: shiftLabel,
              createdAt: asg.createdAt || Date.now()
            }),
            isUpcomingSchedule: true,
            _isEmployeeOnline: matchedUpEmp ? isEmployeeOnline(matchedUpEmp) : false,
          });
        }
      }
    });

    // 2. Include active employees currently On Duty / On Site / In Transit ONLY if they are scheduled for duty today AND have NO real attendance record today
    employees.forEach(emp => {
      const hasDutyToday = hasActiveSiteAssignment(emp, assignments, sites) && hasActiveShiftSchedule(emp, assignments);
      if (hasDutyToday && shouldAddSyntheticEmployeeAttendance(emp, list, now)) {
        const autoEmpId = `emp_auto_att_${emp.id}`;
        if (!existingKeys.has(autoEmpId)) {
          existingKeys.add(autoEmpId);
          const empHasFace = Boolean(emp.faceRegistered && (emp.faceReferencePhoto || emp.faceReferenceSignature?.version === 2));
          list.push({
            ...normalizeRecord({
              id: autoEmpId,
              employeeId: emp.id,
              employeeEmail: emp.email || '',
              employee_name: emp.name,
              site_name: emp.assignedSiteName || emp.assignedSite || emp.org || 'Assigned Site',
              check_in: emp.lastCheckIn ? emp.lastCheckIn : '—',
              check_out: '—',
              duration: 'On Site',
              status: emp.status === 'On Duty' ? 'Checked In' : emp.status,
              verification: emp.geofenceStatus === 'Outside Assigned Site' ? 'GPS Geofence' : (empHasFace ? 'Verified' : 'GPS Check-In')
            }),
            isSyntheticEmployeeRow: true,
            _isEmployeeOnline: isEmployeeOnline(emp),
          });
        }
      }
    });

    return deduplicateAttendanceRecords(list);
  }, [attendance, assignments, employees, sites]);

  // Requirement 8: Filter attendance records by selected Date Category (Today, Yesterday, This Month, Specific Month)
  const dateFilteredAttendance = React.useMemo(() => {
    const now = new Date();
    return combinedAttendance.filter(a => matchesAttendanceDateFilter(a, dateFilter, specificMonth, now));
  }, [combinedAttendance, dateFilter, specificMonth]);

  // Requirement 11: Filter table rows by clicked Status Card/Pill + Lifecycle Dropdown + Search query
  const filteredAtt = dateFilteredAttendance.filter(a => {
    if (!matchesAttendanceStatusFilter(a, statusFilter)) return false;
    if (!matchesAttendanceLifecycleFilter(a, lifecycleFilter)) return false;
    const q = search.toLowerCase();
    return (
      (a.employee_name || '').toLowerCase().includes(q) ||
      (a.site_name || '').toLowerCase().includes(q) ||
      (a.status || '').toLowerCase().includes(q)
    );
  });

  // Pagination metrics
  const totalItems = filteredAtt.length;
  const totalPages = Math.ceil(totalItems / pageSize) || 1;
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const currentPageItems = filteredAtt.slice(startIndex, startIndex + pageSize);
  const emptyRowsCount = Math.max(0, Math.min(pageSize, 8) - currentPageItems.length);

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
      `Delete ${selectedIds.length} Selected Records?`,
      `Are you sure you want to remove ${selectedIds.length} attendance record(s)? This action cannot be undone.`
    );
    if (confirmed) {
      try {
        const idsToDelete = [...selectedIds];
        await Promise.all(idsToDelete.map(async id => {
          const row = combinedAttendance.find(r => r.id === id);
          if (id.startsWith('att_missed_')) {
            const asgId = id.replace('att_missed_', '');
            await deleteDoc(doc(db, 'Assignments', asgId)).catch(() => {});
            await deleteDoc(doc(db, 'assignments', asgId)).catch(() => {});
          }
          const docRefs = Array.isArray(row?._docRefs) ? row._docRefs : [];
          await Promise.all(docRefs.map(ref =>
            deleteDoc(doc(db, ref.collection, ref.docId)).catch(() => {})
          ));
          await deleteDoc(doc(db, 'Attendance', id)).catch(() => {});
          await deleteDoc(doc(db, 'attendance', id)).catch(() => {});
          await deleteDoc(doc(db, 'attendance_logs', id)).catch(() => {});
        }));
        setSelectedIds([]);
        showToast('success', 'Bulk Delete Successful', `${idsToDelete.length} attendance record(s) deleted from Firestore.`);
      } catch (err) {
        console.error('Bulk delete error:', err);
        showToast('error', 'Bulk Delete Failed', err.message || 'Error deleting selected attendance records.');
      }
    }
  };

  const handleDeleteRow = async (row) => {
    if (!row || !row.id) return;
    const confirmed = await showConfirmDelete(
      'Delete Attendance Record?',
      `Are you sure you want to delete the attendance record for ${row.employee_name || 'this employee'}? This action cannot be undone.`
    );
    if (confirmed) {
      try {
        const id = row.id;
        if (id.startsWith('att_missed_')) {
          const asgId = id.replace('att_missed_', '');
          await deleteDoc(doc(db, 'Assignments', asgId)).catch(() => {});
          await deleteDoc(doc(db, 'assignments', asgId)).catch(() => {});
        }
        const docRefs = Array.isArray(row._docRefs) ? row._docRefs : [];
        await Promise.all(docRefs.map(ref =>
          deleteDoc(doc(db, ref.collection, ref.docId)).catch(() => {})
        ));
        await deleteDoc(doc(db, 'Attendance', id)).catch(() => {});
        await deleteDoc(doc(db, 'attendance', id)).catch(() => {});
        await deleteDoc(doc(db, 'attendance_logs', id)).catch(() => {});
        setSelectedIds(prev => prev.filter(i => i !== id));
        showToast('success', 'Record Deleted', 'Attendance record deleted from Firestore.');
      } catch (err) {
        console.error('Delete error:', err);
        showToast('error', 'Delete Failed', err.message || 'Error deleting attendance record.');
      }
    }
  };

  // Requirement 11: Accurate metrics scoped strictly to the selected date range & active duty schedules
  const presentCount = dateFilteredAttendance.filter(a => matchesAttendanceStatusFilter(a, 'present')).length;
  const lateCount = dateFilteredAttendance.filter(a => matchesAttendanceStatusFilter(a, 'late')).length;
  const absentCount = dateFilteredAttendance.filter(a => matchesAttendanceStatusFilter(a, 'absent')).length;
  const onSiteCount = dateFilteredAttendance.filter(a => {
    if (!matchesAttendanceStatusFilter(a, 'onsite')) return false;
    // On 'Today', confirm employee is actually scheduled/on duty rather than a stale orphan record
    if (dateFilter === 'today') {
      const rawRec = a._raw || {};
      const rEmail = String(rawRec.email || rawRec.employeeEmail || '').trim().toLowerCase();
      const rEmpId = String(rawRec.employeeId || rawRec.employee_id || rawRec.empId || '').trim().toLowerCase();
      const rName = String(a.employee_name || '').trim().toLowerCase();
      const matchedEmp = employees.find(e => {
        if (!e) return false;
        const eEmail = String(e.email || '').trim().toLowerCase();
        const eIds = [e.id, e.idNum, e.uid].filter(Boolean).map(v => String(v).trim().toLowerCase());
        const eName = String(e.name || '').trim().toLowerCase();
        return (rEmail && eEmail && rEmail === eEmail) || (rEmpId && eIds.includes(rEmpId)) || (rName && eName && rName === eName);
      });
      if (matchedEmp && !hasActiveSiteAssignment(matchedEmp, assignments, sites) && !hasActiveShiftSchedule(matchedEmp, assignments)) {
        return false;
      }
    }
    return true;
  }).length;
  const checkedOutCount = dateFilteredAttendance.filter(a => matchesAttendanceStatusFilter(a, 'checkedout')).length;
  const upcomingCount = dateFilteredAttendance.filter(a => matchesAttendanceLifecycleFilter(a, 'upcoming')).length;
  const onDutyCount = dateFilteredAttendance.filter(a => matchesAttendanceLifecycleFilter(a, 'onduty')).length;
  const completedLifecycleCount = dateFilteredAttendance.filter(a => matchesAttendanceLifecycleFilter(a, 'completed')).length;
  const onlineLifecycleCount = dateFilteredAttendance.filter(a => matchesAttendanceLifecycleFilter(a, 'online')).length;
  const offlineLifecycleCount = dateFilteredAttendance.filter(a => matchesAttendanceLifecycleFilter(a, 'offline')).length;

  const SUMMARY_METRICS = [
    { key: 'present', title: 'Present', value: presentCount, color: '#10B981', bg: '#D1FAE5', icon: <CheckCircle size={20}/> },
    { key: 'late', title: 'Late', value: lateCount, color: '#F59E0B', bg: '#FEF3C7', icon: <Clock size={20}/> },
    { key: 'absent', title: 'Absent', value: absentCount, color: '#EF4444', bg: '#FEE2E2', icon: <XCircle size={20}/> },
    { key: 'onsite', title: 'On Site', value: onSiteCount, color: '#3B82F6', bg: '#DBEAFE', icon: <MapPin size={20}/> },
    { key: 'checkedout', title: 'Checked Out', value: checkedOutCount, color: '#64748B', bg: '#F1F5F9', icon: <StopCircle size={20}/> },
  ];

  const totalEvaluated = presentCount + absentCount;
  const presentRate = totalEvaluated > 0
    ? Math.min(100, Math.round((presentCount / totalEvaluated) * 100))
    : 0;

  const activeDateLabel =
    dateFilter === 'today' ? 'Today' :
    dateFilter === 'yesterday' ? 'Yesterday' :
    dateFilter === 'this_month' ? 'This Month' :
    dateFilter === 'specific_month' ? `Month: ${specificMonth}` : 'All Dates';

  return (
    <div className="responsive-page" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 24, background: '#F8FAFC', minHeight: '100vh' }}>
      {/* Requirement 8: Date Category Filter Bar (Today, Yesterday, This Month, Specific Month) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: 'white', padding: '6px 8px', borderRadius: 12, border: '1px solid #E2E8F0', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
          <Calendar size={16} color="#4F46E5" style={{ marginLeft: 4 }} />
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
                  padding: '7px 13px',
                  borderRadius: 8,
                  border: 'none',
                  background: active ? '#4F46E5' : 'transparent',
                  color: active ? '#FFFFFF' : '#475569',
                  fontWeight: 700,
                  fontSize: 12.5,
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
                padding: '6px 10px',
                borderRadius: 8,
                border: '1.5px solid #C7D2FE',
                background: '#EEF2FF',
                color: '#1E1B4B',
                fontSize: 12.5,
                fontWeight: 700,
                outline: 'none',
                cursor: 'pointer',
              }}
            />
          )}
        </div>

        <button
          onClick={handleRefresh}
          style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#4F46E5', border: 'none', padding: '10px 16px', borderRadius: 8, color: 'white', fontWeight: 600, fontSize: 13, cursor: 'pointer', opacity: syncing ? 0.8 : 1 }}
        >
          <RefreshCw size={16} style={{ animation: syncing ? 'spin 1s linear infinite' : 'none' }} /> {syncing ? 'Syncing...' : 'Refresh Live Stream'}
        </button>
      </div>

      {/* Requirement 11: Clickable Status KPI Filter Cards (Present, Late, Absent, On Site, Checked Out) */}
      <div className="responsive-kpi-5" style={{ gap: 16 }}>
        {SUMMARY_METRICS.map((m) => {
          const isActive = statusFilter === m.key;
          return (
            <button
              key={m.key}
              type="button"
              onClick={() => {
                setStatusFilter(prev => prev === m.key ? 'all' : m.key);
                setPage(1);
              }}
              style={{
                background: isActive ? `${m.bg}55` : 'white',
                padding: '16px 20px',
                borderRadius: 14,
                boxShadow: isActive ? `0 4px 14px ${m.color}30` : '0 2px 8px rgba(0,0,0,0.06)',
                border: isActive ? `2px solid ${m.color}` : '1.5px solid #F1F5F9',
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'all 0.15s ease',
              }}
            >
              <div style={{ width: 52, height: 52, borderRadius: 14, background: m.bg, color: m.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{m.icon}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, color: '#64748B', fontWeight: 600, marginBottom: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span>{m.title}</span>
                  {isActive && (
                    <span style={{ fontSize: 9.5, fontWeight: 800, background: m.color, color: '#FFFFFF', padding: '1px 6px', borderRadius: 10 }}>
                      Active
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 22, fontWeight: 800, color: '#0F172A', lineHeight: 1.2 }}>{m.value}</div>
              </div>
            </button>
          );
        })}
      </div>

      {/* ── Main Workspace Grid: Datatable on Left, 3 Charts Sidebar on Right ── */}
      <div className="responsive-split-layout" style={{ '--sidebar-col': '380px', gap: 24, alignItems: 'stretch' }}>
        
        {/* Attendance Records Datatable (Left Column) */}
        <div style={{ background: 'white', padding: 0, borderRadius: 20, boxShadow: '0 4px 20px rgba(0,0,0,0.03)', border: '1px solid #F1F5F9', overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ padding: '18px 24px', borderBottom: '1px solid #F1F5F9', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <h3 style={{ fontSize: 16, fontWeight: 800, color: '#0F172A', margin: 0 }}>
                    Attendance Records <span style={{ fontSize: 12, fontWeight: 700, color: '#4F46E5', marginLeft: 6 }}>({activeDateLabel})</span>
                  </h3>
                  <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>Real-time check-in, check-out & verification telemetry</div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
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
                        borderRadius: 8,
                        padding: '7px 14px',
                        fontWeight: 700,
                        fontSize: 12,
                        cursor: 'pointer',
                        boxShadow: '0 2px 8px rgba(220, 38, 38, 0.25)',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <Trash2 size={14} /> Delete Selected ({selectedIds.length})
                    </button>
                  )}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    border: statusFilter !== 'all' ? '1.5px solid #1E5ADB' : '1px solid #E2E8F0',
                    borderRadius: 10,
                    padding: '6px 10px',
                    background: statusFilter !== 'all' ? '#EFF6FF' : '#F8FAFC',
                    transition: 'all 0.15s ease',
                  }}>
                    <CheckCircle size={14} color={statusFilter !== 'all' ? '#1E5ADB' : '#64748B'} />
                    <select
                      aria-label="Filter by attendance type"
                      value={statusFilter}
                      onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        outline: 'none',
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: statusFilter !== 'all' ? '#1E40AF' : '#334155',
                        cursor: 'pointer',
                        paddingRight: 4,
                      }}
                    >
                      <option value="all">All Attendance ({dateFilteredAttendance.length})</option>
                      <option value="present">Present ({presentCount})</option>
                      <option value="late">Late ({lateCount})</option>
                      <option value="absent">Absent ({absentCount})</option>
                      <option value="onsite">On Site ({onSiteCount})</option>
                      <option value="checkedout">Checked Out ({checkedOutCount})</option>
                    </select>
                  </div>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    border: lifecycleFilter !== 'all' ? '1.5px solid #4F46E5' : '1px solid #E2E8F0',
                    borderRadius: 10,
                    padding: '6px 10px',
                    background: lifecycleFilter !== 'all' ? '#EEF2FF' : '#F8FAFC',
                    transition: 'all 0.15s ease',
                  }}>
                    <Filter size={14} color={lifecycleFilter !== 'all' ? '#4F46E5' : '#64748B'} />
                    <select
                      aria-label="Filter attendance status"
                      value={lifecycleFilter}
                      onChange={e => { setLifecycleFilter(e.target.value); setPage(1); }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        outline: 'none',
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: lifecycleFilter !== 'all' ? '#3730A3' : '#334155',
                        cursor: 'pointer',
                        paddingRight: 4,
                      }}
                    >
                      <option value="all">All Status ({dateFilteredAttendance.length})</option>
                      <option value="upcoming">Upcoming ({upcomingCount})</option>
                      <option value="onduty">On Duty ({onDutyCount})</option>
                      <option value="completed">Completed ({completedLifecycleCount})</option>
                      <option value="online">Online ({onlineLifecycleCount})</option>
                      <option value="offline">Offline ({offlineLifecycleCount})</option>
                    </select>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #E2E8F0', borderRadius: 10, padding: '7px 14px', background: '#F8FAFC' }}>
                    <Search size={14} color="#94A3B8" />
                    <input placeholder="Search attendance..." value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} style={{ border: 'none', background: 'transparent', outline: 'none', fontSize: 13, color: '#0F172A', fontWeight: 500 }} />
                  </div>
                </div>
              </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead style={{ background: '#F8FAFC' }}>
                  <tr>
                    <th style={{ width: 40, padding: '14px 18px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={isAllSelected}
                        onChange={toggleSelectAll}
                        style={{ cursor: 'pointer', accentColor: '#1E5ADB', width: 15, height: 15 }}
                      />
                    </th>
                    {['EMPLOYEE', 'SITE', 'CHECK IN', 'CHECK OUT', 'DURATION', 'STATUS', 'VERIFICATION', 'ACTION'].map(h => (
                      <th key={h} style={{ padding: '14px 18px', textAlign: h === 'ACTION' ? 'center' : 'left', color: '#64748B', fontWeight: 700, fontSize: 11, letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {currentPageItems.length === 0 && filteredAtt.length === 0 && (
                    <tr><td colSpan={9} style={{ textAlign: 'center', padding: 30, color: '#94A3B8' }}>No attendance records logged yet.</td></tr>
                  )}
                  {currentPageItems.map((row, i) => {
                    const statusStyle = STATUS_STYLES[row.status] || STATUS_STYLES['Offline'];
                    const isSelected = selectedIds.includes(row.id);
                    return (
                      <tr key={row.id || i} style={{ borderBottom: '1px solid #F1F5F9', background: isSelected ? '#EFF6FF' : 'transparent' }}>
                        <td style={{ padding: '14px 18px', textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOne(row.id)}
                            style={{ cursor: 'pointer', accentColor: '#1E5ADB', width: 15, height: 15 }}
                          />
                        </td>
                        <td style={{ padding: '14px 18px', fontWeight: 600, color: '#0F172A', whiteSpace: 'nowrap' }}>{row.employee_name}</td>
                        <td style={{ padding: '14px 18px', color: '#475569', whiteSpace: 'nowrap' }}>
                          <div style={{ fontWeight: 600, color: '#0F172A' }}>{row.site_name}</div>
                          {row.active_location && row.active_location !== row.site_name && (
                            <div style={{ fontSize: 11, color: '#64748B', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                              <MapPin size={11} color="#94A3B8" /> {row.active_location}
                            </div>
                          )}
                          {row.totalAssignedSites > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 7px',
                                borderRadius: 10,
                                fontSize: 10,
                                fontWeight: 700,
                                background: row.hasIncompleteSiteVisits ? '#FEF2F2' : '#ECFDF5',
                                color: row.hasIncompleteSiteVisits ? '#DC2626' : '#059669',
                                border: `1px solid ${row.hasIncompleteSiteVisits ? '#FECACA' : '#A7F3D0'}`,
                              }}>
                                {row.hasIncompleteSiteVisits ? '⚠' : '✓'} {row.completedSites.length}/{row.totalAssignedSites} Sites Completed
                              </span>
                              {row.unvisitedSites.length > 0 && (
                                <span style={{ fontSize: 10.5, fontWeight: 600, color: '#DC2626' }}>
                                  Unvisited: {row.unvisitedSites.join(', ')}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '12px 18px', whiteSpace: 'nowrap' }}>
                          <div style={{ color: row.status === 'Missed Shift' ? '#DC2626' : '#0F172A', fontWeight: 600 }}>
                            {row.status === 'Missed Shift' ? 'Missed (No Check-in)' : (row.check_in_time || row.check_in)}
                          </div>
                          {row.check_in_date ? (
                            <div style={{ fontSize: 11, color: '#64748B', fontWeight: 500, marginTop: 2 }}>{row.check_in_date}</div>
                          ) : null}
                        </td>
                        <td style={{ padding: '12px 18px', whiteSpace: 'nowrap' }}>
                          <div style={{ color: '#0F172A', fontWeight: 600 }}>{row.check_out_time || row.check_out}</div>
                          {row.check_out_date ? (
                            <div style={{ fontSize: 11, color: '#64748B', fontWeight: 500, marginTop: 2 }}>{row.check_out_date}</div>
                          ) : null}
                          {row.scheduledEnd && (
                            <div style={{ fontSize: 10, color: '#64748B', marginTop: 2 }}>Sched End: {row.scheduledEnd}</div>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>{row.duration}</td>
                        <td style={{ padding: '14px 18px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: statusStyle.bg, color: statusStyle.color, padding: '4px 10px', borderRadius: 20, fontWeight: 600, fontSize: 11 }}>
                            <div style={{ width: 6, height: 6, borderRadius: '50%', background: statusStyle.dot }}></div>
                            {row.status}
                          </div>
                          {row.isLateCheckIn && (
                            <div style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              marginLeft: 6,
                              background: '#FFFBEB',
                              color: '#B45309',
                              border: '1px solid #FDE68A',
                              padding: '2px 8px',
                              borderRadius: 12,
                              fontSize: 10,
                              fontWeight: 700,
                            }}>
                              <Clock size={11} color="#B45309" />
                              Late Check-In{row.minutesLate ? ` (+${formatMinutesToHoursMins(row.minutesLate)})` : ''}
                            </div>
                          )}
                          {row.isEarlyCheckOut && (
                            <div style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              marginLeft: 6,
                              background: '#FEF2F2',
                              color: '#DC2626',
                              border: '1px solid #FECACA',
                              padding: '2px 8px',
                              borderRadius: 12,
                              fontSize: 10,
                              fontWeight: 700,
                            }}>
                              <AlertTriangle size={11} color="#DC2626" />
                              Early Check-Out{row.minutesEarly ? ` (-${formatMinutesToHoursMins(row.minutesEarly)})` : ''}
                            </div>
                          )}
                          {row.isLateCheckOut && (
                            <div style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              marginLeft: 6,
                              background: '#F5F3FF',
                              color: '#6D28D9',
                              border: '1px solid #DDD6FE',
                              padding: '2px 8px',
                              borderRadius: 12,
                              fontSize: 10,
                              fontWeight: 700,
                            }}>
                              <Clock size={11} color="#6D28D9" />
                              Late Check-Out{row.minutesLateOut ? ` (+${formatMinutesToHoursMins(row.minutesLateOut)})` : ''}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '14px 18px', whiteSpace: 'nowrap' }}>
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            color: row.verification === 'Verified' ? '#10B981' : (['No Show', 'Missed Check-In'].includes(row.verification) ? '#DC2626' : '#F59E0B'),
                            fontWeight: 600,
                            fontSize: 12
                          }}>
                            {row.verification === 'Verified' && <CheckCircle size={14}/>}
                            {['No Show', 'Missed Check-In'].includes(row.verification) && <XCircle size={14} color="#DC2626" />}
                            {row.verification !== 'Verified' && !['No Show', 'Missed Check-In'].includes(row.verification) && <Clock size={14}/>}
                            {row.verification}
                          </div>
                        </td>
                        <td style={{ padding: '14px 18px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                          {row.isUpcomingSchedule ? (
                            <span style={{ fontSize: 11, fontWeight: 600, color: '#94A3B8' }}>Scheduled</span>
                          ) : (
                          <button
                            onClick={() => handleDeleteRow(row)}
                            title="Delete Record"
                            style={{
                              background: '#FEE2E2',
                              border: 'none',
                              borderRadius: 6,
                              padding: '5px 8px',
                              cursor: 'pointer',
                              color: '#DC2626',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              transition: 'all 0.15s ease'
                            }}
                            onMouseEnter={e => e.currentTarget.style.background = '#FCA5A5'}
                            onMouseLeave={e => e.currentTarget.style.background = '#FEE2E2'}
                          >
                            <Trash2 size={13} />
                          </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Empty Filler Rows */}
                  {emptyRowsCount > 0 && Array.from({ length: emptyRowsCount }).map((_, idx) => (
                    <tr key={`empty-${idx}`} style={{ height: 53, borderBottom: '1px dashed #F1F5F9' }}>
                      <td colSpan={9} style={{ padding: 0 }}>&nbsp;</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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

        {/* Unified 3-Chart Attendance Telemetry Card (Right Column) */}
        <div style={{
          background: 'white',
          borderRadius: 20,
          boxShadow: '0 4px 20px rgba(0,0,0,0.03)',
          border: '1px solid #F1F5F9',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between'
        }}>
          {/* Card Title Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#0F172A', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Activity size={18} color="#1E5ADB" /> Attendance Telemetry
              </div>
              <div style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>Real-time check-in & verification metrics</div>
            </div>
            <span style={{ fontSize: 10, fontWeight: 700, background: '#EFF6FF', color: '#1E5ADB', padding: '3px 8px', borderRadius: 12 }}>
              3 Charts
            </span>
          </div>

          {/* CHART 1: Attendance Compliance Donut Chart */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                <UserCheck size={14} color="#10B981" /> 1. Attendance Compliance
              </div>
              <span style={{ fontSize: 10, fontWeight: 700, background: '#D1FAE5', color: '#065F46', padding: '2px 7px', borderRadius: 10 }}>
                {presentRate}% Present
              </span>
            </div>

            <div style={{ position: 'relative', width: '100%', height: 120 }}>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={(() => {
                      const totalSlices = presentCount + onSiteCount + lateCount + absentCount || 1;
                      const slices = [
                        { name: 'Present', value: presentCount, color: '#10B981', pct: Math.round((presentCount / totalSlices) * 100) },
                        { name: 'On Site', value: onSiteCount, color: '#3B82F6', pct: Math.round((onSiteCount / totalSlices) * 100) },
                        { name: 'Late', value: lateCount, color: '#F59E0B', pct: Math.round((lateCount / totalSlices) * 100) },
                        { name: 'Absent', value: absentCount, color: '#EF4444', pct: Math.round((absentCount / totalSlices) * 100) }
                      ].filter(d => d.value > 0);
                      return slices.length > 0 ? slices : [{ name: 'None', value: 1, color: '#E2E8F0', pct: 0 }];
                    })()}
                    cx="50%"
                    cy="50%"
                    innerRadius={32}
                    outerRadius={52}
                    paddingAngle={4}
                    dataKey="value"
                  >
                    {[
                      { name: 'Present', color: '#10B981' },
                      { name: 'On Site', color: '#3B82F6' },
                      { name: 'Late', color: '#F59E0B' },
                      { name: 'Absent', color: '#EF4444' },
                      { name: 'None', color: '#E2E8F0' }
                    ].map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip content={<CustomPieTooltip />} />
                </PieChart>
              </ResponsiveContainer>
              <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#0F172A', lineHeight: 1 }}>{presentRate}%</div>
                <div style={{ fontSize: 9, color: '#64748B', fontWeight: 600, marginTop: 2 }}>Rate</div>
              </div>
            </div>

            {/* Custom Grid Legend */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, marginTop: 2 }}>
              {[
                { name: 'Present', value: presentCount, color: '#10B981' },
                { name: 'On Site', value: onSiteCount, color: '#3B82F6' },
                { name: 'Late', value: lateCount, color: '#F59E0B' },
                { name: 'Absent', value: absentCount, color: '#EF4444' }
              ].map(d => (
                <div key={d.name} style={{ display: 'flex', alignItems: 'center', gap: 5, background: '#F8FAFC', padding: '3px 7px', borderRadius: 6 }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: d.color }}></span>
                  <span style={{ fontSize: 10, color: '#475569', fontWeight: 600, flex: 1 }}>{d.name}</span>
                  <span style={{ fontSize: 10, fontWeight: 800, color: '#0F172A' }}>{d.value}</span>
                </div>
              ))}
            </div>
          </div>

          <div style={{ height: 1, background: '#F1F5F9', margin: '8px 0' }} />

          {/* CHART 2: Check-in Velocity Area Chart */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                <Clock size={14} color="#1E5ADB" /> 2. Peak Check-In Curve
              </div>
              <span style={{ fontSize: 10, color: '#64748B', fontWeight: 600 }}>08:00 AM Peak</span>
            </div>

            <div style={{ width: '100%', height: 85 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={(() => {
                    const slots = [
                      { time: '06:00', minH: 5, maxH: 8 },
                      { time: '08:00', minH: 8, maxH: 10 },
                      { time: '10:00', minH: 10, maxH: 12 },
                      { time: '12:00', minH: 12, maxH: 14 },
                      { time: '14:00', minH: 14, maxH: 16 },
                      { time: '16:00', minH: 16, maxH: 24 },
                    ];
                    const total = Math.max(1, dateFilteredAttendance.length);
                    return slots.map(s => {
                      const count = dateFilteredAttendance.filter(r => {
                        const rawIn = r._raw?.timeIn || r._raw?.checkIn || r._raw?.check_in;
                        if (!rawIn) return false;
                        const dt = rawIn?.toDate ? rawIn.toDate() : new Date(rawIn);
                        if (isNaN(dt.getTime())) return false;
                        const h = dt.getHours();
                        return h >= s.minH && h < s.maxH;
                      }).length;
                      return { time: s.time, value: Math.round((count / total) * 100) };
                    });
                  })()}
                  margin={{ top: 5, right: 10, left: -25, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="attAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#94A3B8' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 9, fill: '#94A3B8' }} axisLine={false} tickLine={false} />
                  <Tooltip content={<CustomAreaTooltip />} />
                  <Area type="monotone" dataKey="value" stroke="#10B981" strokeWidth={2} fillOpacity={1} fill="url(#attAreaGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div style={{ height: 1, background: '#F1F5F9', margin: '8px 0' }} />

          {/* CHART 3: Verification Method Density Bars (Computed from real records) */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={14} color="#1E5ADB" /> 3. Verification Telemetry
              </div>
              <span style={{ fontSize: 10, fontWeight: 700, background: '#EFF6FF', color: '#1E5ADB', padding: '2px 7px', borderRadius: 10 }}>
                Live Verified
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {(() => {
                const total = dateFilteredAttendance.length || 1;
                const verifiedN = dateFilteredAttendance.filter(r => r.verification === 'Verified').length;
                const gpsN = dateFilteredAttendance.filter(r => ['GPS Check-In', 'GPS Geofence'].includes(r.verification)).length;
                const missedN = dateFilteredAttendance.filter(r => r.verification === 'No Show').length;
                return [
                  { method: 'Face ID Verified', pct: dateFilteredAttendance.length ? Math.round((verifiedN / total) * 100) : 0, fill: '#1E5ADB' },
                  { method: 'GPS Check-In / Geofence', pct: dateFilteredAttendance.length ? Math.round((gpsN / total) * 100) : 0, fill: '#10B981' },
                  { method: 'No Show / Unverified', pct: dateFilteredAttendance.length ? Math.round((missedN / total) * 100) : 0, fill: '#F59E0B' }
                ];
              })().map(b => (
                <div key={b.method} style={{ background: '#F8FAFC', borderRadius: 6, padding: '5px 8px', border: '1px solid #F1F5F9' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#475569', fontWeight: 600, marginBottom: 3 }}>
                    <span>{b.method}</span>
                    <span style={{ fontWeight: 800, color: b.fill }}>{b.pct}%</span>
                  </div>
                  <div style={{ width: '100%', height: 4, background: '#E2E8F0', borderRadius: 4, overflow: 'hidden' }}>
                    <div style={{ width: `${b.pct}%`, height: '100%', background: b.fill, borderRadius: 4 }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

        </div>

      </div>
    </div>
  );
}