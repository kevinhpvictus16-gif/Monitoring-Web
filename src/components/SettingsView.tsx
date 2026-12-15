import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Plus,
  Send,
  Shield,
  Terminal,
  Trash2,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { authFetch } from '../lib/api';
import {
  formatDateTime,
  type AlertLog,
  type AppUser,
  type TelegramSettings,
  type UserRole,
} from '../types/monitoring';

interface SettingsViewProps {
  currentUser: AppUser;
  onNotify?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const ENV_SNIPPET = `# 1. Atur environment server (.env)
TELEGRAM_BOT_TOKEN="<token-dari-BotFather>"
SQL_HOST="<host-atau-socket-postgresql>"
SQL_USER="<user-postgresql>"
SQL_PASSWORD="<password-postgresql>"
SQL_DB_NAME="<nama-database>"

# 2. Jalankan build & server (port 3000)
npm run build && npm start`;

export function SettingsView({ currentUser, onNotify }: SettingsViewProps) {
  const [settings, setSettings] = useState<TelegramSettings | null>(null);
  const [hasBotToken, setHasBotToken] = useState(false);
  const [logs, setLogs] = useState<AlertLog[]>([]);
  const [usersList, setUsersList] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);

  const [chatId, setChatId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [alertOnDown, setAlertOnDown] = useState(true);
  const [alertOnRecovery, setAlertOnRecovery] = useState(true);
  const [alertOnUpsLow, setAlertOnUpsLow] = useState(true);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);

  // Create new User (Admin only)
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<UserRole>('technician');
  const [creatingUser, setCreatingUser] = useState(false);

