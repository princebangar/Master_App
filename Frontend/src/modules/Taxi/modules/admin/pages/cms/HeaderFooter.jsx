import React, { useEffect, useState } from 'react';
import {
  ChevronRight,
  Loader2,
  Layout,
  Globe
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../../../shared/api/axiosInstance';
import { useSettings } from '../../../../shared/context/SettingsContext';

const DEFAULT_COLORS = {
  headerBg: '#ffffff',
  headerText: '#212529',
  headerActive: '#4f46e5',
  footerBg: '#111827',
  footerText: '#ffffff'
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

const FIELDS = [
  { key: 'headerBg', label: 'Landingsite Header Background Color' },
  { key: 'headerText', label: 'Landingsite Header Text Color' },
  { key: 'headerActive', label: 'Landingsite Header Active Text Color' },
  { key: 'footerBg', label: 'Landingsite Footer Background Color' },
  { key: 'footerText', label: 'Landingsite Footer Text Color' }
];

// The landing site's header and footer colours, saved through /admin/landing-page/settings/header-footer
// (and served to the site by /common/landing-page/settings as `header_footer`).
const HeaderFooter = () => {
  const { settings } = useSettings();
  const appName = settings.general?.app_name || 'App';
  const appLogo = settings.general?.logo || settings.customization?.logo || settings.general?.favicon || '';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [colors, setColors] = useState(DEFAULT_COLORS);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await api.get('/admin/landing-page/settings/header-footer');
        if (alive) setColors({ ...DEFAULT_COLORS, ...(res?.data || {}) });
      } catch (err) {
        console.error('Fetch error:', err);
        toast.error('Failed to load header and footer colors');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const handleUpdate = async () => {
    const bad = FIELDS.find(({ key }) => !HEX.test(String(colors[key] || '').trim()));
    if (bad) {
      toast.error(`${bad.label}: enter a color like #4f46e5`);
      return;
    }
    try {
      setSaving(true);
      const res = await api.patch('/admin/landing-page/settings/header-footer', colors);
      setColors({ ...DEFAULT_COLORS, ...(res?.data || colors) });
      toast.success('Landing site color settings updated');
    } catch (err) {
      toast.error(err?.message || 'Failed to save the colors');
    } finally {
      setSaving(false);
    }
  };

  const inputClass = "w-full border border-gray-200 rounded-lg px-4 py-2.5 text-sm text-gray-800 bg-white focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors";
  const labelClass = "block text-xs font-semibold text-gray-500 mb-1.5";
  const cardClass = "bg-white rounded-xl border border-gray-200 p-6";
  const safe = (key) => (HEX.test(String(colors[key] || '').trim()) ? colors[key] : DEFAULT_COLORS[key]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-gray-50">
        <Loader2 className="animate-spin text-indigo-600" size={32} />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6 lg:p-8 font-sans pb-20">

      {/* Header Area */}
      <div className="mb-6">
        <div className="flex items-center gap-1.5 text-xs text-gray-400 mb-2">
           <span>Landing Header-Footer</span>
           <ChevronRight size={12} />
           <span className="text-gray-700 font-medium">Index</span>
        </div>
        <div className="flex items-center justify-between">
           <h1 className="text-xl font-semibold text-gray-900 tracking-tight italic decoration-indigo-200">Index</h1>
        </div>
      </div>

      <div className="space-y-8 max-w-6xl mx-auto">

        {/* Colors Selection Card */}
        <div className={cardClass}>
           <div className="flex items-center gap-3 mb-6 pb-4 border-b border-gray-100">
              <div className="w-9 h-9 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600">
                 <Layout size={18} />
              </div>
              <div>
                 <h3 className="text-sm font-semibold text-gray-900 tracking-tight">Landingsite Color Settings</h3>
                 <p className="text-xs text-gray-400 font-medium italic">Configure the primary branding colors for your landing page header and footer</p>
              </div>
           </div>

           <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {FIELDS.map(({ key, label }) => (
                <div key={key}>
                   <label className={labelClass}>{label}</label>
                   <div className="flex items-center gap-3">
                      <span className="w-9 h-9 rounded-md border border-gray-200 shrink-0" style={{ backgroundColor: safe(key) }} />
                      <input
                        className={inputClass}
                        value={colors[key] || ''}
                        onChange={(e) => setColors({ ...colors, [key]: e.target.value })}
                        placeholder="#4f46e5"
                      />
                   </div>
                </div>
              ))}
           </div>

           <div className="flex justify-end mt-8 border-t border-gray-50 pt-6">
              <button
                onClick={handleUpdate}
                disabled={saving}
                className="px-6 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 shadow-sm transition-all flex items-center gap-2 disabled:opacity-60"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : 'Update Landing Settings'}
              </button>
           </div>
        </div>

        {/* Live preview of the saved-so-far colors */}
        <div className={cardClass}>
           <div className="flex items-center gap-3 mb-6">
              <div className="w-9 h-9 rounded-lg bg-emerald-50 flex items-center justify-center text-emerald-600">
                 <Globe size={18} />
              </div>
              <div>
                 <h3 className="text-sm font-semibold text-gray-900 tracking-tight">Preview</h3>
                 <p className="text-xs text-gray-400 font-medium italic">How the header and footer will look with these colors</p>
              </div>
           </div>

           <div className="rounded-xl border border-gray-200 overflow-hidden shadow-sm">
              <div className="p-5 flex items-center justify-between" style={{ backgroundColor: safe('headerBg'), color: safe('headerText') }}>
                 {appLogo ? (
                   <img src={appLogo} alt={`${appName} logo`} className="h-5" />
                 ) : (
                   <span className="text-sm font-black tracking-tight">{appName}</span>
                 )}
                 <nav className="flex gap-8">
                    <span className="text-[11px] font-bold uppercase tracking-widest underline decoration-2 underline-offset-8" style={{ color: safe('headerActive') }}>Home</span>
                    <span className="text-[11px] font-bold uppercase tracking-widest">About Us</span>
                    <span className="text-[11px] font-bold uppercase tracking-widest">Driver</span>
                    <span className="text-[11px] font-bold uppercase tracking-widest">User</span>
                 </nav>
              </div>
              <div className="h-24 bg-gray-50" />
              <div className="p-5 text-xs font-medium" style={{ backgroundColor: safe('footerBg'), color: safe('footerText') }}>
                 {settings.general?.footer_1 || `© ${appName}`}
              </div>
           </div>
        </div>

      </div>

    </div>
  );
};

export default HeaderFooter;
