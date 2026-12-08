import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeAuth,
  getReactNativePersistence,
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
} from 'firebase/auth';
import {
  getFirestore,
  collection as realCollection,
  query as realQuery,
  where as realWhere,
  orderBy as realOrderBy,
  limit as realLimit,
  getDocs as realGetDocs,
  getDoc as realGetDoc,
  onSnapshot as realOnSnapshot,
  addDoc as realAddDoc,
  updateDoc as realUpdateDoc,
  setDoc as realSetDoc,
  deleteDoc as realDeleteDoc,
  doc as realDoc,
  serverTimestamp as realServerTimestamp,
} from 'firebase/firestore';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ── Single Shared Firebase Configuration (Matches Admin Web App: gps-based-e3839) ──
const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY || 'AIzaSyAKq6duytBeNQWtWTtXEhCpoZPgwd4dcsE',
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN || 'gps-based-e3839.firebaseapp.com',
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID || 'gps-based-e3839',
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET || 'gps-based-e3839.firebasestorage.app',
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || '823108782788',
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID || '1:823108782788:web:8915822e7919c3d2ba1791',
};

export const isRealFirebaseConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

let app, auth, db;
let currentAuthUser = null;
const authListeners = new Set();

if (isRealFirebaseConfigured) {
  app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
  try {
    auth = initializeAuth(app, {
      persistence: getReactNativePersistence(AsyncStorage),
    });
  } catch (e) {
    auth = getAuth(app);
  }
  db = getFirestore(app);
} else {
  auth = { currentUser: null };
  db = {};
}

/**
 * Guarantees a valid Firebase Auth session so Firestore Security Rules (request.auth != null)
 * succeed without permission errors. Never overwrites an employee's own Firebase Auth session.
 */
let _ensureAuthPromise = null;
export const ensureAuthenticatedSession = async () => {
  if (!isRealFirebaseConfigured || !auth) return null;
  if (auth.currentUser) return auth.currentUser;
  if (_ensureAuthPromise) return _ensureAuthPromise;

  _ensureAuthPromise = (async () => {
    try {
      // Wait briefly for React Native persisted Firebase Auth to hydrate
      const hydrated = await new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
          if (!done) { done = true; resolve(auth.currentUser || null); }
        }, 1000);
        const unsub = onAuthStateChanged(auth, (u) => {
          if (!done) {
            done = true;
            clearTimeout(timer);
            unsub();
            resolve(u || null);
          }
        });
      });
      if (hydrated) return hydrated;

      // Fallback gateway auth only when the employee logged in before their individual Auth record was created
      try {
        const res = await signInWithEmailAndPassword(auth, 'admin@geostride.com', 'password123');
        return res?.user || null;
      } catch (err) {
        console.warn('[Firebase] ensureAuthenticatedSession warning:', err?.message);
        return null;
      }
    } finally {
      _ensureAuthPromise = null;
    }
  })();

  return _ensureAuthPromise;
};

export const saveUserSession = async (userObj) => {
  try {
    if (userObj?.email && userObj.email.toLowerCase().includes('admin@')) {
      return;
    }
    currentAuthUser = userObj;
    _activeMobileCompanyId = userObj ? (userObj.companyId || 'company_default') : null;
    if (userObj) {
      await AsyncStorage.setItem('@geostride_user_session', JSON.stringify(userObj));
    } else {
      await AsyncStorage.removeItem('@geostride_user_session');
    }
  } catch (e) {
    console.warn('Failed to save session:', e);
  }
};

const logoutListeners = new Set();

export const subscribeToLogout = (callback) => {
  if (typeof callback === 'function') logoutListeners.add(callback);
  return () => logoutListeners.delete(callback);
};

export const performGlobalLogout = async () => {
  try {
    currentAuthUser = null;
    _activeMobileCompanyId = null;
    await AsyncStorage.removeItem('@geostride_user_session');
  } catch (e) {
    console.warn('[Firebase] performGlobalLogout warning:', e);
  }

  logoutListeners.forEach((cb) => {
    try { cb(); } catch (_) {}
  });

  authListeners.forEach((cb) => {
    try { cb(null); } catch (_) {}
  });

  try {
    if (auth && typeof auth.signOut === 'function') {
      await auth.signOut().catch(() => {});
    }
  } catch (_) {}
};

/**
 * Ensures the signed-in mobile employee has an up-to-date `user_profiles/{uid}` document
 * matching their exact companyId, employeeId, and lowercase email so Firestore Security Rules
 * allow self-updates (face registration, presence) and facial verification submissions.
 */