  // Reset Password modal (Admin only)
  const [resetTarget, setResetTarget] = useState<AppUser | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetting, setResetting] = useState(false);

  // Own password change (All logged-in users)
  const [currentPassword, setCurrentPassword] = useState('');
  const [ownNewPassword, setOwnNewPassword] = useState('');
  const [changingOwnPwd, setChangingOwnPwd] = useState(false);

  const isAdmin = currentUser.role === 'admin';

  const loadUsers = async () => {
    if (!isAdmin) return;
    const usrRes = await authFetch('/api/users');
    const usrData = await usrRes.json();
    if (usrRes.ok && Array.isArray(usrData.users)) {
      setUsersList(usrData.users);
    }
  };

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      setLoading(true);
      try {
        const tgRes = await authFetch('/api/settings/telegram');
        const tgData = await tgRes.json();
        if (active && tgRes.ok && tgData.settings) {
          setSettings(tgData.settings);
          setHasBotToken(Boolean(tgData.hasBotToken));
          setLogs(tgData.logs ?? []);
          setChatId(tgData.settings.chatId ?? '');
          setEnabled(Boolean(tgData.settings.enabled));
          setAlertOnDown(Boolean(tgData.settings.alertOnDown));
          setAlertOnRecovery(Boolean(tgData.settings.alertOnRecovery));
          setAlertOnUpsLow(Boolean(tgData.settings.alertOnUpsLow));
        }
        if (isAdmin && active) {
          await loadUsers();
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
    if (!createUserOpen && !resetTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (resetTarget) {
          setResetTarget(null);
        } else {
          setCreateUserOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createUserOpen, resetTarget]);

  const handleSaveTelegram = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setError(null);
    setSaving(true);
    try {
      const res = await authFetch('/api/settings/telegram', {
        method: 'PUT',
        body: JSON.stringify({
          chatId,
          enabled,
          alertOnDown,
          alertOnRecovery,
          alertOnUpsLow,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error ?? 'Gagal menyimpan pengaturan Telegram.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setSettings(data.settings);
      const msg = 'Pengaturan alert Telegram berhasil disimpan.';
      setFeedback(msg);
      onNotify?.(msg, 'success');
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
      const data = await res.json();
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
          'Pesan tercatat di log tetapi belum terkirim ke Telegram.';
        setError(msg);
        onNotify?.(msg, 'error');
      }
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
      const data = await res.json();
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
      setNewUserRole('technician');
      setCreateUserOpen(false);
      const msg = `Akun "${data.user.username}" berhasil dibuat.`;
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUser = async (
    userId: number,
    patch: { role?: UserRole; isActive?: boolean; newPassword?: string },
  ) => {
    setError(null);
    setFeedback(null);
    const res = await authFetch(`/api/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data.error ?? 'Gagal memperbarui akun pengguna.';
      setError(msg);
      onNotify?.(msg, 'error');
      return false;
    }
    setUsersList((prev) =>
      prev.map((u) => (u.id === userId ? data.user : u)),
    );
    const msg = `Akun ${data.user.displayName} berhasil diperbarui.`;
    setFeedback(msg);
    onNotify?.(msg, 'success');
    return true;
  };

  const handleDeleteUser = async (user: AppUser) => {
    setError(null);
    setFeedback(null);
    const res = await authFetch(`/api/users/${user.id}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data.error ?? 'Gagal menghapus pengguna.';
      setError(msg);
      onNotify?.(msg, 'error');
      return;
    }
    setUsersList((prev) => prev.filter((u) => u.id !== user.id));
    const msg = `Akun ${user.username} berhasil dihapus.`;
    setFeedback(msg);
    onNotify?.(msg, 'info');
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
      }
    } finally {
      setResetting(false);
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
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error ?? 'Gagal mengubah password.';
        setError(msg);
        onNotify?.(msg, 'error');
        return;
      }
      setCurrentPassword('');
      setOwnNewPassword('');
      const msg = 'Password akun Anda berhasil diperbarui.';
      setFeedback(msg);
      onNotify?.(msg, 'success');
    } finally {
      setChangingOwnPwd(false);
    }
  };

  const handleCopyEnv = async () => {
    try {
      await navigator.clipboard.writeText(ENV_SNIPPET);
      setCopiedEnv(true);
      onNotify?.('Konfigurasi .env disalin ke clipboard.', 'info');
      setTimeout(() => setCopiedEnv(false), 1800);
    } catch {
      onNotify?.('Gagal menyalin konfigurasi.', 'error');
    }
  };

  if (loading && !settings) {
    return <div className="text-xs text-slate-500 p-4">Memuat pengaturan...</div>;
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h2 className="text-xl font-display font-extrabold text-slate-900 tracking-tight">
          Pengaturan Alert Telegram & Akun Pengguna
        </h2>
        <p className="text-xs text-slate-500 mt-1">
          Hubungkan notifikasi gangguan ke Telegram dan kelola akun Admin maupun User (Teknisi).
        </p>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* Admin User Management Card */}
      {isAdmin && (
        <div className="bg-white border border-slate-200/90 shadow-xs rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" />
              <div>
                <h3 className="text-sm font-display font-bold text-slate-900">
                  Manajemen Akun Admin & User (Teknisi)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Admin dapat membuat akun baru untuk staf atau teknisi, mengatur peran, mereset password, serta menonaktifkan akun.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setCreateUserOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-lg transition-all cursor-pointer whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Buat Akun User</span>
            </button>
          </div>

          <div className="border border-slate-200 rounded-lg overflow-x-auto smooth-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 px-4">Nama Lengkap</th>
                  <th className="py-2.5 px-4">Username</th>
                  <th className="py-2.5 px-4">Peran</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {usersList.map((u) => (
                  <tr
                    key={u.id}
                    className={`transition-colors hover:bg-slate-50/70 ${
                      !u.isActive ? 'bg-slate-50/70 opacity-75' : ''
                    }`}
                  >
                    <td className="py-3 px-4 font-semibold text-slate-900">
                      {u.displayName}
                      {u.id === currentUser.id && (
                        <span className="ml-1.5 text-[11px] font-normal text-slate-500">
                          (Anda)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-700">
                      {u.username}
                    </td>
                    <td className="py-3 px-4">
                      <select
                        value={u.role}
                        onChange={(e) =>
                          handleUpdateUser(u.id, { role: e.target.value as UserRole })
                        }
                        className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="admin">Admin</option>
                        <option value="technician">User (Teknisi)</option>
                      </select>
                    </td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdateUser(u.id, { isActive: !u.isActive })
                        }
                        className={`inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer ${
                          u.isActive ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        <Shield className="w-3.5 h-3.5" />
                        <span>{u.isActive ? 'Aktif' : 'Nonaktif'}</span>
                      </button>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(u);
                            setResetPasswordVal('');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 active:scale-[0.97] transition-all cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>Reset Password</span>
                        </button>
                        {u.id !== currentUser.id && (
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u)}
                            className="p-1.5 text-red-600 border border-slate-200 rounded-md hover:bg-red-50 transition-colors cursor-pointer"
                            title="Hapus akun"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Telegram Alert Card */}
      <div className="bg-white border border-slate-200/90 shadow-xs rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div>
            <h3 className="text-sm font-display font-bold text-slate-900">
              Integrasi Bot Telegram
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Token Bot dibaca aman dari variabel lingkungan server (<code className="font-mono">TELEGRAM_BOT_TOKEN</code>).
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
              hasBotToken ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {hasBotToken ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>Bot Token Terpasang di Server</span>
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4 text-amber-600" />
                <span>Menunggu TELEGRAM_BOT_TOKEN di Secrets/Env</span>
              </>
            )}
          </span>
        </div>

        <form onSubmit={handleSaveTelegram} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Chat ID / Group ID Telegram Tujuan
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="Contoh: -1001234567890 atau 987654321"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>

            <div className="flex items-end">
              <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-800 cursor-pointer pb-2">
                <input
                  type="checkbox"
                  disabled={!isAdmin}
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700"
                />
                <span>Aktifkan pengiriman notifikasi ke Telegram</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <label className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 hover:border-slate-300 transition-colors text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={alertOnDown}
                onChange={(e) => setAlertOnDown(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-700"
              />
              <span>Alert saat Perangkat Mati / Tidak Terjangkau</span>
            </label>
            <label className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 hover:border-slate-300 transition-colors text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={alertOnUpsLow}
                onChange={(e) => setAlertOnUpsLow(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-700"
              />
              <span>Alert saat Baterai UPS Rendah</span>
            </label>
            <label className="flex items-center gap-2 p-3 rounded-lg border border-slate-200 hover:border-slate-300 transition-colors text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={alertOnRecovery}
                onChange={(e) => setAlertOnRecovery(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-700"
              />
              <span>Notifikasi Perangkat Pulih</span>
            </label>
          </div>

          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2.5 pt-2">
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] disabled:opacity-60 rounded-lg transition-all cursor-pointer"
              >
                {saving ? 'Menyimpan...' : 'Simpan Pengaturan Telegram'}
              </button>
              <button
                type="button"
                onClick={handleTestTelegram}
                disabled={testing}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{testing ? 'Mengirim...' : 'Kirim Tes Alert Telegram'}</span>
              </button>
            </div>
          )}
        </form>

        {/* Alert Logs */}
        <div className="pt-4 border-t border-slate-200">
          <h4 className="text-xs font-semibold text-slate-900 mb-2.5">
            Riwayat Notifikasi Telegram Terbaru
          </h4>
          {logs.length === 0 ? (
            <p className="text-xs text-slate-400">
              Belum ada notifikasi yang dipicu oleh siklus monitoring.
            </p>
          ) : (
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto smooth-scroll">
              {logs.map((log) => (
                <div key={log.id} className="p-3 text-xs flex items-start justify-between gap-4 hover:bg-slate-50/70 transition-colors">
                  <div className="min-w-0">
                    <p className="text-slate-800 whitespace-pre-line">{log.message}</p>
                    {log.errorDetail && (
                      <p className="text-[11px] text-amber-700 mt-1">
                        Catatan: {log.errorDetail}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`text-[11px] font-semibold ${
                        log.delivered ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {log.delivered ? 'Terkirim' : 'Tertunda / Log'}
                    </span>
                    <p className="text-[11px] text-slate-400 tabular-nums mt-0.5">
                      {formatDateTime(log.createdAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Change Own Password Card */}
      <div className="bg-white border border-slate-200/90 shadow-xs rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-slate-700" />
          <h3 className="text-sm font-display font-bold text-slate-900">
            Ubah Password Akun Saya ({currentUser.username})
          </h3>
        </div>
        <form
          onSubmit={handleChangeOwnPassword}
          className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Password Saat Ini
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Password Baru (min. 6 karakter)
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={ownNewPassword}
              onChange={(e) => setOwnNewPassword(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={changingOwnPwd}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 active:scale-[0.98] rounded-lg transition-all cursor-pointer w-fit"
          >
            {changingOwnPwd ? 'Menyimpan...' : 'Perbarui Password'}
          </button>
        </form>
      </div>

      {/* SysAdmin / DevOps Handover Guide */}
      <div className="bg-white border border-slate-200/90 shadow-xs rounded-xl p-6 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-slate-700" />
            <h3 className="text-sm font-display font-bold text-slate-900">
              Catatan Pemasangan untuk Tim SysAdmin / DevOps Kantor
            </h3>
          </div>
          <button
            type="button"
            onClick={handleCopyEnv}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 active:scale-[0.97] transition-all cursor-pointer"
          >
            {copiedEnv ? (
              <>
                <Check className="w-3 h-3 text-emerald-600" />
                <span className="text-emerald-700">Tersalin</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3 text-slate-500" />
                <span>Salin</span>
              </>
            )}
          </button>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          Untuk memantau IP internal kantor secara langsung via SNMP (UDP port 161) dan ICMP Ping, jalankan aplikasi ini di server internal yang berada pada jaringan LAN/VPN kantor dengan konfigurasi variabel berikut:
        </p>
        <pre className="p-3.5 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto smooth-scroll leading-relaxed">
          {ENV_SNIPPET}
        </pre>
      </div>

      {/* Create User Modal */}
      <AnimatePresence>
        {createUserOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setCreateUserOpen(false)}
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-base font-display font-bold text-slate-900">
                  Buat Akun User Baru
                </h3>
                <button
                  type="button"
                  onClick={() => setCreateUserOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleCreateUser} className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Nama Lengkap
                  </label>
                  <input
                    type="text"
                    required
                    value={newDisplayName}
                    onChange={(e) => setNewDisplayName(e.target.value)}
                    placeholder="Contoh: Budi Santoso (Teknisi)"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    required
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="teknisi_budi"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Password Awal (min. 6 karakter)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    placeholder="Masukkan password awal"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Peran Akun
                  </label>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as UserRole)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="technician">User (Teknisi Jaringan)</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCreateUserOpen(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={creatingUser}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{creatingUser ? 'Membuat...' : 'Simpan Akun'}</span>
                  </button>
                </div>
              </form>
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
            className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden"
            >
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-display font-bold text-slate-900">
                  Reset Password ({resetTarget.username})
                </h3>
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100 transition-colors cursor-pointer"
                  aria-label="Tutup modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleResetPassword} className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Password Baru (min. 6 karakter)
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={resetPasswordVal}
                    onChange={(e) => setResetPasswordVal(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setResetTarget(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 active:scale-[0.98] transition-all cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={resetting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 active:scale-[0.98] rounded-lg transition-all cursor-pointer"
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
