import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ScrollView,
  ActivityIndicator, RefreshControl, Alert, Modal, FlatList
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import {
  auth, db, collection, onSnapshot, addDoc, setDoc, updateDoc,
  doc, serverTimestamp, getDocs, query, orderBy, getCleanEmployeeEmail
} from '../firebase';
import { isMobileFieldEmployee, isMobileFieldWithoutSite, checkEarlyCheckout, checkLateCheckout, checkLateCheckIn, isScheduledShiftEnded, resolveShift, isAttendanceRecordFlagged, calculateMonthlyAttendanceMetrics, hasActiveShiftSchedule, hasActiveSiteAssignment, isAssignmentDatePassed, isAssignmentActiveToday, isAssignmentForEmployee } from '../utils/assignmentUtils';
import { verifyGeofence } from '../services/geofence';
import { writeSecurityEvent } from '../services/securityLogger';
import ActionConfirmModal from '../components/ActionConfirmModal';
import presenceService from '../services/presenceService';
import locationLogService from '../services/locationLogService';
import travelMonitorService from '../services/travelMonitorService';
import { startSession as schedulerStart, stopSession as schedulerStop } from '../services/verificationScheduler';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseDate(ts) {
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
}

function formatTime(ts) {
  if (!ts) return '--:--';
  if (typeof ts === 'string') {
    if (ts.toLowerCase().includes('missed')) return 'Missed';
    if (/^\d{1,2}:\d{2}(\s?[APap][Mm])?$/.test(ts.trim())) {
      return ts.trim();
    }
  }
  const d = parseDate(ts);
  if (!d) return '--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
}