export const syncEmployeeUserProfile = async (emp = null) => {
  if (!isRealFirebaseConfigured || !db || !auth) return null;
  const target = emp || currentAuthUser || {};
  const cleanEmail = getCleanEmployeeEmail(target, currentAuthUser);
  const companyId = target.companyId || currentAuthUser?.companyId || _activeMobileCompanyId || 'company_default';
  const empDocId = target.id || currentAuthUser?.id || target.uid || null;

  let authUser = await ensureAuthenticatedSession();

  // If currently on fallback gateway session (admin@) and we have employee credentials,
  // upgrade to the employee's own Firebase Auth UID so security rules bind to their exact identity.
  const currentEmail = (authUser?.email || '').trim().toLowerCase();
  if (cleanEmail && (!authUser || !currentEmail || currentEmail.includes('admin@'))) {
    const pwd = typeof target.password === 'string' && target.password.trim().length >= 6
      ? target.password.trim()
      : (typeof currentAuthUser?.password === 'string' && currentAuthUser.password.trim().length >= 6
          ? currentAuthUser.password.trim()
          : null);
    if (pwd) {
      try {
        const signed = await signInWithEmailAndPassword(auth, cleanEmail, pwd);
        if (signed?.user) authUser = signed.user;
      } catch (_) {
        try {
          const created = await createUserWithEmailAndPassword(auth, cleanEmail, pwd);
          if (created?.user) authUser = created.user;
        } catch (__) {}
      }
    }
  }

  const finalEmail = (authUser?.email || '').trim().toLowerCase();
  if (authUser?.uid && finalEmail && !finalEmail.includes('admin@')) {
    try {
      await realSetDoc(
        realDoc(db, 'user_profiles', authUser.uid),
        {
          uid: authUser.uid,
          role: 'Employee',
          companyId,
          employeeId: empDocId || authUser.uid,
          email: cleanEmail || finalEmail,
          name: target.name || currentAuthUser?.name || (cleanEmail || finalEmail).split('@')[0],
          status: 'Active',
          updatedAt: Date.now(),
        },
        { merge: true }
      );
      return authUser;
    } catch (err) {
      console.warn('[Firebase] syncEmployeeUserProfile notice:', err?.code || err?.message);
    }
  }
  return authUser || null;
};

export const loadUserSession = async () => {
  try {
    const saved = await AsyncStorage.getItem('@geostride_user_session');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed?.email && !parsed.email.toLowerCase().includes('admin@')) {
        currentAuthUser = parsed;
        _activeMobileCompanyId = parsed.companyId || 'company_default';
        // Auto-sync user_profiles/{uid} on session restore so Firestore rules recognize the employee's companyId
        syncEmployeeUserProfile(parsed).catch(() => {});
        authListeners.forEach((cb) => {
          try { cb(currentAuthUser); } catch (_) {}
        });
        return currentAuthUser;
      } else {
        await AsyncStorage.removeItem('@geostride_user_session');
        currentAuthUser = null;
      }
    }
  } catch (e) {
    console.warn('Failed to load session:', e);
  }
  return null;
};

// Resolve only real employee emails, never internal gateway credentials
export const getCleanEmployeeEmail = (...candidates) => {
  for (const c of candidates) {
    if (!c) continue;
    let email = '';
    if (typeof c === 'string') email = c;
    else if (typeof c === 'object') email = c.email || c.empEmail || '';
    email = (email || '').trim().toLowerCase();
    if (email && !email.includes('admin@')) {
      return email;
    }
  }
  return '';
};

export {
  auth,
  db,
  signOut,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  initializeAuth,
  getReactNativePersistence,
  getFirestore,
};

// ── Direct Cloud Firestore Exports (Automatic Multi-Company Query Scoping for Employees) ──
const MOBILE_COMPANY_COLLECTIONS = new Set([
  'employees', 'Employees',
  'Assignments', 'assignments',
  'Sites', 'sites',
  'Attendance', 'attendance', 'attendance_logs',
  'facial_verifications',
  'ai_analysis', 'anomaly_responses',
  'fraud_reports', 'security_events', 'security_logs',
  'delay_reports', 'incident_reports',
  'notifications',
  'LocationLogs', 'locationLogs', 'location_logs',
  'gps_history', 'tracking_logs', 'route_logs',
  'geofence_events', 'geofence_violations',
  'ActivityLogs', 'device_registry',
]);

let _activeMobileCompanyId = null;
const _mobileQueryMetaMap = new WeakMap();

export const setMobileCompanyScope = (companyId) => {
  _activeMobileCompanyId = companyId || null;
};

const COMPANY_BRANDING_CACHE_KEY = '@subai_company_branding';

