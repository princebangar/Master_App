import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Car,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock,
  CreditCard,
  IndianRupee,
  Navigation,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { adminService } from '../../services/adminService';
import { BACKEND_LABEL } from '../../../../shared/api/runtimeConfig';

const DASHBOARD_REFRESH_INTERVAL_MS = 20000;

const formatCurrency = (value) => {
  const num = Number(value || 0);
  return '₹' + num.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
};

const CustomTooltip = ({ active, payload, label }) => {
  if (active && payload && payload.length) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white/95 p-3 text-xs shadow-lg backdrop-blur-sm">
        <p className="font-semibold text-slate-800 mb-1">{label}</p>
        {payload.map((entry, index) => (
          <p key={`tooltip-${index}`} className="flex items-center gap-2 text-slate-600">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: entry.color }} />
            <span className="capitalize">{entry.name}:</span>
            <span className="font-bold text-slate-900">
              {entry.name.toLowerCase().includes('revenue') || entry.name.toLowerCase().includes('fare')
                ? formatCurrency(entry.value)
                : entry.value}
            </span>
          </p>
        ))}
      </div>
    );
  }
  return null;
};

// ── Metric Card ──────────────────────────────────────────────────────────────
const StatCard = ({ title, value, helper, icon: Icon, iconColor, iconBg, trend, badge, onClick }) => {
  return (
    <div
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => e.key === 'Enter' && onClick() : undefined}
      className={`group relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm transition-all duration-200 ${
        onClick ? 'cursor-pointer hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 truncate">{title}</p>
          <div className="mt-2 flex items-baseline gap-2">
            <h3 className="text-2xl font-bold tracking-tight text-slate-900">{value}</h3>
            {trend !== undefined && trend !== null && (
              <span
                className={`inline-flex items-center text-xs font-semibold ${
                  trend >= 0 ? 'text-emerald-600' : 'text-rose-600'
                }`}
              >
                {trend >= 0 ? <TrendingUp size={13} className="mr-0.5" /> : <TrendingDown size={13} className="mr-0.5" />}
                {Math.abs(trend)}%
              </span>
            )}
          </div>
          {helper && <p className="mt-1.5 text-xs text-slate-500 truncate">{helper}</p>}
          {badge && (
            <div className="mt-2.5">
              <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}>
                {badge.text}
              </span>
            </div>
          )}
        </div>
        <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${iconBg} ${iconColor} transition-transform duration-200 group-hover:scale-105`}>
          <Icon size={20} strokeWidth={2.2} />
        </div>
      </div>
      {onClick && (
        <div className="absolute right-2.5 bottom-2.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
          <ArrowUpRight size={14} className="text-slate-400" />
        </div>
      )}
    </div>
  );
};

// ── Dashboard Skeleton Loader ────────────────────────────────────────────────
const DashboardSkeleton = () => (
  <div className="space-y-6">
    <div className="h-10 w-64 animate-pulse rounded-lg bg-slate-200" />
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={`skel-card-${i}`} className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white p-5" />
      ))}
    </div>
    <div className="h-24 animate-pulse rounded-2xl border border-slate-200 bg-white p-5" />
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2" />
      <div className="h-80 animate-pulse rounded-2xl border border-slate-200 bg-white p-5" />
    </div>
  </div>
);