function formatDate(ts) {
  if (!ts) return '—';
  const d = parseDate(ts);
  if (!d) return typeof ts === 'string' ? ts : '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function getDuration(timeIn, timeOut) {
  if (!timeIn || !timeOut) return '—';
  const i = parseDate(timeIn);
  const o = parseDate(timeOut);
  if (!i || !o) return '—';
  const mins = Math.round((o - i) / 60000);
  if (mins < 0 || isNaN(mins)) return '—';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function isSameDay(ts, ref) {
  if (!ts || !ref) return false;
  const d = parseDate(ts);
  const r = parseDate(ref);
  if (!d || !r) return false;
  return (
    d.getDate() === r.getDate() &&
    d.getMonth() === r.getMonth() &&
    d.getFullYear() === r.getFullYear()
  );
}

const STATUS_COLOR = {
  'On Site': { bg: '#D1FAE5', text: '#065F46', dot: '#10B981' },
  'Completed': { bg: '#EDE9FE', text: '#5B21B6', dot: '#7C3AED' },
  'Late Checkout': { bg: '#FEF3C7', text: '#92400E', dot: '#F59E0B' },
  'Flagged': { bg: '#FEE2E2', text: '#991B1B', dot: '#EF4444' },
  'Late': { bg: '#FEF3C7', text: '#92400E', dot: '#F59E0B' },
  'Present': { bg: '#DBEAFE', text: '#1E40AF', dot: '#3B82F6' },
  'Missed Shift': { bg: '#FEE2E2', text: '#991B1B', dot: '#EF4444' },
  'Absent': { bg: '#FEE2E2', text: '#991B1B', dot: '#EF4444' },
  'Missed': { bg: '#FEE2E2', text: '#991B1B', dot: '#EF4444' },
};
function statusStyle(s) { return STATUS_COLOR[s] || { bg: '#F1F5F9', text: '#475569', dot: '#94A3B8' }; }

// ─── Sub-components ───────────────────────────────────────────────────────────

function StatBox({ icon, label, value, color }) {
  return (
    <View style={[styles.statBox, { borderTopColor: color, borderTopWidth: 3 }]}>
      <Ionicons name={icon} size={18} color={color} />
      <Text style={[styles.statVal, { color }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function formatMinutesToHoursMins(val) {
  const mins = Math.round(Number(val) || 0);
  if (mins <= 0) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function RecordCard({ record, onCheckOut }) {
  const isMissed = record.status === 'Missed Shift' || record.status === 'Absent' || record.status === 'Missed';
  const rawInTs = record.timeIn || record.checkIn || record.check_in;
  const computedLate = (!isMissed && record.shift && rawInTs)
    ? checkLateCheckIn(record.shift, rawInTs, 0)
    : { isLate: false, minutesLate: 0 };
  const isLateRec = Boolean(
    !isMissed && (
      record.status === 'Late' ||
      record.isLate === true ||
      record.late === true ||
      (Number(record.minutesLate) >= 1) ||
      computedLate.isLate
    )
  );
  const effMinutesLate = Number(record.minutesLate) > 0
    ? Number(record.minutesLate)
    : (computedLate.minutesLate > 0 ? computedLate.minutesLate : 0);
  const effectiveStatus = (isLateRec && !record.timeOut && (record.status === 'On Site' || record.status === 'Present' || !record.status))
    ? 'Late'
    : (record.status || 'Present');
  const ss = statusStyle(effectiveStatus);
  const canCheckOut = (effectiveStatus === 'On Site' || effectiveStatus === 'Late') && !record.timeOut;
  const lateDurationStr = effMinutesLate > 0 ? formatMinutesToHoursMins(effMinutesLate) : '';
  const statusLabel = (effectiveStatus === 'Late' && lateDurationStr)
    ? `Late (+${lateDurationStr})`
    : (isLateRec && lateDurationStr && effectiveStatus !== 'Late')
      ? `${effectiveStatus} • Late (+${lateDurationStr})`
      : effectiveStatus;
  return (
    <View style={styles.recordCard}>
      <View style={styles.recordTop}>
        <View style={{ flex: 1 }}>
          <Text style={styles.recordDate}>{formatDate(record.timeIn || record.date || record.createdAt)}</Text>
          <Text style={styles.recordSite} numberOfLines={1}>
            {record.siteName || record.site_name || record.site || '—'}
          </Text>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: ss.bg }]}>
          <View style={[styles.statusDot, { backgroundColor: ss.dot }]} />
          <Text style={[styles.statusText, { color: ss.text }]}>{statusLabel}</Text>
        </View>
      </View>

      <View style={styles.recordTimeline}>
        <View style={styles.timeBlock}>
          <Ionicons name={isMissed ? "close-circle-outline" : "log-in-outline"} size={14} color={isMissed ? "#EF4444" : "#10B981"} />
          <View>
            <Text style={styles.timeLabel}>Check In</Text>
            <Text style={[styles.timeVal, isMissed && { color: '#EF4444' }]}>
              {isMissed ? 'Missed' : formatTime(record.timeIn || record.checkIn)}
            </Text>
          </View>
        </View>
        <View style={styles.timelineLine} />
        <View style={styles.timeBlock}>
          <Ionicons name="log-out-outline" size={14} color="#EF4444" />
          <View>
            <Text style={styles.timeLabel}>Check Out</Text>
            <Text style={styles.timeVal}>{record.timeOut ? formatTime(record.timeOut) : '—'}</Text>
          </View>
        </View>
        <View style={styles.timeBlock}>
          <Ionicons name="time-outline" size={14} color="#6366F1" />
          <View>
            <Text style={styles.timeLabel}>Duration</Text>
            <Text style={styles.timeVal}>{isMissed ? '0m' : getDuration(record.timeIn || record.checkIn, record.timeOut)}</Text>
          </View>
        </View>
      </View>

      {canCheckOut && (
        <TouchableOpacity style={styles.checkOutInline} onPress={() => onCheckOut(record)}>
          <Ionicons name="log-out-outline" size={14} color="white" />
          <Text style={styles.checkOutInlineText}>Check Out Now</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function AttendanceScreen({ navigation, route, user: propUser }) {
  const insets = useSafeAreaInsets();
  const [employee, setEmployee] = useState(null);
  const [allRecords, setAllRecords] = useState([]);
  const [todayRecord, setTodayRecord] = useState(null);
  const [activeAssignment, setActiveAssignment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [filterMonth, setFilterMonth] = useState('all'); // 'all' | 'thisMonth' | 'today'
  const [showFilter, setShowFilter] = useState(false);
  const [confirmModal, setConfirmModal] = useState({
    visible: false,
    actionType: 'check_in',
    targetRecord: null,
  });

  const employeeRef = useRef(null);
  const activeAssignmentRef = useRef(null);
  const lastEmpKeyRef = useRef('');
  const lastAttKeyRef = useRef('');
  const currentEmail = getCleanEmployeeEmail(propUser, route?.params?.user, auth.currentUser);
  const formattedName = currentEmail.split('@')[0].split('.').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');

  // 1. Fetch Employee
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'employees'), snap => {
      let emp = null;
      if (!snap.empty) {
        const match = snap.docs.find(d => {
          const data = d.data();
          const em = (data.email || '').trim().toLowerCase();
          const en = (data.name || '').trim().toLowerCase();
          const prefix = currentEmail.split('@')[0];
          return em === currentEmail || en === prefix || prefix.includes(en);
        });
        if (match) emp = { id: match.id, ...match.data() };
      }
      if (!emp) emp = { id: auth.currentUser?.uid || 'emp_fallback', name: formattedName, email: currentEmail };
      const empKey = JSON.stringify({ id: emp.id, name: emp.name, email: emp.email });
      if (empKey !== lastEmpKeyRef.current) {
        lastEmpKeyRef.current = empKey;
        setEmployee(emp);
      }
      employeeRef.current = emp;
      setLoading(false);
    });
    return () => unsub();
  }, [currentEmail]);

  // 1b. Fetch Today's Active Assignment (needed for Mobile Field Employees)
  useEffect(() => {
    let docs1 = [];
    let docs2 = [];
    const syncActiveAsg = () => {
      const merged = new Map();
      [...docs1, ...docs2].forEach(d => { if (d && d.id) merged.set(d.id, d); });
      const emp = employeeRef.current || employee;
      const matches = Array.from(merged.values()).filter(a =>
        a && a.id !== 'asg1' &&
        !isAssignmentDatePassed(a) &&
        isAssignmentActiveToday(a) &&
        isAssignmentForEmployee(a, emp, currentEmail, emp?.name)
      );
      const best = matches[0] || null;
      activeAssignmentRef.current = best;
      setActiveAssignment(best);
    };
    const u1 = onSnapshot(collection(db, 'Assignments'), snap => {
      docs1 = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
      syncActiveAsg();
    }, () => {});
    const u2 = onSnapshot(collection(db, 'assignments'), snap => {
      docs2 = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
      syncActiveAsg();
    }, () => {});
    return () => { u1(); u2(); };
  }, [currentEmail, employee]);

  // 2. Fetch Attendance records – re-runs once employee is loaded
  useEffect(() => {
    // Helper: does this record belong to the current user?
    const matchesMe = (r) => {
      const uid = auth.currentUser?.uid || '';
      const email = currentEmail;
      const emp = employeeRef.current;
      const eid = (emp?.id || uid).toLowerCase();
      const ename = (emp?.name || formattedName).toLowerCase();

      const rid = (r.employee_id || r.employeeId || '').toLowerCase();
      const rname = (r.employeeName || r.employee_name || '').toLowerCase();
      const remail = (r.email || '').toLowerCase();

      // Match by UID / Firestore doc ID, by name, or by email
      if (eid && rid && (rid === eid || rid.includes(eid) || eid.includes(rid))) return true;
      if (ename && rname && (rname === ename || rname.includes(ename) || ename.includes(rname))) return true;
      if (email && remail && remail === email) return true;
      return false;
    };

    let records = {};   // keyed by Firestore doc id – deduplicates across both collections

    const commit = () => {
      const all = Object.values(records);
      all.sort((a, b) => {
        const ta = a.timeIn?.toMillis?.() ?? a.timeIn ?? a.createdAt ?? 0;
        const tb = b.timeIn?.toMillis?.() ?? b.timeIn ?? b.createdAt ?? 0;
        return tb - ta;
      });
      const recKey = JSON.stringify(all.map(r => ({ id: r.id, timeIn: r.timeIn, timeOut: r.timeOut, status: r.status })));
      if (recKey !== lastAttKeyRef.current) {
        lastAttKeyRef.current = recKey;
        setAllRecords(all);
        const today = new Date();
        const todays = all.filter(r => isSameDay(r.timeIn || r.date || r.createdAt, today));
        const activeToday = todays.find(r => r.status !== 'Missed Shift' && r.status !== 'Absent' && r.status !== 'Missed');
        setTodayRecord(activeToday || todays[0] || null);
      }
      setLoading(false);
    };

    const handle = (collKey) => (snap) => {
      Object.keys(records).forEach(k => { if (records[k]._col === collKey) delete records[k]; });
      if (snap && !snap.empty) {
        snap.docs.forEach(d => {
          const data = d.data();
          const canonicalId = data.id || d.id;
          const raw = { ...data, id: canonicalId, _docId: d.id, _col: collKey };
          if (matchesMe(raw)) {
            records[canonicalId] = raw;
          } else {
            delete records[canonicalId];
          }
        });
      }
      commit();
    };

    const unsub1 = onSnapshot(collection(db, 'Attendance'), handle('Attendance'), () => {});
    const unsub2 = onSnapshot(collection(db, 'attendance'), handle('attendance'), () => {});
    return () => { unsub1(); unsub2(); };
  }, [currentEmail, employee?.id]);

  // 2. Fetch Sites collection for worksite geofence resolution
  const [sitesData, setSitesData] = useState([]);
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'Sites'), (snap) => {
      if (snap && !snap.empty) {
        setSitesData(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      }
    }, () => {});
    return () => unsub();
  }, []);

  // 3. Confirm & Guard Handlers
  const requestCheckIn = () => {
    if (!employeeRef.current) return Alert.alert('Error', 'Employee profile not loaded.');

    if (isMobileFieldWithoutSite(employeeRef.current, null, null)) {
      Alert.alert(
        'Check-In Blocked',
        'You are registered as a Mobile Field Employee, but have no assigned worksite or patrol route. You cannot check in until an administrator assigns you at least one worksite.',
        [{ text: 'OK' }]
      );
      return;
    }

    const schedShift = resolveShift(activeAssignmentRef.current || activeAssignment, employeeRef.current);
    const shiftEndCheck = isScheduledShiftEnded(schedShift);
    if (shiftEndCheck.ended) {
      Alert.alert(
        'Shift Already Ended',
        `Your scheduled shift (${schedShift}) ended at ${shiftEndCheck.shiftEndStr}. You can no longer check in for today's shift.`,
        [{ text: 'OK' }]
      );
      return;
    }

    if (todayRecord && todayRecord.status !== 'Missed Shift' && todayRecord.status !== 'Absent' && todayRecord.status !== 'Missed') {
      return Alert.alert('Already Checked In', 'You have already checked in today.');
    }

    setConfirmModal({
      visible: true,
      actionType: 'check_in',
      targetRecord: null,
    });
  };

  const requestCheckOut = (record) => {
    const rec = record || todayRecord;
    if (!rec) return Alert.alert('No Record', 'No active check-in found for today.');

    // Requirement 10: NEVER block Clock Out after scheduled shift end when checked in
    setConfirmModal({
      visible: true,
      actionType: 'check_out',
      targetRecord: rec,
    });
  };

  const handleConfirmAction = async () => {
    const action = confirmModal.actionType;
    const target = confirmModal.targetRecord;
    setConfirmModal(prev => ({ ...prev, visible: false, targetRecord: null }));
    if (action === 'check_in') {
      await handleCheckIn();
    } else {
      await handleCheckOut(target);
    }
  };

  // 4. Check In
  const handleCheckIn = async () => {
    if (!employeeRef.current) return Alert.alert('Error', 'Employee profile not loaded.');

    // Mobile field employees cannot check in without assigned worksites
    if (isMobileFieldWithoutSite(employeeRef.current, null, null)) {
      Alert.alert(
        'Check-In Blocked',
        'You are registered as a Mobile Field Employee, but have no assigned worksite or patrol route. You cannot check in until an administrator assigns you at least one worksite.',
        [{ text: 'OK' }]
      );
      return;
    }

    const schedShift = resolveShift(activeAssignmentRef.current || activeAssignment, employeeRef.current);
    const shiftEndCheck = isScheduledShiftEnded(schedShift);
    if (shiftEndCheck.ended) {
      Alert.alert(
        'Shift Already Ended',
        `Your scheduled shift (${schedShift}) ended at ${shiftEndCheck.shiftEndStr}. You can no longer check in for today's shift.`,
        [{ text: 'OK' }]
      );
      return;
    }

    if (todayRecord && todayRecord.status !== 'Missed Shift' && todayRecord.status !== 'Absent' && todayRecord.status !== 'Missed') {
      return Alert.alert('Already Checked In', 'You have already checked in today.');
    }
    setChecking(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') { Alert.alert('Permission Denied', 'Location is required to check in.'); setChecking(false); return; }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const emp = employeeRef.current;

      // Reverse geocode employee's active physical address
      let activeLocationAddress = '';
      try {
        const geoArr = await Location.reverseGeocodeAsync({
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
        });
        if (geoArr && geoArr.length > 0) {
          const g = geoArr[0];
          const parts = [
            g.name && g.name !== g.street ? g.name : null,
            g.street,
            g.district || g.subregion,
            g.city || g.region,
          ].filter(Boolean);
          activeLocationAddress = parts.join(', ') || g.city || g.region || `${loc.coords.latitude.toFixed(4)}, ${loc.coords.longitude.toFixed(4)}`;
        }
      } catch (_) {}

      // Check if coordinates fall inside any recognized worksite perimeter
      let matchedSite = null;
      if (sitesData.length > 0) {
        const geo = verifyGeofence(loc.coords.latitude, loc.coords.longitude, sitesData, loc.coords.accuracy);
        if (geo.ok && geo.matchedSite) {
          matchedSite = geo.matchedSite;
        }
      }

      // Priority for site display:
      // 1. Matched worksite if physically within perimeter
      // 2. Active physical reverse-geocoded location address
      // 3. Fallback to assigned site or Active Field Location
      const resolvedSiteName = matchedSite?.name || activeLocationAddress || emp.assignedSite || emp.site || 'Active Field Location';
      const activeAddressToSave = activeLocationAddress || matchedSite?.address || resolvedSiteName;

      const assignedSiteKey = String(emp.assignedSite || emp.site || '').trim().toLowerCase();
      const empAssignedSiteObj = (!matchedSite && assignedSiteKey && sitesData.length > 0)
        ? sitesData.find(s => {
            const sName = String(s.name || s.siteName || s.id || '').trim().toLowerCase();
            return sName === assignedSiteKey || sName.includes(assignedSiteKey) || assignedSiteKey.includes(sName);
          })
        : null;
      const siteForLogging = matchedSite || empAssignedSiteObj || {
        name: emp.assignedSite || emp.site || resolvedSiteName,
        radius: emp.geofenceRadius || 100,
      };

      const resolvedSchedShift = resolveShift(activeAssignmentRef.current || activeAssignment, emp);
      const hasEmpShift = Boolean(resolvedSchedShift && resolvedSchedShift !== 'Unassigned' && resolvedSchedShift !== 'Flexible' && resolvedSchedShift !== 'No Shift Scheduled');
      const shiftToUse = hasEmpShift ? resolvedSchedShift : (emp.shift || emp.scheduledShift || 'Flexible');
      let isLate = false;
      let lateInfo = { isLate: false, minutesLate: 0, shiftStartStr: '' };
      if (hasEmpShift && shiftToUse !== 'Flexible') {
        lateInfo = checkLateCheckIn(shiftToUse, new Date(), 0);
        isLate = Boolean(lateInfo.isLate);
      }
      const statusText = isLate ? 'Late' : 'On Site';

      const companyId = emp.companyId || activeAssignmentRef.current?.companyId || 'company_default';
      const isFieldCheckIn = isMobileFieldEmployee(emp, activeAssignmentRef.current);
      const attData = {
        companyId,
        employee_id: emp.id,
        employeeId: emp.id,
        employeeUid: auth.currentUser?.uid || emp.id,
        employeeName: emp.name,
        email: emp.email || currentEmail,
        assignmentId: activeAssignmentRef.current?.id || null,
        assignmentVersion: activeAssignmentRef.current?.assignmentVersion || activeAssignmentRef.current?.updatedAt || null,
        site_id: matchedSite?.id || null,
        siteName: resolvedSiteName,
        assignedSite: emp.assignedSite || emp.site || 'Unassigned Site',
        actualLocation: activeAddressToSave,
        locationAddress: activeAddressToSave,
        shift: shiftToUse,
        date: serverTimestamp(),
        timeIn: serverTimestamp(),
        timeOut: null,
        status: statusText,
        isLate: isLate,
        late: isLate,
        minutesLate: isLate ? lateInfo.minutesLate : 0,
        anomalyFlag: isLate ? 'Late Check-In' : null,
        inFence: isFieldCheckIn ? true : Boolean(matchedSite),
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        verification: 'GPS',
        createdAt: Date.now(),
      };
      const attRef = await addDoc(collection(db, 'Attendance'), attData);
      const attId = attRef?.id;
      if (attId) {
        await setDoc(doc(db, 'attendance', attId), { ...attData, id: attId, attendanceId: attId }, { merge: true }).catch(() => { });
      }

      const checkInTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
      if (isLate) {
        Alert.alert(
          'Late Check-In Recorded',
          `Recorded at ${checkInTimeStr} (${lateInfo.minutesLate} min${lateInfo.minutesLate === 1 ? '' : 's'} late — Shift started at ${lateInfo.shiftStartStr || 'scheduled time'}) at ${resolvedSiteName}.`
        );
        addDoc(collection(db, 'notifications'), {
          companyId,
          title: `Late Check-In: ${emp.name}`,
          message: `${emp.name} checked in ${lateInfo.minutesLate} min${lateInfo.minutesLate === 1 ? '' : 's'} late at ${checkInTimeStr} (Scheduled start: ${lateInfo.shiftStartStr || 'Scheduled Shift'}) at ${resolvedSiteName}.`,
          type: 'Attendance',
          eventType: 'LATE_CHECK_IN',
          category: 'Attendance',
          severity: lateInfo.minutesLate >= 15 ? 'High' : 'Medium',
          employeeId: emp.id,
          employeeUid: auth.currentUser?.uid || emp.uid || emp.id,
          employeeName: emp.name,
          employeeEmail: emp.email || currentEmail,
          email: emp.email || currentEmail,
          siteName: resolvedSiteName,
          attendanceId: attId || null,
          minutesLate: lateInfo.minutesLate,
          scheduledStart: lateInfo.shiftStartStr || null,
          targetRole: 'All',
          read: false,
          persistent: true,
          timestamp: serverTimestamp(),
          createdAt: Date.now(),
        }).catch(() => {});
      } else {
        Alert.alert('✅ Checked In', `Recorded at ${checkInTimeStr} at ${resolvedSiteName}`);
      }

      try {
        await addDoc(collection(db, 'ActivityLogs'), {
          employee_id: emp.id,
          employeeName: emp.name,
          site_id: matchedSite?.id || 'Unknown',
          siteName: resolvedSiteName,
          action: 'Check In',
          type: 'Attendance',
          timestamp: serverTimestamp(),
          status: 'Normal',
          details: `Checked in at ${resolvedSiteName}`
        }).catch(() => {});
      } catch (_) {}

      try {
        // 1. Start periodic 5-minute location recording while checked in (initializes activeSession)
        locationLogService.startPeriodicLogging({
          employee: emp,
          site: siteForLogging,
          assignment: activeAssignmentRef.current || null,
          attendanceId: attId,
        });

        // 2. Immediately capture and save current location in the Location Log
        await locationLogService.captureAndSaveCurrentLocation({
          employee: emp,
          site: siteForLogging,
          attendanceId: attId,
          trigger: 'check_in',
          coords: { latitude: loc.coords.latitude, longitude: loc.coords.longitude },
        });
      } catch (_) {}

      try {
        // 3. Start 30-minute random selfie verification scheduler
        await schedulerStart({
          employee: emp,
          assignment: null,
          attendanceId: attId,
        });
      } catch (_) {}

      try {
        if (emp.id !== 'emp_fallback') {
          const asg = activeAssignmentRef.current || activeAssignment;
          const hasAsg = hasActiveSiteAssignment(asg, emp);
          const hasSched = hasActiveShiftSchedule(asg, emp);
          const targetStatus = (hasAsg && hasSched) ? 'On Duty' : 'Online';
          await updateDoc(doc(db, 'employees', emp.id), {
            status: targetStatus,
            lastCheckIn: serverTimestamp(),
            lastActive: Date.now(),
            isOnline: true,
          }).catch(() => { });
          presenceService.setCurrentStatus(targetStatus);
          presenceService.sendHeartbeat(true, targetStatus);
        }
      } catch (_) {}
    } catch (e) {
      Alert.alert('Error', e.message || 'Failed to check in.');
    } finally {
      setChecking(false);
    }
  };

  // 4. Check Out (Requirement 10: Always allow Clock Out past shift end, recording Late Checkout)
  const handleCheckOut = async (record) => {
    const rec = record || todayRecord;
    if (!rec) return Alert.alert('No Record', 'No active check-in found for today.');

    setChecking(true);
    try {
      const emp = employeeRef.current || employee;
      const now = new Date();
      const activeAsg = activeAssignmentRef.current || activeAssignment;
      const companyId = emp?.companyId || activeAsg?.companyId || 'company_default';
      const asgShift = activeAsg?.shift || activeAsg?.shiftTime || null;
      const empShift = emp?.shift && emp.shift !== 'Unassigned' && emp.shift !== 'Flexible' && emp.shift !== 'No Shift Scheduled' ? emp.shift : (emp?.scheduledShift || null);
      const shiftToCheck = asgShift || empShift || (rec?.shift && rec.shift !== 'Unassigned' && rec.shift !== 'Flexible' && rec.shift !== 'No Shift Scheduled' ? rec.shift : null);
      const earlyInfo = shiftToCheck ? checkEarlyCheckout(shiftToCheck, now, 15) : { isEarly: false, minutesEarly: 0, shiftEndStr: 'Flexible' };

      const endCheck = shiftToCheck ? isScheduledShiftEnded(shiftToCheck, now) : { ended: false, shiftEndStr: rec?.scheduledEnd || 'Flexible', shiftEndDt: null };
      const isAfterShiftEnd = Boolean(!earlyInfo.isEarly && endCheck.ended && endCheck.shiftEndDt);
      const minutesLateOut = isAfterShiftEnd
        ? Math.max(1, Math.round((now.getTime() - endCheck.shiftEndDt.getTime()) / 60000))
        : 0;
      const lateOutInfo = {
        isLateOut: isAfterShiftEnd,
        minutesLateOut,
        shiftEndStr: endCheck.shiftEndStr || rec?.scheduledEnd || 'Flexible',
      };

      let curCoords = { latitude: rec?.latitude || null, longitude: rec?.longitude || null };
      try {
        const servicesOn = await Location.hasServicesEnabledAsync().catch(() => false);
        if (servicesOn) {
          const curLoc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          if (curLoc?.coords) {
            curCoords = { latitude: curLoc.coords.latitude, longitude: curLoc.coords.longitude };
          }
        }
      } catch (_) {}

      const finalStatus = lateOutInfo.isLateOut ? 'Late Checkout' : 'Completed';
      const empWtAudit = (emp?.workType || emp?.employeeType || emp?.type || '').toString().toLowerCase();
      const isFieldAudit = empWtAudit.includes('mobile') || empWtAudit.includes('field');
      const visitAudit = travelMonitorService.getCompletionAudit();
      const hasIncompleteVisits = Boolean((isFieldAudit || visitAudit.totalAssigned > 1) && visitAudit.hasIncompleteVisits);

      const checkoutPayload = {
        companyId,
        timeOut: serverTimestamp(),
        actualCheckOut: now.toISOString(),
        scheduledEnd: lateOutInfo.shiftEndStr !== 'Flexible' ? lateOutInfo.shiftEndStr : (rec?.scheduledEnd || null),
        status: finalStatus,
        ...(visitAudit.totalAssigned > 0 ? {
          siteVisits: visitAudit.siteVisitDetails,
          assignedSiteNames: visitAudit.assignedSiteNames,
          visitedSites: visitAudit.visitedSites,
          completedSites: visitAudit.completedSites,
          unvisitedSites: visitAudit.unvisitedSites,
          arrivedNotDepartedSites: visitAudit.arrivedNotDepartedSites,
          incompleteSites: visitAudit.incompleteSites,
          totalAssignedSites: visitAudit.totalAssigned,
          visitedSiteCount: visitAudit.visitedCount,
          completedSiteCount: visitAudit.completedCount,
          unvisitedSiteCount: visitAudit.unvisitedCount,
          hasIncompleteSiteVisits: hasIncompleteVisits,
          siteVisitStatus: visitAudit.allCompleted
            ? 'All Sites Completed'
            : (hasIncompleteVisits ? 'Incomplete Site Visits' : `${visitAudit.completedCount}/${visitAudit.totalAssigned} Completed`),
        } : {}),
        ...(earlyInfo.isEarly ? {
          earlyCheckOut: true,
          earlyDeparture: true,
          minutesEarly: earlyInfo.minutesEarly,
          anomalyFlag: 'Early Check-Out',
          departureNote: `Early Check-Out: Left ${earlyInfo.minutesEarly}m before scheduled shift end (${earlyInfo.shiftEndStr})`,
        } : {}),
        ...(lateOutInfo.isLateOut ? {
          lateCheckOut: true,
          overtimeCheckOut: true,
          minutesLateOut: lateOutInfo.minutesLateOut,
          anomalyFlag: 'Late Checkout',
          departureNote: `Late Checkout: Scheduled End ${lateOutInfo.shiftEndStr}, Actual Clock Out ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} (+${lateOutInfo.minutesLateOut}m)`,
        } : {})
      };

      await updateDoc(doc(db, 'Attendance', rec.id), checkoutPayload).catch(() => { });
      await setDoc(doc(db, 'attendance', rec.id), checkoutPayload, { merge: true }).catch(() => { });

      if (hasIncompleteVisits) {
        const missedSummary = visitAudit.unvisitedSites.length > 0
          ? `Unvisited: ${visitAudit.unvisitedSites.join(', ')}`
          : `Incomplete: ${visitAudit.incompleteSites.join(', ')}`;
        Alert.alert(
          'Checked Out — Incomplete Site Visits',
          `Check-out recorded (${visitAudit.completedCount}/${visitAudit.totalAssigned} assigned sites completed).\n\n${missedSummary}\n\nThis has been logged and reported to your administrator.`
        );
      } else if (earlyInfo.isEarly) {
        Alert.alert(
          'Early Check-Out Recorded',
          `You checked out ${earlyInfo.minutesEarly} min before your scheduled shift end (${earlyInfo.shiftEndStr}).`
        );
      } else if (lateOutInfo.isLateOut) {
        Alert.alert(
          'Late Checkout Recorded',
          `Scheduled End: ${lateOutInfo.shiftEndStr}\nActual Clock Out: ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })}\nStatus: Late Checkout (+${lateOutInfo.minutesLateOut}m)`
        );
      } else {
        Alert.alert('✅ Checked Out', 'Have a great day!');
      }

      try {
        const asgForSec = {
          ...(activeAsg || {}),
          siteName: rec?.siteName || emp?.assignedSite || 'Scheduled Post',
          shift: shiftToCheck || activeAsg?.shift || emp?.shift,
        };
        if (hasIncompleteVisits) {
          const incompleteDesc = `Employee ${emp?.name || 'Employee'} checked out with incomplete site visits (${visitAudit.completedCount}/${visitAudit.totalAssigned} completed). ${visitAudit.unvisitedSites.length > 0 ? `Unvisited site(s): ${visitAudit.unvisitedSites.join(', ')}.` : ''}${visitAudit.arrivedNotDepartedSites.length > 0 ? ` Missing departure confirmation: ${visitAudit.arrivedNotDepartedSites.join(', ')}.` : ''}`.trim();
          await writeSecurityEvent({
            eventType: 'INCOMPLETE_SITE_VISITS',
            employee: {
              ...emp,
              companyId,
              id: emp?.id,
              name: emp?.name,
              email: emp?.email || currentEmail,
              employeeType: emp?.workType || emp?.employeeType || 'Mobile Field Employee',
            },
            assignment: asgForSec,
            coords: curCoords,
            relatedAttendanceId: rec?.id || null,
            customDescription: incompleteDesc,
            extra: {
              visitedSites: visitAudit.visitedSites,
              completedSites: visitAudit.completedSites,
              unvisitedSites: visitAudit.unvisitedSites,
              arrivedNotDepartedSites: visitAudit.arrivedNotDepartedSites,
              incompleteSites: visitAudit.incompleteSites,
              totalAssignedSites: visitAudit.totalAssigned,
              siteVisitDetails: visitAudit.siteVisitDetails,
            },
          }).catch(() => null);
        }
        if (visitAudit.totalAssigned > 0) {
          await addDoc(collection(db, 'route_logs'), {
            companyId,
            attendanceId: rec?.id || null,
            assignmentId: activeAsg?.id || null,
            employeeId: emp?.id || null,
            employeeDocId: emp?.id || null,
            employeeEmail: emp?.email || currentEmail || null,
            employeeName: emp?.name || 'Employee',
            assignedSiteNames: visitAudit.assignedSiteNames,
            visitedSites: visitAudit.visitedSites,
            completedSites: visitAudit.completedSites,
            unvisitedSites: visitAudit.unvisitedSites,
            arrivedNotDepartedSites: visitAudit.arrivedNotDepartedSites,
            incompleteSites: visitAudit.incompleteSites,
            totalAssignedSites: visitAudit.totalAssigned,
            completedSiteCount: visitAudit.completedCount,
            unvisitedSiteCount: visitAudit.unvisitedCount,
            allCompleted: visitAudit.allCompleted,
            siteVisitDetails: visitAudit.siteVisitDetails,
            checkedOutAt: now.toISOString(),
            timestamp: serverTimestamp(),
          }).catch(() => {});
        }
        if (earlyInfo.isEarly) {
          const departureDesc = `You checked out early at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} before scheduled shift end (${earlyInfo.shiftEndStr}; ${earlyInfo.minutesEarly}m early departure).`;
          const anomalyDocId = await writeSecurityEvent({
            eventType: 'EARLY_CHECKOUT',
            employee: {
              ...emp,
              id: emp?.id,
              name: emp?.name,
              email: emp?.email || currentEmail,
              employeeType: emp?.workType || emp?.employeeType || 'Employee',
            },
            assignment: asgForSec,
            coords: curCoords,
            relatedAttendanceId: rec.id,
            customDescription: departureDesc,
            extra: { details: `${earlyInfo.minutesEarly}m before ${earlyInfo.shiftEndStr}` },
          }).catch(() => null);

          await addDoc(collection(db, 'ActivityLogs'), {
            employee_id: emp?.id,
            employeeName: emp?.name,
            siteName: rec?.siteName || emp?.assignedSite || 'Unassigned Site',
            action: 'Check Out (Early Departure)',
            type: 'Attendance',
            anomalyId: anomalyDocId || null,
            timestamp: serverTimestamp(),
            status: 'Warning',
            details: `Early departure: ${earlyInfo.minutesEarly}m before ${earlyInfo.shiftEndStr}`
          }).catch(() => {});
        } else if (lateOutInfo.isLateOut) {
          const overtimeDesc = `You checked out late at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} past scheduled shift end (${lateOutInfo.shiftEndStr}; ${lateOutInfo.minutesLateOut}m beyond shift hours).`;
          const anomalyDocId = await writeSecurityEvent({
            eventType: 'OVERTIME_SHIFT_EXCEEDED',
            employee: {
              ...emp,
              id: emp?.id,
              name: emp?.name,
              email: emp?.email || currentEmail,
              employeeType: emp?.workType || emp?.employeeType || 'Employee',
            },
            assignment: asgForSec,
            coords: curCoords,
            relatedAttendanceId: rec.id,
            customDescription: overtimeDesc,
            extra: { details: `${lateOutInfo.minutesLateOut}m after ${lateOutInfo.shiftEndStr}` },
          }).catch(() => null);

          await addDoc(collection(db, 'ActivityLogs'), {
            employee_id: emp?.id,
            employeeName: emp?.name,
            siteName: rec?.siteName || emp?.assignedSite || 'Unassigned Site',
            action: 'Check Out (Late / Overtime)',
            type: 'Attendance',
            anomalyId: anomalyDocId || null,
            timestamp: serverTimestamp(),
            status: 'Warning',
            details: `Late check-out: ${lateOutInfo.minutesLateOut}m after ${lateOutInfo.shiftEndStr}`
          }).catch(() => {});
        } else {
          await addDoc(collection(db, 'ActivityLogs'), {
            employee_id: emp?.id,
            employeeName: emp?.name,
            siteName: rec?.siteName || emp?.assignedSite || 'Unassigned Site',
            action: 'Check Out',
            type: 'Attendance',
            timestamp: serverTimestamp(),
            status: 'Normal',
            details: 'Shift Completed'
          }).catch(() => {});
        }
      } catch (_) {}

      // Automatically turn OFF all location tracking, GPS watchers & background monitoring immediately on Check-Out
      try {
        await schedulerStop().catch(() => {});
        await travelMonitorService.clearPersistedVisits(rec?.id).catch(() => {});
        await locationLogService.stopPeriodicLogging({
          checkedOut: true,
          shiftEndStr: lateOutInfo.shiftEndStr !== 'Flexible' ? lateOutInfo.shiftEndStr : null,
          employee: emp,
          reason: 'checked_out',
        }).catch(() => {});
      } catch (_) {}

      try {
        if (emp?.id && emp.id !== 'emp_fallback') {
          const empWorkType = (emp?.workType || emp?.employeeType || emp?.type || '').toString().toLowerCase();
          const isFixed = !empWorkType.includes('mobile') && !empWorkType.includes('field');
          const finalStatus = isFixed ? 'Online' : 'Completed';

          await updateDoc(doc(db, 'employees', emp.id), {
            status: finalStatus,
            attendanceStatus: isFixed ? 'Online' : 'Completed',
            isLocationTrackingActive: false,
            locationTrackingStatus: 'Off (Checked Out)',
            locationTrackingReason: 'Location tracking automatically turned off after check-out',
            locationTrackingStoppedAt: now.toISOString(),
            locationUnavailableSince: null,
            speed: 0,
            lastCheckOut: Date.now(),
            lastCheckOutAssignmentId: activeAssignmentRef.current?.originalId || activeAssignmentRef.current?.id || null,
            lastCheckOutAssignmentVersion: activeAssignmentRef.current?.assignmentVersion || activeAssignmentRef.current?.updatedAt || null,
            lastActive: Date.now(),
            isOnline: true
          }).catch(() => { });
          presenceService.setCurrentStatus(finalStatus);
          presenceService.sendHeartbeat(true, finalStatus);
        }
      } catch (_) {}

      if (earlyInfo.isEarly) {
        Alert.alert(
          '⚠️ Early Check-Out Logged',
          `You checked out ${earlyInfo.minutesEarly} minutes before your scheduled shift ends (${earlyInfo.shiftEndStr}). An anomaly alert has been reported to administration.`
        );
      }
    } catch (e) {
      Alert.alert('Error', e.message || 'Failed to check out.');
    } finally {
      setChecking(false);
    }
  };

  // Derived stats
  const now = new Date();
  const thisMonthRecs = allRecords.filter(r => {
    const d = (r.timeIn || r.date || r.createdAt || r.timestamp);
    if (!d) return false;
    const dt = parseDate(d);
    if (!dt) return false;
    return dt.getMonth() === now.getMonth() && dt.getFullYear() === now.getFullYear();
  });

  const {
    daysWorked,
    flaggedCount: lateCount,
    onTimeCount,
    monthRateRounded: monthRate,
  } = calculateMonthlyAttendanceMetrics(thisMonthRecs, employee?.shift || employee?.scheduledShift);

  // Filter records for list
  const filteredRecords = allRecords.filter(r => {
    if (filterMonth === 'today') return isSameDay(r.timeIn || r.date || r.createdAt, now);
    if (filterMonth === 'thisMonth') return thisMonthRecs.includes(r);
    return true;
  });

  const FILTERS = [
    { key: 'all', label: 'All Time' },
    { key: 'thisMonth', label: 'This Month' },
    { key: 'today', label: 'Today' },
  ];

  const isMissedToday = todayRecord && (todayRecord.status === 'Missed Shift' || todayRecord.status === 'Absent' || todayRecord.status === 'Missed');
  const checkedIn = !!todayRecord && !isMissedToday;
  const checkedOut = checkedIn && !!todayRecord?.timeOut;

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color="#4F46E5" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="chevron-back" size={24} color="white" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>My Attendance</Text>
          <Text style={styles.headerSub}>{employee?.name || formattedName}</Text>
        </View>
        <TouchableOpacity style={styles.filterBtn} onPress={() => setShowFilter(true)}>
          <Ionicons name="filter" size={18} color="white" />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 110 }}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => setRefreshing(false)} tintColor="#4F46E5" />}
      >
        {/* ── Today's Status Card ── */}
        <View style={styles.todayCard}>
          <View style={styles.todayHeader}>
            <View>
              <Text style={styles.todayLabel}>Today's Attendance</Text>
              <Text style={styles.todayDate}>{now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
            </View>
            {isMissedToday ? (
              <View style={[styles.statusBadge, { backgroundColor: '#FEE2E2' }]}>
                <View style={[styles.statusDot, { backgroundColor: '#EF4444' }]} />
                <Text style={[styles.statusText, { color: '#991B1B' }]}>Missed Shift</Text>
              </View>
            ) : checkedIn ? (
              <View style={[styles.statusBadge, { backgroundColor: checkedOut ? '#EDE9FE' : ((hasActiveSiteAssignment(activeAssignment, employee) && hasActiveShiftSchedule(activeAssignment, employee)) ? '#D1FAE5' : '#E0F2FE') }]}>
                <View style={[styles.statusDot, { backgroundColor: checkedOut ? '#7C3AED' : ((hasActiveSiteAssignment(activeAssignment, employee) && hasActiveShiftSchedule(activeAssignment, employee)) ? '#10B981' : '#0284C7') }]} />
                <Text style={[styles.statusText, { color: checkedOut ? '#5B21B6' : ((hasActiveSiteAssignment(activeAssignment, employee) && hasActiveShiftSchedule(activeAssignment, employee)) ? '#065F46' : '#0369A1') }]}>
                  {checkedOut ? 'Completed' : ((hasActiveSiteAssignment(activeAssignment, employee) && hasActiveShiftSchedule(activeAssignment, employee)) ? 'On Site' : 'Recorded')}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Time row */}
          <View style={styles.todayTimes}>
            <View style={styles.todayTimeBox}>
              <Text style={styles.todayTimeLabel}>Check In</Text>
              <Text style={[styles.todayTimeVal, { color: isMissedToday ? '#EF4444' : '#10B981' }]}>
                {isMissedToday ? 'Missed' : (checkedIn ? formatTime(todayRecord.timeIn || todayRecord.checkIn) : '--:--')}
              </Text>
            </View>
            <View style={styles.todayDivider} />
            <View style={styles.todayTimeBox}>
              <Text style={styles.todayTimeLabel}>Check Out</Text>
              <Text style={[styles.todayTimeVal, { color: '#EF4444' }]}>
                {checkedOut ? formatTime(todayRecord.timeOut) : '--:--'}
              </Text>
            </View>
            <View style={styles.todayDivider} />
            <View style={styles.todayTimeBox}>
              <Text style={styles.todayTimeLabel}>Duration</Text>
              <Text style={[styles.todayTimeVal, { color: '#6366F1' }]}>
                {isMissedToday ? '0m' : (checkedOut ? getDuration(todayRecord.timeIn, todayRecord.timeOut) : '--')}
              </Text>
            </View>
          </View>

          {/* Site Row */}
          {(checkedIn || isMissedToday) && (
            <View style={styles.siteRow}>
              <Ionicons name="location-sharp" size={14} color="#4F46E5" />
              <Text style={styles.siteRowText}>{todayRecord.siteName || todayRecord.site_name || 'Unassigned Site'}</Text>
            </View>
          )}

          {/* Warning Banner if Mobile Field Employee has no assigned site */}
          {isMobileFieldWithoutSite(employee, null, null) && (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: '#FEF2F2',
              borderWidth: 1,
              borderColor: '#FCA5A5',
              borderRadius: 12,
              padding: 12,
              marginTop: 12,
              gap: 8
            }}>
              <Ionicons name="alert-circle" size={20} color="#DC2626" />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#991B1B' }}>Check-In & Check-Out Locked</Text>
                <Text style={{ fontSize: 11, color: '#B91C1C', marginTop: 2 }}>
                  Mobile Field Employees must have at least one assigned worksite before checking in or out. Contact your administrator.
                </Text>
              </View>
            </View>
          )}

          {/* Action Buttons */}
          <View style={styles.todayActions}>
            {isMissedToday ? (
              <View style={styles.doneRow}>
                <Ionicons name="close-circle" size={18} color="#EF4444" />
                <Text style={[styles.doneText, { color: '#EF4444' }]}>Shift missed for today</Text>
              </View>
            ) : (checkedIn && !checkedOut) ? (
              <TouchableOpacity
                style={[
                  styles.actionBtn,
                  styles.checkOutBtn,
                  checking && { opacity: 0.6 }
                ]}
                onPress={() => requestCheckOut(null)}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="white" size="small" /> : (
                  <>
                    <Ionicons name="log-out-outline" size={18} color="white" />
                    <Text style={styles.actionBtnText}>
                      {isScheduledShiftEnded(resolveShift(activeAssignment, employee)).ended ? 'Check Out (Late)' : 'Check Out'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            ) : !hasActiveShiftSchedule(activeAssignment, employee) ? (
              <TouchableOpacity
                style={[styles.actionBtn, { opacity: 0.6, backgroundColor: '#94A3B8' }]}
                onPress={() => {
                  Alert.alert(
                    'No Shift Scheduled',
                    'You do not have an active scheduled shift for today. Attendance check-in and check-out cannot be recorded without a scheduled shift.'
                  );
                }}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="white" size="small" /> : (
                  <>
                    <Ionicons name="lock-closed-outline" size={18} color="white" />
                    <Text style={styles.actionBtnText}>No Shift Scheduled</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : (() => {
              const schedShift = resolveShift(activeAssignment, employee);
              const endCheck = isScheduledShiftEnded(schedShift);
              // Requirement 10: Only block NEW check-in after shift end; NEVER block Check-Out!
              return endCheck.ended && !checkedIn;
            })() ? (
              <TouchableOpacity
                style={[styles.actionBtn, { opacity: 0.6, backgroundColor: '#94A3B8' }]}
                onPress={() => {
                  const schedShift = resolveShift(activeAssignment, employee);
                  const endCheck = isScheduledShiftEnded(schedShift);
                  Alert.alert(
                    'Shift Already Ended',
                    `Your scheduled shift (${schedShift}) ended at ${endCheck.shiftEndStr}. Check-in is closed for today.`
                  );
                }}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="white" size="small" /> : (
                  <>
                    <Ionicons name="lock-closed-outline" size={18} color="white" />
                    <Text style={styles.actionBtnText}>Shift Ended</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : !checkedIn ? (
              <TouchableOpacity
                style={[
                  styles.actionBtn, 
                  styles.checkInBtn, 
                  (checking || isMobileFieldWithoutSite(employee, null, null)) && { opacity: 0.6, backgroundColor: isMobileFieldWithoutSite(employee, null, null) ? '#94A3B8' : styles.checkInBtn.backgroundColor }
                ]}
                onPress={requestCheckIn}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="white" size="small" /> : (
                  <>
                    <Ionicons name="log-in-outline" size={18} color="white" />
                    <Text style={styles.actionBtnText}>Check In</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : (
              <View style={styles.doneRow}>
                <Ionicons name="checkmark-circle" size={18} color="#10B981" />
                <Text style={styles.doneText}>
                  {todayRecord?.status === 'Late Checkout' ? 'Late Checkout recorded for today' : 'Shift completed for today'}
                </Text>
              </View>
            )}
          </View>
        </View>

        {/* ── Monthly Stats ── */}
        <Text style={styles.sectionTitle}>This Month</Text>
        <View style={styles.statsRow}>
          <StatBox icon="calendar-outline" label="Days Worked" value={daysWorked} color="#4F46E5" />
          <StatBox icon="checkmark-circle" label="On Time" value={onTimeCount} color="#10B981" />
          <StatBox icon="alert-circle" label="Late / Flag" value={lateCount} color="#F59E0B" />
          <StatBox icon="trending-up" label="Rate" value={`${monthRate}%`} color="#3B82F6" />
        </View>

        {/* ── History List ── */}
        <View style={styles.historyHeader}>
          <Text style={styles.sectionTitle}>Attendance History</Text>
          <View style={styles.filterChips}>
            {FILTERS.map(f => (
              <TouchableOpacity
                key={f.key}
                style={[styles.chip, filterMonth === f.key && styles.chipActive]}
                onPress={() => setFilterMonth(f.key)}
              >
                <Text style={[styles.chipText, filterMonth === f.key && styles.chipTextActive]}>{f.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {filteredRecords.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons name="calendar-outline" size={40} color="#D1D5DB" />
            <Text style={styles.emptyTitle}>No records found</Text>
            <Text style={styles.emptySubtext}>Check in from the Home screen to log attendance.</Text>
          </View>
        ) : (
          filteredRecords.map(record => (
            <RecordCard key={record.id} record={record} onCheckOut={requestCheckOut} />
          ))
        )}
      </ScrollView>

      {/* Filter Modal */}
      <Modal visible={showFilter} transparent animationType="slide" onRequestClose={() => setShowFilter(false)}>
        <TouchableOpacity style={styles.modalBackdrop} onPress={() => setShowFilter(false)} activeOpacity={1}>
          <View style={styles.filterSheet}>
            <Text style={styles.filterSheetTitle}>Filter Records</Text>
            {FILTERS.map(f => (
              <TouchableOpacity
                key={f.key}
                style={styles.filterOption}
                onPress={() => { setFilterMonth(f.key); setShowFilter(false); }}
              >
                <Text style={[styles.filterOptionText, filterMonth === f.key && { color: '#4F46E5', fontWeight: '700' }]}>{f.label}</Text>
                {filterMonth === f.key && <Ionicons name="checkmark" size={18} color="#4F46E5" />}
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>

      <ActionConfirmModal
        visible={confirmModal.visible}
        actionType={confirmModal.actionType}
        message="Are you sure you want to proceed?"
        loading={checking}
        onConfirm={handleConfirmAction}
        onCancel={() => setConfirmModal(prev => ({ ...prev, visible: false, targetRecord: null }))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F3F4F6' },

  // Header
  header: { backgroundColor: '#4F46E5', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  backBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.15)', justifyContent: 'center', alignItems: 'center' },
  headerTitle: { color: '#fff', fontSize: 18, fontWeight: '800' },
  headerSub: { color: '#C7D2FE', fontSize: 12, fontWeight: '500' },
  filterBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.15)', justifyContent: 'center', alignItems: 'center' },

  // Today card
  todayCard: { backgroundColor: '#fff', borderRadius: 20, padding: 18, marginTop: 16, marginBottom: 6, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.07, shadowRadius: 10, elevation: 4 },
  todayHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 },
  todayLabel: { fontSize: 12, color: '#6B7280', fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  todayDate: { fontSize: 16, fontWeight: '700', color: '#111827', marginTop: 2 },
  todayTimes: { flexDirection: 'row', backgroundColor: '#F9FAFB', borderRadius: 12, padding: 14, marginBottom: 12 },
  todayTimeBox: { flex: 1, alignItems: 'center' },
  todayDivider: { width: 1, backgroundColor: '#E5E7EB', marginHorizontal: 4 },
  todayTimeLabel: { fontSize: 11, color: '#6B7280', fontWeight: '600', marginBottom: 4 },
  todayTimeVal: { fontSize: 16, fontWeight: '800' },
  siteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14 },
  siteRowText: { fontSize: 13, color: '#4B5563', fontWeight: '500' },
  todayActions: { gap: 10 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 48, borderRadius: 12, gap: 8 },
  checkInBtn: { backgroundColor: '#10B981' },
  checkOutBtn: { backgroundColor: '#EF4444' },
  actionBtnText: { color: 'white', fontWeight: '700', fontSize: 15 },
  doneRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  doneText: { color: '#10B981', fontWeight: '700', fontSize: 14 },

  // Stats
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#111827', marginTop: 18, marginBottom: 10 },
  statsRow: { flexDirection: 'row', gap: 8, marginBottom: 4 },
  statBox: { flex: 1, backgroundColor: '#fff', borderRadius: 12, padding: 10, alignItems: 'center', gap: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 6, elevation: 2 },
  statVal: { fontSize: 16, fontWeight: '800' },
  statLabel: { fontSize: 9, color: '#6B7280', fontWeight: '600', textAlign: 'center' },

  // History
  historyHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, marginBottom: 8 },
  filterChips: { flexDirection: 'row', gap: 6 },
  chip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20, backgroundColor: '#E5E7EB' },
  chipActive: { backgroundColor: '#4F46E5' },
  chipText: { fontSize: 11, color: '#6B7280', fontWeight: '600' },
  chipTextActive: { color: 'white' },

  // Record Card
  recordCard: { backgroundColor: '#fff', borderRadius: 16, padding: 14, marginBottom: 10, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 6, elevation: 2 },
  recordTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 },
  recordDate: { fontSize: 11, color: '#6B7280', fontWeight: '600' },
  recordSite: { fontSize: 14, fontWeight: '700', color: '#111827', marginTop: 2 },
  statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: '700' },
  recordTimeline: { flexDirection: 'row', backgroundColor: '#F9FAFB', borderRadius: 10, padding: 10, gap: 4 },
  timeBlock: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  timelineLine: { width: 1, backgroundColor: '#E5E7EB', height: 28, alignSelf: 'center' },
  timeLabel: { fontSize: 9, color: '#9CA3AF', fontWeight: '600' },
  timeVal: { fontSize: 12, fontWeight: '700', color: '#111827' },
  checkOutInline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#EF4444', borderRadius: 10, paddingVertical: 8, marginTop: 10 },
  checkOutInlineText: { color: 'white', fontWeight: '700', fontSize: 13 },

  // Empty
  emptyState: { alignItems: 'center', paddingVertical: 48, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: '#374151' },
  emptySubtext: { fontSize: 13, color: '#9CA3AF', textAlign: 'center' },

  // Filter modal
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  filterSheet: { backgroundColor: 'white', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, gap: 4 },
  filterSheetTitle: { fontSize: 16, fontWeight: '800', color: '#111827', marginBottom: 12 },
  filterOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: '#F3F4F6' },
  filterOptionText: { fontSize: 14, color: '#374151', fontWeight: '500' },
});
