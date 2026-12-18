import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Activity,
  ArrowUp,
  BatteryCharging,
  ChevronDown,
  ClipboardList,
  LogOut,
  Menu,
  Moon,
  Network,
  RefreshCw,
  Router,
  Settings,
  Sun,
  TrendingUp,
  X,
} from 'lucide-react';
import { DashboardView } from './components/DashboardView';
import { AddDeviceModal, DeviceDetailDrawer } from './components/DeviceModals';
import { DevicesView } from './components/DevicesView';
import { LoginView } from './components/LoginView';
import { SettingsView } from './components/SettingsView';
import { CreateTicketModal, TicketsView } from './components/TicketsView';
import { ToastContainer, type ToastMessage } from './components/Toast';
import { TrafficView } from './components/TrafficView';
import { UpsTrafficView } from './components/UpsTrafficView';
import { authFetch, getSessionToken, setSessionToken } from './lib/api';
import {
  isUnreachableStatus,
  normalizeDeviceCategory,
  STATUS_LABELS,
  type AppUser,
  type Device,
  type DeviceStatus,
  type DevicesResponse,
  type SimState,
} from './types/monitoring';

type ActiveTab =
  | 'dashboard'
  | 'traffic-router'
  | 'traffic-ups'
  | 'devices'
  | 'tickets'
  | 'settings';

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

  // Dashboard (Monitoring 60 Detik) Independent State
  const [dashboardData, setDashboardData] = useState<DevicesResponse | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashSearch, setDashSearch] = useState('');
  const [dashStatusFilter, setDashStatusFilter] = useState('all');
  const [dashCategoryFilter, setDashCategoryFilter] = useState('all');
  const [dashLocationFilter, setDashLocationFilter] = useState('');
  const [dashPage, setDashPage] = useState(1);
  const [dashPageSize, setDashPageSize] = useState(25);

  // Inventory (Perangkat Jaringan) Independent State
  const [inventoryData, setInventoryData] = useState<DevicesResponse | null>(null);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [invSearch, setInvSearch] = useState('');
  const [invStatusFilter, setInvStatusFilter] = useState('all');
  const [invCategoryFilter, setInvCategoryFilter] = useState('all');
  const [invSwitchTypeFilter, setInvSwitchTypeFilter] = useState('all');
  const [invLocationFilter, setInvLocationFilter] = useState('');
  const [invPage, setInvPage] = useState(1);
  const [invPageSize, setInvPageSize] = useState(25);

  // Unfiltered device list for TicketsView, CreateTicketModal & detail fallback
  const [allDevices, setAllDevices] = useState<Device[]>([]);

  const [pollingNow, setPollingNow] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(60);

  // Modals & Drawers
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [inspectingDevice, setInspectingDevice] = useState<Device | null>(null);
  const [createTicketOpen, setCreateTicketOpen] = useState(false);
  const [ticketDeviceTarget, setTicketDeviceTarget] = useState<Device | null>(null);
  const [ticketRefreshKey, setTicketRefreshKey] = useState(0);
  const [selectedTrafficRouterId, setSelectedTrafficRouterId] = useState<number | null>(null);
  const [selectedUpsTelemetryId, setSelectedUpsTelemetryId] = useState<number | null>(null);
  const [trafficMenuOpen, setTrafficMenuOpen] = useState(true);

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
      const token = getSessionToken();
      if (token) {
        const meRes = await authFetch('/api/auth/me');
        if (meRes.ok) {
          const meData = await meRes.json();
          if (meData?.user) {
            setAppUser(meData.user);
            setNeedsBootstrap(false);
            return;
          }
        }
        setSessionToken(null);
      }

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
    if (tab === 'traffic-router' || tab === 'traffic-ups') {
      setTrafficMenuOpen(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAuthenticated = (token: string, user: AppUser) => {
    setSessionToken(token);
    setAppUser(user);
    setNeedsBootstrap(false);
    pushToast(`Selamat datang, ${user.displayName}.`, 'info');
  };

  const handleLogout = useCallback(() => {
    setSessionToken(null);
    setAppUser(null);
    setInspectingDevice(null);
    setSelectedTrafficRouterId(null);
    setSelectedUpsTelemetryId(null);
    setDashboardData(null);
    setInventoryData(null);
    setAllDevices([]);
    setActiveTab('dashboard');
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  const fetchDashboardDevices = useCallback(async () => {
    if (!appUser) return;
    setDashboardLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(dashPage),
        pageSize: String(dashPageSize),
      });
      if (dashSearch.trim()) params.set('search', dashSearch.trim());
      if (dashStatusFilter !== 'all') params.set('status', dashStatusFilter);
      if (dashCategoryFilter !== 'all') params.set('category', dashCategoryFilter);
      if (dashLocationFilter.trim()) params.set('location', dashLocationFilter.trim());

      const res = await authFetch(`/api/devices?${params.toString()}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (res.ok) {
        setDashboardData(data);
      }
    } finally {
      setDashboardLoading(false);
    }
  }, [
    appUser,
    dashPage,
    dashPageSize,
    dashSearch,
    dashStatusFilter,
    dashCategoryFilter,
    dashLocationFilter,
    handleLogout,
  ]);

  const fetchInventoryDevices = useCallback(async () => {
    if (!appUser) return;
    setInventoryLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(invPage),
        pageSize: String(invPageSize),
      });
      if (invSearch.trim()) params.set('search', invSearch.trim());
      if (invStatusFilter !== 'all') params.set('status', invStatusFilter);
      if (invCategoryFilter !== 'all') params.set('category', invCategoryFilter);
      if (invCategoryFilter === 'switch' && invSwitchTypeFilter !== 'all') {
        params.set('switchType', invSwitchTypeFilter);
      }
      if (invLocationFilter.trim()) params.set('location', invLocationFilter.trim());

      const res = await authFetch(`/api/devices?${params.toString()}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (res.ok) {
        setInventoryData(data);
      }
    } finally {
      setInventoryLoading(false);
    }
  }, [
    appUser,
    invPage,
    invPageSize,
    invSearch,
    invStatusFilter,
    invCategoryFilter,
    invSwitchTypeFilter,
    invLocationFilter,
    handleLogout,
  ]);

  const fetchAllDevices = useCallback(async () => {
    if (!appUser) return;
    try {
      const res = await authFetch('/api/devices?page=1&pageSize=100');
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json();
      if (res.ok && Array.isArray(data.devices)) {
        setAllDevices(data.devices as Device[]);
      }
    } catch {
      // ignore transient network errors
    }
  }, [appUser, handleLogout]);

  const refreshAllDeviceViews = useCallback(async () => {
    await Promise.all([
      fetchDashboardDevices(),
      fetchInventoryDevices(),
      fetchAllDevices(),
    ]);
  }, [fetchDashboardDevices, fetchInventoryDevices, fetchAllDevices]);

  useEffect(() => {
    fetchDashboardDevices();
  }, [fetchDashboardDevices]);

  useEffect(() => {
    fetchInventoryDevices();
  }, [fetchInventoryDevices]);

  useEffect(() => {
    fetchAllDevices();
  }, [fetchAllDevices]);

  useEffect(() => {
    if (invCategoryFilter !== 'switch' && invSwitchTypeFilter !== 'all') {
      setInvSwitchTypeFilter('all');
    }
  }, [invCategoryFilter, invSwitchTypeFilter]);

  useEffect(() => {
    setDashPage(1);
  }, [dashSearch, dashStatusFilter, dashCategoryFilter, dashLocationFilter, dashPageSize]);

  useEffect(() => {
    setInvPage(1);
  }, [
    invSearch,
    invStatusFilter,
    invCategoryFilter,
    invSwitchTypeFilter,
    invLocationFilter,
    invPageSize,
  ]);

  useEffect(() => {
    if (dashboardData && dashPage > dashboardData.pagination.totalPages) {
      setDashPage(dashboardData.pagination.totalPages);
    }
  }, [dashboardData, dashPage]);

  useEffect(() => {
    if (inventoryData && invPage > inventoryData.pagination.totalPages) {
      setInvPage(inventoryData.pagination.totalPages);
    }
  }, [inventoryData, invPage]);

  const nextPollAt =
    dashboardData?.runtime?.nextPollAt ?? inventoryData?.runtime?.nextPollAt;

  useEffect(() => {
    if (!appUser) return;
    const timer = setInterval(() => {
      if (nextPollAt) {
        const diff = Math.max(
          0,
          Math.ceil((new Date(nextPollAt).getTime() - Date.now()) / 1000),
        );
        setSecondsLeft(diff);
        if (diff === 0) {
          refreshAllDeviceViews();
        }
      } else {
        setSecondsLeft((prev) => (prev <= 1 ? 60 : prev - 1));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [appUser, nextPollAt, refreshAllDeviceViews]);

  useEffect(() => {
    if (!appUser) return;
    const syncTimer = setInterval(() => {
      refreshAllDeviceViews();
    }, 15000);
    return () => clearInterval(syncTimer);
  }, [appUser, refreshAllDeviceViews]);

  const handleManualPollAll = async () => {
    setPollingNow(true);
    try {
      const res = await authFetch('/api/monitor/poll', { method: 'POST' });
      const data = await res.json();
      await refreshAllDeviceViews();
      if (res.ok && data.result) {
        if (data.result.monitorDisconnected) {
          pushToast(
            'Monitor terputus: IP referensi tidak merespons, status ditahan.',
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
      await refreshAllDeviceViews();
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
      await refreshAllDeviceViews();
      if (!res.ok) {
        pushToast(data.error ?? `Gagal menghapus "${device.name}".`, 'error');
        return;
      }
      if (inspectingDevice?.id === device.id) {
        setInspectingDevice(null);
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
      await refreshAllDeviceViews();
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
      await refreshAllDeviceViews();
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
      <div className="min-h-screen bg-[#F4F6F9] dark:bg-[#0B1320] flex items-center justify-center">
        <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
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

  const globalSummary = dashboardData?.summary ?? inventoryData?.summary ?? null;
  const routerCount = allDevices.filter(
    (d) => normalizeDeviceCategory(d.category) === 'router',
  ).length;
  const upsCount = allDevices.filter(
    (d) => normalizeDeviceCategory(d.category) === 'ups',
  ).length;
  const isTrafficActive = activeTab === 'traffic-router' || activeTab === 'traffic-ups';

  type FlatNavItem = {
    id: Extract<ActiveTab, 'dashboard' | 'devices' | 'tickets' | 'settings'>;
    label: string;
    icon: typeof Activity;
    meta?: string;
    metaTone?: 'default' | 'alert';
  };

  const dashboardNavItem: FlatNavItem = {
    id: 'dashboard',
    label: 'Monitoring 60 Detik',
    icon: Activity,
    meta:
      globalSummary && globalSummary.unreachable > 0
        ? `${globalSummary.unreachable} gangguan`
        : undefined,
    metaTone: 'alert',
  };

  const bottomNavItems: FlatNavItem[] = [
    {
      id: 'devices',
      label: 'Perangkat Jaringan',
      icon: Router,
      meta: globalSummary ? String(globalSummary.total) : undefined,
      metaTone: 'default',
    },
    { id: 'tickets', label: 'Tiket Gangguan', icon: ClipboardList },
    { id: 'settings', label: 'Telegram & Pengguna', icon: Settings },
  ];

  const trafficSubItems: Array<{
    id: Extract<ActiveTab, 'traffic-router' | 'traffic-ups'>;
    label: string;
    icon: typeof Network;
    count: number;
  }> = [
    {
      id: 'traffic-router',
      label: 'Router',
      icon: Network,
      count: routerCount,
    },
    {
      id: 'traffic-ups',
      label: 'UPS',
      icon: BatteryCharging,
      count: upsCount,
    },
  ];

  const tabMeta: Record<ActiveTab, { section: string; title: string }> = {
    dashboard: {
      section: 'Pemantauan',
      title: 'Monitoring 60 Detik',
    },
    'traffic-router': {
      section: 'Traffic',
      title: 'Router',
    },
    'traffic-ups': {
      section: 'Traffic',
      title: 'UPS',
    },
    devices: {
      section: 'Inventaris',
      title: 'Perangkat Jaringan',
    },
    tickets: {
      section: 'Operasional',
      title: 'Tiket Gangguan',
    },
    settings: {
      section: 'Administrasi',
      title: 'Pengaturan',
    },
  };

  const pollProgress = Math.min(1, Math.max(0, (60 - secondsLeft) / 60));
  const ringCircumference = 2 * Math.PI * 7;
  const ringOffset = ringCircumference * (1 - pollProgress);
  const sidebarExpanded = !sidebarCollapsed || sidebarHovered;
  const isHoverRevealed = sidebarCollapsed && sidebarHovered;
  const detailDevice = inspectingDevice
    ? (dashboardData?.devices.find((device) => device.id === inspectingDevice.id) ??
      inventoryData?.devices.find((device) => device.id === inspectingDevice.id) ??
      allDevices.find((device) => device.id === inspectingDevice.id) ??
      inspectingDevice)
    : null;

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-[#F4F6F9] dark:bg-[#0B1320] flex">
        {/* Desktop Sidebar with Entrance & Hover-Reveal Animation */}
        <motion.aside
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
          onMouseEnter={() => {
            if (sidebarCollapsed) setSidebarHovered(true);
          }}
          onMouseLeave={() => setSidebarHovered(false)}
          className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 z-40 bg-[#0A589C] dark:bg-[#0D1A2B] border-r border-[#08467C] dark:border-[#1E2F47] overflow-hidden transition-[width,box-shadow] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            sidebarExpanded ? 'w-64' : 'w-[72px]'
          } ${isHoverRevealed ? 'shadow-xl' : ''}`}
        >
          <div
            className={`py-5 border-b border-white/15 dark:border-[#1E2F47] flex items-center ${
              sidebarExpanded ? 'px-5 justify-between gap-2' : 'px-3 justify-center'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-white text-[#1B6B3A] ring-2 ring-[#F2B705] dark:bg-[#1B6B3A] dark:text-[#F2B705] dark:ring-[#E5980A]/70 flex items-center justify-center shrink-0">
                <Activity className="w-4 h-4" />
              </div>
              {sidebarExpanded && (
                <motion.div
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="min-w-0"
                >
                  <p className="font-display font-bold text-[15px] tracking-tight text-white dark:text-slate-50 leading-none truncate">
                    NetGov Monitor
                  </p>
                  <p className="text-[11px] text-[#BFDBFE] dark:text-slate-400 mt-1 truncate">
                    Tim Penyediaan Jaringan
                  </p>
                </motion.div>
              )}
            </div>

          </div>

          <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
            {[dashboardNavItem].map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id}>
                  <button
                    type="button"
                    onClick={() => handleTabChange(item.id)}
                    title={!sidebarExpanded ? item.label : undefined}
                    className={`relative w-full flex items-center py-2.5 rounded-lg text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarExpanded
                        ? 'justify-between gap-2 px-3'
                        : 'justify-center px-2'
                    } ${
                      active
                        ? 'text-[#07264D] dark:text-[#F2B705] font-semibold'
                        : 'text-[#E0ECFF] dark:text-slate-300 font-medium hover:bg-[#08467C] dark:hover:bg-[#182840] hover:text-white dark:hover:text-slate-50'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebarActiveNav"
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 bg-[#E5980A] shadow-xs dark:bg-[#1B2D47] dark:border dark:border-[#E5980A]/60 rounded-lg"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      {sidebarExpanded && <span className="truncate">{item.label}</span>}
                    </span>
                    {sidebarExpanded && item.meta && (
                      <span
                        className={`relative z-10 font-mono text-[11px] tabular-nums shrink-0 ${
                          item.metaTone === 'alert'
                            ? active
                              ? 'text-[#7F1D1D] dark:text-red-300 font-semibold'
                              : 'text-[#F2B705] dark:text-red-400 font-semibold'
                            : active
                              ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                              : 'text-[#BFDBFE] dark:text-slate-500'
                        }`}
                      >
                        {item.meta}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}

            {/* Collapsible Parent Menu: Traffic -> Router | UPS */}
            <div>
              <button
                type="button"
                aria-expanded={trafficMenuOpen}
                onClick={() => {
                  if (!sidebarExpanded) {
                    handleTabChange(activeTab === 'traffic-ups' ? 'traffic-ups' : 'traffic-router');
                    return;
                  }
                  setTrafficMenuOpen((open) => !open);
                }}
                title={!sidebarExpanded ? 'Traffic (Router & UPS)' : undefined}
                className={`relative w-full flex items-center py-2.5 rounded-lg text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                  sidebarExpanded
                    ? 'justify-between gap-2 px-3'
                    : 'justify-center px-2'
                } ${
                  isTrafficActive && (!sidebarExpanded || !trafficMenuOpen)
                    ? 'text-[#07264D] dark:text-[#F2B705] font-semibold'
                    : isTrafficActive
                      ? 'bg-[#08467C]/90 dark:bg-[#16253A] text-white dark:text-[#F2B705] font-semibold'
                      : 'text-[#E0ECFF] dark:text-slate-300 font-medium hover:bg-[#08467C] dark:hover:bg-[#182840] hover:text-white dark:hover:text-slate-50'
                }`}
              >
                {isTrafficActive && (!sidebarExpanded || !trafficMenuOpen) && (
                  <motion.span
                    layoutId="sidebarActiveNav"
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute inset-0 bg-[#E5980A] shadow-xs dark:bg-[#1B2D47] dark:border dark:border-[#E5980A]/60 rounded-lg"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                  <TrendingUp className="w-4 h-4 shrink-0" />
                  {sidebarExpanded && <span className="truncate">Traffic</span>}
                </span>
                {sidebarExpanded && (
                  <motion.span
                    animate={{ rotate: trafficMenuOpen ? 180 : 0 }}
                    transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                    className="relative z-10 flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </motion.span>
                )}
              </button>

              <AnimatePresence initial={false}>
                {sidebarExpanded && trafficMenuOpen && (
                  <motion.div
                    key="desktop-traffic-submenu"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="pt-1">
                      <div className="pl-4 ml-3 border-l border-white/20 dark:border-[#223552] space-y-1">
                        {trafficSubItems.map((sub, idx) => {
                          const SubIcon = sub.icon;
                          const active = activeTab === sub.id;
                          return (
                            <motion.button
                              key={sub.id}
                              type="button"
                              initial={{ opacity: 0, y: -6 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -4 }}
                              transition={{
                                duration: 0.18,
                                delay: idx * 0.035,
                                ease: [0.16, 1, 0.3, 1],
                              }}
                              onClick={() => handleTabChange(sub.id)}
                              className={`relative w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                                active
                                  ? 'text-[#07264D] dark:text-[#F2B705] font-semibold'
                                  : 'text-[#DBEAFE] dark:text-slate-300 font-medium hover:bg-[#08467C] dark:hover:bg-[#182840] hover:text-white dark:hover:text-slate-50'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="sidebarActiveNav"
                                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                                  className="absolute inset-0 bg-[#E5980A] shadow-xs dark:bg-[#1B2D47] dark:border dark:border-[#E5980A]/60 rounded-lg"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="relative z-10 flex items-center gap-2 min-w-0">
                                <SubIcon className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{sub.label}</span>
                              </span>
                              {sub.count > 0 && (
                                <span
                                  className={`relative z-10 font-mono text-[11px] tabular-nums shrink-0 ${
                                    active
                                      ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                                      : 'text-[#BFDBFE] dark:text-slate-500'
                                  }`}
                                >
                                  {sub.count}
                                </span>
                              )}
                            </motion.button>
                          );
                        })}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {bottomNavItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id}>
                  <button
                    type="button"
                    onClick={() => handleTabChange(item.id)}
                    title={!sidebarExpanded ? item.label : undefined}
                    className={`relative w-full flex items-center py-2.5 rounded-lg text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarExpanded
                        ? 'justify-between gap-2 px-3'
                        : 'justify-center px-2'
                    } ${
                      active
                        ? 'text-[#07264D] dark:text-[#F2B705] font-semibold'
                        : 'text-[#E0ECFF] dark:text-slate-300 font-medium hover:bg-[#08467C] dark:hover:bg-[#182840] hover:text-white dark:hover:text-slate-50'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebarActiveNav"
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 bg-[#E5980A] shadow-xs dark:bg-[#1B2D47] dark:border dark:border-[#E5980A]/60 rounded-lg"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      {sidebarExpanded && <span className="truncate">{item.label}</span>}
                    </span>
                    {sidebarExpanded && item.meta && (
                      <span
                        className={`relative z-10 font-mono text-[11px] tabular-nums shrink-0 ${
                          active
                            ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                            : 'text-[#BFDBFE] dark:text-slate-500'
                        }`}
                      >
                        {item.meta}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}
          </nav>

          <div
            className={`p-3.5 border-t border-white/15 dark:border-[#1E2F47] space-y-3 bg-[#08467C] dark:bg-[#09121F] ${
              sidebarExpanded ? '' : 'flex flex-col items-center'
            }`}
          >
            <div
              className={`flex items-center gap-2.5 ${
                sidebarExpanded ? 'w-full' : 'justify-center'
              }`}
            >
              <div
                className="w-8 h-8 rounded-full bg-[#1B6B3A] text-white ring-2 ring-[#F2B705]/80 dark:bg-[#1B6B3A] dark:text-[#F2B705] dark:ring-[#E5980A]/60 flex items-center justify-center text-xs font-display font-bold shrink-0"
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
                  <p className="text-xs font-semibold text-white dark:text-slate-50 truncate">
                    {appUser.displayName}
                  </p>
                  <p className="text-[11px] text-[#BFDBFE] dark:text-slate-400 truncate font-mono">
                    {appUser.role === 'admin' ? 'Admin' : 'Teknisi'} · {appUser.username}
                  </p>
                </motion.div>
              )}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              title={!sidebarExpanded ? 'Keluar' : undefined}
              className={`flex items-center justify-center gap-2 py-1.5 text-xs font-medium text-white bg-[#0A589C] hover:bg-[#0E68B8] active:scale-[0.98] border border-white/25 dark:text-slate-300 dark:bg-[#182840] dark:hover:bg-[#1E314D] dark:border-[#1E2F47] rounded-lg transition-all duration-150 cursor-pointer ${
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
                className="w-64 bg-[#0A589C] dark:bg-[#0D1A2B] h-full border-r border-[#08467C] dark:border-[#1E2F47] flex flex-col shadow-xl"
              >
                <div className="px-5 py-4 border-b border-white/15 dark:border-[#1E2F47] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-white text-[#1B6B3A] ring-2 ring-[#F2B705] dark:bg-[#1B6B3A] dark:text-[#F2B705] dark:ring-[#E5980A]/70 flex items-center justify-center">
                      <Activity className="w-3.5 h-3.5" />
                    </div>
                    <span className="font-display font-bold text-white dark:text-slate-50 text-sm">
                      NetGov Monitor
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    className="p-1 text-[#BFDBFE] hover:text-white rounded-md hover:bg-[#08467C] dark:text-slate-400 dark:hover:text-slate-50 dark:hover:bg-[#1E314D] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
                  {[dashboardNavItem].map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          handleTabChange(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#E5980A] text-[#07264D] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border dark:border-[#E5980A]/60 font-semibold'
                            : 'text-[#E0ECFF] hover:bg-[#08467C] dark:text-slate-300 dark:hover:bg-[#182840]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </span>
                        {item.meta && (
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              item.metaTone === 'alert'
                                ? active
                                  ? 'text-[#7F1D1D] dark:text-red-300 font-semibold'
                                  : 'text-[#F2B705] dark:text-red-400 font-semibold'
                                : active
                                  ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                                  : 'text-[#BFDBFE] dark:text-slate-500'
                            }`}
                          >
                            {item.meta}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {/* Mobile Collapsible Parent Menu: Traffic -> Router | UPS */}
                  <div>
                    <button
                      type="button"
                      aria-expanded={trafficMenuOpen}
                      onClick={() => setTrafficMenuOpen((open) => !open)}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                        isTrafficActive && !trafficMenuOpen
                          ? 'bg-[#E5980A] text-[#07264D] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border dark:border-[#E5980A]/60 font-semibold'
                          : isTrafficActive
                            ? 'bg-[#08467C]/90 text-white dark:bg-[#16253A] dark:text-[#F2B705] font-semibold'
                            : 'text-[#E0ECFF] hover:bg-[#08467C] dark:text-slate-300 dark:hover:bg-[#182840]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <TrendingUp className="w-4 h-4" />
                        <span>Traffic</span>
                      </span>
                      <motion.span
                        animate={{ rotate: trafficMenuOpen ? 180 : 0 }}
                        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                        className="flex items-center justify-center shrink-0"
                        aria-hidden="true"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </motion.span>
                    </button>

                    <AnimatePresence initial={false}>
                      {trafficMenuOpen && (
                        <motion.div
                          key="mobile-traffic-submenu"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                          className="overflow-hidden"
                        >
                          <div className="pt-1">
                            <div className="pl-3.5 ml-3 border-l border-white/20 dark:border-[#223552] space-y-1">
                              {trafficSubItems.map((sub, idx) => {
                                const SubIcon = sub.icon;
                                const active = activeTab === sub.id;
                                return (
                                  <motion.button
                                    key={sub.id}
                                    type="button"
                                    initial={{ opacity: 0, y: -6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -4 }}
                                    transition={{
                                      duration: 0.18,
                                      delay: idx * 0.035,
                                      ease: [0.16, 1, 0.3, 1],
                                    }}
                                    onClick={() => {
                                      handleTabChange(sub.id);
                                      setMobileMenuOpen(false);
                                    }}
                                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-[#E5980A] text-[#07264D] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border dark:border-[#E5980A]/60 font-semibold'
                                        : 'text-[#DBEAFE] hover:bg-[#08467C] dark:text-slate-300 dark:hover:bg-[#182840]'
                                    }`}
                                  >
                                    <span className="flex items-center gap-2">
                                      <SubIcon className="w-3.5 h-3.5" />
                                      <span>{sub.label}</span>
                                    </span>
                                    {sub.count > 0 && (
                                      <span
                                        className={`font-mono text-[11px] tabular-nums ${
                                          active
                                            ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                                            : 'text-[#BFDBFE] dark:text-slate-500'
                                        }`}
                                      >
                                        {sub.count}
                                      </span>
                                    )}
                                  </motion.button>
                                );
                              })}
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>

                  {bottomNavItems.map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          handleTabChange(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#E5980A] text-[#07264D] dark:bg-[#1B2D47] dark:text-[#F2B705] dark:border dark:border-[#E5980A]/60 font-semibold'
                            : 'text-[#E0ECFF] hover:bg-[#08467C] dark:text-slate-300 dark:hover:bg-[#182840]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </span>
                        {item.meta && (
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              active
                                ? 'text-[#07264D]/80 dark:text-[#F2B705]'
                                : 'text-[#BFDBFE] dark:text-slate-500'
                            }`}
                          >
                            {item.meta}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </nav>
                <div className="p-4 border-t border-white/15 dark:border-[#1E2F47] bg-[#08467C] dark:bg-[#09121F]">
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-white bg-[#0A589C] border border-white/25 rounded-lg hover:bg-[#0E68B8] dark:text-slate-200 dark:bg-[#182840] dark:border-[#1E2F47] dark:hover:bg-[#1E314D] cursor-pointer"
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
          <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#132033]/95 backdrop-blur-md border-b border-[#E2E8F0] dark:border-[#1E2F47]">
            <div className="h-[3px] w-full bg-[#E5980A]" aria-hidden="true" />
            <div className="px-4 sm:px-8 py-3 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  className="lg:hidden p-1.5 rounded-lg border border-[#E2E8F0] text-[#1E293B] hover:bg-slate-100 dark:border-[#1E2F47] dark:text-slate-300 dark:hover:bg-[#1E314D] cursor-pointer shrink-0"
                  aria-label="Buka menu"
                >
                  <Menu className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="hidden md:inline text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {tabMeta[activeTab].section}
                  </span>
                  <span className="hidden md:inline text-xs text-slate-300 dark:text-slate-600" aria-hidden="true">
                    /
                  </span>
                  <h1 className="text-sm sm:text-base font-display font-bold text-[#1E293B] dark:text-slate-50 truncate">
                    {tabMeta[activeTab].title}
                  </h1>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <div
                  className="hidden sm:inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap pr-1"
                  title="Siklus pemindaian otomatis setiap 60 detik"
                >
                  <svg className="w-4 h-4 -rotate-90 shrink-0" viewBox="0 0 18 18" aria-hidden="true">
                    <circle
                      cx="9"
                      cy="9"
                      r="7"
                      fill="none"
                      stroke={darkMode ? '#23354F' : '#E2E8F0'}
                      strokeWidth="2"
                    />
                    <circle
                      cx="9"
                      cy="9"
                      r="7"
                      fill="none"
                      stroke={darkMode ? '#4ADE80' : '#16A34A'}
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                      className="transition-[stroke-dashoffset] duration-700 ease-linear"
                    />
                  </svg>
                  <span>
                    Cek otomatis{' '}
                    <strong className="font-mono text-[#1E293B] dark:text-slate-50">{secondsLeft}d</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleManualPollAll}
                  disabled={pollingNow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1E293B] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:text-slate-200 dark:bg-[#182840] dark:border-[#1E2F47] dark:hover:bg-[#1E314D] active:scale-[0.98] transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#1B6B3A] dark:text-[#4ADE80] ${pollingNow ? 'animate-spin' : ''}`}
                  />
                  <span>{pollingNow ? 'Memindai...' : 'Cek Sekarang'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDarkMode((current) => !current)}
                  aria-label={darkMode ? 'Aktifkan mode terang' : 'Aktifkan mode malam'}
                  aria-pressed={darkMode}
                  title={darkMode ? 'Mode terang' : 'Mode malam'}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1E293B] bg-white border border-[#E2E8F0] rounded-lg hover:bg-slate-50 dark:text-slate-200 dark:bg-[#182840] dark:border-[#1E2F47] dark:hover:bg-[#1E314D] active:scale-[0.98] transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {darkMode ? (
                    <Sun className="w-3.5 h-3.5 text-[#F2B705]" />
                  ) : (
                    <Moon className="w-3.5 h-3.5 text-[#0A589C]" />
                  )}
                  <span className="hidden sm:inline">{darkMode ? 'Mode Terang' : 'Mode Malam'}</span>
                </button>
              </div>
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
                    data={dashboardData}
                    loading={dashboardLoading}
                    userRole={appUser.role}
                    search={dashSearch}
                    onSearchChange={setDashSearch}
                    statusFilter={dashStatusFilter}
                    onStatusFilterChange={setDashStatusFilter}
                    categoryFilter={dashCategoryFilter}
                    onCategoryFilterChange={setDashCategoryFilter}
                    locationFilter={dashLocationFilter}
                    onLocationFilterChange={setDashLocationFilter}
                    page={dashPage}
                    pageSize={dashPageSize}
                    onPageChange={setDashPage}
                    onPageSizeChange={setDashPageSize}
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

                {activeTab === 'traffic-router' && (
                  <TrafficView
                    devices={allDevices}
                    selectedRouterId={selectedTrafficRouterId}
                    onSelectRouterId={setSelectedTrafficRouterId}
                    userRole={appUser.role}
                    onOpenAddModal={() => {
                      setEditingDevice(null);
                      setAddDeviceOpen(true);
                    }}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'traffic-ups' && (
                  <UpsTrafficView
                    devices={allDevices}
                    selectedUpsId={selectedUpsTelemetryId}
                    onSelectUpsId={setSelectedUpsTelemetryId}
                    userRole={appUser.role}
                    onOpenAddModal={() => {
                      setEditingDevice(null);
                      setAddDeviceOpen(true);
                    }}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'devices' && (
                  <DevicesView
                    data={inventoryData}
                    loading={inventoryLoading}
                    userRole={appUser.role}
                    search={invSearch}
                    onSearchChange={setInvSearch}
                    statusFilter={invStatusFilter}
                    onStatusFilterChange={setInvStatusFilter}
                    categoryFilter={invCategoryFilter}
                    onCategoryFilterChange={setInvCategoryFilter}
                    switchTypeFilter={invSwitchTypeFilter}
                    onSwitchTypeFilterChange={setInvSwitchTypeFilter}
                    locationFilter={invLocationFilter}
                    onLocationFilterChange={setInvLocationFilter}
                    page={invPage}
                    pageSize={invPageSize}
                    onPageChange={setInvPage}
                    onPageSizeChange={setInvPageSize}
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
                    devices={allDevices}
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
              className="fixed bottom-5 left-5 lg:left-[17.5rem] z-30 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#0A589C] bg-white/95 backdrop-blur-sm border border-[#E2E8F0] rounded-lg shadow-md hover:bg-[#EDF7F1] dark:text-slate-100 dark:bg-[#132033]/95 dark:border-[#1E2F47] dark:hover:bg-[#1E314D] active:scale-[0.97] transition-all cursor-pointer"
              aria-label="Kembali ke atas"
            >
              <ArrowUp className="w-3.5 h-3.5 text-[#1B6B3A] dark:text-[#F2B705]" />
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
            refreshAllDeviceViews();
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
          onViewTraffic={(d) => {
            setInspectingDevice(null);
            setSelectedTrafficRouterId(d.id);
            handleTabChange('traffic-router');
          }}
          onViewUpsTelemetry={(d) => {
            setInspectingDevice(null);
            setSelectedUpsTelemetryId(d.id);
            handleTabChange('traffic-ups');
          }}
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
          devices={allDevices}
          preselectedDevice={ticketDeviceTarget}
        />

        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    </MotionConfig>
  );
}
