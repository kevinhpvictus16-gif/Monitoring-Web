import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Activity,
  ArrowUp,
  ClipboardList,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Router,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { DashboardView } from './components/DashboardView';
import { AddDeviceModal, DeviceDetailDrawer } from './components/DeviceModals';
import { DevicesView } from './components/DevicesView';
import { LoginView } from './components/LoginView';
import { SettingsView } from './components/SettingsView';
import { CreateTicketModal, TicketsView } from './components/TicketsView';
import { ToastContainer, type ToastMessage } from './components/Toast';
import { authFetch, setSessionToken } from './lib/api';
import {
  isUnreachableStatus,
  STATUS_LABELS,
  type AppUser,
  type Device,
  type DeviceStatus,
  type DevicesResponse,
  type SimState,
} from './types/monitoring';

type ActiveTab = 'dashboard' | 'devices' | 'tickets' | 'settings';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [appUser, setAppUser] = useState<AppUser | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const sidebarCollapsed = true;
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [darkMode, setDarkMode] = useState(() => {
    const savedTheme = window.localStorage.getItem('theme');
    return savedTheme
      ? savedTheme === 'dark'
      : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  // Devices & Monitoring State
  const [devicesData, setDevicesData] = useState<DevicesResponse | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [switchTypeFilter, setSwitchTypeFilter] = useState('all');
  const [locationFilter, setLocationFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [pollingNow, setPollingNow] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(60);

  // Modals & Drawers
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [inspectingDevice, setInspectingDevice] = useState<Device | null>(null);
  const [createTicketOpen, setCreateTicketOpen] = useState(false);
  const [ticketDeviceTarget, setTicketDeviceTarget] = useState<Device | null>(null);
  const [ticketRefreshKey, setTicketRefreshKey] = useState(0);

  const pushToast = useCallback(
    (text: string, tone: ToastMessage['tone'] = 'success') => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = await res.json();
      if (res.ok) {
        setNeedsBootstrap(Boolean(data.needsBootstrap));
      }
    } finally {
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    document.documentElement.style.colorScheme = darkMode ? 'dark' : 'light';
    window.localStorage.setItem('theme', darkMode ? 'dark' : 'light');
  }, [darkMode]);

  useEffect(() => {
    const onScroll = () => {
      setShowBackToTop(window.scrollY > 320);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  const handleTabChange = (tab: ActiveTab) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAuthenticated = (token: string, user: AppUser) => {
    setSessionToken(token);
    setAppUser(user);
    setNeedsBootstrap(false);
    pushToast(`Selamat datang, ${user.displayName}.`, 'info');
  };

  const handleLogout = () => {
    setSessionToken(null);
    setAppUser(null);
    setDevicesData(null);
    setActiveTab('dashboard');
    refreshAuthStatus();
  };

  const fetchDevices = useCallback(async () => {
    if (!appUser) return;
    setDevicesLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (categoryFilter === 'switch' && switchTypeFilter !== 'all') {
        params.set('switchType', switchTypeFilter);
      }
      if (locationFilter.trim()) params.set('location', locationFilter.trim());

      const res = await authFetch(`/api/devices?${params.toString()}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (res.ok) {
        setDevicesData(data);
        if (inspectingDevice) {
          const updatedTarget = (data.devices as Device[]).find(
            (d) => d.id === inspectingDevice.id,
          );
          if (updatedTarget) setInspectingDevice(updatedTarget);
        }
      }
    } finally {
      setDevicesLoading(false);
    }
  }, [
    appUser,
    page,
    pageSize,
    search,
    statusFilter,
    categoryFilter,
    switchTypeFilter,
    locationFilter,
    inspectingDevice?.id,
  ]);

  useEffect(() => {
    fetchDevices();
  }, [fetchDevices]);

  useEffect(() => {
    if (categoryFilter !== 'switch' && switchTypeFilter !== 'all') {
      setSwitchTypeFilter('all');
    }
  }, [categoryFilter, switchTypeFilter]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, categoryFilter, switchTypeFilter, locationFilter, pageSize]);

  useEffect(() => {
    if (!appUser) return;
    const timer = setInterval(() => {
      const nextAt = devicesData?.runtime?.nextPollAt;
      if (nextAt) {
        const diff = Math.max(
          0,
          Math.ceil((new Date(nextAt).getTime() - Date.now()) / 1000),
        );
        setSecondsLeft(diff);
        if (diff === 0) {
          fetchDevices();
        }
      } else {
        setSecondsLeft((prev) => (prev <= 1 ? 60 : prev - 1));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [appUser, devicesData?.runtime?.nextPollAt, fetchDevices]);

  useEffect(() => {
    if (!appUser) return;
    const syncTimer = setInterval(() => {
      fetchDevices();
    }, 15000);
    return () => clearInterval(syncTimer);
  }, [appUser, fetchDevices]);

  const handleManualPollAll = async () => {
    setPollingNow(true);
    try {
      const res = await authFetch('/api/monitor/poll', { method: 'POST' });
      const data = await res.json();
      await fetchDevices();
      if (res.ok && data.result) {
        if (data.result.monitorDisconnected) {
          pushToast(
            'Monitor terputus — IP referensi tidak merespons, status ditahan.',
            'error',
          );
        } else {
          pushToast(
            `Pemindaian selesai (${data.result.checked} perangkat diperiksa).`,
            'success',
          );
        }
      }
    } catch {
      pushToast('Gagal memindai perangkat.', 'error');
    } finally {
      setPollingNow(false);
    }
  };

  const handleProbeSingle = async (device: Device) => {
    try {
      const res = await authFetch(`/api/devices/${device.id}/probe`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      await fetchDevices();
      if (!res.ok) {
        pushToast(data.error ?? `Gagal memeriksa ${device.name}.`, 'error');
        return;
      }
      const status = (data.device?.lastStatus ?? 'unknown') as DeviceStatus;
      const statusLabel = STATUS_LABELS[status] ?? 'Belum dicek';
      pushToast(
        `${device.name}: ${statusLabel}`,
        isUnreachableStatus(status) ? 'error' : status === 'slow' ? 'info' : 'success',
      );
    } catch {
      pushToast(`Gagal memeriksa ${device.name}.`, 'error');
    }
  };

  const handleDeleteDevice = async (device: Device) => {
    try {
      const res = await authFetch(`/api/devices/${device.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      await fetchDevices();
      if (!res.ok) {
        pushToast(data.error ?? `Gagal menghapus "${device.name}".`, 'error');
        return;
      }
      pushToast(`Perangkat "${device.name}" berhasil dihapus.`, 'info');
    } catch {
      pushToast(`Gagal menghapus "${device.name}".`, 'error');
    }
  };

  const handleSeedDemo = async () => {
    try {
      const res = await authFetch('/api/devices/seed-demo', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      await fetchDevices();
      if (!res.ok) {
        pushToast(data.error ?? 'Gagal membuat data contoh perangkat.', 'error');
        return;
      }
      pushToast('Perangkat contoh simulasi lab siap dipantau.', 'success');
    } catch {
      pushToast('Gagal membuat data contoh perangkat.', 'error');
    }
  };

  const handleSimStateChange = async (device: Device, simState: SimState) => {
    try {
      const res = await authFetch(`/api/devices/${device.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ simState }),
      });
      const data = await res.json().catch(() => ({}));
      await fetchDevices();
      if (!res.ok) {
        pushToast(data.error ?? `Gagal mengubah simulasi "${device.name}".`, 'error');
        return;
      }
      pushToast(`Simulasi "${device.name}" diubah ke ${simState}.`, 'info');
    } catch {
      pushToast(`Gagal mengubah simulasi "${device.name}".`, 'error');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-xs font-medium text-slate-500">
          Memuat NetGov Monitor...
        </div>
      </div>
    );
  }

  if (!appUser) {
    return (
      <MotionConfig reducedMotion="user">
        <LoginView
          needsBootstrap={needsBootstrap}
          onAuthenticated={handleAuthenticated}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </MotionConfig>
    );
  }

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    icon: typeof Activity;
    meta?: string;
    metaTone?: 'default' | 'alert';
  }> = [
    {
      id: 'dashboard',
      label: 'Monitoring 60 Detik',
      icon: Activity,
      meta:
        devicesData?.summary.unreachable && devicesData.summary.unreachable > 0
          ? `${devicesData.summary.unreachable} gangguan`
          : undefined,
      metaTone: 'alert',
    },
    {
      id: 'devices',
      label: 'Perangkat Jaringan',
      icon: Router,
      meta: devicesData ? String(devicesData.summary.total) : undefined,
      metaTone: 'default',
    },
    { id: 'tickets', label: 'Tiket Gangguan', icon: ClipboardList },
    { id: 'settings', label: 'Telegram & Pengguna', icon: Settings },
  ];

  const tabMeta: Record<ActiveTab, { section: string; title: string }> = {
    dashboard: {
      section: 'Pemantauan',
      title: 'Ringkasan & Monitoring 60 Detik',
    },
    devices: {
      section: 'Inventaris',
      title: 'Perangkat Jaringan & Pemantauan IP',
    },
    tickets: {
      section: 'Operasional',
      title: 'Sistem Tiketing & Tabel Action',
    },
    settings: {
      section: 'Administrasi',
      title: 'Pengaturan Telegram & Akun Pengguna',
    },
  };

  const pollProgress = Math.min(1, Math.max(0, (60 - secondsLeft) / 60));
  const ringCircumference = 2 * Math.PI * 7;
  const ringOffset = ringCircumference * (1 - pollProgress);
  const sidebarExpanded = !sidebarCollapsed || sidebarHovered;
  const isHoverRevealed = sidebarCollapsed && sidebarHovered;
  const detailDevice = inspectingDevice
    ? (devicesData?.devices.find((device) => device.id === inspectingDevice.id) ??
      inspectingDevice)
    : null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#F6F8FB] flex">
        {/* Desktop Sidebar with Entrance & Hover-Reveal Animation */}
        <motion.aside
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          onMouseEnter={() => {
            if (sidebarCollapsed) setSidebarHovered(true);
          }}
          onMouseLeave={() => setSidebarHovered(false)}
          className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 z-40 bg-white border-r border-slate-200/90 overflow-hidden transition-[width,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            sidebarExpanded ? 'w-64' : 'w-[72px]'
          } ${isHoverRevealed ? 'shadow-xl' : ''}`}
        >
          <div
            className={`py-5 border-b border-slate-200/80 flex items-center ${
              sidebarExpanded ? 'px-5 justify-between gap-2' : 'px-3 justify-center'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-blue-700 text-white flex items-center justify-center shrink-0">
                <Activity className="w-4 h-4" />
              </div>
              {sidebarExpanded && (
                <motion.div
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="min-w-0"
                >
                  <p className="font-display font-extrabold text-[15px] tracking-tight text-slate-900 leading-none truncate">
                    NetGov Monitor
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    Tim Penyediaan Jaringan
                  </p>
                </motion.div>
              )}
            </div>

          </div>

          <nav className="flex-1 px-3 py-4 space-y-1">
            {navItems.map((item, idx) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id}>
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{
                      duration: 0.2,
                      delay: idx * 0.04,
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    onClick={() => handleTabChange(item.id)}
                    title={!sidebarExpanded ? item.label : undefined}
                    className={`relative w-full flex items-center py-2.5 rounded-lg text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarExpanded
                        ? 'justify-between gap-2 px-3'
                        : 'justify-center px-2'
                    } ${
                      active
                        ? 'text-blue-700 font-semibold'
                        : 'text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-900'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebarActiveNav"
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 bg-blue-50/90 border border-blue-100 rounded-lg"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      {sidebarExpanded && (
                        <motion.span
                          initial={{ opacity: 0, x: -6 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                          className="truncate"
                        >
                          {item.label}
                        </motion.span>
                      )}
                    </span>
                    {sidebarExpanded && item.meta && (
                      <span
                        className={`relative z-10 font-mono text-[11px] tabular-nums shrink-0 ${
                          item.metaTone === 'alert'
                            ? 'text-red-600 font-semibold'
                            : active
                              ? 'text-blue-700'
                              : 'text-slate-400'
                        }`}
                      >
                        {item.meta}
                      </span>
                    )}
                  </motion.button>

                </div>
              );
            })}
          </nav>

          <div
            className={`p-3.5 border-t border-slate-200/80 space-y-3 bg-slate-50/50 ${
              sidebarExpanded ? '' : 'flex flex-col items-center'
            }`}
          >
            <div
              className={`flex items-center gap-2.5 ${
                sidebarExpanded ? 'w-full' : 'justify-center'
              }`}
            >
              <div
                className="w-8 h-8 rounded-full bg-slate-900 text-white flex items-center justify-center text-xs font-display font-bold shrink-0"
                title={!sidebarExpanded ? appUser.displayName : undefined}
              >
                {appUser.displayName.slice(0, 1).toUpperCase()}
              </div>
              {sidebarExpanded && (
                <motion.div
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  className="min-w-0"
                >
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {appUser.displayName}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate font-mono">
                    {appUser.role === 'admin' ? 'Admin' : 'Teknisi'} · {appUser.username}
                  </p>
                </motion.div>
              )}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              title={!sidebarExpanded ? 'Keluar' : undefined}
              className={`flex items-center justify-center gap-2 py-1.5 text-xs font-medium text-slate-600 bg-white hover:bg-slate-100 active:scale-[0.98] border border-slate-200 rounded-lg transition-all duration-150 cursor-pointer ${
                sidebarExpanded ? 'w-full px-3' : 'w-10 px-0'
              }`}
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              {sidebarExpanded && <span>Keluar</span>}
            </button>
          </div>
        </motion.aside>

        {/* Mobile Sidebar Drawer */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setMobileMenuOpen(false)}
              className="fixed inset-0 z-50 lg:hidden bg-slate-900/40 backdrop-blur-[1px] flex"
            >
              <motion.div
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                onClick={(e) => e.stopPropagation()}
                className="w-64 bg-white h-full border-r border-slate-200 flex flex-col shadow-xl"
              >
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-blue-700 text-white flex items-center justify-center">
                      <Activity className="w-3.5 h-3.5" />
                    </div>
                    <span className="font-display font-extrabold text-slate-900 text-sm">
                      NetGov Monitor
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    className="p-1 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <nav className="flex-1 p-3 space-y-1">
                  {navItems.map((item, idx) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <div key={item.id}>
                        <motion.button
                          type="button"
                          initial={{ opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{
                            duration: 0.18,
                            delay: 0.05 + idx * 0.04,
                            ease: [0.16, 1, 0.3, 1],
                          }}
                          onClick={() => {
                            handleTabChange(item.id);
                            setMobileMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span className="flex items-center gap-2.5">
                            <Icon className="w-4 h-4" />
                            <span>{item.label}</span>
                          </span>
                          {item.meta && (
                            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                              {item.meta}
                            </span>
                          )}
                        </motion.button>

                      </div>
                    );
                  })}
                </nav>
                <div className="p-4 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Keluar</span>
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Content */}
        <div
          className={`flex-1 flex flex-col min-w-0 transition-[padding-left] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            sidebarCollapsed ? 'lg:pl-[72px]' : 'lg:pl-64'
          }`}
        >
          <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-slate-200/90 px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
                aria-label="Buka menu"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-2 min-w-0">
                <span className="hidden md:inline text-xs font-medium text-slate-400 whitespace-nowrap">
                  {tabMeta[activeTab].section}
                </span>
                <span className="hidden md:inline text-xs text-slate-300" aria-hidden="true">
                  /
                </span>
                <h1 className="text-sm sm:text-base font-display font-bold text-slate-900 truncate">
                  {tabMeta[activeTab].title}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <div
                className="hidden sm:inline-flex items-center gap-2 text-xs text-slate-500 tabular-nums whitespace-nowrap pr-1"
                title="Siklus pemindaian otomatis setiap 60 detik"
              >
                <svg className="w-4 h-4 -rotate-90 shrink-0" viewBox="0 0 18 18" aria-hidden="true">
                  <circle
                    cx="9"
                    cy="9"
                    r="7"
                    fill="none"
                    stroke="#e2e8f0"
                    strokeWidth="2"
                  />
                  <circle
                    cx="9"
                    cy="9"
                    r="7"
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-[stroke-dashoffset] duration-700 ease-linear"
                  />
                </svg>
                <span>
                  Cek otomatis{' '}
                  <strong className="font-mono text-slate-800">{secondsLeft}d</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={handleManualPollAll}
                disabled={pollingNow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${pollingNow ? 'animate-spin' : ''}`}
                />
                <span>{pollingNow ? 'Memindai...' : 'Cek Sekarang'}</span>
              </button>
              <button
                type="button"
                onClick={() => setDarkMode((current) => !current)}
                aria-label={darkMode ? 'Aktifkan mode terang' : 'Aktifkan mode malam'}
                aria-pressed={darkMode}
                title={darkMode ? 'Mode terang' : 'Mode malam'}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
              >
                {darkMode ? (
                  <Sun className="w-3.5 h-3.5" />
                ) : (
                  <Moon className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">{darkMode ? 'Mode Terang' : 'Mode Malam'}</span>
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-8 w-full min-w-0">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              >
                {activeTab === 'dashboard' && (
                  <DashboardView
                    data={devicesData}
                    loading={devicesLoading}
                    userRole={appUser.role}
                    search={search}
                    onSearchChange={setSearch}
                    statusFilter={statusFilter}
                    onStatusFilterChange={setStatusFilter}
                    categoryFilter={categoryFilter}
                    onCategoryFilterChange={setCategoryFilter}
                    locationFilter={locationFilter}
                    onLocationFilterChange={setLocationFilter}
                    page={page}
                    pageSize={pageSize}
                    onPageChange={setPage}
                    onPageSizeChange={setPageSize}
                    onProbeSingle={handleProbeSingle}
                    onInspectDevice={(d) => setInspectingDevice(d)}
                    onCreateTicketFromDevice={(d) => {
                      setTicketDeviceTarget(d);
                      setCreateTicketOpen(true);
                    }}
                    onOpenAddModal={() => {
                      setEditingDevice(null);
                      setAddDeviceOpen(true);
                    }}
                    onSeedDemo={handleSeedDemo}
                    onSimStateChange={handleSimStateChange}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'devices' && (
                  <DevicesView
                    data={devicesData}
                    loading={devicesLoading}
                    userRole={appUser.role}
                    search={search}
                    onSearchChange={setSearch}
                    categoryFilter={categoryFilter}
                    onCategoryFilterChange={setCategoryFilter}
                    switchTypeFilter={switchTypeFilter}
                    onSwitchTypeFilterChange={setSwitchTypeFilter}
                    onOpenAddModal={() => {
                      setEditingDevice(null);
                      setAddDeviceOpen(true);
                    }}
                    onEditDevice={(d) => {
                      setEditingDevice(d);
                      setAddDeviceOpen(true);
                    }}
                    onDeleteDevice={handleDeleteDevice}
                    onProbeSingle={handleProbeSingle}
                    onInspectDevice={(d) => setInspectingDevice(d)}
                    onSeedDemo={handleSeedDemo}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'tickets' && (
                  <TicketsView
                    devices={devicesData?.devices ?? []}
                    refreshKey={ticketRefreshKey}
                    onOpenCreateModal={() => {
                      setTicketDeviceTarget(null);
                      setCreateTicketOpen(true);
                    }}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'settings' && (
                  <SettingsView currentUser={appUser} onNotify={pushToast} />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

        {/* Smooth Back-to-Top Floating Button */}
        <AnimatePresence>
          {showBackToTop && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 12, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.9 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="fixed bottom-5 left-5 lg:left-[17.5rem] z-30 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white/95 backdrop-blur-sm border border-slate-200 rounded-lg shadow-md hover:bg-slate-50 active:scale-[0.97] transition-all cursor-pointer"
              aria-label="Kembali ke atas"
            >
              <ArrowUp className="w-3.5 h-3.5 text-blue-700" />
              <span>Ke Atas</span>
            </motion.button>
          )}
        </AnimatePresence>

        {/* Modals & Drawers */}
        <AddDeviceModal
          open={addDeviceOpen}
          onClose={() => {
            setAddDeviceOpen(false);
            setEditingDevice(null);
          }}
          onSaved={() => {
            fetchDevices();
            pushToast(
              editingDevice
                ? 'Perubahan perangkat disimpan.'
                : 'Perangkat baru ditambahkan & diuji.',
              'success',
            );
          }}
          editingDevice={editingDevice}
        />

        <DeviceDetailDrawer
          device={detailDevice}
          onClose={() => setInspectingDevice(null)}
          onProbe={handleProbeSingle}
          onCreateTicket={(d) => {
            setInspectingDevice(null);
            setTicketDeviceTarget(d);
            setCreateTicketOpen(true);
          }}
          onNotify={pushToast}
        />

        <CreateTicketModal
          open={createTicketOpen}
          onClose={() => {
            setCreateTicketOpen(false);
            setTicketDeviceTarget(null);
          }}
          onCreated={() => {
            setTicketRefreshKey((k) => k + 1);
            handleTabChange('tickets');
            pushToast('Tiket gangguan baru berhasil dibuat.', 'success');
          }}
          devices={devicesData?.devices ?? []}
          preselectedDevice={ticketDeviceTarget}
        />

        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    </MotionConfig>
  );
}