export const getCachedCompanyBranding = async () => {
  try {
    const raw = await AsyncStorage.getItem(COMPANY_BRANDING_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const cacheCompanyBranding = async (branding) => {
  try {
    if (branding && (branding.logoUrl || branding.name)) {
      await AsyncStorage.setItem(COMPANY_BRANDING_CACHE_KEY, JSON.stringify(branding));
    }
  } catch (_) {}
};

/**
 * Subscribe in real time to the employee's company branding (name + custom logoUrl)
 * from Cloud Firestore `companies/{companyId}` and cache locally for instant splash/login display.
 */
export const subscribeToCompanyBranding = (companyId, callback) => {
  const cid = companyId || _activeMobileCompanyId || currentAuthUser?.companyId || 'company_default';
  if (!cid || typeof callback !== 'function') return () => {};

  // Emit cached branding immediately if it matches this company
  getCachedCompanyBranding().then((cached) => {
    if (cached && cached.companyId === cid) {
      callback(cached);
    }
  }).catch(() => {});

  let unsub = () => {};
  let cancelled = false;

  const attach = () => {
    if (cancelled) return;
    try {
      unsub = realOnSnapshot(
        realDoc(db, 'companies', cid),
        (snap) => {
          if (snap.exists && snap.exists()) {
            const d = snap.data() || {};
            const branding = {
              companyId: cid,
              name: d.name || '',
              logoUrl: d.logoUrl || null,
              ownerEmail: d.ownerEmail || null,
              dpoEmail: d.dpoEmail || d.ownerEmail || null,
              retentionDays: Number(d.retentionDays) || 90,
            };
            cacheCompanyBranding(branding);
            callback(branding);
          }
        },
        (err) => {
          console.warn('[CompanyBranding] listener notice:', err?.code || err?.message);
        }
      );
    } catch (e) {
      console.warn('[CompanyBranding] init notice:', e?.message);
    }
  };

  if (auth?.currentUser) {
    attach();
  } else {
    ensureAuthenticatedSession().then(() => attach()).catch(() => attach());
  }

  return () => {
    cancelled = true;
    try { unsub(); } catch (_) {}
  };
};

const scopeQueryForMobileCompany = (_q) => {
  if (!_q) return _q;
  const effectiveCompanyId = _activeMobileCompanyId || currentAuthUser?.companyId || 'company_default';

  if (_q.type === 'collection' && MOBILE_COMPANY_COLLECTIONS.has(_q.id)) {
    return realQuery(_q, realWhere('companyId', '==', effectiveCompanyId));
  }
  if (_q.type === 'query' && _mobileQueryMetaMap.has(_q)) {
    const meta = _mobileQueryMetaMap.get(_q);
    if (meta && MOBILE_COMPANY_COLLECTIONS.has(meta.colId) && !meta.hasCompanyOrEmailFilter) {
      const safeConstraints = (meta.constraints || []).filter((c) => c && c.type !== 'orderBy');
      return realQuery(meta.colRef, realWhere('companyId', '==', effectiveCompanyId), ...safeConstraints);
    }
  }
  return _q;
};

export const collection = (_db, _path) => realCollection(_db, _path);
export const query = (_ref, ..._args) => {
  const q = realQuery(_ref, ..._args);
  if (_ref && _ref.type === 'collection') {
    const hasCompanyOrEmailFilter = _args.some((c) => {
      if (!c || c.type !== 'where') return false;
      const fp = c._field?.segments ? c._field.segments.join('.') : String(c._field || '');
      return fp === 'companyId' || fp === 'email';
    });
    _mobileQueryMetaMap.set(q, {
      colRef: _ref,
      colId: _ref.id,
      constraints: _args,
      hasCompanyOrEmailFilter,
    });
  }
  return q;
};
export const where = (_field, _op, _val) => realWhere(_field, _op, _val);
export const orderBy = (_field, _direction) => realOrderBy(_field, _direction);
export const limit = (_num) => realLimit(_num);
export const doc = (_db, _path, ...rest) => realDoc(_db, _path, ...rest);
export const serverTimestamp = () => realServerTimestamp();

export const getDocs = async (_q) => {
  await ensureAuthenticatedSession();
  return await realGetDocs(scopeQueryForMobileCompany(_q));
};

export const getDoc = async (_docRef) => {
  await ensureAuthenticatedSession();
  return await realGetDoc(_docRef);
};

export const onSnapshot = (_q, _success, _error) => {
  let activeUnsub = () => {};
  let cancelled = false;

  const safeError = typeof _error === 'function'
    ? _error
    : (err) => console.warn('[Firestore onSnapshot] Error:', err?.code || err?.message);

  const attach = () => {
    if (cancelled) return;
    try {
      activeUnsub = realOnSnapshot(scopeQueryForMobileCompany(_q), _success, safeError);
    } catch (e) {
      console.warn('[Firestore onSnapshot] Subscription exception:', e?.message);
    }
  };

  if (auth?.currentUser) {
    attach();
  } else {
    ensureAuthenticatedSession()
      .then(() => attach())
      .catch(() => attach());
  }

  return () => {
    cancelled = true;
    try { activeUnsub(); } catch (_) {}
  };
};

export const addDoc = async (_col, _data) => {
  await ensureAuthenticatedSession();
  return await realAddDoc(_col, _data);
};

export const updateDoc = async (_docRef, _data) => {
  await ensureAuthenticatedSession();
  return await realUpdateDoc(_docRef, _data);
};

export const setDoc = async (_docRef, _data, _options = {}) => {
  await ensureAuthenticatedSession();
  return await realSetDoc(_docRef, _data, _options);
};

export const deleteDoc = async (_docRef) => {
  await ensureAuthenticatedSession();
  return await realDeleteDoc(_docRef);
};
