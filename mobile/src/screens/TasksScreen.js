import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, ActivityIndicator, Alert } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { auth, db, collection, query, where, onSnapshot, getDocs, ensureAuthenticatedSession, getCleanEmployeeEmail } from '../firebase';
import { isAssignmentDatePassed, resolveShift, getShiftScheduleDetails, isAssignmentForEmployee, deduplicateAssignments, isMobileFieldEmployee } from '../utils/assignmentUtils';
import travelMonitorService, { normalizeSiteKey } from '../services/travelMonitorService';
import { promptEnableDeviceLocation } from '../components/LocationRequiredModal';



export default function TasksScreen({ navigation, route, user: propUser }) {
  const insets = useSafeAreaInsets();
  const [employee, setEmployee] = useState(null);
  const [assignments, setAssignments] = useState([]);
  const [sites, setSites] = useState({});
  const [loading, setLoading] = useState(true);
  const [travelStatus, setTravelStatus] = useState(() => travelMonitorService.getSnapshot());
  const [siteActionLoading, setSiteActionLoading] = useState(null);

  useEffect(() => {
    return travelMonitorService.subscribe((ts) => setTravelStatus(ts));
  }, []);

  const handleTaskSiteVisitAction = async (action, sName, siteObj, item) => {
    if (!travelStatus?.active) {
      Alert.alert('Check In Required', 'Please Check In from the Home tab first before recording site arrival or departure.');
      return;
    }
    const siteKey = normalizeSiteKey(sName);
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
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      const resolvedSiteObj = {
        ...(siteObj || {}),
        id: siteObj?.id || item?.siteId || null,
        name: sName,
        lat: siteObj?.lat ?? siteObj?.latitude ?? item?.latitude ?? null,
        lng: siteObj?.lng ?? siteObj?.longitude ?? item?.longitude ?? null,
        radius: siteObj?.radius ?? item?.geofenceRadius ?? 100,
      };
      const res = action === 'depart'
        ? await travelMonitorService.recordSiteDeparture({ site: resolvedSiteObj, coords: loc.coords, isCheckedIn: true })
        : await travelMonitorService.recordSiteArrival({ site: resolvedSiteObj, coords: loc.coords, isCheckedIn: true });
      if (!res.ok) {
        Alert.alert(
          res.code === 'OUTSIDE_GEOFENCE' ? 'Outside Site Geofence' : 'Site Verification Blocked',
          res.reason || 'You must be physically inside the assigned site geofence.'
        );
        return;
      }
      if (action === 'arrive') {
        Alert.alert('Arrival Verified', `Verified inside ${sName}'s geofence. Tap "Mark Departure & Complete" when finished.`);
      } else {
        const nextMsg = res.nextSiteName
          ? `\n\nNext site: ${res.nextSiteName}. Travel monitoring started.`
          : '\n\nAll assigned sites verified and completed!';
        Alert.alert('Site Visit Completed', `Departure recorded for ${sName}.${nextMsg}`);
      }
    } catch (err) {
      Alert.alert('GPS Verification Error', err?.message || 'Unable to verify your GPS location.');
    } finally {
      setSiteActionLoading(null);
    }
  };

  const currentEmail = getCleanEmployeeEmail(propUser, route?.params?.user, auth.currentUser);
  const formattedEmailName = currentEmail ? currentEmail.split('@')[0].split('.').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ') : '';
  const displayName = employee?.name 
    || propUser?.name 
    || route?.params?.user?.name 
    || formattedEmailName 
    || 'Employee';

  const employeeRef = React.useRef(null);
  const lastAsgKeyRef = React.useRef('');

  useEffect(() => {
    if (!currentEmail) {
      setLoading(false);
      return;
    }

    const timer = setTimeout(() => {
      setLoading(false);
    }, 1200);

    const unsubEmp = onSnapshot(collection(db, 'employees'), (empSnap) => {
      let empData = null;

      if (!empSnap.empty) {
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

        const matchingDoc = empSnap.docs.find(d => {
          const data = d.data();
          const empMail = (data.email || data.empEmail || '').trim().toLowerCase();
          const empName = (data.name || data.empName || '').trim().toLowerCase();
          const empUid = (data.uid || data.firebaseUid || d.id || '').toString().trim().toLowerCase();

          if (authUid && empUid && authUid === empUid) return true;
          if (emailToMatch && empMail && emailToMatch === empMail) return true;
          if (emailPrefixRaw && empMail && empMail.startsWith(emailPrefixRaw + '@')) return true;

          if (nameToMatch && nameToMatch.length >= 2 && empName && empName.length >= 2) {
            if (empName === nameToMatch) return true;
            const nameTokens = nameToMatch.split(/\s+/).filter(t => t.length >= 3);
            const empTokens = empName.split(/\s+/).filter(t => t.length >= 3);
            if (nameTokens.length > 0 && empTokens.length > 0) {
              if (nameTokens.some(nt => empTokens.some(et => nt === et))) return true;
            }
          }

          return false;
        });

        // IMPORTANT: Only use an explicit match. No docs[0] fallback.
        if (matchingDoc) {
          empData = { id: matchingDoc.id, ...matchingDoc.data() };
        }
      }

      if (!empData) {
        empData = {
          id: auth.currentUser?.uid || 'emp_fallback',
          name: propUser?.name || route?.params?.user?.name || formattedEmailName || 'Employee',
          email: currentEmail,
          status: 'Online'
        };
      }

      setEmployee(empData);
      employeeRef.current = empData;
      setLoading(false);
      clearTimeout(timer);
    });

    return () => unsubEmp();
  }, [currentEmail]);

  const [asgDocs, setAsgDocs] = useState([]);

  useEffect(() => {
    ensureAuthenticatedSession();

    let docs1 = [], docs2 = [];
    const updateMerged = () => {
      const merged = [...docs1, ...docs2];
      setAsgDocs(deduplicateAssignments(merged));
    };

    const unsub1 = onSnapshot(collection(db, 'Assignments'), (snap) => {
      docs1 = !snap.empty ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : [];
      updateMerged();
    }, (err) => console.warn('Tasks Assignments unsub1 warning:', err.message));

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

    const processSnapshot = async () => {
      const emp = employeeRef.current || employee;
      const empCompanyId = emp?.companyId || 'company_default';
      const cleanDocs = asgDocs.filter(a =>
        a &&
        a.id !== 'asg1' &&
        (a.companyId || 'company_default') === empCompanyId &&
        !isAssignmentDatePassed(a)
      );
      let data = cleanDocs.filter(a => isAssignmentForEmployee(a, emp, emailToUse, currentUserName));

      // Loose fallback: if data is empty, check if any clean document matches employee site, name, or email
      if (data.length === 0) {
        const looseMatches = cleanDocs.filter(a => {
          const asgSite = (a.site || a.siteName || '').trim().toLowerCase();
          const empSite = (emp?.assignedSite || emp?.site || '').trim().toLowerCase();
          if (asgSite && empSite && (asgSite === empSite || asgSite.includes(empSite) || empSite.includes(asgSite))) return true;

          const aName = (a.employeeName || a.empName || a.assignedTo || '').toLowerCase();
          const eName = (emp?.name || currentUserName || '').toLowerCase();
          if (aName && eName && (aName.includes(eName) || eName.includes(aName))) return true;

          const aEmail = (a.employeeEmail || a.empEmail || a.email || '').toLowerCase();
          if (aEmail && emailToUse && (aEmail === emailToUse || aEmail.startsWith(emailToUse.split('@')[0]))) return true;

          return false;
        });
        if (looseMatches.length > 0) data = looseMatches;
      }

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

      data.sort((a, b) => {
        const ranks = { 'Active': 1, 'Upcoming': 2, 'Completed': 3, 'Cancelled': 4 };
        const statusDiff = (ranks[a.status] || 5) - (ranks[b.status] || 5);
        if (statusDiff !== 0) return statusDiff;
        return getTs(b) - getTs(a);
      });

      // Final filter to strictly exclude cancelled / passed assignments and deduplicate records
      data = deduplicateAssignments(
        data.filter(item => {
          if (!item) return false;
          const st = String(item.status || '').trim().toLowerCase();
          if (st === 'cancelled' || st === 'archived') return false;
          return !isAssignmentDatePassed(item);
        })
      );

      // Explode assignments so every assigned site gets its own distinct card (deduplicated by site name, newest assignment wins)
      const exploded = [];
      const seenSiteNames = new Set();

      const addCard = (rawSiteName, asgDoc, isVirtual = false) => {
        if (!rawSiteName || typeof rawSiteName !== 'string') return;
        const clean = rawSiteName.trim();
        if (!clean || clean.toLowerCase() === 'unassigned' || clean.toLowerCase() === 'none') return;

        const normalizedSite = clean.toLowerCase().replace(/\s+/g, '_');
        if (seenSiteNames.has(normalizedSite)) return;
        seenSiteNames.add(normalizedSite);

        const docId = asgDoc?.id || (isVirtual ? `virtual_${normalizedSite}` : 'asg');
        const key = `${docId}_${normalizedSite}`;

        const composedShift = resolveShift(asgDoc, emp) || emp?.shift || '08:00 AM - 05:00 PM';
        const schedDetails = getShiftScheduleDetails(asgDoc, emp);
        const asgDate = asgDoc?.assignDate || asgDoc?.assignedAt || new Date().toISOString().split('T')[0];
        const status = asgDoc?.status || 'Active';

        exploded.push({
          ...(asgDoc || {}),
          id: key,
          originalId: asgDoc?.id || key,
          site: clean,
          siteName: clean,
          shift: composedShift,
          shiftSchedule: schedDetails.shiftSchedule,
          workingHours: schedDetails.workingHours,
          shiftTimeAndHours: schedDetails.shiftTimeAndHours,
          shiftStartTime: schedDetails.shiftStartTime,
          shiftEndTime: schedDetails.shiftEndTime,
          workDays: schedDetails.workDays,
          scheduledWorkingDays: schedDetails.scheduledWorkingDays,
          status: status,
          assignDate: asgDate,
          employeeName: asgDoc?.employeeName || emp?.name || currentUserName || 'Employee',
          employeeEmail: asgDoc?.employeeEmail || emp?.email || emailToUse || '',
          employeeId: asgDoc?.employeeId || emp?.id || emp?.idNum || '',
          isVirtualFromProfile: isVirtual
        });
      };

      const isFixedEmp = Boolean(
        emp && (
          emp.workType === 'Fixed Site Employee' ||
          emp.type === 'Fixed Site' ||
          String(emp.workType || emp.type || '').toLowerCase().includes('fixed')
        )
      );

      // Requirement 15: Prioritize live Firestore Assignment docs FIRST for ALL employees (Fixed & Mobile)
      // so Admin edits (Date, Start/End Time, Worksite, Geofence, Travel Time) immediately reflect!
      for (const asg of data) {
        if (Array.isArray(asg.assignedSites) && asg.assignedSites.length > 0) {
          asg.assignedSites.forEach(s => addCard(s, asg));
        } else if (asg.site && asg.site.includes(',')) {
          asg.site.split(',').forEach(s => addCard(s, asg));
        } else if (asg.site || asg.siteName) {
          addCard(asg.site || asg.siteName, asg);
        }
      }

      if (exploded.length === 0 && isFixedEmp && emp) {
        if (Array.isArray(emp.assignedSites) && emp.assignedSites.length > 0) {
          emp.assignedSites.forEach(s => addCard(s, null, true));
        } else if (emp.assignedSite && emp.assignedSite.includes(',')) {
          emp.assignedSite.split(',').forEach(s => addCard(s, null, true));
        } else {
          const profileSite = (emp.assignedSite || emp.site || emp.assignedSiteName || '').trim();
          if (profileSite && profileSite.toLowerCase() !== 'unassigned' && profileSite.toLowerCase() !== 'none') {
            addCard(profileSite, null, true);
          }
        }
      }

      // Fallback: ONLY if employee has NO explicit assignment records in the database,
      // use the employee's assignedSites or assignedSite configured on their profile by admin.
      const hasEmployeeAssignmentsInDb = asgDocs.some(a =>
        (a.companyId || 'company_default') === empCompanyId &&
        isAssignmentForEmployee(a, emp, emailToUse, currentUserName)
      );

      if (exploded.length === 0 && emp && !hasEmployeeAssignmentsInDb) {
        if (Array.isArray(emp.assignedSites) && emp.assignedSites.length > 0) {
          emp.assignedSites.forEach(s => addCard(s, null, true));
        } else if (emp.assignedSite && emp.assignedSite.includes(',')) {
          emp.assignedSite.split(',').forEach(s => addCard(s, null, true));
        } else {
          const profileSite = (emp.assignedSite || emp.site || emp.assignedSiteName || '').trim();
          if (profileSite && profileSite.toLowerCase() !== 'unassigned' && profileSite.toLowerCase() !== 'none') {
            addCard(profileSite, null, true);
          }
        }
      }

      const asgKey = JSON.stringify(exploded.map(d => ({
        id: d.id,
        site: d.site,
        shift: d.shift,
        assignDate: d.assignDate,
        shiftStartTime: d.shiftStartTime,
        shiftEndTime: d.shiftEndTime,
        scheduledWorkingDays: d.scheduledWorkingDays,
        geofenceRadius: d.geofenceRadius,
        estimatedTravelTimeMinutes: d.estimatedTravelTimeMinutes,
        status: d.status,
        completedSites: d.completedSites || null,
        updatedAt: d.updatedAt || d.assignmentVersion || null,
      })));
      if (asgKey !== lastAsgKeyRef.current) {
        lastAsgKeyRef.current = asgKey;

        const siteMap = { ...sites };
        const allSitesSnap = await getDocs(collection(db, 'Sites')).catch(() => ({ empty: true, docs: [] }));
        let allSitesDocs = allSitesSnap.empty ? [] : allSitesSnap.docs.map(d => ({ id: d.id, ...d.data() }));

        if (allSitesDocs.length === 0) {
          const lowerSnap = await getDocs(collection(db, 'sites')).catch(() => ({ empty: true, docs: [] }));
          if (!lowerSnap.empty) {
            allSitesDocs = lowerSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          }
        }

        for (const a of exploded) {
          const sName = a.site || a.siteName || a.location;
          if (sName) {
            const cleanSName = sName.trim().toLowerCase();
            const targetSite = allSitesDocs.find(s => {
              const sn = (s.name || s.siteName || s.id || '').trim().toLowerCase();
              return sn === cleanSName || sn.includes(cleanSName) || cleanSName.includes(sn);
            });
            if (targetSite) {
              siteMap[sName] = targetSite;
              if (!a.siteAddress) a.siteAddress = targetSite.address || targetSite.location || '';
              if (!a.latitude && targetSite.latitude) a.latitude = targetSite.latitude;
              if (!a.longitude && targetSite.longitude) a.longitude = targetSite.longitude;
              if (!a.geofenceRadius && targetSite.radius) a.geofenceRadius = targetSite.radius;
            }
          }
        }
        setSites(siteMap);
        setAssignments(exploded);
      }
      setLoading(false);
    };

    processSnapshot();
  }, [asgDocs, employee, currentEmail]);

  const getStatusBadge = (status) => {
    let bg = '#FEF3C7', color = '#92400E';
    if (status === 'Active') { bg = '#DBEAFE'; color = '#1E40AF'; }
    else if (status === 'Completed') { bg = '#D1FAE5'; color = '#065F46'; }
    else if (status === 'Cancelled') { bg = '#FEE2E2'; color = '#991B1B'; }
    return (
      <View style={[styles.statusBadge, { backgroundColor: bg }]}>
        <Text style={[styles.statusBadgeText, { color }]}>{status || 'Upcoming'}</Text>
      </View>
    );
  };

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color="#4F46E5" />
      </View>
    );
  }

  const isFixed = !isMobileFieldEmployee(employee, assignments[0] || null, assignments);

  return (
    <View style={styles.container}>
      {/* Fixed Navigation Header */}
      <View style={[styles.header, { paddingTop: insets.top + 16 }]}>
        <Text style={styles.headerTitle}>My Site Assignments</Text>
        <Text style={styles.headerSub}>View and manage your active security posts</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
        {assignments.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="clipboard-outline" size={48} color="#9CA3AF" />
            <Text style={styles.emptyTitle}>No Active Site Assignment</Text>
            <Text style={styles.emptySub}>You currently have no scheduled site assignments.</Text>
          </View>
        ) : (
          assignments.map((item, index) => {
            const sName = (typeof item.site === 'string' ? item.site : (typeof item.siteName === 'string' ? item.siteName : (typeof item.location === 'string' ? item.location : 'Assigned Site'))).trim();
            const siteObj = sites[sName] || sites[item.site] || sites[item.siteName];
            const addressText = (typeof siteObj?.address === 'string' && siteObj.address) 
              || (typeof item.siteAddress === 'string' && item.siteAddress) 
              || (typeof item.address === 'string' && item.address) 
              || 'GPS Live Monitoring Active';
            const sched = getShiftScheduleDetails(item, employee);
            const siteKey = normalizeSiteKey(sName);
            const visitInfo = travelStatus?.siteVisits?.[siteKey] || null;
            const visitState = visitInfo?.status || 'Pending';
            const isSiteBusy = siteActionLoading === siteKey;

            // Requirement 7B: Auto-update upper-right status badge once THIS site visit or shift is completed,
            // without letting a stale "Completed" flag from an earlier shift override a newly scheduled assignment.
            const normLower = sName.trim().toLowerCase();
            const asgVersionMs = Number(item?.assignmentVersion || item?.updatedAt || item?.createdAt || 0) || 0;
            const todayStr = new Date().toDateString();
            const lastOutMs = employee?.lastCheckOut
              ? (typeof employee.lastCheckOut === 'number'
                  ? employee.lastCheckOut
                  : (employee.lastCheckOut?.toDate ? employee.lastCheckOut.toDate().getTime() : new Date(employee.lastCheckOut).getTime()))
              : 0;
            const lastInMs = employee?.lastCheckIn
              ? (typeof employee.lastCheckIn === 'number'
                  ? employee.lastCheckIn
                  : (employee.lastCheckIn?.toDate ? employee.lastCheckIn.toDate().getTime() : new Date(employee.lastCheckIn).getTime()))
              : 0;
            const asgOrigId = item?.originalId || (typeof item?.id === 'string' && item.id.includes('_') ? item.id.split('_')[0] : item?.id) || '';
            const lastOutAsgId = employee?.lastCheckOutAssignmentId || '';
            const lastOutAsgVer = Number(employee?.lastCheckOutAssignmentVersion || 0) || 0;
            const differentAsgAfterCheckout = Boolean(asgOrigId && lastOutAsgId && asgOrigId !== lastOutAsgId);
            const newerVersionAfterCheckout = Boolean(asgVersionMs > 0 && lastOutAsgVer > 0 && asgVersionMs > lastOutAsgVer);
            const sameClockDomain = asgVersionMs > 0 && lastOutMs > 0 && Math.abs(asgVersionMs - lastOutMs) < 24 * 60 * 60 * 1000;
            const isCheckoutForThisSchedule = !differentAsgAfterCheckout && !newerVersionAfterCheckout && (!sameClockDomain || lastOutMs >= asgVersionMs);
            const empCompletedList = isCheckoutForThisSchedule && Array.isArray(employee?.completedSites) ? employee.completedSites : [];
            const asgCompletedList = Array.isArray(item?.completedSites) ? item.completedSites : [];
            const inCompletedList = [...empCompletedList, ...asgCompletedList].some(
              (cs) => String(cs || '').trim().toLowerCase() === normLower
            );
            const checkedOutToday = Boolean(
              lastOutMs && !isNaN(lastOutMs) &&
              new Date(lastOutMs).toDateString() === todayStr &&
              lastOutMs >= lastInMs &&
              isCheckoutForThisSchedule
            );
            const isSiteVisitCompleted =
              visitState === 'Completed' ||
              inCompletedList ||
              String(item.status || '').toLowerCase() === 'completed' ||
              (isFixed && checkedOutToday);

            const effectiveBadgeStatus = isSiteVisitCompleted
              ? 'Completed'
              : (visitState === 'Arrived' || travelStatus?.active || ['On Duty', 'On Site', 'In Transit'].includes(employee?.status))
                ? 'Active'
                : (item.status || 'Upcoming');

            return (
              <View key={item.id || `asg_${index}`} style={styles.assignmentCard}>
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1, paddingRight: 8 }}>
                    <View style={styles.siteTitleRow}>
                      <Text style={styles.siteTitle} numberOfLines={1}>{sName}</Text>
                      {assignments.length > 1 && (
                        <View style={styles.siteIndexBadge}>
                          <Text style={styles.siteIndexBadgeText}>Site {index + 1} of {assignments.length}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.siteSub} numberOfLines={2}>{addressText}</Text>
                  </View>
                  {getStatusBadge(effectiveBadgeStatus)}
                </View>

                <View style={styles.divider} />

                <View style={styles.infoGrid}>
                  <View style={styles.infoRow}>
                    <Ionicons name="business-outline" size={16} color="#4F46E5" />
                    <Text style={styles.infoText}>Site Name: <Text style={styles.boldText}>{sName}</Text></Text>
                  </View>

                  <View style={styles.infoRow}>
                    <Ionicons name="location-outline" size={16} color="#4F46E5" />
                    <Text style={[styles.infoText, { flex: 1 }]} numberOfLines={2}>Address: <Text style={styles.boldText}>{addressText}</Text></Text>
                  </View>

                  {isFixed ? (
                    <>
                      <View style={styles.infoRow}>
                        <Ionicons name="time-outline" size={16} color="#4F46E5" />
                        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                          <Text style={styles.infoText}>
                            Shift Time Schedule & Working Hours:{' '}
                            <Text style={styles.boldText}>{sched.shiftSchedule}</Text>
                          </Text>
                          {sched.workingHours ? (
                            <View style={{ backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 }}>
                              <Text style={{ fontSize: 10.5, fontWeight: '700', color: '#1E5ADB' }}>
                                ⏱️ {sched.workingHours} / shift
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </View>

                      <View style={styles.infoRow}>
                        <Ionicons name="alarm-outline" size={16} color="#10B981" />
                        <Text style={[styles.infoText, { flex: 1 }]}>
                          Shift Start Time: <Text style={styles.boldText}>{sched.shiftStartTime}</Text>
                          {sched.shiftEndTime ? (
                            <Text style={styles.infoText}>
                              {'  •  '}End: <Text style={styles.boldText}>{sched.shiftEndTime}</Text>
                            </Text>
                          ) : null}
                        </Text>
                      </View>

                      <View style={[styles.infoRow, { alignItems: 'flex-start' }]}>
                        <Ionicons name="calendar-outline" size={16} color="#4F46E5" style={{ marginTop: 2 }} />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.infoText}>
                            Scheduled Working Days: <Text style={styles.boldText}>{sched.scheduledWorkingDays}</Text>
                          </Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => {
                              const activeDays = Array.isArray(sched.workDays) ? sched.workDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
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
                      <View style={styles.infoRow}>
                        <Ionicons name="time-outline" size={16} color="#4F46E5" />
                        <Text style={styles.infoText}>Shift: <Text style={styles.boldText}>{resolveShift(item, employee)}</Text></Text>
                      </View>

                      <View style={styles.infoRow}>
                        <Ionicons name="calendar-outline" size={16} color="#4F46E5" />
                        <Text style={styles.infoText}>Date: <Text style={styles.boldText}>{item.assignDate || item.assignedAt || 'Daily Scheduled'}</Text></Text>
                      </View>
                    </>
                  )}
                </View>

                {isSiteVisitCompleted && !travelStatus?.active && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, marginBottom: 10 }}>
                    <Ionicons name="checkmark-circle" size={18} color="#059669" />
                    <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#065F46', flex: 1 }}>
                      Site Visit Verified &amp; Completed
                    </Text>
                  </View>
                )}

                {travelStatus?.active && (
                  <View style={{ marginBottom: 10 }}>
                    {visitState === 'Completed' ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12 }}>
                        <Ionicons name="checkmark-circle" size={18} color="#059669" />
                        <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#065F46', flex: 1 }}>
                          Site Visit Verified &amp; Completed
                        </Text>
                      </View>
                    ) : visitState === 'Arrived' ? (
                      <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#D97706', paddingVertical: 11, borderRadius: 12, opacity: isSiteBusy ? 0.7 : 1 }}
                        onPress={() => handleTaskSiteVisitAction('depart', sName, siteObj, item)}
                        disabled={Boolean(siteActionLoading)}
                      >
                        {isSiteBusy ? <ActivityIndicator size="small" color="#FFFFFF" /> : (
                          <>
                            <Ionicons name="exit-outline" size={17} color="#FFFFFF" />
                            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Mark Departure &amp; Complete</Text>
                          </>
                        )}
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#059669', paddingVertical: 11, borderRadius: 12, opacity: isSiteBusy ? 0.7 : 1 }}
                        onPress={() => handleTaskSiteVisitAction('arrive', sName, siteObj, item)}
                        disabled={Boolean(siteActionLoading)}
                      >
                        {isSiteBusy ? <ActivityIndicator size="small" color="#FFFFFF" /> : (
                          <>
                            <Ionicons name="location" size={17} color="#FFFFFF" />
                            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>Mark Arrived (Verify Inside Geofence)</Text>
                          </>
                        )}
                      </TouchableOpacity>
                    )}
                  </View>
                )}

                <TouchableOpacity 
                  style={styles.detailBtn}
                  onPress={() => navigation.navigate('Map', { assignment: item, site: siteObj })}
                >
                  <Text style={styles.detailBtnText}>View Site Map & Geofence</Text>
                  <Ionicons name="chevron-forward" size={16} color="#4F46E5" />
                </TouchableOpacity>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F4F6',
  },
  header: {
    backgroundColor: '#4F46E5',
    paddingHorizontal: 20,
    paddingBottom: 20,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  headerSub: {
    fontSize: 13,
    color: '#C7D2FE',
    marginTop: 2,
  },
  scrollBody: {
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 110,
  },
  assignmentCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 3,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  siteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    marginBottom: 2,
  },
  siteTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
  },
  siteIndexBadge: {
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  siteIndexBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#4F46E5',
  },
  siteSub: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 2,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  divider: {
    height: 1,
    backgroundColor: '#F3F4F6',
    marginVertical: 12,
  },
  infoGrid: {
    gap: 8,
    marginBottom: 12,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  infoText: {
    fontSize: 13,
    color: '#4B5563',
  },
  boldText: {
    fontWeight: '600',
    color: '#111827',
  },
  detailBtn: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#EEF2FF',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginTop: 4,
  },
  detailBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#4F46E5',
  },
  emptyCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 40,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#374151',
    marginTop: 12,
  },
  emptySub: {
    fontSize: 13,
    color: '#9CA3AF',
    textAlign: 'center',
    marginTop: 4,
  }
});