// ── Main Dashboard ───────────────────────────────────────────────────────────
export default function MainDashboard() {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [dashboardError, setDashboardError] = useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [tripPeriod, setTripPeriod] = useState('today'); // 'today' | 'overall'

  const fetchDashboardData = useCallback(async ({ silent = false } = {}) => {
    try {
      if (silent) {
        setIsRefreshing(true);
      } else {
        setIsLoading(true);
      }
      const response = await adminService.getDashboardData();
      const data = response?.data || response;
      setDashboard(data || {});
      setDashboardError('');
      setLastUpdatedAt(new Date());
    } catch (err) {
      console.error('Dashboard Fetch Error:', err);
      setDashboardError(
        err?.status
          ? err?.message || 'Dashboard metrics could not be loaded.'
          : `Dashboard backend is unreachable at ${BACKEND_LABEL}. Please ensure the server is running.`
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();

    const intervalId = window.setInterval(() => {
      fetchDashboardData({ silent: true });
    }, DASHBOARD_REFRESH_INTERVAL_MS);

    const handleWindowFocus = () => {
      fetchDashboardData({ silent: true });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        fetchDashboardData({ silent: true });
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchDashboardData]);

  // Data Selectors
  const todayTrips = dashboard?.todayTrips || {};
  const overallTrips = dashboard?.overallTrips || {};
  const todayEarnings = dashboard?.todayEarnings || {};
  const overallEarnings = dashboard?.overallEarnings || {};
  const cancelChart = dashboard?.cancelChart || {};
  const notifiedSos = dashboard?.notifiedSos || {};
  const totalDrivers = dashboard?.totalDrivers || {};
  const totalUsers = dashboard?.totalUsers || 0;
  const passengers = dashboard?.passengers || {};
  const live = dashboard?.live || {};
  const trend = dashboard?.trend || [];
  const utilisation = Number(dashboard?.utilisation ?? totalDrivers?.utilisation ?? 0);
  const showMoney = dashboard?.financeVisible !== false;

  // Active Trip Period Data for Donut Chart
  const activeTripStats = tripPeriod === 'today' ? todayTrips : overallTrips;
  const tripPieData = useMemo(() => {
    const completed = Number(activeTripStats.completed || 0);
    const cancelled = Number(activeTripStats.cancelled || 0);
    const scheduled = Number(activeTripStats.scheduled || 0);
    const total = completed + cancelled + scheduled;

    if (total === 0) {
      return [{ name: 'No Trips', value: 1, color: '#e2e8f0' }];
    }

    return [
      { name: 'Completed', value: completed, color: '#10b981' },
      { name: 'Cancelled', value: cancelled, color: '#ef4444' },
      { name: 'Scheduled', value: scheduled, color: '#3b82f6' },
    ];
  }, [activeTripStats.completed, activeTripStats.cancelled, activeTripStats.scheduled]);

  const activeTripTotal =
    Number(activeTripStats.completed || 0) +
    Number(activeTripStats.cancelled || 0) +
    Number(activeTripStats.scheduled || 0);

  // Revenue & Trajectory Data for Area Chart
  const revenueChartData = useMemo(() => {
    if (Array.isArray(trend) && trend.length > 0) {
      return trend.map((t) => ({
        label: t.label || t.key,
        revenue: Number(t.grossFare || 0),
        completed: Number(t.completed || 0),
        requested: Number(t.requested || 0),
      }));
    }
    if (Array.isArray(overallEarnings.chart) && overallEarnings.chart.length > 0) {
      return overallEarnings.chart.map((p) => ({
        label: p.label,
        revenue: Number(p.amount || 0),
        completed: 0,
        requested: 0,
      }));
    }
    return [
      { label: 'Mon', revenue: 0, completed: 0, requested: 0 },
      { label: 'Tue', revenue: 0, completed: 0, requested: 0 },
      { label: 'Wed', revenue: 0, completed: 0, requested: 0 },
      { label: 'Thu', revenue: 0, completed: 0, requested: 0 },
      { label: 'Fri', revenue: 0, completed: 0, requested: 0 },
      { label: 'Sat', revenue: 0, completed: 0, requested: 0 },
      { label: 'Sun', revenue: 0, completed: 0, requested: 0 },
    ];
  }, [trend, overallEarnings.chart]);

  // Cancellation Reasons Data
  const cancelBarData = useMemo(() => {
    return [
      { reason: 'User Cancelled', count: Number(cancelChart.byUser || 0), fill: '#f59e0b' },
      { reason: 'Driver Cancelled', count: Number(cancelChart.byDriver || 0), fill: '#ef4444' },
      { reason: 'No Driver Found', count: Number(cancelChart.noDriver || 0), fill: '#6366f1' },
      { reason: 'Admin/System', count: Number(cancelChart.byAdmin || 0) + Number(cancelChart.bySystem || 0), fill: '#8b5cf6' },
    ];
  }, [cancelChart.byUser, cancelChart.byDriver, cancelChart.noDriver, cancelChart.byAdmin, cancelChart.bySystem]);

  return (
    <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 animate-in fade-in duration-300">
      {/* ── Top Header Bar ──────────────────────────────────────────────── */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 mb-1">
            <span>Taxi Panel</span>
            <ChevronRight size={12} className="text-slate-400" />
            <span className="font-semibold text-slate-800">Operations Command</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Taxi & Fleet Overview</h1>
        </div>

        <div className="flex items-center gap-2.5">
          {lastUpdatedAt && (
            <span className="text-xs text-slate-500 hidden md:inline">
              Updated {lastUpdatedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )}

          <div className="flex items-center gap-1.5 rounded-full border border-emerald-200/80 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
            Live
          </div>

          <button
            type="button"
            onClick={() => fetchDashboardData({ silent: false })}
            disabled={isLoading || isRefreshing}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 hover:text-slate-900 active:scale-95 disabled:opacity-50"
          >
            <RefreshCw size={13} className={isRefreshing ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* ── Backend Error Banner ────────────────────────────────────────── */}
      {dashboardError && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900 shadow-sm">
          <CircleAlert size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="flex-1 text-xs">
            <p className="font-bold text-amber-800">Live Data Unavailable</p>
            <p className="mt-0.5 text-amber-700">{dashboardError}</p>
          </div>
          <button
            type="button"
            onClick={() => fetchDashboardData()}
            className="shrink-0 text-xs font-semibold underline hover:text-amber-950"
          >
            Retry
          </button>
        </div>
      )}

      {isLoading ? (
        <DashboardSkeleton />
      ) : (
        <>
          {/* ── Key Metrics Cards ───────────────────────────────────────── */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              title="Drivers Registered"
              value={totalDrivers.total || 0}
              helper={`${totalDrivers.approved || 0} approved across all fleets`}
              icon={UserCheck}
              iconColor="text-emerald-600"
              iconBg="bg-emerald-50"
              badge={{
                text: `${totalDrivers.online || 0} Online Now`,
                className: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
              }}
              onClick={() => navigate('/taxi/admin/drivers')}
            />

            <StatCard
              title="Awaiting Approval"
              value={totalDrivers.pending || 0}
              helper="New driver verification requests"
              icon={Clock}
              iconColor="text-amber-600"
              iconBg="bg-amber-50"
              badge={{
                text: totalDrivers.pending > 0 ? 'Action Required' : 'All Clear',
                className:
                  totalDrivers.pending > 0
                    ? 'bg-amber-100 text-amber-800 font-bold'
                    : 'bg-slate-100 text-slate-600',
              }}
              onClick={() => navigate('/taxi/admin/drivers/pending')}
            />

            <StatCard
              title="Registered Passengers"
              value={totalUsers || 0}
              helper={`${passengers.active || totalUsers} active customer accounts`}
              icon={Users}
              iconColor="text-indigo-600"
              iconBg="bg-indigo-50"
              badge={{
                text: `${passengers.new || 0} New this week`,
                className: 'bg-indigo-50 text-indigo-700 border border-indigo-200',
              }}
              onClick={() => navigate('/taxi/admin/users')}
            />

            <StatCard
              title="Today's Fares"
              value={showMoney ? formatCurrency(todayEarnings.total) : '•••'}
              helper={`${todayTrips.completed || 0} completed rides today`}
              icon={IndianRupee}
              iconColor="text-sky-600"
              iconBg="bg-sky-50"
              badge={{
                text: showMoney ? `Comm: ${formatCurrency(todayEarnings.admin_commission)}` : 'Secured',
                className: 'bg-sky-50 text-sky-700 border border-sky-200',
              }}
              onClick={() => navigate('/taxi/admin/earnings')}
            />
          </div>

          {/* ── Live Fleet & Ride Status Strip ───────────────────────────── */}
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                  <Activity size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Live Ride & Fleet Status</h3>
                  <p className="text-xs text-slate-500">Realtime activity tracking across the active operating zones</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => navigate('/taxi/admin/ongoing')}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 hover:underline"
              >
                View Ongoing Trips <ArrowUpRight size={13} />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-600">
                  <Radio size={18} className="animate-pulse" />
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Searching</p>
                  <p className="text-xl font-bold text-slate-900">{live.searching || 0}</p>
                </div>
              </div>

              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
                  <Navigation size={18} />
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Ongoing Trips</p>
                  <p className="text-xl font-bold text-slate-900">{live.ongoing || 0}</p>
                </div>
              </div>

              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-100 text-blue-600">
                  <Car size={18} />
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Available Drivers</p>
                  <p className="text-xl font-bold text-slate-900">{totalDrivers.available || 0}</p>
                </div>
              </div>

              <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-purple-100 text-purple-600">
                  <Activity size={18} />
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Fleet Utilisation</p>
                  <div className="flex items-baseline gap-1.5">
                    <p className="text-xl font-bold text-slate-900">{utilisation}%</p>
                    <span className="text-[11px] text-slate-400">busy</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* ── Charts: Revenue Trajectory & Trips Breakdown ─────────────── */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {/* Revenue / Earnings Trajectory */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm lg:col-span-2 flex flex-col">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Fare & Volume Trajectory</h3>
                  <p className="text-xs text-slate-500">Gross booking revenue and ride demand over time</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" /> Gross Fares
                  </span>
                </div>
              </div>

              <div className="mt-4 h-72 w-full flex-1 min-h-[280px]">
                <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0} debounce={200}>
                  <AreaChart data={revenueChartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="taxiFareGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={{ stroke: '#e2e8f0' }}
                      tick={{ fill: '#64748b', fontSize: 11 }}
                    />
                    <YAxis
                      tickLine={false}
                      axisLine={false}
                      tick={{ fill: '#64748b', fontSize: 11 }}
                      tickFormatter={(val) => (val >= 1000 ? `₹${(val / 1000).toFixed(0)}k` : `₹${val}`)}
                    />
                    <Tooltip content={<CustomTooltip />} />
                    <Area
                      type="monotone"
                      dataKey="revenue"
                      name="Revenue"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#taxiFareGradient)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Trips Breakdown Donut */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-base font-bold text-slate-900">Ride Distribution</h3>
                <div className="flex rounded-lg border border-slate-200 p-0.5 text-xs bg-slate-50">
                  <button
                    type="button"
                    onClick={() => setTripPeriod('today')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      tripPeriod === 'today' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => setTripPeriod('overall')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      tripPeriod === 'overall' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-900'
                    }`}
                  >
                    Overall
                  </button>
                </div>
              </div>

              <div className="relative mt-4 flex flex-1 items-center justify-center min-h-[200px]">
                <ResponsiveContainer width="100%" height={210} minWidth={0} minHeight={0}>
                  <PieChart>
                    <Pie
                      data={tripPieData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={62}
                      outerRadius={82}
                      paddingAngle={3}
                      stroke="none"
                    >
                      {tripPieData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip content={<CustomTooltip />} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Total Rides</span>
                  <span className="text-2xl font-black text-slate-900">{activeTripTotal}</span>
                </div>
              </div>

              <div className="mt-2 space-y-2.5 border-t border-slate-100 pt-3">
                {[
                  { label: 'Completed Rides', count: activeTripStats.completed || 0, color: 'bg-emerald-500' },
                  { label: 'Cancelled Rides', count: activeTripStats.cancelled || 0, color: 'bg-rose-500' },
                  { label: 'Scheduled Rides', count: activeTripStats.scheduled || 0, color: 'bg-blue-500' },
                ].map((item) => (
                  <div key={item.label} className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-slate-600">
                      <span className={`h-2.5 w-2.5 rounded-full ${item.color}`} />
                      {item.label}
                    </span>
                    <span className="font-bold text-slate-900">{item.count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* ── Financial Distribution & Payment Modes ───────────────────── */}
          {showMoney && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Earnings Breakdown */}
              <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">Overall Financials</h3>
                    <p className="text-xs text-slate-500">Cumulative earnings and commission split</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/taxi/admin/earnings')}
                    className="text-xs font-semibold text-indigo-600 hover:underline inline-flex items-center gap-1"
                  >
                    Finance Report <ArrowUpRight size={13} />
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Gross Bookings</p>
                    <p className="mt-1 text-lg font-bold text-slate-900">{formatCurrency(overallEarnings.total)}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{overallEarnings.trips || 0} total trips</p>
                  </div>

                  <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500">Platform Comm.</p>
                    <p className="mt-1 text-lg font-bold text-indigo-900">{formatCurrency(overallEarnings.admin_commission)}</p>
                    <p className="mt-0.5 text-[11px] text-indigo-600">Admin revenue</p>
                  </div>

                  <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 p-3.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600">Driver Payouts</p>
                    <p className="mt-1 text-lg font-bold text-emerald-900">{formatCurrency(overallEarnings.driver_earnings)}</p>
                    <p className="mt-0.5 text-[11px] text-emerald-600">Disbursed to drivers</p>
                  </div>
                </div>

                <div className="mt-4 space-y-2 rounded-xl bg-slate-50 p-3 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Payment Methods Distribution:</span>
                    <span className="font-semibold text-slate-800">
                      Cash {formatCurrency(overallEarnings.by_cash)} | Card {formatCurrency(overallEarnings.by_card)} | Wallet {formatCurrency(overallEarnings.by_wallet)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Payment Methods Visual Breakdown */}
              <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm flex flex-col justify-between">
                <div className="border-b border-slate-100 pb-3">
                  <h3 className="text-base font-bold text-slate-900">Payment Channels</h3>
                  <p className="text-xs text-slate-500">Passenger settlement method split</p>
                </div>

                <div className="my-auto space-y-4 py-3">
                  {[
                    {
                      label: 'Cash on Ride',
                      amount: overallEarnings.by_cash || 0,
                      total: overallEarnings.total || 1,
                      icon: Wallet,
                      color: 'bg-emerald-500',
                      badge: 'Direct to Driver',
                    },
                    {
                      label: 'In-App Wallet',
                      amount: overallEarnings.by_wallet || 0,
                      total: overallEarnings.total || 1,
                      icon: Wallet,
                      color: 'bg-indigo-500',
                      badge: 'Digital Balance',
                    },
                    {
                      label: 'Card & UPI / Online',
                      amount: overallEarnings.by_card || 0,
                      total: overallEarnings.total || 1,
                      icon: CreditCard,
                      color: 'bg-sky-500',
                      badge: 'Payment Gateway',
                    },
                  ].map((method) => {
                    const percent = Math.min(100, Math.round(((Number(method.amount) || 0) / (Number(method.total) || 1)) * 100));
                    const Icon = method.icon;

                    return (
                      <div key={method.label} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="flex items-center gap-2 font-semibold text-slate-700">
                            <Icon size={14} className="text-slate-500" />
                            {method.label}
                            <span className="text-[10px] font-normal text-slate-400">({method.badge})</span>
                          </span>
                          <span className="font-bold text-slate-900">
                            {formatCurrency(method.amount)}{' '}
                            <span className="text-slate-400 font-normal">({percent}%)</span>
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${method.color}`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="border-t border-slate-100 pt-3 text-xs text-slate-500">
                  <span>Net Platform Margin: </span>
                  <span className="font-bold text-slate-800">
                    {formatCurrency(overallEarnings.net_earnings || overallEarnings.admin_commission)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* ── Cancellation Analysis & Safety Desk ─────────────────────── */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {/* Cancellation Bar Chart */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm lg:col-span-2">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Cancellation Insights</h3>
                  <p className="text-xs text-slate-500">
                    Total: {cancelChart.total || 0} cancellations{' '}
                    {dashboard?.cancellationRate !== undefined && `(${dashboard.cancellationRate}% rate)`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/taxi/admin/trips')}
                  className="text-xs font-semibold text-indigo-600 hover:underline inline-flex items-center gap-1"
                >
                  View Trips <ArrowUpRight size={13} />
                </button>
              </div>

              <div className="mt-4 h-56 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                  <BarChart data={cancelBarData} margin={{ top: 10, right: 10, left: 0, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis
                      dataKey="reason"
                      tickLine={false}
                      axisLine={{ stroke: '#e2e8f0' }}
                      tick={{ fill: '#64748b', fontSize: 11 }}
                    />
                    <YAxis tickLine={false} axisLine={false} tick={{ fill: '#64748b', fontSize: 11 }} allowDecimals={false} />
                    <Tooltip content={<CustomTooltip />} />
                    <Bar dataKey="count" name="Cancelled" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 border-t border-slate-100 pt-3">
                <div className="text-center">
                  <p className="text-[10px] font-semibold uppercase text-slate-400">By User</p>
                  <p className="text-base font-bold text-amber-600">{cancelChart.byUser || 0}</p>
                </div>
                <div className="text-center">
                  <p className="text-[10px] font-semibold uppercase text-slate-400">By Driver</p>
                  <p className="text-base font-bold text-rose-600">{cancelChart.byDriver || 0}</p>
                </div>
                <div className="text-center">
                  <p className="text-[10px] font-semibold uppercase text-slate-400">No Driver</p>
                  <p className="text-base font-bold text-indigo-600">{cancelChart.noDriver || 0}</p>
                </div>
                <div className="text-center">
                  <p className="text-[10px] font-semibold uppercase text-slate-400">Admin/System</p>
                  <p className="text-base font-bold text-purple-600">
                    {(cancelChart.byAdmin || 0) + (cancelChart.bySystem || 0)}
                  </p>
                </div>
              </div>
            </div>

            {/* Emergency & SOS Safety Center */}
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <div
                      className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                        Number(notifiedSos.total || 0) > 0 ? 'bg-rose-100 text-rose-600' : 'bg-emerald-100 text-emerald-600'
                      }`}
                    >
                      <ShieldAlert size={18} />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">SOS & Safety</h3>
                      <p className="text-xs text-slate-500">Live emergency monitoring</p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      Number(notifiedSos.total || 0) > 0
                        ? 'bg-rose-100 text-rose-700 animate-pulse'
                        : 'bg-emerald-100 text-emerald-700'
                    }`}
                  >
                    {Number(notifiedSos.total || 0) > 0 ? 'Attention' : 'Secure'}
                  </span>
                </div>

                <div className="my-6 text-center">
                  <div
                    className={`mx-auto flex h-20 w-20 items-center justify-center rounded-full ${
                      Number(notifiedSos.total || 0) > 0 ? 'bg-rose-50 text-rose-600 ring-8 ring-rose-50/50' : 'bg-emerald-50 text-emerald-600 ring-8 ring-emerald-50/50'
                    }`}
                  >
                    {Number(notifiedSos.total || 0) > 0 ? <AlertTriangle size={36} /> : <CheckCircle2 size={36} />}
                  </div>
                  <h4 className="mt-4 text-3xl font-black text-slate-900">{notifiedSos.total || 0}</h4>
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mt-1">
                    {Number(notifiedSos.total || 0) > 0 ? 'Active Emergency Alerts' : 'No Active Safety Triggers'}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Assigned: {notifiedSos.assigned || 0} · Resolved: {notifiedSos.closed || 0}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => navigate('/taxi/admin/safety/sos')}
                className="w-full rounded-xl bg-slate-900 py-2.5 text-center text-xs font-semibold text-white shadow-sm transition hover:bg-slate-800 active:scale-98"
              >
                Open Safety & SOS Center
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
