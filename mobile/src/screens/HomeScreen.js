import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  ActivityIndicator,
  Image,
  Dimensions,
  Modal
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  auth,
  db,
  collection,
  query,
  where,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  addDoc,
  serverTimestamp,
  getDocs,
  ensureAuthenticatedSession,
  getCleanEmployeeEmail,
  subscribeToCompanyBranding,
  setMobileCompanyScope,
  syncEmployeeUserProfile,
} from '../firebase';

import FacialVerificationModal, { loadFaceRegistrationCache, saveFaceRegistrationCache, clearFaceRegistrationCache } from '../components/FacialVerificationModal';
import DelayIncidentModal from '../components/DelayIncidentModal';
import SecurityWarningModal from '../components/SecurityWarningModal';
import ActionConfirmModal from '../components/ActionConfirmModal';
import { promptEnableDeviceLocation } from '../components/LocationRequiredModal';
import { runPreAttendanceChecks } from '../services/securityService';
import { writeSecurityEvent } from '../services/securityLogger';
import { getDeviceId } from '../services/deviceInfo';
import { getPendingSyncCount, syncOfflineRecords, clearOfflineQueue, subscribePendingSyncCount } from '../services/offlineSyncService';
import { isAssignmentDatePassed, isAssignmentActiveToday, resolveShift, getShiftScheduleDetails, getShiftEndInfo, isAssignmentForEmployee, deduplicateAssignments, isMobileFieldEmployee, isMobileFieldWithoutSite, checkEarlyCheckout, checkLateCheckout, checkLateCheckIn, isScheduledShiftEnded, isAttendanceRecordFlagged, calculateMonthlyAttendanceMetrics, hasActiveShiftSchedule, hasActiveSiteAssignment } from '../utils/assignmentUtils';
import {
  startSession as schedulerStart,
  stopSession as schedulerStop,
  onPromptReady,
  restoreSession,
  updateLastKnownLocation,
  isSchedulerActive,
  isEmployeeDriving,
} from '../services/verificationScheduler';
import presenceService from '../services/presenceService';
import locationLogService, { LOCATION_UNAVAILABLE_MESSAGE } from '../services/locationLogService';
import travelMonitorService, { normalizeSiteKey } from '../services/travelMonitorService';
import { fetchCurrentWeather } from '../services/weatherService';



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

function formatTimeDisplay(val) {
  if (!val) return '--:--';
  if (typeof val === 'string' && /^\d{1,2}:\d{2}(\s?[APap][Mm])?$/.test(val.trim())) {
    return val.trim();
  }
  const d = parseDate(val);
  if (d) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
  }
  return '--:--';
}

function resolveSiteDetails(siteObj, targetSiteName, selectedAsg, emp = null) {
  if (!siteObj && !selectedAsg && (!targetSiteName || targetSiteName === 'Unassigned Site' || targetSiteName === 'Unassigned')) {
    return null;
  }

  let lat = siteObj?.lat ?? siteObj?.latitude ?? selectedAsg?.latitude ?? selectedAsg?.lat ?? emp?.siteLatitude ?? null;
  let lng = siteObj?.lng ?? siteObj?.longitude ?? selectedAsg?.longitude ?? selectedAsg?.lng ?? emp?.siteLongitude ?? null;

  if (lat !== null && lat !== undefined) lat = Number(lat);
  if (lng !== null && lng !== undefined) lng = Number(lng);

  const nameStr = (targetSiteName || siteObj?.name || selectedAsg?.siteName || selectedAsg?.site || 'Assigned Worksite').trim();
  const isInvalid = lat === null || lng === null || isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0);
  if (isInvalid) {
    lat = null;
    lng = null;
  }

  const rawAddress = siteObj?.address || siteObj?.location || selectedAsg?.siteAddress || selectedAsg?.address || emp?.siteAddress;
  const address = (rawAddress && rawAddress !== 'GPS Live Monitoring Active')
    ? rawAddress
    : 'Registered Worksite Address';

  const parseRad = (v) => {
    if (v === null || v === undefined) return 0;
    const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const resolvedRadius = Math.max(
    parseRad(selectedAsg?.geofenceRadius || selectedAsg?.radius),
    parseRad(siteObj?.radius),
    parseRad(emp?.geofenceRadius)
  ) || 100;

  return {
    ...siteObj,
    id: siteObj?.id || selectedAsg?.siteId || null,
    name: nameStr,
    address,
    lat,
    lng,
    latitude: lat,
    longitude: lng,
    radius: resolvedRadius
  };
}

