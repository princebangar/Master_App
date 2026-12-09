import React from 'react';
import { IndianRupee, TrendingUp, Clock, BarChart4, Wallet, ShieldCheck, Loader2, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../../../../shared/api/axiosInstance';

// Every number on this page comes from GET /admin/finance/overview: the ride settlement records and the wallet ledger. Nothing is estimated here.
const money = (value) => `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

const RANGES = [
  { label: '7 Days', days: 7 },
  { label: '30 Days', days: 30 },
  { label: '90 Days', days: 90 },
];

const STATUS = {
  pending: { label: 'Pending', className: 'bg-amber-50 text-amber-600 border-amber-100' },
  approved: { label: 'Approved', className: 'bg-sky-50 text-sky-600 border-sky-100' },
  paid: { label: 'Paid', className: 'bg-green-50 text-green-600 border-green-100' },
  rejected: { label: 'Rejected', className: 'bg-red-50 text-red-600 border-red-100' },
  cancelled: { label: 'Cancelled', className: 'bg-red-50 text-red-600 border-red-100' },
};

const isoDay = (date) => date.toISOString().slice(0, 10);

const Finance = () => {
  const [days, setDays] = React.useState(30);
  const [data, setData] = React.useState(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    setIsLoading(true);
    setError('');
    try {
      const from = isoDay(new Date(Date.now() - days * 86_400_000));
      const response = await api.get('/admin/finance/overview', { params: { from } });
      setData(response?.data || null);
    } catch (err) {
      setData(null);
      setError(err?.message || 'Could not load the finance overview.');
    } finally {
      setIsLoading(false);
    }
  }, [days]);

  React.useEffect(() => { load(); }, [load]);

  const summary = data?.summary || {};
  const ledger = summary.ledger || {};
  const daily = Array.isArray(data?.daily) ? data.daily : [];
  const recent = Array.isArray(data?.recentWithdrawals) ? data.recentWithdrawals : [];
  const waiting = data?.withdrawalsWaiting || { count: 0, amount: 0 };
  const peak = Math.max(...daily.map((d) => d.grossFare), 0);
  const collected = (summary.cashCollected || 0) + (summary.onlineCollected || 0);
  const share = (part) => (collected ? Math.round((part / collected) * 100) : 0);

  const cards = [
    { label: 'Gross Fares', value: money(summary.grossFare), helper: `${summary.totalTrips || 0} settled trips`, tone: 'text-gray-900' },
    { label: 'Platform Commission', value: money(summary.adminCommission), helper: `Average ${money(summary.averageCommission)} per trip`, tone: 'text-gray-900' },
    { label: 'Driver Earnings', value: money(summary.driverEarnings), helper: collected ? `${share(summary.driverEarnings)}% of fares collected` : 'No trips yet', tone: 'text-gray-900' },
    { label: 'Pending Payouts', value: money(waiting.amount), helper: `${waiting.count} requests unprocessed`, tone: 'text-primary' },
  ];

  const breakdown = [
    { label: 'Collected in cash by drivers', value: summary.cashCollected, color: 'bg-primary' },
    { label: 'Collected online by the platform', value: summary.onlineCollected, color: 'bg-blue-500' },
  ];

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-gray-900">Financial Management</h1>
          <p className="text-gray-400 font-bold text-[11px] mt-1 uppercase tracking-widest leading-none">Net Revenue, Commissions & Payouts</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={load}
            className="bg-gray-50 border border-gray-200 text-gray-600 px-4 py-2 rounded-lg text-[13px] font-bold hover:bg-gray-100 flex items-center gap-2"
          >
            <RefreshCw size={16} className={isLoading ? 'animate-spin' : ''} /> Refresh
          </button>
          <Link
            to="/taxi/admin/drivers/wallet/withdrawals"
            className="bg-black text-white px-4 py-2 rounded-lg text-[13px] font-bold hover:opacity-80 flex items-center gap-2 inline-flex"
          >
            <Wallet size={16} /> Process Payouts
          </Link>
        </div>
      </div>

      {error ? <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-700">{error}</div> : null}

      <div className="grid grid-cols-4 gap-6">
        {cards.map((card) => (
          <div key={card.label} className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{card.label}</p>
            <p className={`text-3xl font-black mt-2 tracking-tight ${card.tone}`}>{isLoading ? '...' : card.value}</p>
            <div className="flex items-center gap-1 text-gray-400 text-[11px] font-bold mt-2">
              {card.label === 'Pending Payouts' ? <Clock size={14} /> : <TrendingUp size={14} />} {card.helper}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-8">
        <div className="col-span-2 bg-white rounded-2xl border border-gray-100 p-8 shadow-sm">
          <div className="flex items-center justify-between mb-8">
            <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
              <BarChart4 size={20} className="text-primary" /> Fares Settled Per Day
            </h3>
            <div className="flex gap-2">
              {RANGES.map((range) => (
                <button
                  key={range.days}
                  type="button"
                  onClick={() => setDays(range.days)}
                  className={`text-[11px] font-bold px-3 py-1 rounded-lg ${days === range.days ? 'bg-gray-50 text-gray-900' : 'text-gray-400 hover:text-gray-700'}`}
                >
                  {range.label}
                </button>
              ))}
            </div>
          </div>
          {isLoading ? (
            <div className="h-64 flex items-center justify-center"><Loader2 className="animate-spin text-gray-300" size={32} /></div>
          ) : daily.length === 0 ? (
            <div className="h-64 flex items-center justify-center rounded-xl border border-dashed border-gray-200 text-sm font-semibold text-gray-400">
              No trips were settled in this period.
            </div>
          ) : (
            <div className="h-64 w-full flex items-end gap-1 px-2">
              {daily.map((day, index) => (
                <div key={day.date} className="flex-1 flex flex-col items-center gap-2 group min-w-0">
                  <div
                    className={`w-full rounded-t-lg transition-all ${index === daily.length - 1 ? 'bg-primary' : 'bg-gray-100 group-hover:bg-gray-200'}`}
                    style={{ height: `${peak ? Math.max(3, (day.grossFare / peak) * 100) : 0}%` }}
                    title={`${day.date}: ${money(day.grossFare)} from ${day.trips} trips, commission ${money(day.adminCommission)}`}
                  />
                  {daily.length <= 14 ? <span className="text-[9px] font-bold text-gray-400 tracking-tighter">{day.date.slice(5)}</span> : null}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-gray-100 p-8 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-lg font-bold text-gray-900 mb-6 flex items-center gap-2">
              <ShieldCheck size={20} className="text-green-500" /> Money Movement
            </h3>
            <div className="space-y-6">
              {breakdown.map((row) => (
                <div key={row.label} className="space-y-2">
                  <div className="flex justify-between text-[11px] font-bold">
                    <span className="text-gray-500">{row.label}</span>
                    <span className="text-gray-900">{money(row.value)} ({share(row.value)}%)</span>
                  </div>
                  <div className="h-1.5 w-full bg-gray-50 rounded-full overflow-hidden">
                    <div className={`${row.color} h-full rounded-full`} style={{ width: `${share(row.value)}%` }} />
                  </div>
                </div>
              ))}
              <dl className="space-y-2 text-[12px] font-bold">
                {[
                  ['Refunds given', ledger.refunds],
                  ['Payouts paid to drivers', ledger.payoutsPaid],
                  ['Held for waiting payouts', ledger.payoutsHeld],
                  ['Cancellation fees paid to drivers', ledger.cancellationFeesToDrivers],
                  ['Driver wallet top-ups', ledger.driverTopups],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between">
                    <dt className="text-gray-500">{label}</dt>
                    <dd className="text-gray-900">{money(value)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
          <div className="mt-8 p-4 bg-gray-50 rounded-xl border border-gray-100 border-dashed">
            <p className="text-[10px] font-bold text-gray-500 uppercase leading-relaxed">
              Figures come from settled rides and the wallet ledger. Payouts are paid manually: mark each one as paid after you transfer the money.
            </p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-gray-50 flex items-center justify-between">
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2"><IndianRupee size={18} className="text-primary" /> Recent Withdrawal Requests</h3>
          <Link to="/taxi/admin/drivers/wallet/withdrawals" className="text-[11px] font-black text-primary uppercase tracking-widest hover:underline">All Requests</Link>
        </div>
        <table className="w-full text-left">
          <thead>
            <tr className="bg-gray-50/50 text-[10px] font-black text-gray-400 uppercase border-b border-gray-50">
              <th className="px-6 py-4">Request</th>
              <th className="px-6 py-4">Driver</th>
              <th className="px-6 py-4">Amount</th>
              <th className="px-6 py-4 text-center">Status</th>
              <th className="px-6 py-4 text-right">Requested On</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {isLoading ? (
              <tr><td colSpan={5} className="px-6 py-10 text-center text-sm font-semibold text-gray-400">Loading...</td></tr>
            ) : recent.length === 0 ? (
              <tr><td colSpan={5} className="px-6 py-10 text-center text-sm font-semibold text-gray-400">No withdrawal requests yet.</td></tr>
            ) : recent.map((row) => {
              const status = STATUS[row.status] || STATUS.pending;
              return (
                <tr key={row.id} className="hover:bg-gray-50/50 transition-all">
                  <td className="px-6 py-4 text-[12px] font-bold text-gray-900">{row.transactionId || `#${String(row.id).slice(-6).toUpperCase()}`}</td>
                  <td className="px-6 py-4 text-[12px] font-bold text-gray-700">{row.driver?.name || 'Unknown driver'}</td>
                  <td className="px-6 py-4 text-[13px] font-black text-gray-900">{money(row.amount)}</td>
                  <td className="px-6 py-4">
                    <div className="flex justify-center">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${status.className}`}>{status.label}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 text-right text-[11px] font-bold text-gray-400">{row.createdAt ? new Date(row.createdAt).toLocaleDateString('en-IN') : 'N/A'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default Finance;
