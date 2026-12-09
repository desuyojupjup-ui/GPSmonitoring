import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Network from 'expo-network';
import { db, auth, collection, addDoc, serverTimestamp, ensureAuthenticatedSession } from '../firebase';

const OFFLINE_QUEUE_KEY = 'geostride_offline_queue';
let _syncInProgress = false;
const _countListeners = new Set();

function notifyCountListeners(count) {
  _countListeners.forEach((cb) => {
    try { cb(count); } catch (_) {}
  });
}

export function subscribePendingSyncCount(cb) {
  if (typeof cb !== 'function') return () => {};
  _countListeners.add(cb);
  getPendingSyncCount().then((c) => {
    try { cb(c); } catch (_) {}
  });
  return () => _countListeners.delete(cb);
}

function withTimeout(promise, ms = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Firestore sync timeout')), ms);
    Promise.resolve(promise)
      .then((res) => { clearTimeout(timer); resolve(res); })
      .catch((err) => { clearTimeout(timer); reject(err); });
  });
}

/**
 * Strip undefined properties and Firestore FieldValue sentinels (which cannot be JSON-serialized cleanly).
 */
function sanitizeData(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const cleaned = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    // Drop non-serializable Firestore FieldValue objects (like serverTimestamp())
    if (value && typeof value === 'object' && value._methodName) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      cleaned[key] = sanitizeData(value);
    } else {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Maps queued collection names to the permitted Firestore collections.
 */
function mapTargetCollection(rawName) {
  if (!rawName) return 'ActivityLogs';
  const lower = String(rawName).trim().toLowerCase();

  if (lower === 'attendance') return 'Attendance';
  if (lower.includes('assignment')) return 'Assignments';
  if (lower === 'tracking_logs' || lower === 'locationlogs' || lower === 'location_logs') return 'tracking_logs';
  if (lower === 'ai_analysis') return 'ai_analysis';
  if (lower === 'notifications') return 'notifications';

  return 'ActivityLogs';
}

/**
 * Queue an item locally when offline.
 */
export async function queueOfflineRecord(collectionName, data) {
  try {
    const existing = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    const queue = existing ? JSON.parse(existing) : [];

    const cleaned = sanitizeData(data);
    if (!cleaned.companyId) cleaned.companyId = 'company_default';
    if (!cleaned.employeeUid && auth?.currentUser?.uid) {
      cleaned.employeeUid = auth.currentUser.uid;
    }

    const record = {
      syncId: `sync-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      collectionName,
      data: cleaned,
      timestamp: Date.now(),
      attempts: 0,
    };

    queue.push(record);
    // Cap queue at 250 most recent records so AsyncStorage stays healthy
    const trimmed = queue.length > 250 ? queue.slice(queue.length - 250) : queue;
    await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(trimmed));
    notifyCountListeners(trimmed.length);
    return record;
  } catch (error) {
    console.error('Failed to queue offline record:', error);
    return null;
  }
}

/**
 * Get count of pending offline sync items.
 */
export async function getPendingSyncCount() {
  try {
    const existing = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    const queue = existing ? JSON.parse(existing) : [];
    return Array.isArray(queue) ? queue.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Clear the offline queue.
 */
export async function clearOfflineQueue() {
  try {
    await AsyncStorage.removeItem(OFFLINE_QUEUE_KEY);
    notifyCountListeners(0);
    return true;
  } catch (e) {
    console.error('Failed to clear offline queue:', e);
    return false;
  }
}

/**
 * Synchronize all pending offline records to Firebase with strict timeout protection
 * so the UI never hangs on "Syncing offline records to server...".
 */
export async function syncOfflineRecords() {
  if (_syncInProgress) {
    return { synced: 0, remaining: await getPendingSyncCount(), busy: true };
  }
  _syncInProgress = true;
  try {
    // 1. Network check: abort fast if disconnected or internet unreachable
    try {
      const netState = await Network.getNetworkStateAsync();
      if (netState && (netState.isConnected === false || netState.isInternetReachable === false)) {
        const rem = await getPendingSyncCount();
        notifyCountListeners(rem);
        return { synced: 0, remaining: rem, isOffline: true };
      }
    } catch (_) {}

    const existing = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!existing) {
      notifyCountListeners(0);
      return { synced: 0, remaining: 0 };
    }

    let queue = [];
    try {
      queue = JSON.parse(existing) || [];
    } catch {
      await AsyncStorage.removeItem(OFFLINE_QUEUE_KEY);
      notifyCountListeners(0);
      return { synced: 0, remaining: 0 };
    }
    if (!Array.isArray(queue) || queue.length === 0) {
      notifyCountListeners(0);
      return { synced: 0, remaining: 0 };
    }

    // 2. Ensure authenticated session for Firestore security rules (with 8s timeout)
    await withTimeout(ensureAuthenticatedSession(), 8000).catch(() => {});

    let syncedCount = 0;
    const remainingQueue = [];
    let lastMeta = null;

    for (const item of queue) {
      try {
        const targetCol = mapTargetCollection(item.collectionName);
        const cleanedData = sanitizeData(item.data);
        if (!cleanedData.companyId) cleanedData.companyId = 'company_default';
        if (!cleanedData.employeeUid && auth?.currentUser?.uid) {
          cleanedData.employeeUid = auth.currentUser.uid;
        }

        await withTimeout(
          addDoc(collection(db, targetCol), {
            ...cleanedData,
            originalCollection: item.collectionName || 'ActivityLogs',
            syncedFromOffline: true,
            offlineTimestamp: item.timestamp || Date.now(),
            syncedAt: new Date().toISOString(),
            timestamp: serverTimestamp(),
          }),
          10000
        );
        syncedCount++;
        lastMeta = cleanedData;
      } catch (err) {
        console.warn(`[offlineSync] Failed to push ${item.syncId} to ${item.collectionName}:`, err?.message);
        const isTimeoutOrNet =
          String(err?.message || '').toLowerCase().includes('timeout') ||
          String(err?.message || '').toLowerCase().includes('network') ||
          String(err?.code || '').toLowerCase().includes('unavailable');
        const attempts = isTimeoutOrNet ? (item.attempts || 0) : (item.attempts || 0) + 1;
        if (attempts < 4) {
          remainingQueue.push({ ...item, attempts });
        } else {
          console.warn(`[offlineSync] Dropping permanently failed item ${item.syncId} after 4 attempts`);
        }
      }
    }

    await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remainingQueue));
    notifyCountListeners(remainingQueue.length);

    // 3. Record an auditable Offline Sync Summary entry in ActivityLogs for the Admin Web Portal
    if (syncedCount > 0 && lastMeta) {
      withTimeout(
        addDoc(collection(db, 'ActivityLogs'), {
          companyId: lastMeta.companyId || 'company_default',
          employeeId: lastMeta.employeeId || lastMeta.employee_id || null,
          employeeUid: lastMeta.employeeUid || auth?.currentUser?.uid || null,
          employeeName: lastMeta.employeeName || lastMeta.empName || 'Employee',
          email: lastMeta.employeeEmail || lastMeta.email || '',
          action: `Offline Sync Completed (${syncedCount} record${syncedCount === 1 ? '' : 's'} pushed)`,
          module: 'Offline Sync',
          type: 'Offline Sync',
          status: 'Success',
          syncedFromOffline: true,
          syncedCount,
          details: `Automatically synchronized ${syncedCount} offline location/activity record(s) after internet connection was restored.`,
          timestamp: serverTimestamp(),
          createdAt: Date.now(),
        }),
        8000
      ).catch(() => {});
    }

    return { synced: syncedCount, remaining: remainingQueue.length };
  } catch (error) {
    console.error('Offline sync failed:', error);
    const rem = await getPendingSyncCount();
    notifyCountListeners(rem);
    return { synced: 0, remaining: rem, error: error.message };
  } finally {
    _syncInProgress = false;
  }
}
