import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  Send,
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { authFetch, setSessionToken } from '../lib/api';
import {
  formatDateTime,
  type AlertLog,
  type AppUser,
  type TelegramSettings,
  type UserRole,
} from '../types/monitoring';

interface SettingsViewProps {
  currentUser: AppUser;
  section?: 'users' | 'telegram';
  onUserUpdated?: (user: AppUser) => void;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function getUserInitials(displayName: string, username: string): string {
  const clean = (displayName || username || 'U').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function parseAlertLogLines(message: string): {
  headline: string;
  details: string[];
} {
  const lines = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { headline: 'Notifikasi', details: [] };
  }
  return { headline: lines[0], details: lines.slice(1) };
}

function FlatToggle({
  checked,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
        checked
          ? 'bg-[#0A589C] border-[#0A589C] dark:bg-[#2563EB] dark:border-[#2563EB]'
          : 'bg-slate-200 border-slate-300 dark:bg-white/[0.1] dark:border-white/[0.14]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform duration-150 ${
          checked ? 'translate-x-[18px]' : 'translate-x-[2px]'
        }`}
      />
    </button>
  );
}

export function SettingsView({
  currentUser,
  section = 'users',
  onUserUpdated,
  onNotify,
}: SettingsViewProps) {
  const [settings, setSettings] = useState<TelegramSettings | null>(null);
  const [hasBotToken, setHasBotToken] = useState(false);
  const [logs, setLogs] = useState<AlertLog[]>([]);
  const [usersList, setUsersList] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);

  const [chatId, setChatId] = useState('');
  const [showChatId, setShowChatId] = useState(false);
  const [clearChatId, setClearChatId] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [alertOnDown, setAlertOnDown] = useState(true);
  const [alertOnRecovery, setAlertOnRecovery] = useState(true);
  const [alertOnRestart, setAlertOnRestart] = useState(true);
  const [alertOnSnmp, setAlertOnSnmp] = useState(true);
  const [referenceIp1, setReferenceIp1] = useState('');
  const [referenceIp2, setReferenceIp2] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // Create new User (Admin only)
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [showNewUserPwd, setShowNewUserPwd] = useState(false);
  const [newUserRole, setNewUserRole] = useState<UserRole>('technician');
  const [creatingUser, setCreatingUser] = useState(false);

  // User search filter (Admin only)
  const [userSearch, setUserSearch] = useState('');

  // Edit User modal (Admin only)
  const [editTarget, setEditTarget] = useState<AppUser | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('technician');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation modal (Admin only)
  const [deleteTarget, setDeleteTarget] = useState<AppUser | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);

  // Reset Password modal (Admin only)
  const [resetTarget, setResetTarget] = useState<AppUser | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Own profile & username change (All logged-in users)
  const [profileDisplayName, setProfileDisplayName] = useState(currentUser.displayName);
  const [profileUsername, setProfileUsername] = useState(currentUser.username);
  const [profileCurrentPassword, setProfileCurrentPassword] = useState('');
  const [showProfilePwd, setShowProfilePwd] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);

  // Own password change (All logged-in users)
  const [currentPassword, setCurrentPassword] = useState('');
  const [showCurrentPwd, setShowCurrentPwd] = useState(false);
  const [ownNewPassword, setOwnNewPassword] = useState('');
  const [showOwnNewPwd, setShowOwnNewPwd] = useState(false);
  const [changingOwnPwd, setChangingOwnPwd] = useState(false);

  const isAdmin = currentUser.role === 'admin';

  useEffect(() => {
    setProfileDisplayName(currentUser.displayName);
    setProfileUsername(currentUser.username);
  }, [currentUser.displayName, currentUser.username]);

  const loadUsers = async () => {
    if (!isAdmin) return;
    try {
      const usrRes = await authFetch('/api/users');
      const usrData = await usrRes.json().catch(() => ({}));
      if (usrRes.ok && Array.isArray(usrData.users)) {
        setUsersList(usrData.users);
      } else {
        setError(usrData.error ?? 'Gagal memuat daftar pengguna.');
      }
    } catch {
      setError('Gagal terhubung ke server saat memuat daftar pengguna.');
    }
  };

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      setLoading(true);
      try {
        const tgRes = await authFetch('/api/settings/telegram');
        const tgData = await tgRes.json().catch(() => ({}));
        if (active && tgRes.ok && tgData.settings) {
          setSettings(tgData.settings);
          setHasBotToken(Boolean(tgData.hasBotToken));
          setLogs(tgData.logs ?? []);
          setChatId('');
          setClearChatId(false);
          setEnabled(Boolean(tgData.settings.enabled));
          setAlertOnDown(Boolean(tgData.settings.alertOnDown));
          setAlertOnRecovery(Boolean(tgData.settings.alertOnRecovery));
          setAlertOnRestart(Boolean(tgData.settings.alertOnRestart));
          setAlertOnSnmp(Boolean(tgData.settings.alertOnSnmp ?? true));
          setReferenceIp1(tgData.settings.referenceIp1 ?? '');
          setReferenceIp2(tgData.settings.referenceIp2 ?? '');
          setSettingsLoaded(true);
        } else if (active) {
          setError(tgData.error ?? 'Gagal memuat pengaturan Telegram.');
        }
        if (isAdmin && active) {
          await loadUsers();
        }
      } catch {
        if (active) {
          setError('Gagal terhubung ke server saat memuat pengaturan.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    loadAll();
    return () => {
      active = false;
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!createUserOpen && !editTarget && !resetTarget && !deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteTarget) {
          setDeleteTarget(null);
        } else if (resetTarget) {
          setResetTarget(null);
        } else if (editTarget) {
          setEditTarget(null);
        } else {
          setCreateUserOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createUserOpen, editTarget, resetTarget, deleteTarget]);

  const handleSaveTelegram = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        enabled,
        alertOnDown,
        alertOnRecovery,
        alertOnRestart,
        alertOnSnmp,
        referenceIp1: referenceIp1.trim(),
        referenceIp2: referenceIp2.trim(),
      };
      if (clearChatId) {
        payload.clearChatId = true;
      } else if (chatId.trim()) {
        payload.chatId = chatId.trim();
      }

      const res = await authFetch('/api/settings/telegram', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal menyimpan pengaturan Telegram & monitor.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setSettings(data.settings);
      setChatId('');
      setClearChatId(false);
      setReferenceIp1(data.settings?.referenceIp1 ?? '');
      setReferenceIp2(data.settings?.referenceIp2 ?? '');
      const msg = 'Pengaturan alert Telegram & IP referensi berhasil disimpan.';
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } catch {
      const msg = 'Gagal terhubung ke server saat menyimpan pengaturan.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestTelegram = async () => {
    setFeedback(null);
    setError(null);
    setTesting(true);
    try {
      const res = await authFetch('/api/settings/telegram/test', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (Array.isArray(data.logs)) {
        setLogs(data.logs);
      }
      if (data.result?.delivered) {
        const msg = 'Pesan uji coba berhasil terkirim ke Telegram!';
        setFeedback(msg);
        onNotify?.(msg, 'success');
      } else {
        const msg =
          data.result?.errorDetail ??
          data.error ??
          'Pesan tercatat di log tetapi belum terkirim ke Telegram.';
        setError(msg);
        onNotify?.(msg, 'error');
      }
    } catch {
      const msg = 'Gagal terhubung ke server saat menguji Telegram.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    setCreatingUser(true);
    try {
      const res = await authFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername,
          displayName: newDisplayName,
          password: newUserPassword,
          role: newUserRole,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal membuat akun pengguna.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setUsersList((prev) => [...prev, data.user]);
      setNewUsername('');
      setNewDisplayName('');
      setNewUserPassword('');
      setShowNewUserPwd(false);
      setNewUserRole('technician');
      setCreateUserOpen(false);
      const msg = `Akun "${data.user.username}" berhasil dibuat.`;
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } catch {
      const msg = 'Gagal terhubung ke server saat membuat akun pengguna.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUser = async (
    userId: number,
    patch: {
      displayName?: string;
      username?: string;
      role?: UserRole;
      isActive?: boolean;
      newPassword?: string;
    },
  ) => {
    setError(null);
    setFeedback(null);
    try {
      const res = await authFetch(`/api/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal memperbarui akun pengguna.';
        setError(msg);
        onNotify?.(msg, 'error');
        return false;
      }
      if (typeof data.token === 'string' && data.token) {
        setSessionToken(data.token);
      }
      setUsersList((prev) => prev.map((u) => (u.id === userId ? data.user : u)));
      if (userId === currentUser.id) {
        onUserUpdated?.(data.user);
      }
      const msg = `Akun ${data.user.displayName} berhasil diperbarui.`;
      setFeedback(msg);
      onNotify?.(msg, 'success');
      return true;
    } catch {
      const msg = 'Gagal terhubung ke server saat memperbarui akun pengguna.';
      setError(msg);
      onNotify?.(msg, 'error');
      return false;
    }
  };

  const openEditModal = (u: AppUser) => {
    setEditTarget(u);
    setEditDisplayName(u.displayName);
    setEditUsername(u.username);
    setEditRole(u.role);
  };

  const handleSaveEditUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      const ok = await handleUpdateUser(editTarget.id, {
        displayName: editDisplayName.trim(),
        username: editUsername.trim().toLowerCase(),
        role: editRole,
      });
      if (ok) {
        setEditTarget(null);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteUser = async (user: AppUser) => {
    setError(null);
    setFeedback(null);
    setDeletingUser(true);
    try {
      const res = await authFetch(`/api/users/${user.id}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal menghapus pengguna.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setUsersList((prev) => prev.filter((u) => u.id !== user.id));
      setDeleteTarget(null);
      const msg = `Akun ${user.username} berhasil dihapus.`;
      setFeedback(msg);
      onNotify?.(msg, 'info');
    } catch {
      const msg = 'Gagal terhubung ke server saat menghapus pengguna.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setDeletingUser(false);
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetting(true);
    try {
      const ok = await handleUpdateUser(resetTarget.id, {
        newPassword: resetPasswordVal,
      });
      if (ok) {
        setResetTarget(null);
        setResetPasswordVal('');
        setShowResetPwd(false);
      }
    } finally {
      setResetting(false);
    }
  };

  const handleUpdateOwnProfile = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    const nextDisplayName = profileDisplayName.trim();
    const nextUsername = profileUsername.trim().toLowerCase();
    const isUsernameChanging = nextUsername !== currentUser.username;

    if (isUsernameChanging && !profileCurrentPassword) {
      const msg = 'Masukkan password saat ini untuk mengonfirmasi perubahan username.';
      setError(msg);
      onNotify?.(msg, 'error');
      return;
    }

    setSavingProfile(true);
    try {
      const payload: Record<string, string> = {
        displayName: nextDisplayName,
        username: nextUsername,
      };
      if (isUsernameChanging) {
        payload.currentPassword = profileCurrentPassword;
      }

      const res = await authFetch('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal memperbarui profil akun.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      if (typeof data.token === 'string' && data.token) {
        setSessionToken(data.token);
      }
      onUserUpdated?.(data.user);
      if (isAdmin) {
        setUsersList((prev) =>
          prev.map((u) => (u.id === data.user.id ? data.user : u)),
        );
      }
      setProfileCurrentPassword('');
      setShowProfilePwd(false);
      const msg = isUsernameChanging
        ? `Profil & username diperbarui menjadi @${data.user.username}.`
        : 'Nama profil berhasil diperbarui.';
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } catch {
      const msg = 'Gagal terhubung ke server saat memperbarui profil.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangeOwnPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setChangingOwnPwd(true);
    try {
      const res = await authFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword: ownNewPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error ?? 'Gagal mengubah password.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      if (typeof data.token === 'string' && data.token) {
        setSessionToken(data.token);
      }
      setCurrentPassword('');
      setOwnNewPassword('');
      setShowCurrentPwd(false);
      setShowOwnNewPwd(false);
      const msg = 'Password akun Anda berhasil diperbarui.';
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } catch {
      const msg = 'Gagal terhubung ke server saat mengubah password.';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setChangingOwnPwd(false);
    }
  };

  useEffect(() => {
    setFeedback(null);
    setError(null);
  }, [section]);

  const activeAdminCount = useMemo(
    () => usersList.filter((u) => u.role === 'admin' && u.isActive).length,
    [usersList],
  );
  const adminCount = useMemo(
    () => usersList.filter((u) => u.role === 'admin').length,
    [usersList],
  );
  const techCount = usersList.length - adminCount;

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return usersList;
    return usersList.filter(
      (u) =>
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q),
    );
  }, [usersList, userSearch]);

  const trimmedProfileName = profileDisplayName.trim();
  const normalizedProfileUsername = profileUsername.trim().toLowerCase();
  const isUsernameChanged = normalizedProfileUsername !== currentUser.username;
  const isProfileDirty =
    trimmedProfileName !== currentUser.displayName || isUsernameChanged;
  const isEditSoleActiveAdmin = Boolean(
    editTarget &&
      editTarget.role === 'admin' &&
      editTarget.isActive &&
      activeAdminCount <= 1,
  );

  if (loading && ((section === 'telegram' && !settings) || (section === 'users' && isAdmin && usersList.length === 0))) {
    return (
      <div className="text-xs text-slate-600 dark:text-slate-400 p-4">
        {section === 'telegram'
          ? 'Memuat pengaturan Telegram...'
          : 'Memuat data pengguna...'}
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl">
      {feedback && (
        <div className="p-3.5 rounded-md bg-[#16A34A]/[0.07] dark:bg-[#0D9488]/[0.09] border border-[#16A34A]/25 dark:border-[#0D9488]/25 text-xs text-[#16A34A] dark:text-[#2DD4BF]">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-md bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.1] border border-[#DC2626]/25 dark:border-[#BE123C]/25 text-xs text-[#DC2626] dark:text-[#E15370]">
          {error}
        </div>
      )}

      {/* Admin User Management Section */}
      {section === 'users' && isAdmin && (
        <section className="space-y-4">
          <div className="pb-3.5 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Users className="w-4 h-4 text-[#0A589C] dark:text-[#60A5FA] shrink-0" />
              <div className="min-w-0">
                <h3 className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8]">
                  Daftar Pengguna
                </h3>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  {usersList.length} akun · {adminCount} admin · {techCount} teknisi
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {usersList.length > 2 && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Cari nama atau username..."
                    aria-label="Cari pengguna"
                    className="pl-8 pr-7 py-1.5 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 w-48 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                  />
                  {userSearch && (
                    <button
                      type="button"
                      onClick={() => setUserSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      aria-label="Hapus pencarian pengguna"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowNewUserPwd(false);
                  setCreateUserOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Tambah Pengguna</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4">Pengguna</th>
                  <th className="py-2.5 px-4">Peran</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 pl-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-xs">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                    >
                      Tidak ada pengguna yang cocok dengan pencarian &ldquo;{userSearch}&rdquo;.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const isSoleActiveAdmin =
                      u.role === 'admin' && u.isActive && activeAdminCount <= 1;
                    return (
                      <tr
                        key={u.id}
                        className={`transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03] ${
                          !u.isActive ? 'opacity-65' : ''
                        }`}
                      >
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="w-8 h-8 rounded-md border border-slate-200 dark:border-white/[0.1] bg-slate-100 dark:bg-[#131922] text-slate-700 dark:text-slate-200 text-[11px] font-mono font-semibold flex items-center justify-center shrink-0"
                              aria-hidden="true"
                            >
                              {getUserInitials(u.displayName, u.username)}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                                  {u.displayName}
                                </span>
                                {isSelf && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-[#0A589C]/25 dark:border-[#3B82F6]/30 bg-[#0A589C]/[0.07] dark:bg-[#2563EB]/15 text-[#0A589C] dark:text-[#60A5FA] shrink-0">
                                    Anda
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                @{u.username}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {u.role === 'admin' ? (
                            <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded border border-[#0A589C]/25 dark:border-[#3B82F6]/30 bg-[#0A589C]/[0.08] dark:bg-[#2563EB]/15 text-[#0A589C] dark:text-[#60A5FA]">
                              Admin
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded border border-slate-200 dark:border-white/[0.1] bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300">
                              Teknisi
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {isSoleActiveAdmin ? (
                            <span
                              title="Satu-satunya Admin aktif tidak dapat dinonaktifkan"
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded border border-[#16A34A]/25 dark:border-[#0D9488]/30 bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 text-[#1B6B3A] dark:text-[#2DD4BF]"
                            >
                              <Shield className="w-3 h-3" />
                              <span>Aktif</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                handleUpdateUser(u.id, { isActive: !u.isActive })
                              }
                              title={
                                u.isActive
                                  ? 'Klik untuk menonaktifkan akun'
                                  : 'Klik untuk mengaktifkan akun'
                              }
                              className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                                u.isActive
                                  ? 'border-[#16A34A]/25 dark:border-[#0D9488]/30 bg-[#16A34A]/[0.08] dark:bg-[#0D9488]/15 text-[#1B6B3A] dark:text-[#2DD4BF] hover:bg-[#16A34A]/[0.14] dark:hover:bg-[#0D9488]/25'
                                  : 'border-slate-200 dark:border-white/[0.1] bg-slate-100 dark:bg-white/[0.04] text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-white/[0.08]'
                              }`}
                            >
                              <Shield className="w-3 h-3" />
                              <span>{u.isActive ? 'Aktif' : 'Nonaktif'}</span>
                            </button>
                          )}
                        </td>
                        <td className="py-3 pl-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(u);
                                setResetPasswordVal('');
                                setShowResetPwd(false);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-slate-50 dark:hover:bg-[#1A222D] transition-colors cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3" />
                              <span>{isSelf ? 'Ubah Password' : 'Reset Password'}</span>
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(u)}
                                className="p-1.5 text-[#DC2626] dark:text-[#E15370] border border-slate-200 dark:border-white/[0.1] rounded-md hover:bg-[#DC2626]/10 dark:hover:bg-[#BE123C]/10 transition-colors cursor-pointer"
                                title="Hapus akun"
                                aria-label={`Hapus akun ${u.username}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Telegram Alert & Reference IP Section */}
      {section === 'telegram' && (
        <section className="space-y-6">
          {/* Flat Header Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-white/[0.08]">
            <div>
              <h3 className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8]">
                Notifikasi Telegram
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Konfigurasi bot alert dan IP referensi monitor.
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium ${
                hasBotToken
                  ? 'border-[#16A34A]/25 dark:border-[#0D9488]/30 bg-[#16A34A]/[0.07] dark:bg-[#0D9488]/15 text-[#1B6B3A] dark:text-[#2DD4BF]'
                  : 'border-[#D97706]/25 dark:border-[#C26D1F]/30 bg-[#D97706]/[0.07] dark:bg-[#C26D1F]/15 text-[#D97706] dark:text-[#D9822B]'
              }`}
            >
              {hasBotToken ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Bot Token Aktif</span>
                </>
              ) : (
                <>
                  <XCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>Menunggu Token di .env</span>
                </>
              )}
            </span>
          </div>

          <form onSubmit={handleSaveTelegram} className="divide-y divide-slate-200 dark:divide-white/[0.08]">
            {/* Row 1: Master Delivery Toggle */}
            <div className="pb-5 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  Aktifkan Notifikasi Telegram
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Kirim pesan otomatis ke grup/chat saat status perangkat berubah.
                </p>
              </div>
              <FlatToggle
                checked={enabled}
                disabled={!isAdmin}
                onChange={setEnabled}
                label="Aktifkan pengiriman notifikasi ke Telegram"
              />
            </div>

            {/* Row 2: Chat ID / Group ID */}
            <div className="py-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="md:col-span-5 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="telegram-chat-id"
                    className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]"
                  >
                    Chat ID / Group ID
                  </label>
                  {settings?.chatIdSource === 'env' ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-[#0A589C] dark:text-[#60A5FA] bg-[#0A589C]/10 dark:bg-[#2563EB]/15 border border-[#0A589C]/25 dark:border-[#3B82F6]/30 px-1.5 py-0.5 rounded">
                      <Lock className="w-2.5 h-2.5" />
                      .env ({settings.chatIdMask})
                    </span>
                  ) : settings?.hasChatId ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono font-semibold text-[#1B6B3A] dark:text-[#2DD4BF] bg-[#16A34A]/10 dark:bg-[#0D9488]/15 border border-[#16A34A]/25 dark:border-[#0D9488]/30 px-1.5 py-0.5 rounded">
                      <Lock className="w-2.5 h-2.5" />
                      Tersimpan ({settings.chatIdMask})
                    </span>
                  ) : null}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tersimpan terenkripsi di server. Kosongkan jika tidak ingin mengubah.
                </p>
              </div>

              <div className="md:col-span-7 space-y-2">
                <div className="relative">
                  <input
                    id="telegram-chat-id"
                    type={showChatId ? 'text' : 'password'}
                    autoComplete="off"
                    disabled={!isAdmin || clearChatId}
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    placeholder={
                      settings?.hasChatId
                        ? '**** (tersimpan, isi untuk mengganti)'
                        : 'Contoh: -1001234567890'
                    }
                    className="w-full pl-3 pr-9 py-2 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                  />
                  <button
                    type="button"
                    disabled={!isAdmin || clearChatId}
                    onClick={() => setShowChatId((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-40 transition-colors cursor-pointer"
                    aria-label={showChatId ? 'Sembunyikan Chat ID' : 'Tampilkan Chat ID'}
                  >
                    {showChatId ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                {isAdmin && settings?.chatIdSource === 'db' && (
                  <label className="inline-flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 hover:text-[#DC2626] dark:hover:text-[#E15370] transition-colors cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearChatId}
                      onChange={(e) => {
                        setClearChatId(e.target.checked);
                        if (e.target.checked) setChatId('');
                      }}
                      className="w-3.5 h-3.5 rounded border-slate-300 dark:border-white/[0.2] accent-[#DC2626] dark:accent-[#BE123C]"
                    />
                    <span>Hapus Chat ID tersimpan di database</span>
                  </label>
                )}
              </div>
            </div>

            {/* Row 3: Alert Triggers (2x2 Flat Hairline Cards) */}
            <div className="py-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="md:col-span-5">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  Pemicu Notifikasi
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Pilih jenis kejadian jaringan yang memicu pesan alert.
                </p>
              </div>
              <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  {
                    title: 'Perangkat / Lokasi Terputus',
                    desc: 'Saat down atau site terputus',
                    checked: alertOnDown,
                    onChange: setAlertOnDown,
                  },
                  {
                    title: 'Perangkat Pulih',
                    desc: 'Sertakan lama waktu terputus',
                    checked: alertOnRecovery,
                    onChange: setAlertOnRecovery,
                  },
                  {
                    title: 'Router Restart',
                    desc: 'Saat uptime router terdeteksi turun',
                    checked: alertOnRestart,
                    onChange: setAlertOnRestart,
                  },
                  {
                    title: 'SNMP Down & Pulih',
                    desc: 'Saat SNMP timeout atau kembali normal',
                    checked: alertOnSnmp,
                    onChange: setAlertOnSnmp,
                  },
                ].map((item) => (
                  <div
                    key={item.title}
                    className="p-3 rounded-lg border border-slate-200 dark:border-white/[0.09] bg-white dark:bg-[#11161F] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-900 dark:text-[#F0F4F8] leading-snug">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                        {item.desc}
                      </p>
                    </div>
                    <FlatToggle
                      checked={item.checked}
                      disabled={!isAdmin}
                      onChange={item.onChange}
                      label={item.title}
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Row 4: IP Referensi Monitor */}
            <div className="py-5 grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
              <div className="md:col-span-5">
                <p className="text-xs font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  IP Referensi Monitor
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
                  Jika semua IP ini gagal dijangkau, status perangkat tidak diubah dan alert ditahan.
                </p>
              </div>
              <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    IP Referensi 1 (Opsional)
                  </label>
                  <input
                    type="text"
                    disabled={!isAdmin}
                    value={referenceIp1}
                    onChange={(e) => setReferenceIp1(e.target.value)}
                    placeholder="Contoh: 192.168.1.1"
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    IP Referensi 2 (Opsional)
                  </label>
                  <input
                    type="text"
                    disabled={!isAdmin}
                    value={referenceIp2}
                    onChange={(e) => setReferenceIp2(e.target.value)}
                    placeholder="Contoh: 1.1.1.1"
                    className="w-full px-3 py-2 text-xs font-mono tabular-nums border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6]"
                  />
                </div>
              </div>
            </div>

            {/* Action Bar */}
            {isAdmin && (
              <div className="pt-4 flex flex-wrap items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleTestTelegram}
                  disabled={testing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#131922] border border-slate-200 dark:border-white/[0.1] hover:bg-slate-50 dark:hover:bg-[#1A222D] disabled:opacity-60 rounded-md transition-colors cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#2DD4BF]" />
                  <span>{testing ? 'Mengirim...' : 'Kirim Tes Alert'}</span>
                </button>
                <button
                  type="submit"
                  disabled={saving || !settingsLoaded}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-md transition-colors cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
                </button>
              </div>
            )}
          </form>

          {/* Compact Alert Logs */}
          <div className="pt-5 border-t border-slate-200 dark:border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400">
                Riwayat Notifikasi Terbaru
              </h4>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {logs.length} entri
              </span>
            </div>
            {logs.length === 0 ? (
              <p className="text-xs text-slate-400 dark:text-slate-500 py-4 text-center border-y border-slate-200 dark:border-white/[0.08]">
                Belum ada notifikasi yang dipicu oleh siklus monitoring.
              </p>
            ) : (
              <div className="border-y border-slate-200 dark:border-white/[0.08] divide-y divide-slate-200/80 dark:divide-white/[0.06] max-h-80 overflow-y-auto smooth-scroll pr-1">
                {logs.map((log) => {
                  const parsed = parseAlertLogLines(log.message);
                  return (
                    <div
                      key={log.id}
                      className="py-3 text-xs flex items-start justify-between gap-4 hover:bg-slate-50 dark:hover:bg-white/[0.03] px-2 -mx-2 rounded transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              log.delivered
                                ? 'bg-[#16A34A] dark:bg-[#0D9488]'
                                : 'bg-[#D97706] dark:bg-[#C26D1F]'
                            }`}
                            aria-hidden="true"
                          />
                          <p className="font-semibold text-slate-900 dark:text-[#F0F4F8] truncate">
                            {parsed.headline}
                          </p>
                        </div>
                        {parsed.details.length > 0 && (
                          <div className="pl-3.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            {parsed.details.map((line, i) => (
                              <span key={i}>{line}</span>
                            ))}
                          </div>
                        )}
                        {log.errorDetail && (
                          <p className="pl-3.5 text-[11px] text-[#D97706] dark:text-[#D9822B]">
                            Catatan: {log.errorDetail}
                          </p>
                        )}
                      </div>
                      <div className="text-right shrink-0 space-y-1">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 text-[10.5px] font-medium rounded border ${
                            log.delivered
                              ? 'border-[#16A34A]/25 dark:border-[#0D9488]/30 bg-[#16A34A]/[0.07] dark:bg-[#0D9488]/15 text-[#1B6B3A] dark:text-[#2DD4BF]'
                              : 'border-[#D97706]/25 dark:border-[#C26D1F]/30 bg-[#D97706]/[0.07] dark:bg-[#C26D1F]/15 text-[#D97706] dark:text-[#D9822B]'
                          }`}
                        >
                          {log.delivered ? 'Terkirim' : 'Tertunda'}
                        </span>
                        <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {formatDateTime(log.createdAt)}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* My Account (Technician self-service only; Admin manages all accounts via table above) */}
      {section === 'users' && !isAdmin && (
        <section className="space-y-5">
          <div className="pb-4 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-10 h-10 rounded-lg border border-slate-200 dark:border-white/[0.1] bg-slate-100 dark:bg-[#131922] text-slate-800 dark:text-[#F0F4F8] text-xs font-mono font-bold flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                {getUserInitials(currentUser.displayName, currentUser.username)}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-display font-bold text-slate-900 dark:text-[#F0F4F8] truncate">
                    Akun Saya
                  </h3>
                  <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-200 dark:border-white/[0.1] bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300">
                    Teknisi
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    {currentUser.displayName}
                  </span>
                  <span className="mx-1.5 text-slate-300 dark:text-slate-600">·</span>
                  <span className="font-mono text-[11px]">@{currentUser.username}</span>
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-0 lg:divide-x divide-slate-200 dark:divide-white/[0.08]">
            {/* Left Column: Profile & Username */}
            <form
              onSubmit={handleUpdateOwnProfile}
              className="space-y-4 lg:pr-7"
            >
              <div>
                <h4 className="text-xs font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  Profil &amp; Username
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Mengubah nama atau username tidak menghapus riwayat tiket maupun perangkat.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Nama Lengkap
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={profileDisplayName}
                  onChange={(e) => setProfileDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Username
                </label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={profileUsername}
                  onChange={(e) => setProfileUsername(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  3–32 karakter: huruf kecil, angka, titik (.), garis bawah (_), atau tanda hubung (-).
                </p>
              </div>

              {isUsernameChanged && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Konfirmasi Password Saat Ini
                  </label>
                  <div className="relative">
                    <input
                      type={showProfilePwd ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={profileCurrentPassword}
                      onChange={(e) => setProfileCurrentPassword(e.target.value)}
                      placeholder="Diperlukan untuk mengubah username"
                      className="w-full pl-3 pr-9 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowProfilePwd((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                      aria-label={showProfilePwd ? 'Sembunyikan password' : 'Tampilkan password'}
                    >
                      {showProfilePwd ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={savingProfile || !isProfileDirty}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
              >
                {savingProfile ? 'Menyimpan...' : 'Simpan Profil'}
              </button>
            </form>

            {/* Right Column: Change Password */}
            <form
              onSubmit={handleChangeOwnPassword}
              className="space-y-4 pt-6 border-t border-slate-200 dark:border-white/[0.08] lg:pt-0 lg:border-t-0 lg:pl-7"
            >
              <div>
                <h4 className="text-xs font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
                  Ubah Password
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Gunakan minimal 8 karakter. Sesi login di perangkat lain otomatis berakhir.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Password Saat Ini
                </label>
                <div className="relative">
                  <input
                    type={showCurrentPwd ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full pl-3 pr-9 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrentPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                    aria-label={showCurrentPwd ? 'Sembunyikan password saat ini' : 'Tampilkan password saat ini'}
                  >
                    {showCurrentPwd ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Password Baru (min. 8 karakter)
                </label>
                <div className="relative">
                  <input
                    type={showOwnNewPwd ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={ownNewPassword}
                    onChange={(e) => setOwnNewPassword(e.target.value)}
                    className="w-full pl-3 pr-9 py-2 text-xs border border-slate-200 dark:border-white/[0.1] rounded-md bg-white dark:bg-[#0F141C] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOwnNewPwd((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                    aria-label={showOwnNewPwd ? 'Sembunyikan password baru' : 'Tampilkan password baru'}
                  >
                    {showOwnNewPwd ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={changingOwnPwd}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
              >
                {changingOwnPwd ? 'Menyimpan...' : 'Perbarui Password'}
              </button>
            </form>
          </div>
        </section>
      )}

      {/* Create User Modal */}
      <AnimatePresence>
        {createUserOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setCreateUserOpen(false)}
            className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl liquid-glass-drawer overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between">
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  Tambah Pengguna
                </h3>
                <button
                  type="button"
                  onClick={() => setCreateUserOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleCreateUser} className="flex flex-col">
                <div className="px-6 py-5 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Nama Lengkap
                    </label>
                    <input
                      type="text"
                      required
                      value={newDisplayName}
                      onChange={(e) => setNewDisplayName(e.target.value)}
                      placeholder="Contoh: Budi Santoso"
                      className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Username
                    </label>
                    <input
                      type="text"
                      required
                      value={newUsername}
                      onChange={(e) => setNewUsername(e.target.value)}
                      placeholder="teknisi_budi"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Password Awal (min. 8 karakter)
                    </label>
                    <div className="relative">
                      <input
                        type={showNewUserPwd ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={newUserPassword}
                        onChange={(e) => setNewUserPassword(e.target.value)}
                        placeholder="Minimal 8 karakter"
                        className="w-full pl-3 pr-9 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewUserPwd((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                        aria-label={showNewUserPwd ? 'Sembunyikan password' : 'Tampilkan password'}
                      >
                        {showNewUserPwd ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Peran Akun
                    </label>
                    <div
                      className="grid grid-cols-2 gap-2"
                      role="group"
                      aria-label="Peran akun"
                    >
                      {(
                        [
                          { value: 'technician', label: 'Teknisi' },
                          { value: 'admin', label: 'Admin' },
                        ] as const
                      ).map((opt) => {
                        const active = newUserRole === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setNewUserRole(opt.value)}
                            className={`py-2 px-3 text-xs rounded-lg border transition-colors cursor-pointer ${
                              active
                                ? 'border-[#0A589C]/45 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.1] dark:bg-[#2563EB]/20 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                                : 'border-slate-900/[0.09] dark:border-white/[0.12] bg-white/45 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
                <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateUserOpen(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{creatingUser ? 'Menyimpan...' : 'Simpan Akun'}</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Edit User Modal */}
      <AnimatePresence>
        {editTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setEditTarget(null)}
            className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl liquid-glass-drawer overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between">
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  Edit Pengguna (@{editTarget.username})
                </h3>
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleSaveEditUser} className="flex flex-col">
                <div className="px-6 py-5 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Nama Lengkap
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={editDisplayName}
                      onChange={(e) => setEditDisplayName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Username
                    </label>
                    <input
                      type="text"
                      required
                      value={editUsername}
                      onChange={(e) => setEditUsername(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      3–32 karakter (huruf kecil, angka, titik, _, atau -).
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Peran Akun
                    </label>
                    <div
                      className="grid grid-cols-2 gap-2"
                      role="group"
                      aria-label="Peran akun"
                    >
                      {(
                        [
                          { value: 'technician', label: 'Teknisi' },
                          { value: 'admin', label: 'Admin' },
                        ] as const
                      ).map((opt) => {
                        const active = editRole === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={isEditSoleActiveAdmin}
                            aria-pressed={active}
                            onClick={() => setEditRole(opt.value)}
                            className={`py-2 px-3 text-xs rounded-lg border transition-colors cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
                              active
                                ? 'border-[#0A589C]/45 dark:border-[#3B82F6]/50 bg-[#0A589C]/[0.1] dark:bg-[#2563EB]/20 text-[#0A589C] dark:text-[#60A5FA] font-semibold'
                                : 'border-slate-900/[0.09] dark:border-white/[0.12] bg-white/45 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 hover:bg-white/75 dark:hover:bg-white/[0.08]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {isEditSoleActiveAdmin && (
                      <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Satu-satunya Admin aktif tidak dapat diturunkan perannya.
                      </p>
                    )}
                  </div>
                </div>
                <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditTarget(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Delete User Confirmation Modal */}
      <AnimatePresence>
        {deleteTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setDeleteTarget(null)}
            className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl liquid-glass-drawer overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between">
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  Hapus Akun Pengguna
                </h3>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="px-6 py-5">
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Hapus akun{' '}
                  <strong className="font-semibold text-slate-900 dark:text-[#F0F4F8]">
                    {deleteTarget.displayName}
                  </strong>{' '}
                  (<span className="font-mono">@{deleteTarget.username}</span>)? Akun ini tidak
                  akan bisa login lagi. Riwayat tiket sebelumnya tetap tersimpan.
                </p>
              </div>
              <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={deletingUser}
                  onClick={() => handleDeleteUser(deleteTarget)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] dark:bg-[#BE123C] dark:hover:bg-[#9F1239] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                >
                  {deletingUser ? 'Menghapus...' : 'Ya, Hapus'}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reset Password Modal */}
      <AnimatePresence>
        {resetTarget && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setResetTarget(null)}
            className="fixed inset-0 z-50 bg-black/25 flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl liquid-glass-drawer overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex items-center justify-between">
                <h3 className="text-[15px] font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
                  {resetTarget.id === currentUser.id
                    ? 'Ubah Password'
                    : `Reset Password (@${resetTarget.username})`}
                </h3>
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#F0F4F8] hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleResetPassword} className="flex flex-col">
                <div className="px-6 py-5">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Password Baru (min. 8 karakter)
                  </label>
                  <div className="relative">
                    <input
                      type={showResetPwd ? 'text' : 'password'}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={resetPasswordVal}
                      onChange={(e) => setResetPasswordVal(e.target.value)}
                      placeholder="Minimal 8 karakter"
                      className="w-full pl-3 pr-9 py-2 text-sm border border-slate-900/[0.1] dark:border-white/[0.12] rounded-lg bg-white/60 dark:bg-[#0D1117]/50 text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowResetPwd((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                      aria-label={showResetPwd ? 'Sembunyikan password' : 'Tampilkan password'}
                    >
                      {showResetPwd ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
                <div className="px-6 py-3.5 border-t border-slate-900/[0.08] dark:border-white/[0.09] bg-white/25 dark:bg-white/[0.02] flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResetTarget(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white/60 dark:bg-white/[0.06] border border-slate-900/[0.09] dark:border-white/[0.12] rounded-lg hover:bg-white/85 dark:hover:bg-white/[0.12] transition-colors cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={resetting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
                  >
                    {resetting ? 'Menyimpan...' : 'Simpan Password Baru'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
