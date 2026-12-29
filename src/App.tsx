import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Activity,
  ArrowUp,
  ArrowUpDown,
  BatteryCharging,
  ChevronDown,
  ClipboardList,
  LogOut,
  MapPin,
  Menu,
  Moon,
  Network,
  RefreshCw,
  Router,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { BrandMark } from './components/BrandMark';
import { DashboardView } from './components/DashboardView';
import { AddDeviceModal, DeviceDetailDrawer } from './components/DeviceModals';
import { DevicesView, type DeviceSortKey } from './components/DevicesView';
import { LocationsView } from './components/LocationsView';
import { LoginView } from './components/LoginView';
import { SettingsView } from './components/SettingsView';
import { SlaView } from './components/SlaView';
import { CreateTicketModal, TicketsView } from './components/TicketsView';
import { ToastContainer, type ToastMessage } from './components/Toast';
import { TrafficView } from './components/TrafficView';
import { UpDownView } from './components/UpDownView';
import { UpsTrafficView } from './components/UpsTrafficView';
import { authFetch, setSessionToken } from './lib/api';
import {
  isUnreachableStatus,
  normalizeDeviceCategory,
  STATUS_LABELS,
  type AppUser,
  type DashboardChartRange,
  type DashboardChartsResponse,
  type Device,
  type DeviceStatus,
  type DevicesResponse,
  type SimState,
} from './types/monitoring';

