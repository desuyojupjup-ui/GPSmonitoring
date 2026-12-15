import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { 
  Download, FileText, Calendar, TrendingUp, Users, MapPin, Clock, 
  Activity, Search, Filter, ChevronDown, Building2, Truck, ShieldAlert,
  Eye, CheckCircle2, AlertCircle, X, RefreshCw, BarChart2, PieChart as PieIcon,
  Sparkles, Layers
} from 'lucide-react';
import { 
  ResponsiveContainer, PieChart, Pie, Cell, Tooltip as RechartsTooltip, 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, AreaChart, Area 
} from 'recharts';
import { db, collection, onSnapshot, query } from '../firebase';
import { showToast } from '../utils/toast';
import { useCompany } from '../utils/companyContext';
import { matchesAttendanceDateFilter } from './Attendance';

const STATUS_STYLES = {
  'Completed':     { bg: '#ECFDF5', color: '#065F46', border: '#A7F3D0', dot: '#10B981' },
  'Late Checkout': { bg: '#F5F3FF', color: '#6D28D9', border: '#DDD6FE', dot: '#7C3AED' },
  'On Site':       { bg: '#FFFBEB', color: '#92400E', border: '#FDE68A', dot: '#F59E0B' },
  'Missed':        { bg: '#FEF2F2', color: '#991B1B', border: '#FCA5A5', dot: '#EF4444' },
  'In Transit':    { bg: '#EFF6FF', color: '#1E40AF', border: '#BFDBFE', dot: '#3B82F6' },
  'Offline':       { bg: '#F8FAFC', color: '#475569', border: '#E2E8F0', dot: '#64748B' },
};