export default function HomeScreen({ navigation, route, user: propUser }) {
  const insets = useSafeAreaInsets();
  const [employee, setEmployee] = useState(null);
  const [assignment, setAssignment] = useState(null);
  const [site, setSite] = useState(null);
  const [assignedSitesList, setAssignedSitesList] = useState([]);
  const [sitesData, setSitesData] = useState([]);
  const [attendance, setAttendance] = useState(null);
  const [allAttendance, setAllAttendance] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [checking, setChecking] = useState(false);

  // Modals State
  const [showFacialModal, setShowFacialModal] = useState(false);
  const [facialModalMode, setFacialModalMode] = useState('verify'); // 'verify' | 'register'
  const [facialTriggerType, setFacialTriggerType] = useState('manual');
  const [pendingVerificationReq, setPendingVerificationReq] = useState(null);
  const [deferredWhileDriving, setDeferredWhileDriving] = useState(false);
  const [monitoringStatus, setMonitoringStatus] = useState(() => locationLogService.getMonitoringStatus());
  const [travelStatus, setTravelStatus] = useState(() => travelMonitorService.getSnapshot());
  const [siteActionLoading, setSiteActionLoading] = useState(null);
  const [showDelayModal, setShowDelayModal] = useState(false);
  const [securityModal, setSecurityModal] = useState({ visible: false, failedCheck: 'vpn', reason: '' });
  const [activeAnomaly, setActiveAnomaly] = useState(null);
  const [confirmModal, setConfirmModal] = useState({ visible: false, actionType: 'check_in', title: null, message: null, subMessage: null });
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [unresolvedAnomalyCount, setUnresolvedAnomalyCount] = useState(0);
  const [weather, setWeather] = useState(null);
  const currentAttendanceIdRef = useRef(null);
  const handledVerificationReqIdsRef = useRef(new Set());

  const hasSetOnline = useRef(false);
  const employeeRef = useRef(null);          // stable ref so assignment effect doesn't re-subscribe
  const assignmentRef = useRef(null);         // track last assignment to avoid redundant setState
  const siteRef = useRef(null);         // track last site to avoid redundant setState
  const lastEmpKeyRef = useRef('');
  const lastAttKeyRef = useRef('');
  const resetCompletedAsgKeyRef = useRef('');
  const currentEmail = getCleanEmployeeEmail(propUser, route?.params?.user, auth.currentUser);
  const [companyBranding, setCompanyBranding] = useState(null);
  const activeCompanyId = employee?.companyId || propUser?.companyId || route?.params?.user?.companyId || 'company_default';

  useEffect(() => {
    const unsubBrand = subscribeToCompanyBranding(activeCompanyId, setCompanyBranding);
    return () => unsubBrand();
  }, [activeCompanyId]);

  const formattedEmailName = currentEmail ? currentEmail.split('@')[0].split('.').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ') : '';
  const displayName = employee?.name
    || propUser?.name
    || route?.params?.user?.name
    || formattedEmailName
    || 'Employee';

  useEffect(() => {
    let active = true;
    fetchCurrentWeather().then(w => {
      if (active && w) setWeather(w);
    });
    const interval = setInterval(() => {
      fetchCurrentWeather().then(w => {
        if (active && w) setWeather(w);
      });
    }, 10 * 60 * 1000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  useEffect(() => {
    const unsubCount = subscribePendingSyncCount((cnt) => {
      setPendingSyncCount(cnt);
    });
    const runAutoSync = async () => {
      const pending = await getPendingSyncCount();
      setPendingSyncCount(pending);
      if (pending <= 0) return;
      setIsSyncing(true);
      try {
        const res = await syncOfflineRecords();
        setPendingSyncCount(res?.remaining ?? (await getPendingSyncCount()));
      } catch (_) {
        setPendingSyncCount(await getPendingSyncCount());
      } finally {
        setIsSyncing(false);
      }
    };
    runAutoSync();
    const interval = setInterval(runAutoSync, 10000);
    return () => {
      unsubCount();
      clearInterval(interval);
    };
  }, []);

  // ── Subscribe to Location Monitoring Status (Req 10 & 11) and Travel Monitor (Req 14) ──
  const [, setShiftClockTick] = useState(0);
  useEffect(() => {
    const unsubMon = locationLogService.subscribeStatus((st) => {
      setMonitoringStatus(st);
    });
    const unsubTravel = travelMonitorService.subscribe((ts) => {
      setTravelStatus(ts);
    });
    // Live 15s shift-end clock tick so tracking auto-shuts off & UI updates right at shift end
    const shiftTickTimer = setInterval(() => {
      setShiftClockTick((t) => (t + 1) % 100000);
      locationLogService.enforceMonitoringPeriodWindow().catch(() => {});
    }, 15000);
    return () => {
      unsubMon();
      unsubTravel();
      clearInterval(shiftTickTimer);
    };
  }, []);

  // ── Real-Time Admin Facial Verification Request Listener (Req 7, 8 & 9) ──
  useEffect(() => {
    if (!employee?.id && !currentEmail) return;
    const empCompanyId = employee?.companyId || 'company_default';

    const unsubReq = onSnapshot(collection(db, 'facial_verifications'), (snap) => {
      const nowMs = Date.now();
      const pendingList = [];

      snap.docs.forEach((docSnap) => {
        const d = { id: docSnap.id, ...docSnap.data() };
        if ((d.companyId || 'company_default') !== empCompanyId) return;

        const st = String(d.status || d.verificationStatus || '').trim().toLowerCase();
        if (st !== 'pending') return;

        // Match target employee by docId, idNum, employeeId, or email
        const idMatch = Boolean(
          (employee?.id && (String(d.employeeDocId || '') === String(employee.id) || String(d.employeeId || '') === String(employee.id))) ||
          (employee?.idNum && String(d.employeeId || '') === String(employee.idNum))
        );
        const emailMatch = currentEmail && String(d.employeeEmail || '').trim().toLowerCase() === currentEmail;
        if (!idMatch && !emailMatch) return;

        // Auto-expire overdue requests
        if (d.expiresAt) {
          const expMs = new Date(d.expiresAt).getTime();
          if (Number.isFinite(expMs) && nowMs > expMs) {
            updateDoc(doc(db, 'facial_verifications', d.id), {
              status: 'Expired',
              verificationStatus: 'Expired',
              verificationResult: 'Expired',
              expiredAt: new Date().toISOString(),
            }).catch(() => {});
            return;
          }
        }

        pendingList.push(d);
      });

      if (pendingList.length === 0) {
        setPendingVerificationReq(null);
        setDeferredWhileDriving(false);
        return;
      }

      pendingList.sort((a, b) => {
        const ta = new Date(a.requestedAt || a.submittedAt || 0).getTime() || 0;
        const tb = new Date(b.requestedAt || b.submittedAt || 0).getTime() || 0;
        return tb - ta;
      });
      const latestReq = pendingList[0];
      setPendingVerificationReq(latestReq);

      // Driving safety check (Requirement 9): never pop up a blocking verification modal while driving
      const speedMs = locationLogService.getCurrentSpeedMs();
      if (isEmployeeDriving(speedMs)) {
        setDeferredWhileDriving(true);
        return;
      }

      setDeferredWhileDriving(false);
      if (!handledVerificationReqIdsRef.current.has(latestReq.id)) {
        handledVerificationReqIdsRef.current.add(latestReq.id);
        setFacialModalMode('verify');
        setFacialTriggerType('admin_request');
        setShowFacialModal(true);
      }
    }, (err) => console.warn('[HomeScreen] facial_verifications listener warn:', err?.message));

    return () => unsubReq();
  }, [employee?.id, employee?.companyId, currentEmail]);

  // ── Restore scheduler metadata on mount (no automatic 30-min popup timer) ──
  useEffect(() => {
    restoreSession(({ triggerType, verificationRequest }) => {
      if (!isEmployeeDriving(locationLogService.getCurrentSpeedMs())) {
        setFacialModalMode('verify');
        setFacialTriggerType(triggerType || 'admin_request');
        if (verificationRequest) setPendingVerificationReq(verificationRequest);
        setShowFacialModal(true);
      }
    });
    onPromptReady(({ triggerType, verificationRequest }) => {
      if (!isEmployeeDriving(locationLogService.getCurrentSpeedMs())) {
        setFacialModalMode('verify');
        setFacialTriggerType(triggerType || 'admin_request');
        if (verificationRequest) setPendingVerificationReq(verificationRequest);
        setShowFacialModal(true);
      }
    });
  }, []);

  const lastViewedAnomalyTimeRef = useRef(0);

  useEffect(() => {
    if (currentEmail) {
      AsyncStorage.getItem('last_viewed_anomaly_time_' + currentEmail).then((val) => {
        if (val) lastViewedAnomalyTimeRef.current = Number(val);
      }).catch(() => {});
    }
  }, [currentEmail]);

  useEffect(() => {
    const unsubFocus = navigation.addListener('focus', async () => {
      if (currentEmail) {
        try {
          const val = await AsyncStorage.getItem('last_viewed_anomaly_time_' + currentEmail);
          if (val) {
            lastViewedAnomalyTimeRef.current = Number(val);
            setUnresolvedAnomalyCount(0);
          }
        } catch (_) {}
      }
    });
    return unsubFocus;
  }, [navigation, currentEmail]);

  // ── Track Unresolved Anomaly Alerts for Employee ──
  useEffect(() => {
    const rawEmails = [
      currentEmail,
      employee?.email,
      employee?.workEmail,
      propUser?.email,
      route?.params?.user?.email,
      auth.currentUser?.email,
    ].filter(Boolean).map(e => String(e).trim().toLowerCase());
    const validEmails = Array.from(new Set(rawEmails));

    const rawIds = [
      employee?.id,
      employee?.idNum,
      employee?.empId,
      employee?.employeeId,
      employee?.uid,
      propUser?.id,
      propUser?.uid,
      propUser?.empId,
      route?.params?.user?.id,
      route?.params?.user?.uid,
      route?.params?.user?.empId,
      auth.currentUser?.uid,
    ].filter(x => x !== undefined && x !== null && String(x).trim() !== '' && String(x).trim() !== 'emp_fallback')
     .map(x => String(x).trim().toLowerCase());
    const validIds = Array.from(new Set(rawIds));

    const genericWords = ['employee', 'user', 'guard', 'staff', 'admin', 'officer', 'field employee', 'security'];
    const cleanNames = [
      employee?.name,
      employee?.displayName,
      displayName,
      propUser?.name,
      route?.params?.user?.name,
      auth.currentUser?.displayName,
    ].filter(Boolean).map(n => String(n).trim().toLowerCase())
     .filter(n => n.length >= 2 && !genericWords.includes(n));
    const validNames = Array.from(new Set(cleanNames));

    const checkMatches = (d) => {
      const itemIds = [
        d.employeeId,
        d.employee_id,
        d.employeeUid,
        d.empId,
        d.userId,
        d.userUid,
        d.guardId,
        d.uid,
        d.employee?.id,
        d.employee?.employeeId,
        d.employee?.uid,
        d.user?.id,
        d.user?.uid,
        d.guard?.id,
      ].filter(x => x !== undefined && x !== null && String(x).trim() !== '' && String(x).trim() !== 'emp_fallback')
       .map(x => String(x).trim().toLowerCase());

      const itemEmails = [
        d.employeeEmail,
        d.email,
        d.empEmail,
        d.userEmail,
        d.employee?.email,
        d.user?.email,
      ].filter(Boolean).map(e => String(e).trim().toLowerCase());

      const itemNames = [
        d.employeeName,
        d.empName,
        d.userName,
        d.employee?.name,
        d.user?.name,
      ].filter(Boolean).map(n => String(n).trim().toLowerCase())
       .filter(n => !n.includes('employee') && !n.includes('verification') && !n.includes('anomaly') && !n.includes('attendance'));

      if (itemIds.length > 0) {
        if (validIds.length > 0 && itemIds.some(id => validIds.includes(id))) {
          return true;
        }
        return false;
      }

      if (itemEmails.length > 0) {
        if (validEmails.length > 0 && itemEmails.some(ie => validEmails.includes(ie))) {
          return true;
        }
        return false;
      }

      if (validNames.length > 0 && itemNames.length > 0) {
        return itemNames.some(iName => validNames.includes(iName));
      }

      return false;
    };

    const unsub = onSnapshot(collection(db, 'ai_analysis'), (snapshot) => {
      let count = 0;
      snapshot.forEach(docSnap => {
        const d = docSnap.data();
        const matchesEmployee = checkMatches(d);
        if (matchesEmployee && !d.employeeResponse && d.status !== 'Resolved' && d.status !== 'Approved') {
          // If alert is already viewed or marked as read by employee, remove badge!
          if (d.read === true || d.viewedByEmployee === true) {
            return;
          }

          // If alert occurred before or at the time employee last viewed the alerts screen, remove badge!
          const docTs = (
            (d.timestamp?.toDate ? d.timestamp.toDate().getTime() : (typeof d.timestamp === 'number' ? d.timestamp : 0)) ||
            (d.createdAt?.toDate ? d.createdAt.toDate().getTime() : (typeof d.createdAt === 'number' ? d.createdAt : 0)) ||
            0
          );
          if (lastViewedAnomalyTimeRef.current && docTs > 0 && docTs <= lastViewedAnomalyTimeRef.current) {
            return;
          }

          // Outside geofence alerts apply ONLY to Fixed Site Employees
          const alertType = (d.type || d.eventType || '').toLowerCase();
          const alertDesc = (d.description || '').toLowerCase();
          const isGeofenceAlert = (
            d.eventType === 'UNAUTHORIZED_LOCATION' ||
            alertType.includes('geofence') ||
            alertDesc.includes('outside the assigned geofence') ||
            alertDesc.includes('outside assigned site')
          );
          const isFieldEmployee = isMobileFieldEmployee(employeeRef.current || employee, assignmentRef.current || assignment, assignedSitesList);

          if (isFieldEmployee && isGeofenceAlert) {
            return;
          }

          count++;
        }
      });
      setUnresolvedAnomalyCount(count);
    }, (err) => console.warn('ai_analysis alert badge error:', err.message));

    return () => unsub();
  }, [currentEmail, displayName, employee?.id, employee?.workType, assignment?.id, assignedSitesList.length]);

  const handleOpenAnomalyAlerts = () => {
    if (currentEmail) {
      AsyncStorage.setItem('last_viewed_anomaly_time_' + currentEmail, String(Date.now())).catch(() => {});
      lastViewedAnomalyTimeRef.current = Date.now();
    }
    setUnresolvedAnomalyCount(0);
    navigation.navigate('AnomalyAlerts', { employee, assignment, assignedSitesList, user: propUser });
  };

  const confirmedFaceRegRef = useRef(null);
  const [persistedFaceRegistered, setPersistedFaceRegistered] = useState(false);
  const [unreadNotifCount, setUnreadNotifCount] = useState(0);

  const isFaceRegistered = Boolean(
    persistedFaceRegistered ||
    (employee?.faceRegistered && (employee?.faceReferencePhoto || employee?.faceReferenceSignature?.version === 2))
  );

  // Requirement 7D: Real-time unread notification badge listener
  useEffect(() => {
    if (!currentEmail && !employee?.id) return;
    const empCompanyId = employee?.companyId || propUser?.companyId || 'company_default';
    const empDocId = String(employee?.id || '').trim();
    const empIdNum = String(employee?.idNum || employee?.employeeId || '').trim().toLowerCase();
    const empNameLower = String(employee?.name || displayName || '').trim().toLowerCase();

    const unsubNotifs = onSnapshot(collection(db, 'notifications'), (snap) => {
      let unread = 0;
      snap.docs.forEach((docSnap) => {
        const n = docSnap.data();
        if (!n) return;
        if ((n.companyId || 'company_default') !== empCompanyId) return;
        const targetRole = String(n.targetRole || n.type || '').toLowerCase();
        if (targetRole === 'admin' || targetRole === 'admin_security_alert') return;
        if (n.read === true || n.status === 'Read') return;

        const isBroadcast = n.target === 'All Employees' || n.target === 'All Staff' || n.workType === 'All Staff' || n.type === 'broadcast';
        const nDocId = String(n.employeeDocId || '').trim();
        const nEmpId = String(n.employeeId || '').trim().toLowerCase();
        const nEmail = String(n.employeeEmail || '').trim().toLowerCase();
        const nName = String(n.employeeName || '').trim().toLowerCase();

        const isMine = isBroadcast ||
          (empDocId && nDocId && nDocId === empDocId) ||
          (empDocId && nEmpId && nEmpId === empDocId.toLowerCase()) ||
          (empIdNum && nEmpId && nEmpId === empIdNum) ||
          (currentEmail && nEmail && nEmail === currentEmail) ||
          (empNameLower && nName && nName === empNameLower);
        if (isMine) unread++;
      });
      setUnreadNotifCount(unread);
    }, () => {});
    return () => unsubNotifs();
  }, [currentEmail, employee?.id, employee?.idNum, employee?.name, employee?.companyId, displayName]);

  // 1. Fetch Employee Profile
  useEffect(() => {
    const timer = setTimeout(() => {
      setLoading(false);
    }, 1200);

    if (currentEmail) {
      loadFaceRegistrationCache(currentEmail).then((cachedFace) => {
        if (cachedFace?.faceRegistered) {
          confirmedFaceRegRef.current = cachedFace;
          setPersistedFaceRegistered(true);
          setEmployee((prev) => (prev ? { ...prev, ...cachedFace } : prev));
        }
      }).catch(() => {});
    }

    const normalizedEmail = (currentEmail || '').trim().toLowerCase();
    const empQuery = normalizedEmail && !normalizedEmail.includes('admin@')
      ? query(collection(db, 'employees'), where('email', '==', normalizedEmail))
      : collection(db, 'employees');

    const unsubEmp = onSnapshot(empQuery, (empSnap) => {
      let empData = null;

      const authUid = (auth.currentUser?.uid || '').trim().toLowerCase();
      const emailToMatch = currentEmail.trim().toLowerCase();
      const nameToMatch = (
        auth.currentUser?.displayName ||
        propUser?.name ||
        route?.params?.user?.name ||
        formattedEmailName ||
        ''
      ).trim().toLowerCase();

      const emailPrefixRaw = emailToMatch ? emailToMatch.split('@')[0] : '';
      const emailPrefixClean = emailPrefixRaw.replace(/[._-]/g, ' ').trim().toLowerCase();

      if (!empSnap.empty) {
        const matchingDoc = empSnap.docs.find(d => {
          const data = d.data();
          const empMail = (data.email || data.empEmail || '').trim().toLowerCase();
          const empName = (data.name || data.empName || '').trim().toLowerCase();
          const empUid = (data.uid || data.firebaseUid || d.id || '').toString().trim().toLowerCase();

          // Strict matching: UID, exact email, or email-prefix
          if (authUid && empUid && authUid === empUid) return true;
          if (emailToMatch && empMail && emailToMatch === empMail) return true;
          if (emailPrefixRaw && empMail && empMail.startsWith(emailPrefixRaw + '@')) return true;

          // Name match only if both sides are meaningful
          if (nameToMatch && nameToMatch.length >= 2 && empName && empName.length >= 2) {
            if (empName === nameToMatch) return true;
            // Token exact match (not substring)
            const nameTokens = nameToMatch.split(/\s+/).filter(t => t.length >= 3);
            const empTokens = empName.split(/\s+/).filter(t => t.length >= 3);
            if (nameTokens.length > 0 && empTokens.length > 0) {
              if (nameTokens.some(nt => empTokens.some(et => nt === et))) return true;
            }
          }

          return false;
        });

        // IMPORTANT: Only assign empData if we found an explicit match.
        // Do NOT fall back to docs[0] — that would show another employee's assignments.
        if (matchingDoc) {
          empData = { id: matchingDoc.id, ...matchingDoc.data() };
          if (empData.companyId) {
            setMobileCompanyScope(empData.companyId);
          }
          syncEmployeeUserProfile(empData).catch(() => {});
        }
      }

      if (!empData) {
        empData = {
          id: auth.currentUser?.uid || null,
          name: propUser?.name || route?.params?.user?.name || formattedEmailName || 'Employee',
          email: currentEmail || '',
          companyId: propUser?.companyId || 'company_default',
          status: 'Online'
        };
      }

      // Requirement 7A: Persist accurate Face ID registration state across snapshots
      const docHasFace = Boolean(empData.faceRegistered && (empData.faceReferencePhoto || empData.faceReferenceSignature?.version === 2));
      if (empData.faceClearedAt && !empData.faceRegistered) {
        confirmedFaceRegRef.current = null;
        setPersistedFaceRegistered(false);
        if (currentEmail) clearFaceRegistrationCache(currentEmail).catch(() => {});
      } else if (docHasFace) {
        const faceInfo = {
          faceRegistered: true,
          faceReferencePhoto: empData.faceReferencePhoto || null,
          faceReferenceSignature: empData.faceReferenceSignature || null,
          faceRegisteredAt: empData.faceRegisteredAt || null,
        };
        confirmedFaceRegRef.current = faceInfo;
        setPersistedFaceRegistered(true);
        if (currentEmail) saveFaceRegistrationCache(currentEmail, faceInfo).catch(() => {});
      } else if (confirmedFaceRegRef.current) {
        empData = { ...empData, ...confirmedFaceRegRef.current };
      }

      const empKey = JSON.stringify({
        id: empData.id,
        companyId: empData.companyId || 'company_default',
        name: empData.name,
        email: empData.email,
        status: empData.status,
        workType: empData.workType,
        employeeType: empData.employeeType,
        assignedSite: empData.assignedSite,
        assignedSites: empData.assignedSites,
        completedSites: empData.completedSites,
        geofenceRadius: empData.geofenceRadius,
        shift: empData.shift,
        shiftTime: empData.shiftTime,
        shiftStart: empData.shiftStart,
        shiftEnd: empData.shiftEnd,
        workDays: empData.workDays,
        scheduleDays: empData.scheduleDays,
        faceRegistered: Boolean(empData.faceRegistered),
        faceRegisteredAt: empData.faceRegisteredAt || null,
        faceClearedAt: empData.faceClearedAt || null,
      });
      if (empKey !== lastEmpKeyRef.current) {
        lastEmpKeyRef.current = empKey;
        setEmployee(empData);
      }
      employeeRef.current = empData;   // keep ref in sync for use inside assignment effect

      if (empData.id && empData.id !== 'emp_fallback') {
        presenceService.setEmployeeId(empData.id);
        if (!hasSetOnline.current) {
          hasSetOnline.current = true;
          const hasAsg = hasActiveSiteAssignment(assignmentRef.current, empData);
          const hasSched = hasActiveShiftSchedule(assignmentRef.current, empData);
          const initialStatus = (empData.status === 'On Duty' && hasAsg && hasSched) ? 'On Duty' : 'Online';
          presenceService.startPresence(empData, empData.id, initialStatus);
        }
      }
      setLoading(false);
      clearTimeout(timer);
    });

    return () => unsubEmp();
  }, [currentEmail]);



  const [asgDocs, setAsgDocs] = useState([]);
  const sitesRef = useRef([]);

  useEffect(() => {
    ensureAuthenticatedSession();

    const unsubSites = onSnapshot(collection(db, 'Sites'), (snap) => {
      const loaded = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
      sitesRef.current = loaded;
      setSitesData(loaded);
    }, (err) => console.warn('Sites snap warning:', err.message));
    return () => unsubSites();
  }, []);

  useEffect(() => {
    let docs1 = [], docs2 = [];
    const updateMerged = () => {
      const merged = [...docs1, ...docs2];
      setAsgDocs(deduplicateAssignments(merged));
    };

    const unsub1 = onSnapshot(collection(db, 'Assignments'), (snap) => {
      docs1 = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
      updateMerged();
    }, (err) => console.warn('Assignments unsub1 warning:', err.message));

    let unsub2 = () => {};
    try {
      unsub2 = onSnapshot(collection(db, 'assignments'), (snap) => {
        docs2 = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
        updateMerged();
      }, () => {});
    } catch (e) {}

    return () => { unsub1(); unsub2(); };
  }, []);

  useEffect(() => {
    const emailToUse = currentEmail;
    const currentUserName = (
      auth.currentUser?.displayName ||
      propUser?.name ||
      propUser?.displayName ||
      route?.params?.user?.name ||
      route?.params?.user?.displayName ||
      ''
    ).trim().toLowerCase();

    const emp = employee || employeeRef.current;

    const getTs = (x) => {
      if (!x) return 0;
      if (typeof x.assignmentVersion === 'number' && x.assignmentVersion > 0) return x.assignmentVersion;
      if (typeof x.updatedAt === 'number') return x.updatedAt;
      if (typeof x.createdAt === 'number') return x.createdAt;
      if (x.createdAt?.toDate) return x.createdAt.toDate().getTime();
      if (x.timestamp?.toDate) return x.timestamp.toDate().getTime();
      if (x.assignedOn) {
        const t = new Date(x.assignedOn).getTime();
        if (!isNaN(t)) return t;
      }
      if (x.assignedAt) {
        const t = new Date(x.assignedAt).getTime();
        if (!isNaN(t)) return t;
      }
      if (typeof x.id === 'string' && x.id.startsWith('doc_')) {
        const parts = x.id.split('_');
        if (parts[1] && !isNaN(Number(parts[1]))) return Number(parts[1]);
      }
      return 0;
    };

    const empCompanyId = emp?.companyId || 'company_default';
    const companySites = (sitesRef.current || []).filter(s => (s.companyId || 'company_default') === empCompanyId);

    const cleanDocs = asgDocs.filter(a =>
      a &&
      a.id !== 'asg1' &&
      (a.companyId || 'company_default') === empCompanyId &&
      !isAssignmentDatePassed(a) &&
      isAssignmentActiveToday(a)
    );
    const empAsg = cleanDocs.length > 0 ? cleanDocs.filter(a => isAssignmentForEmployee(a, emp, emailToUse, currentUserName)) : [];
    empAsg.sort((a, b) => getTs(b) - getTs(a));

    // Persist latest Firestore assignments to AsyncStorage as offline read cache only
    if (emp?.id && empAsg.length > 0) {
      AsyncStorage.setItem(`@subai_offline_assignments_${emp.id}`, JSON.stringify(empAsg)).catch(() => {});
    }

    const gatheredSites = [];
    const seenSiteNames = new Set();

    const addSiteItem = (siteName, asgDoc, isVirtual = false) => {
      if (!siteName || typeof siteName !== 'string') return;
      const cleanName = siteName.trim();
      if (!cleanName || cleanName.toLowerCase() === 'unassigned' || cleanName.toLowerCase() === 'none') return;

      const key = cleanName.toLowerCase();
      if (seenSiteNames.has(key)) return;
      seenSiteNames.add(key);

      let matchedSiteDoc = null;
      if (companySites.length > 0) {
        matchedSiteDoc = companySites.find(s => {
          const sName = (s.name || s.id || '').trim().toLowerCase();
          return sName === key || sName.includes(key) || key.includes(sName);
        });
      }

      const resolvedSite = resolveSiteDetails(matchedSiteDoc, cleanName, asgDoc, emp);
      const composedShift = resolveShift(asgDoc, emp);
      const schedDetails = getShiftScheduleDetails(asgDoc, emp);
      const asgDate = asgDoc?.assignDate || asgDoc?.assignedAt || new Date().toISOString().split('T')[0];
      const status = asgDoc?.status || 'Active';

      const cardAsg = {
        ...(asgDoc || {}),
        originalId: asgDoc?.id || null,
        id: asgDoc?.id ? `${asgDoc.id}_${key.replace(/\s+/g, '_')}` : `site_asg_${key.replace(/\s+/g, '_')}`,
        companyId: asgDoc?.companyId || empCompanyId,
        assignmentVersion: asgDoc?.assignmentVersion || asgDoc?.updatedAt || null,
        site: cleanName,
        siteName: cleanName,
        siteAddress: resolvedSite?.address || asgDoc?.siteAddress || asgDoc?.address || '',
        address: resolvedSite?.address || asgDoc?.siteAddress || asgDoc?.address || '',
        latitude: resolvedSite?.latitude,
        longitude: resolvedSite?.longitude,
        geofenceRadius: Number(asgDoc?.geofenceRadius) || resolvedSite?.radius || 100,
        locationSyncInterval: Number(asgDoc?.locationSyncInterval) || 30,
        estimatedTravelTimeMinutes: Number(asgDoc?.estimatedTravelTimeMinutes) || 30,
        routeTravelTimes: Array.isArray(asgDoc?.routeTravelTimes) ? asgDoc.routeTravelTimes : [],
        destinationSchedule: Array.isArray(asgDoc?.destinationSchedule) ? asgDoc.destinationSchedule : [],
        shift: composedShift,
        shiftSchedule: schedDetails.shiftSchedule,
        workingHours: schedDetails.workingHours,
        shiftTimeAndHours: schedDetails.shiftTimeAndHours,
        shiftStartTime: schedDetails.shiftStartTime,
        shiftEndTime: schedDetails.shiftEndTime,
        workDays: isVirtual ? schedDetails.workDays : (asgDoc?.workDays || asgDoc?.effectiveWorkDays || undefined),
        scheduledWorkingDays: schedDetails.scheduledWorkingDays,
        status: status,
        assignDate: asgDate,
        isVirtualFromProfile: isVirtual,
      };

      gatheredSites.push({
        id: cardAsg.id,
        siteName: cleanName,
        address: resolvedSite?.address || 'Registered Worksite Address',
        radius: cardAsg.geofenceRadius,
        latitude: resolvedSite?.latitude,
        longitude: resolvedSite?.longitude,
        shift: composedShift,
        shiftSchedule: schedDetails.shiftSchedule,
        workingHours: schedDetails.workingHours,
        shiftTimeAndHours: schedDetails.shiftTimeAndHours,
        shiftStartTime: schedDetails.shiftStartTime,
        shiftEndTime: schedDetails.shiftEndTime,
        workDays: isVirtual ? schedDetails.workDays : (asgDoc?.workDays || asgDoc?.effectiveWorkDays || undefined),
        scheduledWorkingDays: schedDetails.scheduledWorkingDays,
        date: asgDate,
        status: status,
        estimatedTravelTimeMinutes: cardAsg.estimatedTravelTimeMinutes,
        routeTravelTimes: cardAsg.routeTravelTimes,
        assignment: cardAsg,
        site: resolvedSite,
      });
    };

    const calcDistMeters = (lat1, lon1, lat2, lon2) => {
      if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
      const toRad = (deg) => (deg * Math.PI) / 180;
      const R = 6371000;
      const dLat = toRad(Number(lat2) - Number(lat1));
      const dLon = toRad(Number(lon2) - Number(lon1));
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) * Math.sin(dLon / 2) ** 2;
      return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
    };

    const isFixedEmp = Boolean(
      emp && (
        emp.workType === 'Fixed Site Employee' ||
        emp.type === 'Fixed Site' ||
        String(emp.workType || emp.type || '').toLowerCase().includes('fixed')
      )
    );

    // 1. Authoritative Priority (Req 15): Process live Firestore Assignment docs FIRST
    //    for BOTH Mobile Field and Fixed Site employees so Admin edits immediately sync!
    if (empAsg.length > 0) {
      const latestAsg = empAsg[0];
      if (Array.isArray(latestAsg.assignedSites) && latestAsg.assignedSites.length > 0) {
        latestAsg.assignedSites.forEach(s => addSiteItem(s, latestAsg));
      } else if (latestAsg.site && latestAsg.site.includes(',')) {
        latestAsg.site.split(',').forEach(s => addSiteItem(s, latestAsg));
      } else if (latestAsg.site || latestAsg.siteName) {
        addSiteItem(latestAsg.site || latestAsg.siteName, latestAsg);
      }
    }

    // Sort multi-site assignments by nearest site first when employee GPS coordinates are known
    const curLat = locationLogService.lastKnownCoords?.latitude ?? emp?.lat ?? emp?.latitude ?? null;
    const curLng = locationLogService.lastKnownCoords?.longitude ?? emp?.lng ?? emp?.longitude ?? null;
    if (gatheredSites.length > 1 && curLat != null && curLng != null) {
      gatheredSites.forEach((item) => {
        item.distanceMeters = calcDistMeters(curLat, curLng, item.latitude, item.longitude);
      });
      gatheredSites.sort((a, b) => {
        const da = a.distanceMeters ?? Number.MAX_SAFE_INTEGER;
        const dbVal = b.distanceMeters ?? Number.MAX_SAFE_INTEGER;
        return da - dbVal;
      });
    }

    // 2. Fallback for Fixed Site Employees without an explicit Assignment doc today: use profile site
    if (gatheredSites.length === 0 && isFixedEmp && emp) {
      if (Array.isArray(emp.assignedSites) && emp.assignedSites.length > 0) {
        emp.assignedSites.forEach(s => addSiteItem(s, null, true));
      } else if (emp.assignedSite && emp.assignedSite.includes(',')) {
        emp.assignedSite.split(',').forEach(s => addSiteItem(s, null, true));
      } else {
        const profileSite = (emp.assignedSite || emp.site || emp.assignedSiteName || '').trim();
        if (profileSite && profileSite.toLowerCase() !== 'unassigned' && profileSite.toLowerCase() !== 'none') {
          addSiteItem(profileSite, null, true);
        }
      }
    }

    // 3. Fallback: ONLY if employee has NO explicit assignment records in Firestore at all, check profile site
    const hasEmployeeAssignmentsInDb = asgDocs.some(a =>
      (a.companyId || 'company_default') === empCompanyId &&
      isAssignmentForEmployee(a, emp, emailToUse, currentUserName)
    );

    if (gatheredSites.length === 0 && emp && !hasEmployeeAssignmentsInDb) {
      if (Array.isArray(emp.assignedSites) && emp.assignedSites.length > 0) {
        emp.assignedSites.forEach(s => addSiteItem(s, null, true));
      } else if (emp.assignedSite && emp.assignedSite.includes(',')) {
        emp.assignedSite.split(',').forEach(s => addSiteItem(s, null, true));
      } else {
        const profileSite = (emp.assignedSite || emp.site || emp.assignedSiteName || '').trim();
        if (profileSite && profileSite.toLowerCase() !== 'unassigned' && profileSite.toLowerCase() !== 'none') {
          addSiteItem(profileSite, null, true);
        }
      }
    }

    setAssignedSitesList(gatheredSites);

    const hasActiveAsg = gatheredSites.length > 0;
    const primary = hasActiveAsg ? gatheredSites[0] : null;
    assignmentRef.current = primary ? primary.assignment : null;
    setAssignment(primary ? primary.assignment : null);
    siteRef.current = primary ? primary.site : null;
    setSite(primary ? primary.site : null);

    if (locationLogService.isPeriodicLoggingActive() && primary?.site) {
      locationLogService.updateActiveSite(primary.site, primary.assignment, gatheredSites);
    }

    const hasSched = hasActiveShiftSchedule(primary?.assignment, emp);
    // If a new uncompleted site assignment is scheduled (different assignment ID or newer assignmentVersion
    // than the one checked out, or checkout was from an earlier day), clear stale 'Completed' status ONCE
    // without comparing cross-clock PC vs phone timestamps (prevents Online <-> Completed blinking!).
    if (hasActiveAsg && primary?.assignment && String(primary.assignment.status || '').toLowerCase() !== 'completed') {
      const asgOrigId = primary.assignment.originalId || primary.assignment.id || '';
      const asgVer = Number(primary.assignment.assignmentVersion || primary.assignment.updatedAt || 0) || 0;
      const lastOutAsgId = emp?.lastCheckOutAssignmentId || '';
      const lastOutAsgVer = Number(emp?.lastCheckOutAssignmentVersion || 0) || 0;
      const lastOutMs = parseDate(emp?.lastCheckOut)?.getTime() || 0;
      const todayDateStr = new Date().toDateString();
      const outFromEarlierDay = Boolean(lastOutMs > 0 && new Date(lastOutMs).toDateString() !== todayDateStr);

      const isDifferentSchedule = Boolean(asgOrigId && lastOutAsgId && asgOrigId !== lastOutAsgId);
      const isHigherVersion = Boolean(asgVer > 0 && lastOutAsgVer > 0 && asgVer > lastOutAsgVer);
      const isNewerThanCheckout = !lastOutMs || outFromEarlierDay || isDifferentSchedule || isHigherVersion;
      const resetKey = `${emp?.id || ''}_${asgOrigId}_${asgVer}`;

      if (isNewerThanCheckout && resetCompletedAsgKeyRef.current !== resetKey) {
        const empStLower = String(emp?.status || '').trim().toLowerCase();
        const presenceIsCompleted = presenceService.currentStatus === 'Completed' || presenceService.currentStatus === 'Checked Out';
        if (presenceIsCompleted || empStLower === 'completed' || empStLower === 'checked out') {
          resetCompletedAsgKeyRef.current = resetKey;
          if (presenceIsCompleted) {
            presenceService.setCurrentStatus('Online');
            presenceService.sendHeartbeat(true, 'Online');
          }
          if (emp?.id && emp.id !== 'emp_fallback' && (empStLower === 'completed' || empStLower === 'checked out')) {
            updateDoc(doc(db, 'employees', emp.id), {
              status: 'Online',
              attendanceStatus: 'Assigned',
            }).catch(() => {});
          }
        }
      }
    }

    // If no active site assignment or no shift scheduled, employee must NOT have status 'On Duty'
    if (!hasActiveAsg || !hasSched) {
      if (presenceService.currentStatus === 'On Duty') {
        presenceService.setCurrentStatus('Online');
        presenceService.sendHeartbeat(true, 'Online');
      }
      if (emp?.id && emp.id !== 'emp_fallback' && emp.status === 'On Duty') {
        updateDoc(doc(db, 'employees', emp.id), { status: 'Online' }).catch(() => {});
      }
    }
  }, [asgDocs, employee, currentEmail, sitesData]);

  // 3. Fetch Attendance Records
  useEffect(() => {
    if (!currentEmail) return;

    let records = {};

    const commitAttendance = () => {
      const all = Object.values(records);
      const emp = employeeRef.current || employee;
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const todaysRecords = all
        .filter(data => {
          const rawDate = data.date || data.timeIn || data.timestamp || data.createdAt;
          if (!rawDate) return false;
          const recDate = parseDate(rawDate);
          if (!recDate) return false;
          recDate.setHours(0, 0, 0, 0);
          return recDate.getTime() === today.getTime();
        })
        .sort((a, b) => {
          const ta = parseDate(a.timeIn || a.createdAt || a.timestamp)?.getTime() || 0;
          const tb = parseDate(b.timeIn || b.createdAt || b.timestamp)?.getTime() || 0;
          return tb - ta;
        });

      let todayRecord = todaysRecords[0] || null;

      // Requirement 15 (Assignment Edit Sync):
      // Do NOT stay stuck on "Shift Completed" if the admin edited the active assignment
      // or created a newer active assignment after a prior completed checkout today.
      const activeAsg = assignmentRef.current;
      if (todayRecord && activeAsg) {
        const recCompleted = Boolean(
          todayRecord.timeOut ||
          todayRecord.checkOut ||
          todayRecord.check_out ||
          todayRecord.status === 'Completed' ||
          todayRecord.status === 'Late Checkout'
        );
        if (recCompleted) {
          const asgUpdatedMs = Number(activeAsg.assignmentVersion || activeAsg.updatedAt || 0) || 0;
          const recCheckOutMs = parseDate(todayRecord.actualCheckOut || todayRecord.timeOut || todayRecord.createdAt)?.getTime() || 0;
          const asgOrigId = activeAsg.originalId || activeAsg.id || '';
          const recAsgId = todayRecord.assignmentId || '';
          const differentAssignment = Boolean(asgOrigId && recAsgId && asgOrigId !== recAsgId);
          // Only compare raw timestamps when no assignmentVersion exists and both clocks are within 24h
          // (prevents PC-ahead-of-phone clock skew from discarding a valid checkout and blinking Online <-> Completed!)
          const sameClockDomain = asgUpdatedMs > 0 && recCheckOutMs > 0 && Math.abs(asgUpdatedMs - recCheckOutMs) < 24 * 60 * 60 * 1000;
          const editedAfterCheckout = Boolean(!todayRecord.assignmentVersion && sameClockDomain && asgUpdatedMs > recCheckOutMs);
          const versionAdvanced = Boolean(
            activeAsg.assignmentVersion &&
            todayRecord.assignmentVersion &&
            Number(activeAsg.assignmentVersion) > Number(todayRecord.assignmentVersion)
          );
          if (differentAssignment || editedAfterCheckout || versionAdvanced) {
            todayRecord = null;
          }
        }
      }

      const attKey = JSON.stringify({
        count: all.length,
        todayId: todayRecord?.id || null,
        timeIn: todayRecord?.timeIn || null,
        timeOut: todayRecord?.timeOut || null,
        status: todayRecord?.status || null,
        asgVer: activeAsg?.assignmentVersion || activeAsg?.updatedAt || null,
      });
      if (attKey !== lastAttKeyRef.current) {
        lastAttKeyRef.current = attKey;
        setAllAttendance(all);
        setAttendance(todayRecord || null);

        const isCurrentlyCheckedIn = Boolean(
          todayRecord && (todayRecord.timeIn || todayRecord.checkIn || todayRecord.check_in) &&
          !(todayRecord.timeOut || todayRecord.checkOut || todayRecord.check_out || todayRecord.status === 'Completed' || todayRecord.status === 'Late Checkout')
        );

        if (isCurrentlyCheckedIn) {
          const currentEmp = employeeRef.current || employee;
          const hasAsg = hasActiveSiteAssignment(assignmentRef.current, currentEmp) && (assignedSitesList.length > 0 || site);
          const hasSched = hasActiveShiftSchedule(assignmentRef.current, currentEmp);
          const activeStatus = (hasAsg && hasSched) ? 'On Duty' : 'Online';

          presenceService.setCurrentStatus(activeStatus);
          if (activeStatus !== 'On Duty' && currentEmp?.id && currentEmp.status === 'On Duty') {
            updateDoc(doc(db, 'employees', currentEmp.id), { status: 'Online' }).catch(() => {});
          }
          if (!locationLogService.isPeriodicLoggingActive() && currentEmp) {
            locationLogService.startPeriodicLogging({
              employee: currentEmp,
              site: siteRef.current || site,
              assignment: assignmentRef.current || assignment,
              assignedSitesList,
              attendanceId: todayRecord.id,
              initialSiteVisits: Array.isArray(todayRecord.siteVisits) ? todayRecord.siteVisits : null,
            });
          }
          if (!isSchedulerActive() && currentEmp) {
            schedulerStart({
              employee: currentEmp,
              assignment: assignmentRef.current || assignment,
              attendanceId: todayRecord.id,
            });
          }
        } else {
          const isRecordCheckedOut = Boolean(
            todayRecord && (todayRecord.timeIn || todayRecord.checkIn || todayRecord.check_in) &&
            (todayRecord.timeOut || todayRecord.checkOut || todayRecord.check_out || todayRecord.status === 'Completed' || todayRecord.status === 'Late Checkout')
          );
          const currentEmpForStatus = employeeRef.current || employee;
          const isFixedEmpForStatus = !isMobileFieldEmployee(currentEmpForStatus, assignmentRef.current, assignedSitesList);
          const nextPresenceStatus = (isRecordCheckedOut && !isFixedEmpForStatus) ? 'Completed' : 'Online';
          presenceService.setCurrentStatus(nextPresenceStatus);
          if (locationLogService.isPeriodicLoggingActive() || isRecordCheckedOut) {
            locationLogService.stopPeriodicLogging({
              checkedOut: isRecordCheckedOut,
              employee: employeeRef.current || employee,
            });
          }
          if (isSchedulerActive()) {
            schedulerStop();
          }
        }
      }
    };

    const matchesMe = (r) => {
      const emp = employeeRef.current || employee;
      const empCompanyId = emp?.companyId || 'company_default';
      if ((r.companyId || 'company_default') !== empCompanyId) return false;

      const eid = (emp?.id || '').toLowerCase();
      const ename = (emp?.name || '').toLowerCase();
      const email = (currentEmail || emp?.email || '').toLowerCase();

      const rid = String(r.employee_id || r.employeeId || r.employeeUid || '').toLowerCase();
      const rname = String(r.employeeName || r.employee_name || '').toLowerCase();
      const remail = String(r.email || '').toLowerCase();

      if (eid && rid && (rid === eid || rid.includes(eid) || eid.includes(rid))) return true;
      if (ename && rname && (rname === ename || rname.includes(ename) || ename.includes(rname))) return true;
      if (email && remail && remail === email) return true;
      return false;
    };

    const handleSnap = (collKey) => (snapshot) => {
      Object.keys(records).forEach(k => { if (records[k]._col === collKey) delete records[k]; });
      if (snapshot && !snapshot.empty) {
        snapshot.docs.forEach(d => {
          const data = d.data();
          const canonicalId = data.id || d.id;
          const raw = { ...data, id: canonicalId, _docId: d.id, _col: collKey };
          if (matchesMe(raw)) {
            records[canonicalId] = raw;
          }
        });
      }
      commitAttendance();
    };

    const unsub1 = onSnapshot(collection(db, 'Attendance'), handleSnap('Attendance'), () => {});
    const unsub2 = onSnapshot(collection(db, 'attendance'), handleSnap('attendance'), () => {});

    return () => {
      unsub1();
      unsub2();
    };
  }, [currentEmail, employee, assignment?.originalId, assignment?.assignmentVersion, assignment?.updatedAt]);

  const requestCheckIn = () => {
    if (!employee) {
      Alert.alert('Error', 'Employee profile loading...');
      return;
    }

    if (!assignment || assignedSitesList.length === 0 || isAssignmentDatePassed(assignment)) {
      Alert.alert(
        'Check-In Blocked',
        'You have no active worksite assignment scheduled for today. Past shifts that have ended or were missed cannot be checked into.',
        [{ text: 'OK' }]
      );
      return;
    }

    const shiftEndCheck = isScheduledShiftEnded(resolveShift(assignment, employee));
    if (shiftEndCheck.ended) {
      Alert.alert(
        'Shift Already Ended',
        `Your scheduled shift (${resolveShift(assignment, employee)}) ended at ${shiftEndCheck.shiftEndStr}. You can no longer check in for today's shift.`,
        [{ text: 'OK' }]
      );
      return;
    }

    if (isMobileFieldWithoutSite(employee, assignment, site)) {
      Alert.alert(
        'Check-In Blocked',
        'You are registered as a Mobile Field Employee, but have no assigned worksite or patrol route. You cannot check in until an administrator assigns you at least one worksite.',
        [{ text: 'OK' }]
      );
      return;
    }

    setConfirmModal({
      visible: true,
      actionType: 'check_in',
      title: null,
      message: 'Are you sure you want to proceed?',
      subMessage: null,
    });
  };

  const handleSiteVisitAction = async (action, siteItem) => {
    const currentlyCheckedIn = Boolean(
      attendance && (attendance.timeIn || attendance.checkIn || attendance.check_in) &&
      !(attendance.timeOut || attendance.checkOut || attendance.check_out || attendance.status === 'Completed' || attendance.status === 'Late Checkout')
    );
    if (!currentlyCheckedIn) {
      Alert.alert('Check In Required', 'Please Check In first before recording site arrival or departure.');
      return;
    }

    const siteKey = normalizeSiteKey(siteItem?.siteName || siteItem?.site?.name || siteItem?.id);
    if (siteActionLoading) return;
    setSiteActionLoading(siteKey);

    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync().catch(() => false);
      if (!servicesEnabled) {
        Alert.alert(
          'Turn On Location',
          'Location / GPS services must be turned on to verify that you are inside the assigned site geofence.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Turn On Location', onPress: () => promptEnableDeviceLocation('services_off') },
          ]
        );
        return;
      }

      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm?.status !== 'granted') {
        Alert.alert('Location Permission Needed', 'Please allow location permission to verify your site visit.');
        return;
      }

      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Highest,
      });

      const resolvedSiteObj = {
        ...(siteItem?.site || {}),
        id: siteItem?.site?.id || siteItem?.id || null,
        name: siteItem?.siteName || siteItem?.site?.name || 'Assigned Site',
        lat: siteItem?.site?.lat ?? siteItem?.site?.latitude ?? siteItem?.latitude ?? null,
        lng: siteItem?.site?.lng ?? siteItem?.site?.longitude ?? siteItem?.longitude ?? null,
        radius: siteItem?.radius ?? siteItem?.site?.radius ?? assignment?.geofenceRadius ?? 100,
      };

      // Ensure travelMonitorService is initialized for this active shift
      if (!travelMonitorService.active && employee && attendance?.id) {
        await travelMonitorService.start({
          employee,
          assignment,
          assignedSitesList,
          attendanceId: attendance.id,
          initialSiteVisits: Array.isArray(attendance?.siteVisits) ? attendance.siteVisits : null,
        });
      }

      const res = action === 'depart'
        ? await travelMonitorService.recordSiteDeparture({
            site: resolvedSiteObj,
            coords: loc.coords,
            isCheckedIn: true,
          })
        : await travelMonitorService.recordSiteArrival({
            site: resolvedSiteObj,
            coords: loc.coords,
            isCheckedIn: true,
          });

      if (!res.ok) {
        Alert.alert(
          res.code === 'OUTSIDE_GEOFENCE' ? 'Outside Site Geofence' : 'Site Verification Blocked',
          res.reason || 'You must be physically inside the assigned site geofence.'
        );
        return;
      }

      if (action === 'arrive') {
        Alert.alert(
          'Arrival Verified',
          `You are confirmed inside ${resolvedSiteObj.name}'s geofence.\n\nTap "Mark Departure & Complete" once you finish at this site.`
        );
      } else {
        const nextMsg = res.nextSiteName
          ? `\n\nNext site: ${res.nextSiteName}. Travel time monitoring has started.`
          : '\n\nAll assigned sites are verified and completed! You may now Check Out.';
        Alert.alert(
          'Site Visit Completed',
          `Departure recorded for ${resolvedSiteObj.name} (${res.visit?.dwellMinutes ?? 0}m on site).${nextMsg}`
        );
      }
    } catch (err) {
      Alert.alert('GPS Verification Error', err?.message || 'Unable to verify your GPS location. Please try again.');
    } finally {
      setSiteActionLoading(null);
    }
  };

  const requestCheckOut = () => {
    if (!attendance || !attendance.id) {
      Alert.alert('Error', 'No active check-in record found for today.');
      return;
    }

    const empWt = (employee?.workType || employee?.employeeType || employee?.type || '').toString().toLowerCase();
    const isFieldEmp = empWt.includes('mobile') || empWt.includes('field');
    const requiresSiteAudit = isFieldEmp || assignedSitesList.length > 1;
    const visitAudit = travelMonitorService.getCompletionAudit(assignedSitesList);

    if (requiresSiteAudit && visitAudit.hasIncompleteVisits) {
      const missedList = visitAudit.unvisitedSites.length > 0
        ? `Unvisited site(s): ${visitAudit.unvisitedSites.join(', ')}.`
        : '';
      const noDepartList = visitAudit.arrivedNotDepartedSites.length > 0
        ? `Arrival recorded without Departure: ${visitAudit.arrivedNotDepartedSites.join(', ')}.`
        : '';
      const detailLine = [missedList, noDepartList].filter(Boolean).join(' ');

      setConfirmModal({
        visible: true,
        actionType: 'check_out',
        title: 'Incomplete Site Visits',
        message: 'Check out without completing all assigned sites?',
        subMessage: `${detailLine} Checking out now will automatically log the unvisited site(s) and send an alert to your administrator.`,
      });
      return;
    }

    // Requirement 10: NEVER disable Clock Out when scheduled shift ends.
    // Employees who are currently checked in must always be able to clock out (recording Late Checkout if past shift end).
    setConfirmModal({
      visible: true,
      actionType: 'check_out',
      title: null,
      message: 'Are you sure you want to proceed?',
      subMessage: null,
    });
  };

  const handleConfirmAction = async () => {
    const action = confirmModal.actionType;
    setConfirmModal(prev => ({ ...prev, visible: false }));
    if (action === 'check_in') {
      await handleCheckIn();
    } else {
      await handleCheckOut();
    }
  };

  const handleCheckIn = async () => {
    if (!employee) {
      Alert.alert('Error', 'Employee profile loading...');
      return;
    }

    if (!assignment || assignedSitesList.length === 0 || isAssignmentDatePassed(assignment)) {
      Alert.alert(
        'Check-In Blocked',
        'You have no active worksite assignment scheduled for today. Past shifts that have ended or were missed cannot be checked into.',
        [{ text: 'OK' }]
      );
      return;
    }

    const shiftEndCheck = isScheduledShiftEnded(resolveShift(assignment, employee));
    if (shiftEndCheck.ended) {
      Alert.alert(
        'Shift Already Ended',
        `Your scheduled shift (${resolveShift(assignment, employee)}) ended at ${shiftEndCheck.shiftEndStr}. You can no longer check in for today's shift.`,
        [{ text: 'OK' }]
      );
      return;
    }

    // Mobile field employees cannot check in without assigned worksites
    if (isMobileFieldWithoutSite(employee, assignment, site)) {
      Alert.alert(
        'Check-In Blocked',
        'You are registered as a Mobile Field Employee, but have no assigned worksite or patrol route. You cannot check in until an administrator assigns you at least one worksite.',
        [{ text: 'OK' }]
      );
      return;
    }

    setChecking(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Permission Denied', 'Location permission is required to check in.');
        setChecking(false);
        return;
      }

      // ── Anti-Spoofing & Security Checks Pipeline ──
      // Checks: Root/Jailbreak, VPN/Proxy, Mock GPS, Accuracy, Geofence (Fixed Site only), Speed/Consistency
      const sitesToCheck = assignedSitesList.length > 0 ? assignedSitesList.map(s => s.site) : site;
      const checkResult = await runPreAttendanceChecks({ employee, assignment, site: sitesToCheck, allSites: sitesData, action: 'time_in' });
      if (!checkResult.passed) {
        if (checkResult.failedCheck === 'geofence') {
          const isFieldEmployee = isMobileFieldEmployee(employee, assignment, assignedSitesList);

          if (!isFieldEmployee) {
            const lat = checkResult.report?.latitude || 0;
            const lng = checkResult.report?.longitude || 0;
            const matchedSite = checkResult.report?.matchedSite;
            const activeLoc = checkResult.report?.activeLocationAddress;
            Alert.alert(
              'Geofence Warning',
              'You are outside your assigned fixed worksite perimeter. Check-in registered with out-of-bounds flag.',
              [
                { text: 'Proceed', onPress: () => processCheckIn(lat, lng, false, matchedSite, activeLoc) },
                { text: 'Cancel', style: 'cancel' }
              ]
            );
            return;
          }
        }

        // Hard security enforcement: VPN, Mock GPS, Root Integrity, Speed Jumps
        setSecurityModal({
          visible: true,
          failedCheck: checkResult.failedCheck,
          reason: checkResult.reason,
        });
        return;
      }

      const { latitude, longitude, activeLocationAddress } = checkResult.report;
      const activeSite = checkResult.report?.matchedSite;
      await processCheckIn(latitude, longitude, true, activeSite, activeLocationAddress);
    } catch (err) {
      console.error(err);
      Alert.alert('Error', 'Failed to retrieve location or verify security.');
    } finally {
      setChecking(false);
    }
  };

  const processCheckIn = async (lat, lng, inFence, activeSite, activeLocationAddress) => {
    try {
      const scheduledShift = resolveShift(assignment, employee);
      const hasScheduledShift = scheduledShift && scheduledShift !== 'Unassigned' && scheduledShift !== 'No Shift Scheduled';
      const shiftToUse = hasScheduledShift ? scheduledShift : (assignment?.shift || employee?.shift || 'Flexible');

      let isLate = false;
      let lateInfo = { isLate: false, minutesLate: 0, shiftStartStr: '' };
      if (hasScheduledShift && shiftToUse !== 'Flexible') {
        lateInfo = checkLateCheckIn(shiftToUse, new Date(), 0);
        isLate = Boolean(lateInfo.isLate);
      }

      const statusText = isLate ? 'Late' : (inFence ? 'On Site' : 'Flagged');
      // Priority for site display:
      // 1. If employee's GPS matches a recognized worksite fence, display that worksite name
      // 2. If out of fence or in field, display the reverse-geocoded active physical location address
      // 3. Fallback to assigned site or Active Field Location
      const resolvedSiteName = activeSite?.name || (inFence ? (site?.name || assignment?.site) : (activeLocationAddress || site?.name || 'Active Field Location'));
      const activeAddressToSave = activeLocationAddress || activeSite?.address || site?.address || resolvedSiteName;
      const siteToUse = activeSite || site || {
        id: activeSite?.id || site?.id || 'Unknown',
        name: resolvedSiteName,
        siteName: resolvedSiteName,
        address: activeAddressToSave,
        latitude: lat,
        longitude: lng,
      };

      const companyId = employee?.companyId || assignment?.companyId || 'company_default';
      const shiftEndInfo = getShiftEndInfo(shiftToUse);

      const newAtt = {
        companyId,
        employee_id: employee.id,
        employeeId: employee.id,
        employeeUid: employee.uid || employee.id,
        employeeName: employee.name,
        email: employee.email || currentEmail,
        assignmentId: assignment?.originalId || assignment?.id || null,
        assignmentVersion: assignment?.assignmentVersion || assignment?.updatedAt || null,
        site_id: activeSite?.id || site?.id || null,
        siteName: resolvedSiteName,
        assignedSite: site?.name || assignment?.site || 'Unassigned Site',
        actualLocation: activeAddressToSave,
        locationAddress: activeAddressToSave,
        shift: shiftToUse,
        scheduledEnd: shiftEndInfo?.raw && shiftEndInfo.raw !== 'Flexible' ? shiftEndInfo.raw : null,
        date: serverTimestamp(),
        timeIn: serverTimestamp(),
        timeOut: null,
        status: statusText,
        isLate: isLate,
        late: isLate,
        minutesLate: isLate ? lateInfo.minutesLate : 0,
        anomalyFlag: isLate ? 'Late Check-In' : null,
        inFence: inFence,
        latitude: lat,
        longitude: lng
      };

      const attRef = await addDoc(collection(db, 'Attendance'), newAtt);
      const attId = attRef?.id || null;
      currentAttendanceIdRef.current = attId;
      // Mirror to lowercase 'attendance' using the EXACT SAME doc ID so checkout/delete stay in sync without duplicates
      if (attId) {
        await setDoc(doc(db, 'attendance', attId), { ...newAtt, id: attId, attendanceId: attId }, { merge: true }).catch(() => {});
      }

      // Confirm check-in to user immediately (explicitly notify if Late)
      const checkInTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
      if (isLate) {
        Alert.alert(
          'Late Check-In Recorded',
          `Recorded at ${checkInTimeStr} (${lateInfo.minutesLate} min${lateInfo.minutesLate === 1 ? '' : 's'} late — Shift started at ${lateInfo.shiftStartStr || 'scheduled time'}).`
        );
      } else {
        Alert.alert('Check In Successful', `Recorded at ${checkInTimeStr}`);
      }

      // Emit persistent Late Check-In notification for Web Admin & Mobile Notifications
      if (isLate) {
        addDoc(collection(db, 'notifications'), {
          companyId,
          title: `Late Check-In: ${employee.name}`,
          message: `${employee.name} checked in ${lateInfo.minutesLate} min${lateInfo.minutesLate === 1 ? '' : 's'} late at ${checkInTimeStr} (Scheduled start: ${lateInfo.shiftStartStr || 'Scheduled Shift'}) at ${resolvedSiteName}.`,
          type: 'Attendance',
          eventType: 'LATE_CHECK_IN',
          category: 'Attendance',
          severity: lateInfo.minutesLate >= 15 ? 'High' : 'Medium',
          employeeId: employee.id,
          employeeUid: auth.currentUser?.uid || employee.uid || employee.id,
          employeeName: employee.name,
          employeeEmail: employee.email || currentEmail,
          email: employee.email || currentEmail,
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
      }

      // Safely run secondary background logging and sync without risking false error alerts
      try {
        if (employee.id) {
          const hasAsg = Boolean((siteToUse || site || assignment) && (assignedSitesList.length > 0 || site || siteToUse));
          const hasSched = hasActiveShiftSchedule(assignment, employee);
          const targetStatus = (hasAsg && hasSched) ? 'On Duty' : 'Online';
          await updateDoc(doc(db, 'employees', employee.id), {
            status: targetStatus,
            lastCheckIn: serverTimestamp(),
            lastActive: Date.now(),
            isOnline: true,
          }).catch(() => {});
          presenceService.setCurrentStatus(targetStatus);
          presenceService.sendHeartbeat(true, targetStatus);
        }
      } catch (err) {
        console.warn('Check-in status update warning:', err);
      }

      try {
        await addDoc(collection(db, 'ActivityLogs'), {
          companyId,
          employee_id: employee.id,
          employeeName: employee.name,
          site_id: siteToUse?.id || site?.id || null,
          siteName: resolvedSiteName || siteToUse?.name || site?.name || assignment?.site || 'Assigned Worksite',
          action: 'Check In',
          type: 'Attendance',
          timestamp: serverTimestamp(),
          status: inFence ? 'Normal' : 'Warning'
        }).catch(() => {});
      } catch (err) {
        console.warn('Check-in ActivityLog warning:', err);
      }

      try {
        // 1. Start shift location monitoring & travel monitor (auto-stops when monitoring window ends)
        locationLogService.startPeriodicLogging({
          employee,
          site: siteToUse,
          assignment,
          assignedSitesList,
          attendanceId: attId,
        });

        // 2. Immediately capture and save current location in the Location Log
        await locationLogService.captureAndSaveCurrentLocation({
          employee,
          site: siteToUse,
          assignment,
          attendanceId: attId,
          trigger: 'check_in',
          coords: { latitude: lat, longitude: lng },
        });
      } catch (err) {
        console.warn('Check-in locationLogService warning:', err);
      }

      try {
        // Initialize session metadata (no automatic 30-min popup timer — Req 7 & 9)
        await schedulerStart({
          employee,
          assignment,
          attendanceId: attId,
        });
      } catch (err) {
        console.warn('Check-in scheduler warning:', err);
      }
    } catch (e) {
      console.error(e);
      Alert.alert('Error', 'Could not record check-in.');
    }
  };

  const handleCheckOut = async () => {
    if (!attendance || !attendance.id) {
      Alert.alert('Error', 'No active check-in record found for today.');
      return;
    }

    // Requirement 10: Always allow Clock Out for an active check-in, even past scheduled shift end.
    setChecking(true);
    try {
      const now = new Date();
      const companyId = employee?.companyId || assignment?.companyId || 'company_default';
      const scheduledShift = resolveShift(assignment, employee);
      const effectiveShift = (scheduledShift && scheduledShift !== 'Unassigned' && scheduledShift !== 'No Shift Scheduled')
        ? scheduledShift
        : (attendance?.shift && attendance.shift !== 'Unassigned' && attendance.shift !== 'Flexible' ? attendance.shift : null);

      const earlyInfo = (effectiveShift && effectiveShift !== 'Flexible')
        ? checkEarlyCheckout(effectiveShift, now, 15)
        : { isEarly: false, minutesEarly: 0, shiftEndStr: 'Flexible' };

      // Strict Requirement 10 Late Checkout detection: any clock-out past Scheduled End
      const endCheck = (effectiveShift && effectiveShift !== 'Flexible')
        ? isScheduledShiftEnded(effectiveShift, now)
        : { ended: false, shiftEndStr: attendance?.scheduledEnd || 'Flexible', shiftEndDt: null };
      const isAfterShiftEnd = Boolean(!earlyInfo.isEarly && endCheck.ended && endCheck.shiftEndDt);
      const minutesLateOut = isAfterShiftEnd
        ? Math.max(1, Math.round((now.getTime() - endCheck.shiftEndDt.getTime()) / 60000))
        : 0;
      const lateOutInfo = {
        isLateOut: isAfterShiftEnd,
        minutesLateOut,
        shiftEndStr: endCheck.shiftEndStr || attendance?.scheduledEnd || 'Flexible',
      };

      let curCoords = { latitude: attendance.latitude || null, longitude: attendance.longitude || null };
      try {
        const servicesOn = await Location.hasServicesEnabledAsync().catch(() => false);
        if (servicesOn) {
          const curLoc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          if (curLoc?.coords) {
            curCoords = { latitude: curLoc.coords.latitude, longitude: curLoc.coords.longitude };
          }
        }
      } catch (_) {}

      const finalAttendanceStatus = lateOutInfo.isLateOut ? 'Late Checkout' : 'Completed';

      // Evaluate verified site visits BEFORE stopping monitoring
      const empWtForAudit = (employee?.workType || employee?.employeeType || employee?.type || '').toString().toLowerCase();
      const isFieldForAudit = empWtForAudit.includes('mobile') || empWtForAudit.includes('field');
      const requiresSiteAudit = isFieldForAudit || assignedSitesList.length > 1;
      const visitAudit = travelMonitorService.getCompletionAudit(assignedSitesList);
      const hasIncompleteVisits = Boolean(requiresSiteAudit && visitAudit.hasIncompleteVisits);

      const checkoutPayload = {
        companyId,
        timeOut: serverTimestamp(),
        actualCheckOut: now.toISOString(),
        scheduledEnd: lateOutInfo.shiftEndStr !== 'Flexible' ? lateOutInfo.shiftEndStr : (attendance?.scheduledEnd || null),
        status: finalAttendanceStatus,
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

      await updateDoc(doc(db, 'Attendance', attendance.id), checkoutPayload);
      await setDoc(doc(db, 'attendance', attendance.id), checkoutPayload, { merge: true }).catch(() => {});

      // Automatically turn OFF all location tracking, GPS watchers & background monitoring immediately on Check-Out
      try {
        await schedulerStop().catch(() => {});
        currentAttendanceIdRef.current = null;
        await travelMonitorService.clearPersistedVisits(attendance.id).catch(() => {});
        await locationLogService.stopPeriodicLogging({
          checkedOut: true,
          shiftEndStr: lateOutInfo.shiftEndStr !== 'Flexible' ? lateOutInfo.shiftEndStr : null,
          employee,
          reason: 'checked_out',
        }).catch(() => {});
      } catch (_) {}

      if (hasIncompleteVisits) {
        const missedSummary = visitAudit.unvisitedSites.length > 0
          ? `Unvisited: ${visitAudit.unvisitedSites.join(', ')}`
          : `Incomplete: ${visitAudit.incompleteSites.join(', ')}`;
        Alert.alert(
          'Checked Out — Incomplete Site Visits',
          `Check-out recorded (${visitAudit.completedCount}/${visitAudit.totalAssigned} assigned sites completed).\n\n${missedSummary}\n\nThis has been logged and reported to your administrator. Location tracking has been turned off.`
        );
      } else if (earlyInfo.isEarly) {
        Alert.alert(
          'Early Check-Out Recorded',
          `You checked out ${earlyInfo.minutesEarly} min before your scheduled shift end (${earlyInfo.shiftEndStr}). Location tracking has been automatically turned off.`
        );
      } else if (lateOutInfo.isLateOut) {
        Alert.alert(
          'Late Checkout Recorded',
          `Scheduled End: ${lateOutInfo.shiftEndStr}\nActual Clock Out: ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })}\nStatus: Late Checkout (+${lateOutInfo.minutesLateOut}m)\n\nLocation tracking is turned off.`
        );
      } else {
        Alert.alert('Check Out Successful', 'Location tracking has been automatically turned off. Have a great day!');
      }

      try {
        if (employee.id) {
          const isFixed = !isMobileFieldEmployee(employee, assignment, assignedSitesList);
          const finalStatus = isFixed ? 'Online' : 'Completed';

          await updateDoc(doc(db, 'employees', employee.id), {
            status: finalStatus,
            attendanceStatus: finalAttendanceStatus,
            isLocationTrackingActive: false,
            locationTrackingStatus: 'Off (Checked Out)',
            locationTrackingReason: 'Location tracking automatically turned off after check-out',
            locationTrackingStoppedAt: now.toISOString(),
            locationUnavailableSince: null,
            speed: 0,
            lastCheckOut: Date.now(),
            lastCheckOutAssignmentId: assignment?.originalId || assignment?.id || null,
            lastCheckOutAssignmentVersion: assignment?.assignmentVersion || assignment?.updatedAt || null,
            lastActive: Date.now(),
            isOnline: true
          }).catch(() => {});
          presenceService.setCurrentStatus(finalStatus);
          presenceService.sendHeartbeat(true, finalStatus);
        }
      } catch (err) {
        console.warn('Check-out employee status warning:', err);
      }

      try {
        let anomalyDocId = null;
        const asgForSecurity = {
          ...(assignment || {}),
          companyId,
          id: assignment?.originalId || assignment?.id || null,
          siteId: site?.id || null,
          siteName: attendance.siteName || site?.name || assignment?.site || 'Scheduled Post',
          shift: effectiveShift || scheduledShift,
        };
        if (earlyInfo.isEarly) {
          const departureDesc = `You checked out early at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} before scheduled shift end (${earlyInfo.shiftEndStr}; ${earlyInfo.minutesEarly}m early departure).`;
          anomalyDocId = await writeSecurityEvent({
            eventType: 'EARLY_CHECKOUT',
            employee: {
              ...employee,
              companyId,
              id: employee.id,
              name: employee.name,
              email: employee.email || currentEmail,
              employeeType: employee.workType || employee.employeeType || 'Employee',
            },
            assignment: asgForSecurity,
            coords: curCoords,
            relatedAttendanceId: attendance.id,
            customDescription: departureDesc,
            extra: { details: `${earlyInfo.minutesEarly}m before ${earlyInfo.shiftEndStr}` },
          }).catch(() => null);
        } else if (lateOutInfo.isLateOut && lateOutInfo.minutesLateOut >= 15) {
          const overtimeDesc = `Late Checkout recorded at ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true })} (Scheduled End: ${lateOutInfo.shiftEndStr}; +${lateOutInfo.minutesLateOut}m).`;
          anomalyDocId = await writeSecurityEvent({
            eventType: 'OVERTIME_SHIFT_EXCEEDED',
            employee: {
              ...employee,
              companyId,
              id: employee.id,
              name: employee.name,
              email: employee.email || currentEmail,
              employeeType: employee.workType || employee.employeeType || 'Employee',
            },
            assignment: asgForSecurity,
            coords: curCoords,
            relatedAttendanceId: attendance.id,
            customDescription: overtimeDesc,
            extra: { details: `${lateOutInfo.minutesLateOut}m after ${lateOutInfo.shiftEndStr}` },
          }).catch(() => null);
        }

        // Requirements 4, 5 & 6: Log Incomplete Site Visits anomaly, Admin Notification & unvisited site report
        if (hasIncompleteVisits) {
          const incompleteDesc = `Employee ${employee.name || 'Employee'} checked out with incomplete site visits (${visitAudit.completedCount}/${visitAudit.totalAssigned} completed). ${visitAudit.unvisitedSites.length > 0 ? `Unvisited site(s): ${visitAudit.unvisitedSites.join(', ')}.` : ''}${visitAudit.arrivedNotDepartedSites.length > 0 ? ` Missing departure confirmation: ${visitAudit.arrivedNotDepartedSites.join(', ')}.` : ''}`.trim();
          await writeSecurityEvent({
            eventType: 'INCOMPLETE_SITE_VISITS',
            employee: {
              ...employee,
              companyId,
              id: employee.id,
              name: employee.name,
              email: employee.email || currentEmail,
              employeeType: employee.workType || employee.employeeType || 'Mobile Field Employee',
            },
            assignment: asgForSecurity,
            coords: curCoords,
            relatedAttendanceId: attendance.id,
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

        // Persist complete shift site-visit log to route_logs for reporting
        if (visitAudit.totalAssigned > 0) {
          await addDoc(collection(db, 'route_logs'), {
            companyId,
            attendanceId: attendance.id,
            assignmentId: asgForSecurity.id || null,
            employeeId: employee.id || null,
            employeeDocId: employee.id || null,
            employeeEmail: employee.email || currentEmail || null,
            employeeName: employee.name || 'Employee',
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

        await addDoc(collection(db, 'ActivityLogs'), {
          companyId,
          employee_id: employee.id,
          employeeName: employee.name,
          site_id: site?.id || null,
          siteName: attendance.siteName || site?.name || assignment?.site || 'Assigned Worksite',
          action: earlyInfo.isEarly
            ? 'Check Out (Early Departure)'
            : (lateOutInfo.isLateOut ? 'Check Out (Late Checkout)' : 'Check Out'),
          type: 'Attendance',
          anomalyId: anomalyDocId || null,
          timestamp: serverTimestamp(),
          status: (earlyInfo.isEarly || lateOutInfo.isLateOut) ? 'Warning' : 'Normal',
          details: earlyInfo.isEarly
            ? `Early departure: ${earlyInfo.minutesEarly}m before ${earlyInfo.shiftEndStr}`
            : (lateOutInfo.isLateOut ? `Late Checkout: +${lateOutInfo.minutesLateOut}m after ${lateOutInfo.shiftEndStr}` : 'Shift Completed')
        }).catch(() => {});
      } catch (err) {
        console.warn('Check-out activity/anomaly log warning:', err);
      }

    } catch (e) {
      console.error(e);
      Alert.alert('Error', 'Could not record check-out.');
    } finally {
      setChecking(false);
    }
  };

  const handleUploadPhoto = async () => {
    if (!employee) return;
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission Required', 'Camera access is required to capture site updates.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        quality: 0.5,
        base64: true,
      });

      if (!result.canceled) {
        setUploadingPhoto(true);
        const base64Img = `data:image/jpeg;base64,${result.assets[0].base64}`;

        await addDoc(collection(db, 'ActivityLogs'), {
          employee_id: employee.id,
          employeeName: employee.name,
          site_id: site?.id || 'Unknown',
          siteName: site?.name || assignment?.site || 'Unknown',
          action: 'Uploaded Site Photo',
          type: 'Site Update',
          photo: base64Img,
          timestamp: serverTimestamp(),
          status: 'Info'
        });

        Alert.alert('Success', 'Photo uploaded and logged successfully!');
      }
    } catch (error) {
      console.error(error);
      Alert.alert('Error', 'Failed to upload photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color="#4F46E5" />
      </View>
    );
  }

  const isCheckedIn = Boolean(
    attendance?.timeIn || attendance?.checkIn || attendance?.check_in
  );
  const isCheckedOut = Boolean(
    isCheckedIn && (
      attendance?.timeOut ||
      attendance?.checkOut ||
      attendance?.check_out ||
      attendance?.status === 'Completed' ||
      attendance?.status === 'Late Checkout'
    )
  );

  const hasSchedule = hasActiveShiftSchedule(assignment, employee);
  const hasActiveAssignment = hasActiveSiteAssignment(assignment, employee) && (assignedSitesList.length > 0 || site);
  const shiftEndStatus = isScheduledShiftEnded(resolveShift(assignment, employee));
  const isShiftEndedNow = hasSchedule && shiftEndStatus.ended;

  const isFixed = !isMobileFieldEmployee(employee, assignment, assignedSitesList);

  // Deterministic, blink-free status derived from active attendance state
  // (never oscillates with raw Firestore employee.status heartbeat updates)
  let displayStatus;
  if (isCheckedIn && !isCheckedOut) {
    displayStatus = (hasActiveAssignment && hasSchedule) ? 'On Duty' : 'Online';
  } else if (!isFixed && isCheckedOut) {
    displayStatus = 'Completed';
  } else {
    displayStatus = 'Online';
  }
  const statusColor = (displayStatus === 'On Duty' || displayStatus === 'On Site') ? '#10B981' : (displayStatus === 'Online' ? '#0284C7' : '#F59E0B');

  const effectiveTimeIn = attendance?.timeIn || attendance?.checkIn || attendance?.check_in;
  const effectiveTimeOut = attendance?.timeOut || attendance?.checkOut || attendance?.check_out;

  const timeInStr = formatTimeDisplay(effectiveTimeIn);
  const timeOutStr = formatTimeDisplay(effectiveTimeOut);

  const getGreeting = () => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good Morning,';
    if (hour < 18) return 'Good Afternoon,';
    return 'Good Evening,';
  };

  const now = new Date();
  const currentMonthRecords = allAttendance.filter(r => {
    const rawD = r.date || r.timeIn || r.timestamp || r.createdAt;
    if (!rawD) return false;
    const d = parseDate(rawD);
    if (!d) return false;
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  });

  const empShift = resolveShift(assignment, employee);
  const { daysWorked, flaggedCount, monthlyRate } = calculateMonthlyAttendanceMetrics(currentMonthRecords, empShift);

  return (
    <View style={styles.container}>
      {/* ── Fixed Header Banner ── */}
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        {/* Top Row: Live Company Logo on Left, Action Nav Icons on Right */}
        <View style={styles.headerTopRow}>
          {companyBranding?.logoUrl ? (
            <View style={{ backgroundColor: 'rgba(255,255,255,0.96)', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, maxWidth: 165, justifyContent: 'center' }}>
              <Image
                source={{ uri: companyBranding.logoUrl }}
                style={{ width: 112, height: 28 }}
                resizeMode="contain"
              />
            </View>
          ) : (
            <Image
              source={require('../../assets/logo.png')}
              style={styles.headerLogo}
              resizeMode="contain"
            />
          )}
          <View style={styles.actionNavGroup}>
            {/* Requirement 7C: Grayed out & disabled once registered; Admin verification requests still open anytime */}
            <TouchableOpacity
              style={[
                styles.notifBtn,
                isFaceRegistered && !pendingVerificationReq && { opacity: 0.38, backgroundColor: 'rgba(148, 163, 184, 0.25)' },
              ]}
              disabled={isFaceRegistered && !pendingVerificationReq}
              onPress={() => {
                if (pendingVerificationReq) {
                  setFacialModalMode('verify');
                  setFacialTriggerType('admin_request');
                  setShowFacialModal(true);
                  return;
                }
                if (isFaceRegistered) return;
                setFacialModalMode('register');
                setFacialTriggerType('registration');
                setShowFacialModal(true);
              }}
            >
              <Image
                source={require('../../assets/identify.png')}
                style={[styles.identifyIcon, isFaceRegistered && !pendingVerificationReq && { tintColor: '#CBD5E1' }]}
                resizeMode="contain"
              />
            </TouchableOpacity>
            <TouchableOpacity style={styles.notifBtn} onPress={() => navigation.navigate('SecurityStatus')}>
              <Ionicons name="shield-checkmark-outline" size={22} color="white" />
            </TouchableOpacity>
            <TouchableOpacity style={styles.notifBtn} onPress={handleOpenAnomalyAlerts}>
              <Ionicons name="warning-outline" size={22} color="white" />
              {unresolvedAnomalyCount > 0 && (
                <View style={styles.navBadge}>
                  <Text style={styles.navBadgeText}>
                    {unresolvedAnomalyCount > 9 ? '9+' : unresolvedAnomalyCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity style={styles.notifBtn} onPress={() => navigation.navigate('Notifications', { employee, assignment, assignedSitesList, user: propUser })}>
              <Ionicons name="notifications-outline" size={22} color="white" />
              {unreadNotifCount > 0 && (
                <View style={styles.navBadge}>
                  <Text style={styles.navBadgeText}>
                    {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                  </Text>
                </View>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* Row 2: Greeting & Employee Name on Left, Weather Forecast on Right */}
        <View style={styles.headerGreetingRow}>
          <View style={styles.greetingLeftCol}>
            <Text style={styles.greeting}>{getGreeting()}</Text>
            <View style={styles.nameRow}>
              <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">{displayName}</Text>
              <Image source={require('../../assets/wave.png')} style={styles.waveIcon} />
            </View>
          </View>

          {weather && (
            <View style={styles.modernWeatherBox}>
              <View style={styles.weatherIconTempRow}>
                <Ionicons name={weather.icon || 'partly-sunny-outline'} size={17} color="#FDE047" />
                <Text style={styles.modernWeatherTemp}>{weather.temp}</Text>
                {(() => {
                  const rawCond = (weather.condition || '')
                    .replace(/overcast/gi, '')
                    .replace(/^[•\s-]+|[•\s-]+$/g, '')
                    .trim();
                  return rawCond ? (
                    <Text style={styles.modernWeatherConditionInline} numberOfLines={1}>
                      • {rawCond}
                    </Text>
                  ) : null;
                })()}
              </View>
              {weather.location ? (
                <View style={styles.weatherLocationRow}>
                  <Ionicons name="location-sharp" size={11} color="#C7D2FE" />
                  <Text style={styles.modernWeatherLocation} numberOfLines={1}>
                    {weather.location}
                  </Text>
                </View>
              ) : null}
            </View>
          )}
        </View>

        {/* Offline Sync Banner Indicator */}
        {pendingSyncCount > 0 && (
          <TouchableOpacity
            style={styles.offlineBanner}
            disabled={isSyncing}
            onPress={async () => {
              setIsSyncing(true);
              try {
                const res = await syncOfflineRecords();
                const newRemaining = res.remaining;
                setPendingSyncCount(newRemaining);
                if (res.synced > 0) {
                  Alert.alert(
                    'Offline Sync Complete',
                    `Successfully pushed ${res.synced} offline record(s) to the server!`
                  );
                } else if (newRemaining > 0) {
                  Alert.alert(
                    'Offline Records Pending',
                    `Could not push ${newRemaining} record(s) right now. Would you like to keep retrying or clear the pending records?`,
                    [
                      { text: 'Keep Retrying', style: 'cancel' },
                      {
                        text: 'Clear Records',
                        style: 'destructive',
                        onPress: async () => {
                          await clearOfflineQueue();
                          setPendingSyncCount(0);
                        }
                      }
                    ]
                  );
                } else {
                  Alert.alert('Offline Sync', 'All offline records are up to date!');
                }
              } catch (e) {
                Alert.alert('Sync Error', 'An error occurred during sync. Tap again or clear queue.');
              } finally {
                setIsSyncing(false);
              }
            }}
          >
            {isSyncing ? (
              <ActivityIndicator size="small" color="#B45309" style={{ marginRight: 6 }} />
            ) : (
              <Ionicons name="cloud-upload-outline" size={16} color="#B45309" />
            )}
            <Text style={styles.offlineText}>
              {isSyncing ? 'Syncing offline records to server...' : `${pendingSyncCount} offline record(s) pending sync • Tap to push`}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* ── Scrollable Body Content ── */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollBody}
      >
        {/* Requirement 11: Location Disabled Warning Banner */}
        {isCheckedIn && !isCheckedOut && monitoringStatus?.locationUnavailable && (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => promptEnableDeviceLocation(
              String(monitoringStatus?.reason || '').toLowerCase().includes('permission')
                ? 'permission_denied'
                : 'services_off'
            )}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: '#FEF2F2',
              borderWidth: 1,
              borderColor: '#FCA5A5',
              borderRadius: 14,
              padding: 12,
              marginBottom: 12,
              gap: 10
            }}
          >
            <Ionicons name="location-outline" size={22} color="#DC2626" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#991B1B' }}>Location Tracking Unavailable</Text>
              <Text style={{ fontSize: 11.5, color: '#B91C1C', marginTop: 2, lineHeight: 16 }}>
                {monitoringStatus.message || LOCATION_UNAVAILABLE_MESSAGE}
              </Text>
            </View>
            <View style={{ backgroundColor: '#DC2626', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Turn On</Text>
            </View>
          </TouchableOpacity>
        )}

        {/* Requirement 10: Automatic Location Tracking Off at Shift End (Clock Out Remains Active) */}
        {isCheckedIn && !isCheckedOut && (monitoringStatus?.monitoringEnded || isShiftEndedNow) && (
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: '#EFF6FF',
            borderWidth: 1,
            borderColor: '#BFDBFE',
            borderRadius: 14,
            padding: 12,
            marginBottom: 12,
            gap: 10
          }}>
            <Ionicons name="power-outline" size={20} color="#1D4ED8" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#1E3A8A' }}>Location Tracking Automatically Turned Off</Text>
              <Text style={{ fontSize: 11, color: '#1E40AF', marginTop: 2 }}>
                Shift ended at {shiftEndStatus.shiftEndStr}. GPS tracking has stopped automatically. Tap Check Out below to record your Late Checkout.
              </Text>
            </View>
          </View>
        )}

        {/* Automatic Location Tracking Off Notice after Check-Out */}
        {isCheckedOut && (
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            backgroundColor: '#F0FDF4',
            borderWidth: 1,
            borderColor: '#BBF7D0',
            borderRadius: 14,
            padding: 12,
            marginBottom: 12,
            gap: 10
          }}>
            <Ionicons name="power-outline" size={20} color="#15803D" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#166534' }}>Location Tracking Off</Text>
              <Text style={{ fontSize: 11, color: '#15803D', marginTop: 2 }}>
                You have checked out for today — GPS location tracking has automatically turned off.
              </Text>
            </View>
          </View>
        )}

        {/* Requirement 7 & 9: Pending Admin Verification Request Banner (safe when driving) */}
        {pendingVerificationReq && (
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: deferredWhileDriving ? '#FEF3C7' : '#EEF2FF',
              borderWidth: 1,
              borderColor: deferredWhileDriving ? '#F59E0B' : '#818CF8',
              borderRadius: 14,
              padding: 12,
              marginBottom: 12,
              gap: 10
            }}
            onPress={() => {
              if (isEmployeeDriving(locationLogService.getCurrentSpeedMs())) {
                Alert.alert(
                  'Safety First',
                  'Please pull over and come to a complete stop before completing facial verification.'
                );
                return;
              }
              setFacialModalMode('verify');
              setFacialTriggerType('admin_request');
              setShowFacialModal(true);
            }}
            activeOpacity={0.85}
          >
            <Ionicons name={deferredWhileDriving ? 'car-outline' : 'scan-circle'} size={22} color={deferredWhileDriving ? '#B45309' : '#4F46E5'} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: deferredWhileDriving ? '#92400E' : '#312E81' }}>
                {deferredWhileDriving ? 'Verification Requested — Pull Over Safely' : 'Admin Requested Facial Verification'}
              </Text>
              <Text style={{ fontSize: 11, color: deferredWhileDriving ? '#B45309' : '#4338CA', marginTop: 2 }}>
                {deferredWhileDriving
                  ? 'Deferred while driving. Tap once safely parked to complete verification.'
                  : 'Tap here to complete your requested selfie verification.'}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={deferredWhileDriving ? '#B45309' : '#4F46E5'} />
          </TouchableOpacity>
        )}

        {/* Requirement 8: First-Time Face Registration Banner */}
        {employee?.id && !employee?.faceRegistered && (
          <TouchableOpacity
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: '#F5F3FF',
              borderWidth: 1,
              borderColor: '#C4B5FD',
              borderRadius: 14,
              padding: 12,
              marginBottom: 12,
              gap: 10
            }}
            onPress={() => {
              setFacialModalMode('register');
              setFacialTriggerType('registration');
              setShowFacialModal(true);
            }}
            activeOpacity={0.85}
          >
            <Ionicons name="person-add-outline" size={20} color="#6D28D9" />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#4C1D95' }}>Face Registration Required</Text>
              <Text style={{ fontSize: 11, color: '#6D28D9', marginTop: 2 }}>
                Register your face reference now so you can verify your identity when requested.
              </Text>
            </View>
            <View style={{ backgroundColor: '#6D28D9', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Register</Text>
            </View>
          </TouchableOpacity>
        )}

        {/* Requirement 14: Live Off-Site Travel Time Status Card */}
        {travelStatus?.active && (travelStatus.travelStatus === 'In Transit' || travelStatus.travelStatus === 'Exceeded') && (
          <View style={{
            backgroundColor: travelStatus.travelStatus === 'Exceeded' ? '#FEF2F2' : '#EEF2FF',
            borderWidth: 1,
            borderColor: travelStatus.travelStatus === 'Exceeded' ? '#FCA5A5' : '#C7D2FE',
            borderRadius: 14,
            padding: 12,
            marginBottom: 12,
          }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons
                  name="navigate-circle-outline"
                  size={18}
                  color={travelStatus.travelStatus === 'Exceeded' ? '#DC2626' : '#4F46E5'}
                />
                <Text style={{ fontSize: 12.5, fontWeight: '700', color: travelStatus.travelStatus === 'Exceeded' ? '#991B1B' : '#312E81' }}>
                  {travelStatus.travelStatus === 'Exceeded' ? 'Travel Time Exceeded' : 'In Transit to Destination'}
                </Text>
              </View>
              <Text style={{ fontSize: 11, fontWeight: '700', color: travelStatus.travelStatus === 'Exceeded' ? '#DC2626' : '#4338CA' }}>
                {travelStatus.elapsedMinutes}m / {travelStatus.allowedWindowMinutes}m
              </Text>
            </View>
            <Text style={{ fontSize: 11.5, color: '#334155' }}>
              {travelStatus.previousDestination || 'Origin'} → <Text style={{ fontWeight: '700' }}>{travelStatus.nextDestination}</Text>
            </Text>
            {travelStatus.expectedArrivalTime && (
              <Text style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                ETA: {formatTimeDisplay(travelStatus.expectedArrivalTime)} (Route time: {travelStatus.estimatedTravelMinutes}m)
              </Text>
            )}
          </View>
        )}

        {/* Dynamic Status & Check-In Card */}
        <View style={styles.statusCard}>
          <View style={styles.statusRow}>
            <View style={styles.statusIndicator}>
              <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
              <Text style={styles.statusText}>
                Status: <Text style={{ fontWeight: '700', color: statusColor }}>{displayStatus}</Text>
              </Text>
            </View>
            <View style={[styles.shiftBadge, (!assignment || assignedSitesList.length === 0) && { backgroundColor: '#F3F4F6' }]}>
              <Text style={[styles.shiftText, (!assignment || assignedSitesList.length === 0) && { color: '#6B7280' }]}>
                {assignment && assignedSitesList.length > 0 ? resolveShift(assignment, employee) : 'No Shift Scheduled'}
              </Text>
            </View>
          </View>

          {/* Location / Site Info Rows (Supports Multiple Assigned Locations + Mark Arrived / Mark Departure) */}
          {assignedSitesList && assignedSitesList.length > 0 ? (
            <View style={{ marginBottom: 14, gap: 10 }}>
              {assignedSitesList.map((siteItem, idx) => {
                const siteKey = normalizeSiteKey(siteItem.siteName || siteItem.site?.name || siteItem.id);
                const visitInfo = travelStatus?.siteVisits?.[siteKey] || null;
                const visitState = visitInfo?.status || 'Pending'; // 'Pending' | 'Arrived' | 'Completed'
                const isSiteBusy = siteActionLoading === siteKey;
                const rowBg = visitState === 'Completed'
                  ? '#F0FDF4'
                  : visitState === 'Arrived'
                    ? '#FFFBEB'
                    : '#F9FAFB';
                const rowBorder = visitState === 'Completed'
                  ? '#BBF7D0'
                  : visitState === 'Arrived'
                    ? '#FDE68A'
                    : '#F1F5F9';

                return (
                  <View
                    key={siteItem.id || `home_site_${idx}`}
                    style={{
                      backgroundColor: rowBg,
                      borderWidth: 1,
                      borderColor: rowBorder,
                      borderRadius: 12,
                      padding: 10,
                    }}
                  >
                    <TouchableOpacity
                      style={{ flexDirection: 'row', alignItems: 'center' }}
                      onPress={() => navigation.navigate('Map', { assignment: siteItem.assignment, site: siteItem.site })}
                      activeOpacity={0.8}
                    >
                      <Ionicons
                        name={visitState === 'Completed' ? 'checkmark-circle' : 'location-sharp'}
                        size={18}
                        color={visitState === 'Completed' ? '#16A34A' : (visitState === 'Arrived' ? '#D97706' : '#4F46E5')}
                      />
                      <View style={{ flex: 1, marginLeft: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <Text style={styles.siteName}>
                            {siteItem.siteName}
                          </Text>
                          {assignedSitesList.length > 1 && (
                            <View style={{ backgroundColor: idx === 0 && siteItem.distanceMeters != null ? '#DCFCE7' : '#EEF2FF', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                              <Text style={{ fontSize: 9, fontWeight: '700', color: idx === 0 && siteItem.distanceMeters != null ? '#166534' : '#4F46E5' }}>
                                {siteItem.distanceMeters != null
                                  ? `${idx === 0 ? 'Nearest • ' : ''}${siteItem.distanceMeters >= 1000 ? `${(siteItem.distanceMeters / 1000).toFixed(1)} km` : `${siteItem.distanceMeters}m`}`
                                  : `Site ${idx + 1}`}
                              </Text>
                            </View>
                          )}
                          {isCheckedIn && !isCheckedOut && visitState === 'Arrived' && (
                            <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                              <Text style={{ fontSize: 9, fontWeight: '700', color: '#B45309' }}>
                                Arrived {formatTimeDisplay(visitInfo?.arrivedAt)}
                              </Text>
                            </View>
                          )}
                          {isCheckedIn && !isCheckedOut && visitState === 'Completed' && (
                            <View style={{ backgroundColor: '#DCFCE7', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                              <Text style={{ fontSize: 9, fontWeight: '700', color: '#15803D' }}>Visited</Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.siteAddress} numberOfLines={2}>
                          {siteItem.address || 'GPS Live Monitoring Active • Tap to Navigate'}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color="#9CA3AF" />
                    </TouchableOpacity>

                    {/* Geofence-Validated Mark Arrived / Mark Departure Button inside top Status Card */}
                    {isCheckedIn && !isCheckedOut && (
                      <View style={{ marginTop: 9 }}>
                        {visitState === 'Completed' ? (
                          <View style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 6,
                            backgroundColor: '#DCFCE7',
                            paddingVertical: 8,
                            paddingHorizontal: 10,
                            borderRadius: 10,
                          }}>
                            <Ionicons name="checkmark-circle" size={15} color="#15803D" />
                            <Text style={{ fontSize: 12, fontWeight: '700', color: '#15803D' }}>
                              Completed • {formatTimeDisplay(visitInfo?.arrivedAt)} – {formatTimeDisplay(visitInfo?.departedAt)}
                            </Text>
                          </View>
                        ) : visitState === 'Arrived' ? (
                          <TouchableOpacity
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                              backgroundColor: '#D97706',
                              paddingVertical: 9,
                              paddingHorizontal: 12,
                              borderRadius: 10,
                              opacity: isSiteBusy ? 0.7 : 1,
                            }}
                            onPress={() => handleSiteVisitAction('depart', siteItem)}
                            disabled={Boolean(siteActionLoading)}
                            activeOpacity={0.85}
                          >
                            {isSiteBusy ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : (
                              <>
                                <Ionicons name="exit-outline" size={16} color="#FFFFFF" />
                                <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>
                                  Mark Departure
                                </Text>
                              </>
                            )}
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 6,
                              backgroundColor: '#059669',
                              paddingVertical: 9,
                              paddingHorizontal: 12,
                              borderRadius: 10,
                              opacity: isSiteBusy ? 0.7 : 1,
                            }}
                            onPress={() => handleSiteVisitAction('arrive', siteItem)}
                            disabled={Boolean(siteActionLoading)}
                            activeOpacity={0.85}
                          >
                            {isSiteBusy ? (
                              <ActivityIndicator size="small" color="#FFFFFF" />
                            ) : (
                              <>
                                <Ionicons name="location" size={16} color="#FFFFFF" />
                                <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>
                                  Mark Arrived
                                </Text>
                              </>
                            )}
                          </TouchableOpacity>
                        )}
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          ) : (
            <TouchableOpacity
              style={styles.siteInfoContainer}
              onPress={() => assignment && navigation.navigate('Map', { assignment, site })}
              activeOpacity={0.8}
            >
              <Ionicons name="location-sharp" size={18} color="#9CA3AF" />
              <View style={{ flex: 1, marginLeft: 8 }}>
                <Text style={styles.siteName}>No Active Site Assignment</Text>
                <Text style={styles.siteAddress}>No active worksite assigned for today</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color="#9CA3AF" />
            </TouchableOpacity>
          )}

          {/* Warning Banner if No Active Shift Today */}
          {(!assignment || assignedSitesList.length === 0) && (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: '#FEF2F2',
              borderWidth: 1,
              borderColor: '#FCA5A5',
              borderRadius: 12,
              padding: 12,
              marginBottom: 12,
              gap: 8
            }}>
              <Ionicons name="alert-circle" size={20} color="#DC2626" />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#991B1B' }}>Check-In & Check-Out Locked</Text>
                <Text style={{ fontSize: 11, color: '#B91C1C', marginTop: 2 }}>
                  You have no active worksite assignment for today. Shifts whose date has passed or are missed/completed are automatically removed.
                </Text>
              </View>
            </View>
          )}

          {/* Warning Banner if Mobile Field Employee has no assigned site */}
          {assignment && assignedSitesList.length > 0 && isMobileFieldWithoutSite(employee, assignment, site) && (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              backgroundColor: '#FEF2F2',
              borderWidth: 1,
              borderColor: '#FCA5A5',
              borderRadius: 12,
              padding: 12,
              marginBottom: 12,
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

          {/* Attendance Action Buttons */}
          <View style={styles.actionRow}>
            {(isCheckedIn && !isCheckedOut) ? (
              <TouchableOpacity
                style={[
                  styles.checkOutBtn,
                  checking && { opacity: 0.6, backgroundColor: '#94A3B8' }
                ]}
                onPress={requestCheckOut}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="#fff" /> : (
                  <>
                    <Ionicons name="log-out-outline" size={20} color="white" />
                    <Text style={styles.btnText}>
                      {isShiftEndedNow ? 'Check Out (Late)' : 'Check Out'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
            ) : (!assignment || assignedSitesList.length === 0 || !hasSchedule) ? (
              <TouchableOpacity
                style={[styles.checkInBtn, { opacity: 0.6, backgroundColor: '#94A3B8' }]}
                onPress={() => {
                  Alert.alert(
                    'No Shift Scheduled',
                    'You do not have an active worksite shift scheduled for today. Attendance check-in and check-out cannot be recorded without a scheduled shift.'
                  );
                }}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="#fff" /> : (
                  <>
                    <Ionicons name="lock-closed-outline" size={20} color="white" />
                    <Text style={styles.btnText}>No Shift Scheduled</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : (!isCheckedIn && isShiftEndedNow) ? (
              <TouchableOpacity
                style={[styles.checkInBtn, { opacity: 0.6, backgroundColor: '#94A3B8' }]}
                onPress={() => {
                  Alert.alert(
                    'Shift Already Ended',
                    `Your scheduled shift (${resolveShift(assignment, employee)}) ended at ${shiftEndStatus.shiftEndStr}. Check-in is closed for today.`
                  );
                }}
                disabled={checking}
              >
                {checking ? <ActivityIndicator color="#fff" /> : (
                  <>
                    <Ionicons name="lock-closed-outline" size={20} color="white" />
                    <Text style={styles.btnText}>Shift Ended ({shiftEndStatus.shiftEndStr})</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : !isCheckedIn ? (
              <TouchableOpacity
                style={[
                  styles.checkInBtn, 
                  (checking || isAssignmentDatePassed(assignment) || isMobileFieldWithoutSite(employee, assignment, site)) && { 
                    opacity: 0.6, 
                    backgroundColor: '#94A3B8' 
                  }
                ]}
                onPress={requestCheckIn}
                disabled={checking || isAssignmentDatePassed(assignment)}
              >
                {checking ? <ActivityIndicator color="#fff" /> : (
                  <>
                    <Ionicons name="log-in-outline" size={20} color="white" />
                    <Text style={styles.btnText}>Check In</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={[
                  styles.checkOutBtn, 
                  { opacity: 0.6, backgroundColor: '#94A3B8' }
                ]}
                disabled={true}
              >
                <Ionicons name="checkmark-circle-outline" size={20} color="white" />
                <Text style={styles.btnText}>
                  {attendance?.status === 'Late Checkout' ? 'Late Checkout Recorded' : 'Shift Completed'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* ── Delay & Incident Reporting Quick Action Card ── */}
        <TouchableOpacity
          style={styles.reportActionCard}
          onPress={() => setShowDelayModal(true)}
          activeOpacity={0.8}
        >
          <View style={styles.reportIconBg}>
            <Ionicons name="warning" size={22} color="#EF4444" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.reportCardTitle}>Submit Delay or Incident Report</Text>
            <Text style={styles.reportCardSub}>Report traffic, breakdowns, accidents & field incidents with photo proof</Text>
          </View>
          <View style={styles.reportArrowBg}>
            <Ionicons name="chevron-forward" size={16} color="#EF4444" />
          </View>
        </TouchableOpacity>


        {/* ── Assigned Worksites (Rendered as Separate Cards) ── */}
        {assignedSitesList && assignedSitesList.length > 0 ? (
          <View style={{ marginBottom: 4 }}>
            {assignedSitesList.length > 1 && (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, paddingHorizontal: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="business" size={17} color="#4F46E5" />
                  <Text style={{ fontSize: 15, fontWeight: '800', color: '#111827' }}>
                    Assigned Worksites ({assignedSitesList.length})
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  {isCheckedIn && !isCheckedOut && (
                    <View style={{
                      backgroundColor: travelStatus?.allCompleted ? '#DCFCE7' : '#FEF3C7',
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 12,
                    }}>
                      <Text style={{
                        fontSize: 11,
                        fontWeight: '700',
                        color: travelStatus?.allCompleted ? '#166534' : '#92400E',
                      }}>
                        {travelStatus?.completedCount || 0}/{assignedSitesList.length} Completed
                      </Text>
                    </View>
                  )}
                  <View style={{ backgroundColor: '#EEF2FF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 }}>
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#4F46E5' }}>Mobile Field</Text>
                  </View>
                </View>
              </View>
            )}

            {assignedSitesList.map((siteItem, idx) => {
              const isMultiple = assignedSitesList.length > 1;
              const siteKey = normalizeSiteKey(siteItem.siteName || siteItem.site?.name || siteItem.id);
              const visitInfo = travelStatus?.siteVisits?.[siteKey] || null;
              const visitState = visitInfo?.status || 'Pending'; // 'Pending' | 'Arrived' | 'Completed'
              const isSiteBusy = siteActionLoading === siteKey;
              return (
                <View key={siteItem.id || `asg_${idx}`} style={[styles.asgBentoCard, idx > 0 && { marginTop: 4 }]}>
                  <View style={styles.asgBentoHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, paddingRight: 8 }}>
                      <View style={[
                        styles.asgIconBg,
                        visitState === 'Completed'
                          ? { backgroundColor: '#DCFCE7' }
                          : visitState === 'Arrived'
                            ? { backgroundColor: '#FEF3C7' }
                            : isMultiple && { backgroundColor: '#F5F3FF' }
                      ]}>
                        <Ionicons
                          name={visitState === 'Completed' ? 'checkmark-circle' : (visitState === 'Arrived' ? 'location' : (isMultiple ? 'business' : 'briefcase'))}
                          size={18}
                          color={visitState === 'Completed' ? '#16A34A' : (visitState === 'Arrived' ? '#D97706' : (isMultiple ? '#7C3AED' : '#4F46E5'))}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={styles.asgBentoLabel}>
                            {isMultiple ? `Assigned Worksite ${idx + 1}` : 'Active Site Assignment'}
                          </Text>
                          {isMultiple && (
                            <View style={{ backgroundColor: '#EDE9FE', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                              <Text style={{ fontSize: 10, fontWeight: '700', color: '#6D28D9' }}>Site {idx + 1}</Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.asgBentoTitle} numberOfLines={1}>{siteItem.siteName}</Text>
                      </View>
                    </View>
                    <View style={[
                      styles.asgStatusBadge,
                      visitState === 'Completed'
                        ? { backgroundColor: '#DCFCE7' }
                        : visitState === 'Arrived'
                          ? { backgroundColor: '#FEF3C7' }
                          : null
                    ]}>
                      <Text style={[
                        styles.asgStatusText,
                        visitState === 'Completed'
                          ? { color: '#166534' }
                          : visitState === 'Arrived'
                            ? { color: '#92400E' }
                            : null
                      ]}>
                        {visitState === 'Completed' ? 'Completed' : (visitState === 'Arrived' ? 'On Site' : (siteItem.status || 'Active'))}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.asgDetailsGrid}>
                    <View style={styles.asgDetailRow}>
                      <Ionicons name="location-outline" size={15} color="#6B7280" />
                      <Text style={[styles.asgDetailText, { flex: 1 }]} numberOfLines={2}>
                        Address: <Text style={styles.asgDetailBold}>{siteItem.address || '—'}</Text>
                      </Text>
                    </View>

                    {isFixed ? (
                      <>
                        <View style={styles.asgDetailRow}>
                          <Ionicons name="time-outline" size={15} color="#4F46E5" />
                          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Text style={styles.asgDetailText}>
                              Shift Time Schedule & Working Hours:{' '}
                              <Text style={styles.asgDetailBold}>{siteItem.shiftSchedule || siteItem.shift || '—'}</Text>
                            </Text>
                            {siteItem.workingHours ? (
                              <View style={{ backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                                <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#1E5ADB' }}>
                                  ⏱️ {siteItem.workingHours} / shift
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </View>

                        <View style={styles.asgDetailRow}>
                          <Ionicons name="alarm-outline" size={15} color="#10B981" />
                          <Text style={[styles.asgDetailText, { flex: 1 }]}>
                            Shift Start Time: <Text style={styles.asgDetailBold}>{siteItem.shiftStartTime || '08:00 AM'}</Text>
                            {siteItem.shiftEndTime ? (
                              <Text style={styles.asgDetailText}>
                                {'  •  '}End: <Text style={styles.asgDetailBold}>{siteItem.shiftEndTime}</Text>
                              </Text>
                            ) : null}
                          </Text>
                        </View>

                        <View style={[styles.asgDetailRow, { alignItems: 'flex-start' }]}>
                          <Ionicons name="calendar-outline" size={15} color="#4F46E5" style={{ marginTop: 2 }} />
                          <View style={{ flex: 1 }}>
                            <Text style={styles.asgDetailText}>
                              Scheduled Working Days:{' '}
                              <Text style={styles.asgDetailBold}>{siteItem.scheduledWorkingDays || 'Mon, Tue, Wed, Thu, Fri'}</Text>
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => {
                                const activeDays = Array.isArray(siteItem.workDays) ? siteItem.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
                                const isActiveDay = activeDays.some(d => String(d).toLowerCase().startsWith(day.toLowerCase()));
                                return (
                                  <View
                                    key={day}
                                    style={{
                                      paddingHorizontal: 7,
                                      paddingVertical: 3,
                                      borderRadius: 6,
                                      backgroundColor: isActiveDay ? '#1E5ADB' : '#FFFFFF',
                                      borderWidth: 1,
                                      borderColor: isActiveDay ? '#1E5ADB' : '#E2E8F0',
                                    }}
                                  >
                                    <Text style={{ fontSize: 10, fontWeight: '700', color: isActiveDay ? '#FFFFFF' : '#64748B' }}>
                                      {day}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                          </View>
                        </View>
                      </>
                    ) : (
                      <>
                        <View style={styles.asgDetailRow}>
                          <Ionicons name="radio-outline" size={15} color="#4F46E5" />
                          <Text style={styles.asgDetailText}>
                            Perimeter: <Text style={styles.asgDetailBold}>{siteItem.radius}m Geofence Radius</Text>
                          </Text>
                        </View>
                        <View style={styles.asgDetailRow}>
                          <Ionicons name="time-outline" size={15} color="#6B7280" />
                          <Text style={styles.asgDetailText}>Shift: <Text style={styles.asgDetailBold}>{siteItem.shift || '—'}</Text></Text>
                        </View>
                        <View style={styles.asgDetailRow}>
                          <Ionicons name="calendar-outline" size={15} color="#6B7280" />
                          <Text style={styles.asgDetailText}>Date: <Text style={styles.asgDetailBold}>{siteItem.date || 'Daily Scheduled'}</Text></Text>
                        </View>
                      </>
                    )}
                  </View>

                  <TouchableOpacity
                    style={styles.openMapNavBtn}
                    onPress={() => navigation.navigate('Map', { assignment: siteItem.assignment, site: siteItem.site })}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="map" size={16} color="white" />
                    <Text style={styles.openMapNavText}>Open Live Map & Geofence</Text>
                    <Ionicons name="arrow-forward" size={16} color="white" />
                  </TouchableOpacity>
                </View>
              );
            })}
          </View>
        ) : (
          <View style={[styles.asgBentoCard, { alignItems: 'center', paddingVertical: 32 }]}>
            <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: '#F3F4F6', justifyContent: 'center', alignItems: 'center', marginBottom: 12 }}>
              <Ionicons name="briefcase-outline" size={26} color="#9CA3AF" />
            </View>
            <Text style={{ fontSize: 15, fontWeight: '700', color: '#374151', marginBottom: 4 }}>No Active Worksites</Text>
            <Text style={{ fontSize: 13, color: '#9CA3AF', textAlign: 'center', lineHeight: 18 }}>
              No active worksites scheduled for today.{'\n'}Missed, completed, or expired shifts are automatically removed.
            </Text>
          </View>
        )}

        {/* Today's Shift Logs Card */}
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <View>
              <Text style={styles.cardTitle}>Today's Shift Log</Text>
              <Text style={{ fontSize: 11, color: '#6B7280', fontWeight: '500', marginTop: 2 }}>
                {now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => navigation.navigate('Attendance')}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
            >
              <Text style={{ fontSize: 12, color: '#4F46E5', fontWeight: '700' }}>Full History</Text>
              <Ionicons name="arrow-forward" size={13} color="#4F46E5" />
            </TouchableOpacity>
          </View>
          <View style={styles.timeGrid}>
            <View style={styles.timeBox}>
              <Text style={styles.timeLabel}>Time In</Text>
              <Text style={styles.timeValue}>{timeInStr}</Text>
            </View>
            <View style={styles.timeDivider} />
            <View style={styles.timeBox}>
              <Text style={styles.timeLabel}>Time Out</Text>
              <Text style={styles.timeValue}>{timeOutStr}</Text>
            </View>
          </View>
        </View>

        {/* Monthly Attendance Metrics Card */}
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <Text style={styles.cardTitle}>Monthly Attendance Metrics</Text>
            <Text style={{ fontSize: 12, color: '#6B7280', fontWeight: '500' }}>This Month</Text>
          </View>

          <View style={styles.statsGrid}>
            <View style={styles.statBox}>
              <Text style={styles.statNumber}>{daysWorked}</Text>
              <Text style={styles.statLabel}>Days Worked</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={[styles.statNumber, { color: '#10B981' }]}>{monthlyRate}%</Text>
              <Text style={styles.statLabel}>On-Time Rate</Text>
            </View>
            <View style={styles.statBox}>
              <Text style={[styles.statNumber, { color: '#EF4444' }]}>{flaggedCount}</Text>
              <Text style={styles.statLabel}>Flagged/Late</Text>
            </View>
          </View>
        </View>
      </ScrollView>

      {/* Facial & Delay Modals */}
      <FacialVerificationModal
        visible={showFacialModal}
        onClose={() => setShowFacialModal(false)}
        employee={employee}
        assignment={assignment}
        mode={facialModalMode}
        verificationRequest={facialModalMode === 'verify' ? pendingVerificationReq : null}
        triggerType={facialTriggerType}
        attendanceId={currentAttendanceIdRef.current}
        onFaceRegistered={(info) => {
          confirmedFaceRegRef.current = info;
          setPersistedFaceRegistered(true);
          lastEmpKeyRef.current = '';
          setEmployee(prev => prev ? { ...prev, ...info } : prev);
        }}
        onVerified={(record) => {
          setPendingVerificationReq(null);
          setDeferredWhileDriving(false);
          if (facialTriggerType === 'admin_request') {
            Alert.alert('Identity Verified', `Verification request completed (${record.confidenceScore}% similarity).`);
          }
        }}
      />

      <DelayIncidentModal
        visible={showDelayModal}
        onClose={() => setShowDelayModal(false)}
        employee={employee}
        anomaly={activeAnomaly}
        onSubmitted={() => Alert.alert('Report Submitted', 'Your justification has been sent to admin.')}
      />

      <SecurityWarningModal
        visible={securityModal.visible}
        failedCheck={securityModal.failedCheck}
        reason={securityModal.reason}
        onClose={() => setSecurityModal(prev => ({ ...prev, visible: false }))}
      />

      <ActionConfirmModal
        visible={confirmModal.visible}
        actionType={confirmModal.actionType}
        title={confirmModal.title || undefined}
        message={confirmModal.message || 'Are you sure you want to proceed?'}
        subMessage={confirmModal.subMessage || undefined}
        loading={checking}
        onConfirm={handleConfirmAction}
        onCancel={() => setConfirmModal(prev => ({ ...prev, visible: false }))}
      />
    </View>
  );
}

function getDistanceInMeters(lat1, lon1, lat2, lon2) {
  const R = 6371e3;
  const φ1 = lat1 * Math.PI / 180;
  const φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;

  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) *
    Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F4F6',
  },
  reportActionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: 16,
    padding: 14,
    marginBottom: 16,
    gap: 12,
  },
  reportIconBg: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  reportCardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#991B1B',
  },
  reportCardSub: {
    fontSize: 11.5,
    color: '#B91C1C',
    marginTop: 2,
    lineHeight: 16,
  },
  reportArrowBg: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  header: {
    backgroundColor: '#4F46E5',
    paddingHorizontal: 20,
    paddingBottom: 22,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  headerTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  headerLogo: {
    width: 108,
    height: 36,
  },
  headerGreetingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  greetingLeftCol: {
    flex: 1,
    paddingRight: 10,
  },
  modernWeatherBox: {
    alignItems: 'flex-start',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  weatherIconTempRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  modernWeatherTemp: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  modernWeatherConditionInline: {
    color: '#E0E7FF',
    fontSize: 11.5,
    fontWeight: '600',
    maxWidth: 110,
  },
  weatherLocationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginTop: 2,
    paddingLeft: 1,
  },
  modernWeatherLocation: {
    color: '#C7D2FE',
    fontSize: 11,
    fontWeight: '500',
    maxWidth: 130,
  },
  actionNavGroup: {
    flexDirection: 'row',
    gap: 8,
  },
  greeting: {
    color: '#C7D2FE',
    fontSize: 13.5,
    fontWeight: '500',
    marginBottom: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  name: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    flexShrink: 1,
    letterSpacing: 0.1,
  },
  waveIcon: {
    width: 20,
    height: 20,
    marginLeft: 6,
    flexShrink: 0,
  },
  notifBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  identifyIcon: {
    width: 32,
    height: 32,
    tintColor: '#FFFFFF',
  },
  navBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    backgroundColor: '#EF4444',
    borderRadius: 9,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#4F46E5',
  },
  navBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 14,
  },
  offlineText: {
    color: '#B45309',
    fontSize: 12,
    fontWeight: '600',
  },
  scrollBody: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 110,
  },
  statusCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 18,
    marginBottom: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 5,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  statusIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginRight: 8,
  },
  statusText: {
    fontSize: 13,
    color: '#6B7280',
  },
  shiftBadge: {
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  shiftText: {
    color: '#4F46E5',
    fontSize: 12,
    fontWeight: '600',
  },
  siteInfoContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    padding: 12,
    borderRadius: 12,
    marginBottom: 14,
  },
  siteName: {
    fontSize: 14,
    fontWeight: '600',
    color: '#111827',
  },
  siteAddress: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 1,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  checkInBtn: {
    flex: 1,
    backgroundColor: '#10B981',
    height: 48,
    borderRadius: 12,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  checkOutBtn: {
    flex: 1,
    backgroundColor: '#EF4444',
    height: 48,
    borderRadius: 12,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  photoBtn: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: '#EEF2FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  asgBentoCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 18,
    marginBottom: 16,
    borderWidth: 1.5,
    borderColor: '#EEF2FF',
    shadowColor: '#4F46E5',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 4,
  },
  asgBentoHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  asgIconBg: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#EEF2FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  asgBentoLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6B7280',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  asgBentoTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
    marginTop: 1,
  },
  asgStatusBadge: {
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  asgStatusText: {
    color: '#1E40AF',
    fontSize: 11,
    fontWeight: '700',
  },
  asgDetailsGrid: {
    backgroundColor: '#F9FAFB',
    borderRadius: 12,
    padding: 12,
    gap: 8,
    marginBottom: 14,
  },
  asgDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  asgDetailText: {
    fontSize: 13,
    color: '#4B5563',
  },
  asgDetailBold: {
    fontWeight: '600',
    color: '#111827',
  },
  openMapNavBtn: {
    backgroundColor: '#4F46E5',
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    height: 44,
    borderRadius: 12,
    gap: 8,
  },
  openMapNavText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    marginBottom: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 2,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#111827',
    marginBottom: 14,
  },
  timeGrid: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  timeBox: {
    flex: 1,
    alignItems: 'center',
  },
  timeDivider: {
    width: 1,
    height: 30,
    backgroundColor: '#E5E7EB',
  },
  timeLabel: {
    fontSize: 12,
    color: '#6B7280',
    marginBottom: 4,
  },
  timeValue: {
    fontSize: 18,
    fontWeight: '700',
    color: '#1F2937',
  },
  statsGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
  },
  statNumber: {
    fontSize: 20,
    fontWeight: '800',
    color: '#4F46E5',
    marginBottom: 2,
  },
  statLabel: {
    fontSize: 11,
    color: '#6B7280',
    fontWeight: '500',
  }
});