type ActiveTab =
  | 'dashboard'
  | 'updown'
  | 'sla'
  | 'locations'
  | 'traffic-router'
  | 'traffic-ups'
  | 'devices'
  | 'tickets'
  | 'settings-users'
  | 'settings-telegram';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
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

  // Dashboard Independent State
  const [dashboardData, setDashboardData] = useState<DevicesResponse | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashSearch, setDashSearch] = useState('');
  const [dashStatusFilter, setDashStatusFilter] = useState('all');
  const [dashCategoryFilter, setDashCategoryFilter] = useState('all');
  const [dashLocationFilter, setDashLocationFilter] = useState('');
  const [dashSortBy, setDashSortBy] = useState<'default' | 'name' | 'ip' | 'status' | 'latency'>('default');
  const [dashSortDir, setDashSortDir] = useState<'asc' | 'desc'>('asc');
  const [dashPage, setDashPage] = useState(1);
  const [dashPageSize, setDashPageSize] = useState(25);
  const [chartRange, setChartRange] = useState<DashboardChartRange>('24h');
  const [dashboardCharts, setDashboardCharts] = useState<DashboardChartsResponse | null>(null);
  const [chartsLoading, setChartsLoading] = useState(false);
  const [chartsError, setChartsError] = useState<string | null>(null);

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
  const [invSortBy, setInvSortBy] = useState<DeviceSortKey | 'default'>('default');
  const [invSortDir, setInvSortDir] = useState<'asc' | 'desc'>('asc');

  // Unfiltered device list for TicketsView, CreateTicketModal & detail fallback
  const [allDevices, setAllDevices] = useState<Device[]>([]);

  const [pollingNow, setPollingNow] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(60);

  // Monotonic request ids: a slow, older response must never overwrite the
  // result of a newer search/filter/page request.
  const dashboardFetchSeqRef = useRef(0);
  const inventoryFetchSeqRef = useRef(0);
  const chartsFetchSeqRef = useRef(0);
  const allDevicesFetchSeqRef = useRef(0);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  // Modals & Drawers
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [inspectingDevice, setInspectingDevice] = useState<Device | null>(null);
  const [createTicketOpen, setCreateTicketOpen] = useState(false);
  const [ticketDeviceTarget, setTicketDeviceTarget] = useState<Device | null>(null);
  const [ticketRefreshKey, setTicketRefreshKey] = useState(0);
  const [updownRefreshKey, setUpdownRefreshKey] = useState(0);
  const [selectedTrafficRouterId, setSelectedTrafficRouterId] = useState<number | null>(null);
  const [selectedUpsTelemetryId, setSelectedUpsTelemetryId] = useState<number | null>(null);
  const [trafficMenuOpen, setTrafficMenuOpen] = useState(true);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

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
    setAuthError(null);
    const attempt = async () => {
      const meRes = await authFetch('/api/auth/me');
      if (meRes.ok) {
        const meData = await meRes.json().catch(() => ({}));
        if (meData?.user) {
          setAppUser(meData.user);
          setNeedsBootstrap(false);
          return;
        }
      }
      if (meRes.status === 401) {
        setSessionToken(null);
      }

      const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNeedsBootstrap(Boolean(data.needsBootstrap));
      } else {
        throw new Error(data.error ?? 'Gagal memeriksa status server.');
      }
    };

    try {
      try {
        await attempt();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 600));
        await attempt();
      }
    } catch {
      setAuthError('Gagal terhubung ke server SixtysNet. Pastikan server berjalan lalu coba lagi.');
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
    if (!mobileMenuOpen && !logoutConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (logoutConfirmOpen) {
          setLogoutConfirmOpen(false);
        } else {
          setMobileMenuOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen, logoutConfirmOpen]);

  const handleTabChange = (tab: ActiveTab) => {
    setActiveTab(tab);
    if (tab === 'traffic-router' || tab === 'traffic-ups') {
      setTrafficMenuOpen(true);
    }
    if (tab === 'settings-users' || tab === 'settings-telegram') {
      setSettingsMenuOpen(true);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAuthenticated = (token: string, user: AppUser) => {
    setSessionToken(token);
    setAppUser(user);
    setNeedsBootstrap(false);
    pushToast(`Selamat datang, ${user.displayName}.`, 'info');
  };

  const handleLogout = useCallback(async () => {
    // Invalidate any in-flight list/chart request so it cannot repopulate
    // state after the session is cleared.
    dashboardFetchSeqRef.current++;
    inventoryFetchSeqRef.current++;
    chartsFetchSeqRef.current++;
    allDevicesFetchSeqRef.current++;
    setLogoutConfirmOpen(false);
    setMobileMenuOpen(false);
    setSessionToken(null);
    setAppUser(null);
    setInspectingDevice(null);
    setAddDeviceOpen(false);
    setEditingDevice(null);
    setCreateTicketOpen(false);
    setTicketDeviceTarget(null);
    setToasts([]);
    setSelectedTrafficRouterId(null);
    setSelectedUpsTelemetryId(null);
    setDashboardData(null);
    setDashboardCharts(null);
    setChartsError(null);
    setInventoryData(null);
    setAllDevices([]);
    setActiveTab('dashboard');
    setSettingsMenuOpen(false);
    await authFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    await refreshAuthStatus();
  }, [refreshAuthStatus]);

  const fetchDashboardDevices = useCallback(async () => {
    if (!appUser) return;
    const seq = ++dashboardFetchSeqRef.current;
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
      if (dashSortBy !== 'default') {
        params.set('sortBy', dashSortBy);
        params.set('sortDir', dashSortDir);
      }

      const res = await authFetch(`/api/devices?${params.toString()}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json().catch(() => null);
      if (seq === dashboardFetchSeqRef.current && res.ok && data) {
        setDashboardData(data);
      }
    } catch {
      // ignore transient network errors during background polling
    } finally {
      if (seq === dashboardFetchSeqRef.current) setDashboardLoading(false);
    }
  }, [
    appUser,
    dashPage,
    dashPageSize,
    dashSearch,
    dashStatusFilter,
    dashCategoryFilter,
    dashLocationFilter,
    dashSortBy,
    dashSortDir,
    handleLogout,
  ]);

  const fetchInventoryDevices = useCallback(async () => {
    if (!appUser) return;
    const seq = ++inventoryFetchSeqRef.current;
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
      if (invSortBy !== 'default') {
        params.set('sortBy', invSortBy);
        params.set('sortDir', invSortDir);
      }

      const res = await authFetch(`/api/devices?${params.toString()}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json().catch(() => null);
      if (seq === inventoryFetchSeqRef.current && res.ok && data) {
        setInventoryData(data);
      }
    } catch {
      // ignore transient network errors during background polling
    } finally {
      if (seq === inventoryFetchSeqRef.current) setInventoryLoading(false);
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
    invSortBy,
    invSortDir,
    handleLogout,
  ]);

  const fetchAllDevices = useCallback(async () => {
    if (!appUser) return;
    const seq = ++allDevicesFetchSeqRef.current;
    try {
      // Stable name order so rows cannot shift between page requests.
      const pageUrl = (page: number) =>
        `/api/devices?page=${page}&pageSize=100&sortBy=name&sortDir=asc`;
      const res = await authFetch(pageUrl(1));
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = (await res.json()) as DevicesResponse;
      if (!res.ok || !Array.isArray(data.devices)) return;
      if (seq !== allDevicesFetchSeqRef.current) return;

      const byId = new Map<number, Device>();
      for (const dev of data.devices) byId.set(dev.id, dev);

      const totalPages = data.pagination?.totalPages ?? 1;
      // Safety cap (10 000 devices). Without it an absurd total would fan out
      // unbounded requests; within it every device is fetched.
      const lastPage = Math.min(totalPages, 100);
      const batchSize = 8;
      for (let start = 2; start <= lastPage; start += batchSize) {
        const pages = Array.from(
          { length: Math.min(batchSize, lastPage - start + 1) },
          (_, i) => start + i,
        );
        // One failed page must not discard devices from the other pages.
        const batchResponses = await Promise.all(
          pages.map(async (p) => {
            try {
              const r = await authFetch(pageUrl(p));
              return r.ok ? await r.json().catch(() => null) : null;
            } catch {
              return null;
            }
          }),
        );
        if (seq !== allDevicesFetchSeqRef.current) return;
        for (const pageData of batchResponses) {
          if (pageData && Array.isArray(pageData.devices)) {
            for (const dev of pageData.devices as Device[]) byId.set(dev.id, dev);
          }
        }
      }
      setAllDevices([...byId.values()]);
    } catch {
      // ignore transient network errors
    }
  }, [appUser, handleLogout]);

  const fetchDashboardCharts = useCallback(async () => {
    if (!appUser) return;
    const seq = ++chartsFetchSeqRef.current;
    setChartsLoading(true);
    try {
      const res = await authFetch(`/api/dashboard/charts?range=${chartRange}`);
      if (res.status === 401) {
        handleLogout();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (seq !== chartsFetchSeqRef.current) return;
      if (!res.ok) {
        setChartsError(data.error ?? 'Gagal memuat grafik ringkasan.');
        return;
      }
      setDashboardCharts(data as DashboardChartsResponse);
      setChartsError(null);
    } catch {
      if (seq === chartsFetchSeqRef.current) {
        setChartsError('Gagal terhubung ke server untuk memuat grafik.');
      }
    } finally {
      if (seq === chartsFetchSeqRef.current) setChartsLoading(false);
    }
  }, [appUser, chartRange, handleLogout]);

  const refreshAllDeviceViews = useCallback((): Promise<void> => {
    // Coalesce overlapping callers (countdown + 15s sync + manual actions)
    // into one in-flight refresh. A caller that arrives mid-flight queues one
    // extra pass so post-action callers never await pre-action data.
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return refreshInFlightRef.current;
    }
    const task = (async () => {
      do {
        refreshQueuedRef.current = false;
        await Promise.allSettled([
          fetchDashboardDevices(),
          fetchDashboardCharts(),
          fetchInventoryDevices(),
          fetchAllDevices(),
        ]);
        setUpdownRefreshKey((k) => k + 1);
      } while (refreshQueuedRef.current);
    })().finally(() => {
      refreshInFlightRef.current = null;
    });
    refreshInFlightRef.current = task;
    return task;
  }, [fetchDashboardDevices, fetchDashboardCharts, fetchInventoryDevices, fetchAllDevices]);

  useEffect(() => {
    fetchDashboardDevices();
  }, [fetchDashboardDevices]);

  useEffect(() => {
    fetchDashboardCharts();
  }, [fetchDashboardCharts]);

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
  }, [
    dashSearch,
    dashStatusFilter,
    dashCategoryFilter,
    dashLocationFilter,
    dashSortBy,
    dashSortDir,
    dashPageSize,
  ]);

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

  const lastAutoRefreshAtRef = useRef(0);

  useEffect(() => {
    if (!appUser) return;
    const timer = setInterval(() => {
      if (nextPollAt) {
        const diff = Math.max(
          0,
          Math.ceil((new Date(nextPollAt).getTime() - Date.now()) / 1000),
        );
        setSecondsLeft(diff);
        if (diff === 0 && Date.now() - lastAutoRefreshAtRef.current >= 5000) {
          lastAutoRefreshAtRef.current = Date.now();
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
      const data = await res.json().catch(() => ({}));
      await refreshAllDeviceViews();
      if (res.ok && data.result) {
        if (data.result.monitorDisconnected) {
          pushToast(
            'Monitor terputus: IP referensi tidak merespons, status ditahan.',
            'error',
          );
        } else if (data.result.checked === 0 && data.result.durationMs === 0) {
          pushToast('Pemindaian sebelumnya masih berjalan. Coba lagi sebentar.', 'info');
        } else {
          pushToast(
            `Pemindaian selesai (${data.result.checked} perangkat diperiksa).`,
            'success',
          );
        }
      } else if (!res.ok) {
        pushToast(data.error ?? 'Gagal memindai perangkat.', 'error');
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
      <div className="min-h-screen bg-white dark:bg-[#0D1117] flex items-center justify-center">
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          Memuat SixtysNet...
        </div>
      </div>
    );
  }

  if (!appUser) {
    return (
      <MotionConfig reducedMotion="user">
        {authError && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] max-w-md bg-white dark:bg-[#131922] border border-[#DC2626]/40 dark:border-[#BE123C]/40 rounded-lg px-4 py-3 flex items-center justify-between gap-3">
            <p className="text-xs text-[#DC2626] dark:text-[#E15370] leading-relaxed">
              {authError}
            </p>
            <button
              type="button"
              onClick={() => refreshAuthStatus()}
              className="shrink-0 px-3 py-1.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        )}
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
  const isSettingsActive =
    activeTab === 'settings-users' || activeTab === 'settings-telegram';

  type FlatNavItem = {
    id: Extract<ActiveTab, 'dashboard' | 'updown' | 'sla' | 'locations' | 'devices' | 'tickets'>;
    label: string;
    icon: typeof Activity;
    meta?: string;
    metaTone?: 'default' | 'alert';
  };

  const locationSummaryList = globalSummary?.locationSummary ?? [];
  const downLocationCount = locationSummaryList.filter((loc) => loc.isLocationDown).length;

  const topNavItems: FlatNavItem[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: Activity,
      meta:
        globalSummary && globalSummary.unreachable > 0
          ? `${globalSummary.unreachable} gangguan`
          : undefined,
      metaTone: 'alert',
    },
    {
      id: 'updown',
      label: 'Up/Down',
      icon: ArrowUpDown,
    },
    {
      id: 'sla',
      label: 'SLA',
      icon: ShieldCheck,
    },
  ];

  const bottomNavItems: FlatNavItem[] = [
    {
      id: 'locations',
      label: 'Lokasi',
      icon: MapPin,
      meta:
        downLocationCount > 0
          ? `${downLocationCount} putus`
          : locationSummaryList.length > 0
            ? String(locationSummaryList.length)
            : undefined,
      metaTone: downLocationCount > 0 ? 'alert' : 'default',
    },
    {
      id: 'devices',
      label: 'Perangkat Jaringan',
      icon: Router,
      meta: globalSummary ? String(globalSummary.total) : undefined,
      metaTone: 'default',
    },
    { id: 'tickets', label: 'Tiket Gangguan', icon: ClipboardList },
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

  const settingsSubItems: Array<{
    id: Extract<ActiveTab, 'settings-users' | 'settings-telegram'>;
    label: string;
    icon: typeof Users;
  }> = [
    {
      id: 'settings-users',
      label: 'Pengguna',
      icon: Users,
    },
    {
      id: 'settings-telegram',
      label: 'Telegram',
      icon: Send,
    },
  ];

  const tabMeta: Record<ActiveTab, { section: string; title: string }> = {
    dashboard: {
      section: 'Pemantauan',
      title: 'Dashboard',
    },
    updown: {
      section: 'Pemantauan',
      title: 'Up/Down',
    },
    sla: {
      section: 'Pemantauan',
      title: 'SLA',
    },
    locations: {
      section: 'Pemantauan',
      title: 'Lokasi',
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
    'settings-users': {
      section: 'Pengaturan',
      title: 'Pengguna',
    },
    'settings-telegram': {
      section: 'Pengaturan',
      title: 'Telegram',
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
      <div className="min-h-screen bg-white dark:bg-[#0D1117] flex">
        {/* Desktop Floating Liquid Glass Sidebar */}
        <motion.aside
          initial={{ opacity: 0, x: -8 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          onMouseEnter={() => {
            if (sidebarCollapsed) setSidebarHovered(true);
          }}
          onMouseLeave={() => setSidebarHovered(false)}
          className={`hidden lg:flex lg:flex-col lg:fixed lg:top-2.5 lg:bottom-2.5 lg:left-2.5 z-40 rounded-2xl liquid-glass-sidebar overflow-hidden transition-[width,background-color,border-color,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[width] ${
            sidebarExpanded ? 'w-60' : 'w-[64px]'
          } ${isHoverRevealed ? 'liquid-glass-sidebar-revealed' : ''}`}
        >
          <div
            className={`h-14 border-b border-white/15 dark:border-white/[0.09] flex items-center transition-[padding] duration-200 ${
              sidebarExpanded ? 'px-4 justify-between gap-2' : 'px-2 justify-center'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark surface="sidebar" size="sm" showText={false} />
              <AnimatePresence initial={false}>
                {sidebarExpanded && (
                  <motion.div
                    key="sidebar-brand-text"
                    initial={{ opacity: 0, x: -4 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="min-w-0 overflow-hidden whitespace-nowrap"
                  >
                    <p className="font-display text-[15px] tracking-[-0.025em] leading-none truncate">
                      <span className="font-bold text-white dark:text-[#F0F4F8]">
                        Sixtys
                      </span>
                      <span className="font-semibold text-[#FDE68A] dark:text-[#60A5FA]">
                        Net
                      </span>
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto smooth-scroll">
            {topNavItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <div key={item.id}>
                  <button
                    type="button"
                    onClick={() => handleTabChange(item.id)}
                    title={!sidebarExpanded ? item.label : undefined}
                    className={`relative w-full flex items-center py-2 rounded-md text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarExpanded
                        ? 'justify-between gap-2 px-3'
                        : 'justify-center px-2'
                    } ${
                      active
                        ? 'text-white dark:text-[#60A5FA] font-semibold'
                        : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebarActiveNav"
                        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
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
                            ? 'text-[#FCA5A5] dark:text-[#E15370] font-semibold'
                            : active
                              ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                              : 'text-white/60 dark:text-slate-500'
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
                className={`relative w-full flex items-center py-2 rounded-md text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                  sidebarExpanded
                    ? 'justify-between gap-2 px-3'
                    : 'justify-center px-2'
                } ${
                  isTrafficActive && (!sidebarExpanded || !trafficMenuOpen)
                    ? 'text-white dark:text-[#60A5FA] font-semibold'
                    : isTrafficActive
                      ? 'text-white dark:text-[#F0F4F8] font-semibold'
                      : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                }`}
              >
                {isTrafficActive && (!sidebarExpanded || !trafficMenuOpen) && (
                  <motion.span
                    layoutId="sidebarActiveNav"
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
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
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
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
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="pt-0.5">
                      <div className="pl-3 ml-4 border-l border-white/20 dark:border-white/[0.08] space-y-0.5">
                        {trafficSubItems.map((sub, idx) => {
                          const SubIcon = sub.icon;
                          const active = activeTab === sub.id;
                          return (
                            <motion.button
                              key={sub.id}
                              type="button"
                              initial={{ opacity: 0, x: -4 }}
                              animate={{ opacity: 1, x: 0 }}
                              exit={{ opacity: 0, x: -4 }}
                              transition={{
                                duration: 0.16,
                                delay: idx * 0.03,
                                ease: [0.22, 1, 0.36, 1],
                              }}
                              onClick={() => handleTabChange(sub.id)}
                              className={`relative w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-md text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                                active
                                  ? 'text-white dark:text-[#60A5FA] font-semibold'
                                  : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="sidebarActiveNav"
                                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                                  className="absolute -left-[13px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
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
                                      ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                                      : 'text-white/60 dark:text-slate-500'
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
                    className={`relative w-full flex items-center py-2 rounded-md text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarExpanded
                        ? 'justify-between gap-2 px-3'
                        : 'justify-center px-2'
                    } ${
                      active
                        ? 'text-white dark:text-[#60A5FA] font-semibold'
                        : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebarActiveNav"
                        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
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
                            ? 'text-[#FCA5A5] dark:text-[#E15370] font-semibold'
                            : active
                              ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                              : 'text-white/60 dark:text-slate-500'
                        }`}
                      >
                        {item.meta}
                      </span>
                    )}
                  </button>
                </div>
              );
            })}

            {/* Collapsible Parent Menu: Pengaturan -> Pengguna | Telegram | Keluar */}
            <div>
              <button
                type="button"
                aria-expanded={settingsMenuOpen}
                onClick={() => {
                  if (!sidebarExpanded) {
                    setSettingsMenuOpen(true);
                    handleTabChange(
                      activeTab === 'settings-telegram' ? 'settings-telegram' : 'settings-users',
                    );
                    return;
                  }
                  setSettingsMenuOpen((open) => !open);
                }}
                title={!sidebarExpanded ? 'Pengaturan (Pengguna, Telegram, Keluar)' : undefined}
                className={`relative w-full flex items-center py-2 rounded-md text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                  sidebarExpanded
                    ? 'justify-between gap-2 px-3'
                    : 'justify-center px-2'
                } ${
                  isSettingsActive && (!sidebarExpanded || !settingsMenuOpen)
                    ? 'text-white dark:text-[#60A5FA] font-semibold'
                    : isSettingsActive
                      ? 'text-white dark:text-[#F0F4F8] font-semibold'
                      : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                }`}
              >
                {isSettingsActive && (!sidebarExpanded || !settingsMenuOpen) && (
                  <motion.span
                    layoutId="sidebarActiveNav"
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                  <Settings className="w-4 h-4 shrink-0" />
                  {sidebarExpanded && <span className="truncate">Pengaturan</span>}
                </span>
                {sidebarExpanded && (
                  <motion.span
                    animate={{ rotate: settingsMenuOpen ? 180 : 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="relative z-10 flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </motion.span>
                )}
              </button>

              <AnimatePresence initial={false}>
                {sidebarExpanded && settingsMenuOpen && (
                  <motion.div
                    key="desktop-settings-submenu"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="overflow-hidden"
                  >
                    <div className="pt-0.5">
                      <div className="pl-3 ml-4 border-l border-white/20 dark:border-white/[0.08] space-y-0.5">
                        {settingsSubItems.map((sub, idx) => {
                          const SubIcon = sub.icon;
                          const active = activeTab === sub.id;
                          return (
                            <motion.button
                              key={sub.id}
                              type="button"
                              initial={{ opacity: 0, x: -4 }}
                              animate={{ opacity: 1, x: 0 }}
                              exit={{ opacity: 0, x: -4 }}
                              transition={{
                                duration: 0.16,
                                delay: idx * 0.03,
                                ease: [0.22, 1, 0.36, 1],
                              }}
                              onClick={() => handleTabChange(sub.id)}
                              className={`relative w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-md text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                                active
                                  ? 'text-white dark:text-[#60A5FA] font-semibold'
                                  : 'text-white/75 dark:text-slate-400 font-medium hover:bg-white/[0.12] dark:hover:bg-white/[0.07] hover:text-white dark:hover:text-[#F0F4F8]'
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="sidebarActiveNav"
                                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                                  className="absolute -left-[13px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="relative z-10 flex items-center gap-2 min-w-0">
                                <SubIcon className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{sub.label}</span>
                              </span>
                            </motion.button>
                          );
                        })}

                        <div className="my-1 border-t border-white/20 dark:border-white/[0.08]" aria-hidden="true" />

                        <motion.button
                          type="button"
                          initial={{ opacity: 0, x: -4 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -4 }}
                          transition={{
                            duration: 0.16,
                            delay: settingsSubItems.length * 0.03,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                          onClick={() => setLogoutConfirmOpen(true)}
                          className="relative w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-[12.5px] font-medium text-[#FCA5A5] dark:text-[#E15370] hover:bg-white/10 dark:hover:bg-[#BE123C]/10 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <LogOut className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">Keluar</span>
                        </motion.button>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </nav>

          <div
            className={`p-3 border-t border-white/15 dark:border-white/[0.09] transition-[padding] duration-200 ${
              sidebarExpanded ? '' : 'flex flex-col items-center'
            }`}
          >
            <button
              type="button"
              onClick={() => handleTabChange('settings-users')}
              title={!sidebarExpanded ? `${appUser.displayName} · Pengaturan Pengguna` : 'Buka pengaturan pengguna'}
              className={`flex items-center gap-2.5 rounded-lg p-1.5 -m-1.5 hover:bg-white/[0.12] dark:hover:bg-white/[0.07] transition-colors cursor-pointer text-left ${
                sidebarExpanded ? 'w-full' : 'justify-center'
              }`}
            >
              <div className="w-7 h-7 rounded-md bg-white/15 dark:bg-white/[0.08] border border-white/25 dark:border-white/[0.14] text-white dark:text-[#F0F4F8] flex items-center justify-center text-xs font-mono font-bold shrink-0">
                {appUser.displayName.slice(0, 1).toUpperCase()}
              </div>
              <AnimatePresence initial={false}>
                {sidebarExpanded && (
                  <motion.div
                    key="sidebar-profile-text"
                    initial={{ opacity: 0, x: -4 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -4 }}
                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="min-w-0 overflow-hidden whitespace-nowrap"
                  >
                    <p className="text-xs font-semibold text-white dark:text-[#F0F4F8] truncate">
                      {appUser.displayName}
                    </p>
                    <p className="text-[11px] text-white/70 dark:text-slate-400 truncate font-mono">
                      {appUser.role === 'admin' ? 'Admin' : 'Teknisi'} · {appUser.username}
                    </p>
                  </motion.div>
                )}
              </AnimatePresence>
            </button>
          </div>
        </motion.aside>

        {/* Mobile Floating Liquid Glass Sidebar Drawer */}
        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setMobileMenuOpen(false)}
              className="fixed inset-0 z-50 lg:hidden bg-black/35 flex p-2.5"
            >
              <motion.div
                initial={{ x: '-100%', opacity: 0.6 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: '-100%', opacity: 0.6 }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                onClick={(e) => e.stopPropagation()}
                className="w-64 h-full rounded-2xl liquid-glass-sidebar liquid-glass-sidebar-revealed flex flex-col overflow-hidden"
              >
                <div className="h-14 px-4 border-b border-white/15 dark:border-white/[0.09] flex items-center justify-between">
                  <BrandMark surface="sidebar" size="sm" subtitle={null} />
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(false)}
                    className="p-1.5 text-white/80 hover:text-white rounded-md hover:bg-white/[0.12] dark:text-slate-400 dark:hover:text-[#F0F4F8] dark:hover:bg-white/[0.08] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <nav className="flex-1 px-2 py-3 space-y-0.5 overflow-y-auto">
                  {topNavItems.map((item) => {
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
                        className={`relative w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'text-white dark:text-[#60A5FA] font-semibold'
                            : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                        }`}
                      >
                        {active && (
                          <span
                            className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                            aria-hidden="true"
                          />
                        )}
                        <span className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </span>
                        {item.meta && (
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              item.metaTone === 'alert'
                                ? 'text-[#FCA5A5] dark:text-[#E15370] font-semibold'
                                : active
                                  ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                                  : 'text-white/60 dark:text-slate-500'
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
                      className={`relative w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        isTrafficActive && !trafficMenuOpen
                          ? 'text-white dark:text-[#60A5FA] font-semibold'
                          : isTrafficActive
                            ? 'text-white dark:text-[#F0F4F8] font-semibold'
                            : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                      }`}
                    >
                      {isTrafficActive && !trafficMenuOpen && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="flex items-center gap-2.5">
                        <TrendingUp className="w-4 h-4" />
                        <span>Traffic</span>
                      </span>
                      <motion.span
                        animate={{ rotate: trafficMenuOpen ? 180 : 0 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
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
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="overflow-hidden"
                        >
                          <div className="pt-0.5">
                            <div className="pl-3 ml-4 border-l border-white/20 dark:border-white/[0.08] space-y-0.5">
                              {trafficSubItems.map((sub, idx) => {
                                const SubIcon = sub.icon;
                                const active = activeTab === sub.id;
                                return (
                                  <motion.button
                                    key={sub.id}
                                    type="button"
                                    initial={{ opacity: 0, x: -4 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    exit={{ opacity: 0, x: -4 }}
                                    transition={{
                                      duration: 0.16,
                                      delay: idx * 0.03,
                                      ease: [0.22, 1, 0.36, 1],
                                    }}
                                    onClick={() => {
                                      handleTabChange(sub.id);
                                      setMobileMenuOpen(false);
                                    }}
                                    className={`relative w-full flex items-center justify-between gap-3 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                                      active
                                        ? 'text-white dark:text-[#60A5FA] font-semibold'
                                        : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                                    }`}
                                  >
                                    {active && (
                                      <span
                                        className="absolute -left-[13px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span className="flex items-center gap-2">
                                      <SubIcon className="w-3.5 h-3.5" />
                                      <span>{sub.label}</span>
                                    </span>
                                    {sub.count > 0 && (
                                      <span
                                        className={`font-mono text-[11px] tabular-nums ${
                                          active
                                            ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                                            : 'text-white/60 dark:text-slate-500'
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
                        className={`relative w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'text-white dark:text-[#60A5FA] font-semibold'
                            : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                        }`}
                      >
                        {active && (
                          <span
                            className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                            aria-hidden="true"
                          />
                        )}
                        <span className="flex items-center gap-2.5">
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                        </span>
                        {item.meta && (
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              item.metaTone === 'alert'
                                ? 'text-[#FCA5A5] dark:text-[#E15370] font-semibold'
                                : active
                                  ? 'text-[#FDE68A] dark:text-[#60A5FA]'
                                  : 'text-white/60 dark:text-slate-500'
                            }`}
                          >
                            {item.meta}
                          </span>
                        )}
                      </button>
                    );
                  })}

                  {/* Mobile Collapsible Parent Menu: Pengaturan -> Pengguna | Telegram | Keluar */}
                  <div>
                    <button
                      type="button"
                      aria-expanded={settingsMenuOpen}
                      onClick={() => setSettingsMenuOpen((open) => !open)}
                      className={`relative w-full flex items-center justify-between gap-3 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        isSettingsActive && !settingsMenuOpen
                          ? 'text-white dark:text-[#60A5FA] font-semibold'
                          : isSettingsActive
                            ? 'text-white dark:text-[#F0F4F8] font-semibold'
                            : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                      }`}
                    >
                      {isSettingsActive && !settingsMenuOpen && (
                        <span
                          className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                          aria-hidden="true"
                        />
                      )}
                      <span className="flex items-center gap-2.5">
                        <Settings className="w-4 h-4" />
                        <span>Pengaturan</span>
                      </span>
                      <motion.span
                        animate={{ rotate: settingsMenuOpen ? 180 : 0 }}
                        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                        className="flex items-center justify-center shrink-0"
                        aria-hidden="true"
                      >
                        <ChevronDown className="w-3.5 h-3.5" />
                      </motion.span>
                    </button>

                    <AnimatePresence initial={false}>
                      {settingsMenuOpen && (
                        <motion.div
                          key="mobile-settings-submenu"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                          className="overflow-hidden"
                        >
                          <div className="pt-0.5">
                            <div className="pl-3 ml-4 border-l border-white/20 dark:border-white/[0.08] space-y-0.5">
                              {settingsSubItems.map((sub, idx) => {
                                const SubIcon = sub.icon;
                                const active = activeTab === sub.id;
                                return (
                                  <motion.button
                                    key={sub.id}
                                    type="button"
                                    initial={{ opacity: 0, x: -4 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    exit={{ opacity: 0, x: -4 }}
                                    transition={{
                                      duration: 0.16,
                                      delay: idx * 0.03,
                                      ease: [0.22, 1, 0.36, 1],
                                    }}
                                    onClick={() => {
                                      handleTabChange(sub.id);
                                      setMobileMenuOpen(false);
                                    }}
                                    className={`relative w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                                      active
                                        ? 'text-white dark:text-[#60A5FA] font-semibold'
                                        : 'text-white/75 hover:bg-white/[0.12] hover:text-white dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-[#F0F4F8]'
                                    }`}
                                  >
                                    {active && (
                                      <span
                                        className="absolute -left-[13px] top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#FBBF24] dark:bg-[#2563EB]"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <SubIcon className="w-3.5 h-3.5" />
                                    <span>{sub.label}</span>
                                  </motion.button>
                                );
                              })}

                              <div className="my-1 border-t border-white/20 dark:border-white/[0.08]" aria-hidden="true" />

                              <motion.button
                                type="button"
                                initial={{ opacity: 0, x: -4 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -4 }}
                                transition={{
                                  duration: 0.16,
                                  delay: settingsSubItems.length * 0.03,
                                  ease: [0.22, 1, 0.36, 1],
                                }}
                                onClick={() => {
                                  setMobileMenuOpen(false);
                                  setLogoutConfirmOpen(true);
                                }}
                                className="w-full flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-medium text-[#FCA5A5] dark:text-[#E15370] hover:bg-white/10 dark:hover:bg-[#BE123C]/10 transition-colors cursor-pointer"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                                <span>Keluar</span>
                              </motion.button>
                            </div>
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </nav>
                <div className="p-3 border-t border-white/15 dark:border-white/[0.09]">
                  <button
                    type="button"
                    onClick={() => {
                      handleTabChange('settings-users');
                      setMobileMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-2.5 rounded-lg p-1.5 -m-1.5 hover:bg-white/[0.12] dark:hover:bg-white/[0.07] transition-colors cursor-pointer text-left"
                  >
                    <div className="w-7 h-7 rounded-md bg-white/15 dark:bg-white/[0.08] border border-white/25 dark:border-white/[0.14] text-white dark:text-[#F0F4F8] flex items-center justify-center text-xs font-mono font-bold shrink-0">
                      {appUser.displayName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white dark:text-[#F0F4F8] truncate">
                        {appUser.displayName}
                      </p>
                      <p className="text-[11px] text-white/70 dark:text-slate-400 truncate font-mono">
                        {appUser.role === 'admin' ? 'Admin' : 'Teknisi'} · {appUser.username}
                      </p>
                    </div>
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Flat Canvas */}
        <div
          className={`flex-1 flex flex-col min-w-0 transition-[padding-left] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            sidebarCollapsed ? 'lg:pl-[84px]' : 'lg:pl-[260px]'
          }`}
        >
          <header className="sticky top-2.5 z-30 mx-4 sm:mx-8 h-14 rounded-2xl liquid-glass-navbar">
            <div className="h-full px-4 sm:px-5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  className="lg:hidden p-1.5 rounded-md bg-white/15 border border-white/25 text-white hover:bg-white/25 dark:bg-white/[0.06] dark:border-white/[0.12] dark:text-slate-200 dark:hover:bg-white/[0.12] transition-colors cursor-pointer shrink-0"
                  aria-label="Buka menu"
                >
                  <Menu className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-2 min-w-0">
                  <span className="hidden md:inline text-xs font-medium text-white/75 dark:text-slate-400 whitespace-nowrap">
                    {tabMeta[activeTab].section}
                  </span>
                  <span className="hidden md:inline text-xs text-white/40 dark:text-slate-600" aria-hidden="true">
                    /
                  </span>
                  <h1 className="text-sm font-display font-semibold text-white dark:text-[#F0F4F8] truncate">
                    {tabMeta[activeTab].title}
                  </h1>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <div
                  className="hidden sm:inline-flex items-center gap-2 text-xs text-white/80 dark:text-slate-400 tabular-nums whitespace-nowrap pr-1"
                  title="Siklus pemindaian otomatis setiap 60 detik"
                >
                  <svg className="w-4 h-4 -rotate-90 shrink-0" viewBox="0 0 18 18" aria-hidden="true">
                    <circle
                      cx="9"
                      cy="9"
                      r="7"
                      fill="none"
                      stroke={darkMode ? '#212936' : 'rgba(255,255,255,0.28)'}
                      strokeWidth="2"
                    />
                    <circle
                      cx="9"
                      cy="9"
                      r="7"
                      fill="none"
                      stroke={darkMode ? '#0D9488' : '#FDE68A'}
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                      className="transition-[stroke-dashoffset] duration-700 ease-linear"
                    />
                  </svg>
                  <span>
                    Cek otomatis{' '}
                    <strong className="font-mono font-semibold text-white dark:text-[#F0F4F8]">{secondsLeft}d</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleManualPollAll}
                  disabled={pollingNow}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-white/15 border border-white/25 rounded-md hover:bg-white/25 dark:text-[#F0F4F8] dark:bg-white/[0.06] dark:border-white/[0.12] dark:hover:bg-white/[0.12] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#FDE68A] dark:text-[#60A5FA] ${pollingNow ? 'animate-spin' : ''}`}
                  />
                  <span>{pollingNow ? 'Memindai...' : 'Cek Sekarang'}</span>
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={darkMode}
                  onClick={() => setDarkMode((current) => !current)}
                  aria-label={darkMode ? 'Beralih ke mode terang' : 'Beralih ke mode gelap'}
                  title={darkMode ? 'Mode Gelap aktif (klik untuk Mode Terang)' : 'Mode Terang aktif (klik untuk Mode Gelap)'}
                  className="group relative inline-flex items-center w-[62px] h-[32px] p-[3px] rounded-md bg-black/20 border border-white/25 hover:border-white/40 dark:bg-white/[0.06] dark:border-white/[0.12] dark:hover:border-white/[0.2] transition-colors duration-150 cursor-pointer shrink-0 select-none"
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-[3px] left-[3px] w-[27px] h-[24px] rounded-[4px] bg-white border border-white/60 dark:bg-[#1E293B]/90 dark:border-white/[0.14] transition-transform duration-150 ease-out motion-reduce:transition-none ${
                      darkMode ? 'translate-x-[27px]' : 'translate-x-0'
                    }`}
                  />
                  <span className="relative z-10 flex items-center justify-center w-[27px] h-[24px]">
                    <Sun
                      className={`w-3.5 h-3.5 transition-colors ${
                        !darkMode
                          ? 'text-[#D97706]'
                          : 'text-slate-500 group-hover:text-slate-300'
                      }`}
                    />
                  </span>
                  <span className="relative z-10 flex items-center justify-center w-[27px] h-[24px]">
                    <Moon
                      className={`w-3.5 h-3.5 transition-colors ${
                        darkMode
                          ? 'text-[#60A5FA]'
                          : 'text-white/75 group-hover:text-white'
                      }`}
                    />
                  </span>
                </button>
              </div>
            </div>
          </header>

          <main className="flex-1 px-4 sm:px-8 pt-7 pb-6 w-full min-w-0">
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
                    chartsData={dashboardCharts}
                    chartsLoading={chartsLoading}
                    chartsError={chartsError}
                    chartRange={chartRange}
                    onChartRangeChange={setChartRange}
                    onRetryCharts={fetchDashboardCharts}
                    userRole={appUser.role}
                    search={dashSearch}
                    onSearchChange={setDashSearch}
                    statusFilter={dashStatusFilter}
                    onStatusFilterChange={setDashStatusFilter}
                    categoryFilter={dashCategoryFilter}
                    onCategoryFilterChange={setDashCategoryFilter}
                    locationFilter={dashLocationFilter}
                    onLocationFilterChange={setDashLocationFilter}
                    sortBy={dashSortBy}
                    sortDir={dashSortDir}
                    onSortChange={(nextBy, nextDir) => {
                      setDashSortBy(nextBy);
                      setDashSortDir(nextDir);
                    }}
                    page={dashPage}
                    onPageChange={setDashPage}
                    pageSize={dashPageSize}
                    onPageSizeChange={(size) => {
                      setDashPageSize(size);
                      setDashPage(1);
                    }}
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
                    onOpenUpDown={() => handleTabChange('updown')}
                    updownRefreshKey={updownRefreshKey}
                    onOpenTickets={() => handleTabChange('tickets')}
                    ticketRefreshKey={ticketRefreshKey}
                    autoPollSecondsLeft={secondsLeft}
                    autoPollIntervalSec={dashboardData?.runtime?.pollIntervalSec ?? 60}
                    pollingNow={pollingNow}
                    onSeedDemo={handleSeedDemo}
                    onSimStateChange={handleSimStateChange}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'updown' && (
                  <UpDownView
                    devices={allDevices}
                    refreshKey={updownRefreshKey}
                    onInspectDevice={(d) => setInspectingDevice(d)}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'sla' && (
                  <SlaView
                    devices={allDevices}
                    refreshKey={updownRefreshKey}
                    onInspectDevice={(d) => setInspectingDevice(d)}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'locations' && (
                  <LocationsView
                    devices={allDevices}
                    locationSummary={globalSummary?.locationSummary ?? []}
                    loading={dashboardLoading && allDevices.length === 0}
                    userRole={appUser.role}
                    onProbeSingle={handleProbeSingle}
                    onInspectDevice={(d) => setInspectingDevice(d)}
                    onCreateTicketFromDevice={(d) => {
                      setTicketDeviceTarget(d);
                      setCreateTicketOpen(true);
                    }}
                    onOpenInDashboard={(loc) => {
                      setDashLocationFilter(loc);
                      setDashStatusFilter('all');
                      setDashCategoryFilter('all');
                      setDashSearch('');
                      handleTabChange('dashboard');
                    }}
                    onOpenAddModal={() => {
                      setEditingDevice(null);
                      setAddDeviceOpen(true);
                    }}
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
                    sortKey={invSortBy === 'default' ? null : invSortBy}
                    sortDir={invSortDir}
                    onSortChange={(key, dir) => {
                      setInvSortBy(key ?? 'default');
                      setInvSortDir(dir);
                      setInvPage(1);
                    }}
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
                    userRole={appUser.role}
                    refreshKey={ticketRefreshKey}
                    onOpenCreateModal={() => {
                      setTicketDeviceTarget(null);
                      setCreateTicketOpen(true);
                    }}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'settings-users' && (
                  <SettingsView
                    currentUser={appUser}
                    section="users"
                    onUserUpdated={setAppUser}
                    onNotify={pushToast}
                  />
                )}

                {activeTab === 'settings-telegram' && (
                  <SettingsView
                    currentUser={appUser}
                    section="telegram"
                    onUserUpdated={setAppUser}
                    onNotify={pushToast}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

        {/* Flat Back-to-Top Floating Button */}
        <AnimatePresence>
          {showBackToTop && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="fixed bottom-5 left-5 lg:left-[16.5rem] z-30 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 dark:text-[#F0F4F8] dark:bg-[#131922] dark:border-white/[0.12] dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
              aria-label="Kembali ke atas"
            >
              <ArrowUp className="w-3.5 h-3.5 text-[#0A589C] dark:text-[#60A5FA]" />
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

        <AnimatePresence>
          {logoutConfirmOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setLogoutConfirmOpen(false)}
              className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.97, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 4 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="logout-dialog-title"
                className="w-full max-w-sm bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-lg overflow-hidden"
              >
                <div className="p-5 space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-md bg-[#DC2626]/10 dark:bg-[#BE123C]/10 border border-[#DC2626]/20 dark:border-[#BE123C]/20 text-[#DC2626] dark:text-[#E15370] flex items-center justify-center shrink-0">
                      <LogOut className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3
                        id="logout-dialog-title"
                        className="text-sm font-display font-semibold text-slate-900 dark:text-[#F0F4F8]"
                      >
                        Keluar dari Aplikasi?
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        Sesi akun <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{appUser.username}</span> akan diakhiri dan Anda perlu login kembali.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="px-5 py-3 bg-[#F8FAFC] dark:bg-[#0F141C] border-t border-slate-200 dark:border-white/[0.08] flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setLogoutConfirmOpen(false)}
                    className="px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="px-3.5 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] rounded-md transition-colors cursor-pointer"
                  >
                    Ya, Keluar
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    </MotionConfig>
  );
}