function formatReportTime(val) {
  if (!val) return '—';
  if (typeof val === 'string' && /^\d{1,2}:\d{2}(\s?[APap][Mm])?$/.test(val.trim())) {
    return val.trim();
  }
  let d = null;
  if (val instanceof Date) d = val;
  else if (typeof val?.toDate === 'function') {
    try { d = val.toDate(); } catch (e) {}
  } else if (typeof val === 'number') {
    d = new Date(val);
  } else if (typeof val === 'object' && val !== null) {
    if (typeof val.seconds === 'number') d = new Date(val.seconds * 1000);
    else if (typeof val._seconds === 'number') d = new Date(val._seconds * 1000);
  } else if (typeof val === 'string') {
    const parsed = new Date(val);
    if (!isNaN(parsed.getTime())) d = parsed;
  }
  if (d && !isNaN(d.getTime())) {
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
    const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${dateStr}, ${timeStr}`;
  }
  return typeof val === 'string' && val !== '—' ? val : '—';
}

function formatMinutesToHoursMins(val) {
  const mins = Math.round(Number(val) || 0);
  if (mins <= 0) return '';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export default function ReportsPage() {
  const { matchesCompany } = useCompany();
  const [rawEmployees, setRawEmployees] = useState([]);
  const [rawAttendance, setRawAttendance] = useState([]);
  const [search, setSearch] = useState('');
  const [reportType, setReportType] = useState('all');
  const [dateFilter, setDateFilter] = useState('today'); // 'today' | 'yesterday' | 'this_month' | 'specific_month'
  const [specificMonth, setSpecificMonth] = useState(() => {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
  });
  const [selectedReport, setSelectedReport] = useState(null);

  const employees = React.useMemo(() => rawEmployees.filter(matchesCompany), [rawEmployees, matchesCompany]);
  const attendance = React.useMemo(() => rawAttendance.filter(matchesCompany), [rawAttendance, matchesCompany]);

  useEffect(() => {
    try {
      const unsubEmp = onSnapshot(query(collection(db, 'employees')), (snap) => {
        setRawEmployees(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      });
      let att1Docs = [], att2Docs = [];
      const mergeAtt = () => {
        const map = new Map();
        const hasCheckOut = (d) => Boolean(d?.timeOut || d?.checkOut || d?.check_out || d?.actualCheckOut);
        // Put lowercase 'attendance' first so canonical 'Attendance' (and any checked-out doc) always wins
        [...att2Docs, ...att1Docs].forEach(d => {
          const canonicalId = d?.attendanceId || d?.id;
          if (!canonicalId) return;
          const prev = map.get(canonicalId);
          if (!prev || (hasCheckOut(d) && !hasCheckOut(prev)) || (hasCheckOut(d) === hasCheckOut(prev))) {
            map.set(canonicalId, { ...prev, ...d, id: canonicalId });
          }
        });
        setRawAttendance(Array.from(map.values()));
      };

      const unsubAtt1 = onSnapshot(query(collection(db, 'Attendance')), (snap) => {
        att1Docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        mergeAtt();
      }, (err) => console.warn('Attendance snap warning:', err?.message));

      let unsubAtt2 = () => {};
      try {
        unsubAtt2 = onSnapshot(query(collection(db, 'attendance')), (snap) => {
          att2Docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
          mergeAtt();
        }, () => {});
      } catch (e) {}

      return () => { unsubEmp(); unsubAtt1(); unsubAtt2(); };
    } catch (e) {
      console.warn('Reports live stream error:', e);
    }
  }, []);

  // Pure Firestore attendance collection data filtered by selected Date Category
  const displayReports = React.useMemo(() => {
    const now = new Date();
    return attendance.filter(r => matchesAttendanceDateFilter(r, dateFilter, specificMonth, now));
  }, [attendance, dateFilter, specificMonth]);

  const resolveEmployeeIdNumber = (row) => {
    if (!row) return 'N/A';
    if (row.idNum && String(row.idNum).trim()) return String(row.idNum).trim();
    const rEmail = String(row.email || row.employeeEmail || '').trim().toLowerCase();
    const rEmpId = String(row.employeeId || row.employee_id || row.empId || row.employeeUid || '').trim().toLowerCase();
    const rName = String(row.employee_name || row.employeeName || row.name || '').trim().toLowerCase();
    const matched = employees.find((e) => {
      if (!e) return false;
      const eEmail = String(e.email || '').trim().toLowerCase();
      const eIds = [e.id, e.idNum, e.uid].filter(Boolean).map((v) => String(v).trim().toLowerCase());
      const eName = String(e.name || '').trim().toLowerCase();
      return (rEmail && eEmail && rEmail === eEmail) || (rEmpId && eIds.includes(rEmpId)) || (rName && eName && rName === eName);
    });
    return matched?.idNum || 'N/A';
  };

  // Filtered dataset based strictly on real attendance records
  const filteredReports = displayReports.filter(a => {
    const empName = (a.employee_name || a.employeeName || '').toLowerCase();
    const empIdNum = resolveEmployeeIdNumber(a).toLowerCase();
    const siteName = (a.site_name || a.site || '').toLowerCase();
    const queryStr = search.toLowerCase();
    const matchesSearch = empName.includes(queryStr) || empIdNum.includes(queryStr) || siteName.includes(queryStr) || (a.status || '').toLowerCase().includes(queryStr);
    
    let matchesType = true;
    if (reportType === 'fixed') matchesType = (a.workType || '').toLowerCase().includes('fixed') || !a.workType;
    if (reportType === 'mobile') matchesType = (a.workType || '').toLowerCase().includes('mobile');

    return matchesSearch && matchesType;
  });

  // Analytics Metrics Calculation from real data
  const totalReports = displayReports.length;
  const completedCount = displayReports.filter(r => r.status === 'Completed' || r.status === 'Late Checkout').length;
  const onSiteCount = displayReports.filter(r => r.status === 'On Site').length;
  const inTransitCount = displayReports.filter(r => r.status === 'In Transit').length;
  const missedCount = displayReports.filter(r => r.status === 'Missed' || r.status === 'Missed Shift').length;

  const attendanceRate = totalReports > 0 ? Math.round(((completedCount + onSiteCount + inTransitCount) / totalReports) * 100) : 0;

  // Telemetry Chart Datasets calculated strictly from real data
  const statusPieData = [
    { name: 'Completed', value: completedCount, color: '#10B981' },
    { name: 'On Site', value: onSiteCount, color: '#F59E0B' },
    { name: 'In Transit', value: inTransitCount, color: '#3B82F6' },
    { name: 'Missed', value: missedCount, color: '#EF4444' },
  ];

  const fixedStaffCount = employees.filter(e => (e.workType || '').includes('Fixed')).length || 0;
  const mobileStaffCount = employees.filter(e => (e.workType || '').includes('Mobile')).length || 0;

  const workTypeHoursData = [
    { name: 'Fixed Site', Staff: fixedStaffCount, Active: onSiteCount },
    { name: 'Mobile Field', Staff: mobileStaffCount, Active: inTransitCount },
  ];

  const weeklyTrendData = React.useMemo(() => {
    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const today = new Date();
    const buckets = [];
    for (let i = 4; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      buckets.push({ key, day: i === 0 ? 'Today' : dayLabels[d.getDay()], checkIns: 0 });
    }
    displayReports.forEach((r) => {
      const raw = r.date || r.timeIn || r.checkIn || r.createdAt;
      if (!raw) return;
      const dt = raw?.toDate ? raw.toDate() : new Date(raw);
      if (isNaN(dt.getTime())) return;
      const key = dt.toISOString().slice(0, 10);
      const b = buckets.find((x) => x.key === key);
      if (b) b.checkIns += 1;
    });
    return buckets.map(({ day, checkIns }) => ({ day, checkIns }));
  }, [displayReports]);

  // CSV Export Handler
  const exportToCSV = () => {
    if (filteredReports.length === 0) {
      return showToast('Export Notice', 'No attendance report records available to export.', 'warning');
    }

    const headers = ['Employee ID Number,Employee Name,Work Type,Site / Route,Visited Sites,Unvisited Sites,Check In,Check Out,Duration,Status,Date\n'];
    const rows = filteredReports.map(r => [
      `"${resolveEmployeeIdNumber(r)}"`,
      `"${r.employee_name || r.employeeName || ''}"`,
      `"${r.workType || 'Fixed Site Employee'}"`,
      `"${r.site_name || r.site || ''}"`,
      `"${Array.isArray(r.completedSites) && r.completedSites.length > 0 ? r.completedSites.join('; ') : (Array.isArray(r.visitedSites) ? r.visitedSites.join('; ') : '—')}"`,
      `"${Array.isArray(r.unvisitedSites) && r.unvisitedSites.length > 0 ? r.unvisitedSites.join('; ') : 'None'}"`,
      `"${r.check_in || '—'}"`,
      `"${r.check_out || '—'}"`,
      `"${r.duration || '—'}"`,
      `"${r.status || 'Offline'}"`,
      `"${r.date || new Date().toISOString().slice(0,10)}"`
    ].join(','));

    const csvContent = 'data:text/csv;charset=utf-8,' + headers.concat(rows).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Attendance_Reports_Export_${new Date().toISOString().slice(0,10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    showToast('Export Success', `Exported ${filteredReports.length} live attendance records to CSV.`, 'success');
  };

  const location = useLocation();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get('search');
    if (q !== null) {
      setSearch(q);
    }
    if (params.get('action') === 'export') {
      setTimeout(() => {
        exportToCSV();
      }, 200);
    }
  }, [location.search, filteredReports.length]);

  useEffect(() => {
    const handleExport = () => exportToCSV();
    window.addEventListener('subai_export_reports', handleExport);
    return () => window.removeEventListener('subai_export_reports', handleExport);
  }, [filteredReports.length]);

  return (
    <div className="responsive-page" style={{ padding: '24px', background: '#F8FAFC', minHeight: '100vh', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* Top Bar Header & Controls */}
      <div style={{
        background: '#FFFFFF',
        borderRadius: '16px',
        border: '1px solid #E2E8F0',
        padding: '24px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <div style={{
            width: 48,
            height: 48,
            borderRadius: '12px',
            background: 'linear-gradient(135deg, #1E5ADB 0%, #0F172A 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 4px 12px rgba(30, 90, 219, 0.25)'
          }}>
            <FileText size={24} color="white" />
          </div>
          <div>
            <h1 style={{ fontSize: '20px', fontWeight: '800', color: '#0F172A', margin: 0 }}>Reports & Analytics Command Center</h1>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '4px 0 0 0' }}>Comprehensive telemetry logs, check-in durations, and field performance analytics.</p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {/* Date Category Filter Bar (Today, Yesterday, This Month, Specific Month) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', background: '#FFFFFF', padding: '5px 7px', borderRadius: 12, border: '1px solid #E2E8F0', boxShadow: '0 1px 4px rgba(0,0,0,0.04)' }}>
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
                  onClick={() => setDateFilter(opt.id)}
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
                onChange={(e) => setSpecificMonth(e.target.value)}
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

          {/* Export CSV Button */}
          <button
            onClick={exportToCSV}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 16px',
              borderRadius: '8px',
              background: '#1E5ADB',
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: '700',
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(30, 90, 219, 0.25)',
              transition: 'all 0.15s ease'
            }}
          >
            <Download size={14} /> Export CSV
          </button>
        </div>
      </div>

      {/* Metric KPI Summary Cards */}
      <div className="responsive-kpi-5" style={{ gap: '16px' }}>
        <MetricKpiCard title="Total Logged" value={totalReports} icon={Users} color="#1E5ADB" bg="#EEF2FF" trend="Live Telemetry" />
        <MetricKpiCard title="Completed Shifts" value={completedCount} icon={CheckCircle2} color="#10B981" bg="#ECFDF5" trend="Finished" />
        <MetricKpiCard title="On Site Active" value={onSiteCount} icon={Building2} color="#F59E0B" bg="#FFFBEB" trend="Active Site" />
        <MetricKpiCard title="Mobile In Transit" value={inTransitCount} icon={Truck} color="#3B82F6" bg="#EFF6FF" trend="Field Mobile" />
        <MetricKpiCard title="Attendance Rate" value={`${attendanceRate}%`} icon={Clock} color="#8B5CF6" bg="#F3E8FF" trend="Live Rate" />
      </div>

      {/* Main Content Split: Datatable | 3 Telemetry Sidebar Charts */}
      <div className="responsive-split-layout" style={{ '--sidebar-col': '380px', gap: '24px', alignItems: 'start' }}>
        
        {/* LEFT COLUMN: Datatable Card */}
        <div style={{ background: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', overflow: 'hidden' }}>
          
          {/* Header Controls: Filter Tabs & Search */}
          <div style={{ padding: '20px 24px', borderBottom: '1px solid #F1F5F9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            
            {/* Filter Tabs */}
            <div style={{ display: 'flex', gap: '4px', background: '#F1F5F9', padding: '4px', borderRadius: '10px', flexWrap: 'wrap' }}>
              {[
                { val: 'all', label: 'All Reports', icon: Activity },
                { val: 'fixed', label: 'Fixed Site Reports', icon: Building2 },
                { val: 'mobile', label: 'Mobile Field Reports', icon: Truck },
              ].map(({ val, label, icon: Icon }) => (
                <button
                  key={val}
                  onClick={() => setReportType(val)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 14px',
                    borderRadius: '8px',
                    border: 'none',
                    background: reportType === val ? '#FFFFFF' : 'transparent',
                    color: reportType === val ? '#1E5ADB' : '#64748B',
                    fontWeight: '700',
                    fontSize: '12px',
                    cursor: 'pointer',
                    boxShadow: reportType === val ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <Icon size={13} /> {label}
                </button>
              ))}
            </div>

            {/* Search Input */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid #E2E8F0', borderRadius: '8px', padding: '6px 14px', background: '#F8FAFC', width: '240px' }}>
              <Search size={14} color="#94A3B8" />
              <input
                placeholder="Search records..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                style={{ border: 'none', background: 'transparent', outline: 'none', fontSize: 12, width: '100%', color: '#0F172A', fontWeight: 500 }}
              />
            </div>
          </div>

          {/* Datatable */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead style={{ background: '#F8FAFC' }}>
                <tr style={{ borderBottom: '1px solid #E2E8F0' }}>
                  {['EMPLOYEE', 'ID NUMBER', 'SITE', 'CHECK IN', 'CHECK OUT', 'DURATION', 'STATUS', 'ACTION'].map(h => (
                    <th key={h} style={{ padding: '12px 18px', textAlign: 'left', color: '#64748B', fontWeight: 700, fontSize: 11, letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredReports.length === 0 && (
                  <tr>
                    <td colSpan={8} style={{ textAlign: 'center', padding: '45px 20px', color: '#94A3B8', fontSize: 13, fontWeight: 500 }}>
                      No reports logged yet.
                    </td>
                  </tr>
                )}
                {filteredReports.map((row, i) => {
                  const statusStyle = STATUS_STYLES[row.status] || STATUS_STYLES['Offline'];
                  const empIdNumber = resolveEmployeeIdNumber(row);
                  return (
                    <tr
                      key={row.id || i}
                      style={{ borderBottom: '1px solid #F1F5F9', transition: 'background 0.15s' }}
                      onMouseOver={e => e.currentTarget.style.background = '#F8FAFC'}
                      onMouseOut={e => e.currentTarget.style.background = '#FFFFFF'}
                    >
                      <td style={{ padding: '12px 18px' }}>
                        <div style={{ fontWeight: 700, color: '#0F172A' }}>{row.employee_name || row.employeeName || 'Unknown Employee'}</div>
                      </td>
                      <td style={{ padding: '12px 18px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          padding: '3px 9px',
                          borderRadius: 8,
                          fontSize: 11.5,
                          fontWeight: 700,
                          background: String(row.workType || '').toLowerCase().includes('mobile') ? '#FFFBEB' : '#EFF6FF',
                          color: String(row.workType || '').toLowerCase().includes('mobile') ? '#B45309' : '#1D4ED8',
                          border: `1px solid ${String(row.workType || '').toLowerCase().includes('mobile') ? '#FDE68A' : '#BFDBFE'}`,
                        }}>
                          {empIdNumber}
                        </span>
                      </td>
                      <td style={{ padding: '12px 18px' }}>
                        <div style={{ fontWeight: 600, color: '#334155' }}>{row.site_name || row.site || '—'}</div>
                        {row.workType && (
                          <span style={{ fontSize: 10, fontWeight: 700, color: row.workType?.includes('Mobile') ? '#D97706' : '#1E5ADB', background: row.workType?.includes('Mobile') ? '#FEF3C7' : '#EFF6FF', padding: '2px 6px', borderRadius: '4px', display: 'inline-block', marginTop: 2 }}>
                            {row.workType}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 18px', color: '#475569', fontWeight: 600 }}>{formatReportTime(row.check_in || row.checkIn || row.timeIn)}</td>
                      <td style={{ padding: '12px 18px', color: '#475569', fontWeight: 600 }}>{formatReportTime(row.check_out || row.checkOut || row.timeOut)}</td>
                      <td style={{ padding: '12px 18px', color: '#0F172A', fontWeight: 700 }}>{row.duration || '—'}</td>
                      <td style={{ padding: '12px 18px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: statusStyle.bg, color: statusStyle.color, border: `1px solid ${statusStyle.border}`, padding: '4px 10px', borderRadius: 20, fontWeight: 700, fontSize: 11 }}>
                          <div style={{ width: 6, height: 6, borderRadius: '50%', background: statusStyle.dot }} />
                          {row.status || 'Offline'}
                        </div>
                        {(row.isLate || row.late || row.anomalyFlag === 'Late Check-In' || (row.status || '').toLowerCase() === 'late') && (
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
                        {(row.earlyCheckOut || row.earlyDeparture || row.anomalyFlag === 'Early Check-Out' || (row.minutesEarly && Number(row.minutesEarly) >= 15)) && (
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
                            <AlertCircle size={11} color="#DC2626" />
                            Early Check-Out{row.minutesEarly ? ` (-${formatMinutesToHoursMins(row.minutesEarly)})` : ''}
                          </div>
                        )}
                        {row.hasIncompleteSiteVisits && Array.isArray(row.unvisitedSites) && row.unvisitedSites.length > 0 && (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            marginLeft: 6,
                            background: '#FEF2F2',
                            color: '#B91C1C',
                            border: '1px solid #FECACA',
                            padding: '2px 8px',
                            borderRadius: 12,
                            fontSize: 10,
                            fontWeight: 700,
                          }}>
                            <AlertCircle size={11} color="#DC2626" />
                            Unvisited: {row.unvisitedSites.join(', ')}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px 18px', whiteSpace: 'nowrap' }}>
                        <button
                          onClick={() => setSelectedReport(row)}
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
                          <Eye size={13} color="#1E5ADB" /> Inspect
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ padding: '14px 24px', background: '#F8FAFC', borderTop: '1px solid #F1F5F9', fontSize: 12, color: '#64748B', fontWeight: 600, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>Showing {filteredReports.length} records</span>
            <span style={{ color: '#10B981' }}>● Live Stream Sync</span>
          </div>

        </div>

        {/* RIGHT COLUMN: 3 Telemetry Sidebar Charts */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          {/* Chart 1: Status Distribution Donut */}
          <div style={chartCardStyle}>
            <div style={chartHeaderStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <PieIcon size={16} color="#1E5ADB" />
                <h3 style={{ fontSize: '13px', fontWeight: '800', color: '#0F172A', margin: 0 }}>Shift Status Breakdown</h3>
              </div>
              <span style={{ fontSize: '10px', fontWeight: '700', color: '#64748B' }}>REALTIME</span>
            </div>
            <div style={{ height: 170, position: 'relative' }}>
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={statusPieData} cx="50%" cy="50%" innerRadius={45} outerRadius={68} paddingAngle={4} dataKey="value">
                    {statusPieData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <RechartsTooltip contentStyle={{ background: '#0F172A', color: 'white', borderRadius: 8, fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
              <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', textAlign: 'center' }}>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#0F172A' }}>{totalReports}</div>
                <div style={{ fontSize: 9, fontWeight: 700, color: '#64748B' }}>REPORTS</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', borderTop: '1px solid #F1F5F9', paddingTop: '10px' }}>
              {statusPieData.map(item => (
                <div key={item.name} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: '#475569', fontWeight: '600' }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: item.color }} />
                  {item.name}: <strong style={{ color: '#0F172A' }}>{item.value}</strong>
                </div>
              ))}
            </div>
          </div>

          {/* Chart 2: Fixed vs Mobile Staff Comparison */}
          <div style={chartCardStyle}>
            <div style={chartHeaderStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <BarChart2 size={16} color="#8B5CF6" />
                <h3 style={{ fontSize: '13px', fontWeight: '800', color: '#0F172A', margin: 0 }}>Staff & Active Metrics</h3>
              </div>
              <span style={{ fontSize: '10px', fontWeight: '700', color: '#8B5CF6', background: '#F3E8FF', padding: '2px 6px', borderRadius: '4px' }}>BY TYPE</span>
            </div>
            <div style={{ height: 160 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={workTypeHoursData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <RechartsTooltip contentStyle={{ background: '#0F172A', color: 'white', borderRadius: 8, fontSize: 11 }} />
                  <Bar dataKey="Staff" fill="#1E5ADB" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Active" fill="#10B981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Chart 3: Live Check-in Volume Trend Stream */}
          <div style={chartCardStyle}>
            <div style={chartHeaderStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <TrendingUp size={16} color="#10B981" />
                <h3 style={{ fontSize: '13px', fontWeight: '800', color: '#0F172A', margin: 0 }}>Check-in Volume Stream</h3>
              </div>
              <span style={{ fontSize: '10px', fontWeight: '700', color: '#10B981', background: '#ECFDF5', padding: '2px 6px', borderRadius: '4px' }}>VOLUME</span>
            </div>
            <div style={{ height: 140 }}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={weeklyTrendData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="reportsColor" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.4}/>
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0.0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 10, fill: '#64748B' }} axisLine={false} tickLine={false} />
                  <RechartsTooltip contentStyle={{ background: '#0F172A', color: 'white', borderRadius: 8, fontSize: 11 }} />
                  <Area type="monotone" dataKey="checkIns" stroke="#10B981" strokeWidth={2} fillOpacity={1} fill="url(#reportsColor)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

        </div>

      </div>

      {/* INSPECTION MODAL */}
      {selectedReport && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '20px'
        }}>
          <div style={{
            background: '#FFFFFF', borderRadius: '20px', width: '100%', maxWidth: '520px',
            boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1), 0 10px 10px -5px rgba(0,0,0,0.04)',
            overflow: 'hidden', border: '1px solid #E2E8F0'
          }}>
            <div style={{ padding: '20px 24px', background: '#0F172A', color: 'white', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 800, margin: 0 }}>Attendance Report Details</h3>
                <p style={{ fontSize: 11, color: '#94A3B8', margin: '2px 0 0 0' }}>Employee ID: {resolveEmployeeIdNumber(selectedReport)}</p>
              </div>
              <button onClick={() => setSelectedReport(null)} style={{ background: 'transparent', border: 'none', color: '#94A3B8', cursor: 'pointer' }}><X size={18} /></button>
            </div>

            <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', background: '#F8FAFC', padding: '16px', borderRadius: '12px', border: '1px solid #F1F5F9' }}>
                <div>
                  <span style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>EMPLOYEE</span>
                  <div style={{ fontSize: 14, fontWeight: 800, color: '#0F172A' }}>{selectedReport.employee_name || selectedReport.employeeName || 'Unknown'}</div>
                </div>
                <div>
                  <span style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>WORK TYPE</span>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#1E5ADB' }}>{selectedReport.workType || 'Fixed Site Employee'}</div>
                </div>
                <div>
                  <span style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>LOCATION / ROUTE</span>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>{selectedReport.site_name || selectedReport.site || '—'}</div>
                </div>
                <div>
                  <span style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>STATUS</span>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#10B981' }}>{selectedReport.status || 'Offline'}</div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                <div style={{ background: '#EEF2FF', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                  <div style={{ fontSize: 10, color: '#1E5ADB', fontWeight: 700 }}>CHECK IN</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>{formatReportTime(selectedReport.check_in || selectedReport.checkIn || selectedReport.timeIn)}</div>
                </div>
                <div style={{ background: '#FFFBEB', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                  <div style={{ fontSize: 10, color: '#D97706', fontWeight: 700 }}>CHECK OUT</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>{formatReportTime(selectedReport.check_out || selectedReport.checkOut || selectedReport.timeOut)}</div>
                </div>
                <div style={{ background: '#ECFDF5', padding: '10px', borderRadius: '8px', textAlign: 'center' }}>
                  <div style={{ fontSize: 10, color: '#059669', fontWeight: 700 }}>DURATION</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0F172A', marginTop: 2 }}>{selectedReport.duration || '—'}</div>
                </div>
              </div>

              {Array.isArray(selectedReport.siteVisits) && selectedReport.siteVisits.length > 0 && (
                <div style={{ background: '#F8FAFC', padding: '12px', borderRadius: '10px', border: '1px solid #E2E8F0', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: '#475569', fontWeight: 800 }}>SITE VISIT VERIFICATION LOG</span>
                    <span style={{
                      fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 10,
                      background: selectedReport.hasIncompleteSiteVisits ? '#FEF2F2' : '#ECFDF5',
                      color: selectedReport.hasIncompleteSiteVisits ? '#DC2626' : '#059669',
                    }}>
                      {(selectedReport.completedSites || []).length}/{selectedReport.totalAssignedSites || selectedReport.siteVisits.length} Completed
                    </span>
                  </div>
                  {selectedReport.siteVisits.map((sv, idx) => (
                    <div key={`sv_${idx}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, background: '#FFFFFF', padding: '8px 10px', borderRadius: 8, border: '1px solid #F1F5F9' }}>
                      <div>
                        <div style={{ fontWeight: 700, color: '#0F172A' }}>{sv.siteName}</div>
                        <div style={{ fontSize: 10.5, color: '#64748B', marginTop: 2 }}>
                          {sv.arrivedAt ? `Arrived ${formatReportTime(sv.arrivedAt)}` : 'Not visited'}
                          {sv.departedAt ? ` • Departed ${formatReportTime(sv.departedAt)}` : ''}
                        </div>
                      </div>
                      <span style={{
                        fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 10,
                        background: sv.status === 'Completed' ? '#ECFDF5' : (sv.status === 'Arrived' ? '#FFFBEB' : '#FEF2F2'),
                        color: sv.status === 'Completed' ? '#059669' : (sv.status === 'Arrived' ? '#B45309' : '#DC2626'),
                      }}>
                        {sv.status === 'Completed' ? '✓ Visited' : (sv.status === 'Arrived' ? 'On Site' : '✕ Unvisited')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {selectedReport.notes && (
                <div>
                  <span style={{ fontSize: 11, color: '#64748B', fontWeight: 600 }}>LOGGED NOTES</span>
                  <div style={{ fontSize: 12, color: '#334155', background: '#F8FAFC', padding: '10px', borderRadius: '8px', border: '1px solid #E2E8F0', marginTop: 4 }}>
                    {selectedReport.notes}
                  </div>
                </div>
              )}
            </div>

            <div style={{ padding: '16px 24px', background: '#F8FAFC', borderTop: '1px solid #F1F5F9', display: 'flex', justifyContent: 'flex-end' }}>
              <button onClick={() => setSelectedReport(null)} style={{ padding: '8px 18px', borderRadius: '8px', background: '#0F172A', color: 'white', border: 'none', fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}>Close Inspection</button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

// Reusable Metric Card
function MetricKpiCard({ title, value, icon: Icon, color, bg, trend }) {
  return (
    <div style={{ background: '#FFFFFF', padding: '18px 20px', borderRadius: '16px', border: '1px solid #E2E8F0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ width: 36, height: 36, borderRadius: '10px', background: bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={18} color={color} />
        </div>
        <span style={{ fontSize: '10px', fontWeight: '700', color: color, background: bg, padding: '2px 8px', borderRadius: '10px' }}>{trend}</span>
      </div>
      <div>
        <div style={{ fontSize: '22px', fontWeight: '800', color: '#0F172A', lineHeight: 1.1 }}>{value}</div>
        <div style={{ fontSize: '12px', fontWeight: '600', color: '#64748B', marginTop: '4px' }}>{title}</div>
      </div>
    </div>
  );
}

const chartCardStyle = {
  background: '#FFFFFF',
  borderRadius: '16px',
  border: '1px solid #E2E8F0',
  padding: '16px',
  boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
  display: 'flex',
  flexDirection: 'column',
  gap: '12px'
};

const chartHeaderStyle = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  borderBottom: '1px solid #F1F5F9',
  paddingBottom: '8px'
};