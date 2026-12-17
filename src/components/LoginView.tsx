import { useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { Activity, Eye, EyeOff, Lock, User } from 'lucide-react';
import type { AppUser } from '../types/monitoring';

interface LoginViewProps {
  needsBootstrap: boolean;
  onAuthenticated: (token: string, user: AppUser) => void;
}

export function LoginView({ needsBootstrap, onAuthenticated }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (needsBootstrap && password !== confirmPassword) {
      setError('Konfirmasi password tidak cocok.');
      return;
    }

    setLoading(true);
    try {
      const endpoint = needsBootstrap ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = needsBootstrap
        ? { username, displayName, password }
        : { username, password };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Gagal memproses autentikasi.');
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal terhubung ke server.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] bg-[radial-gradient(#CBD5E1_1px,transparent_1px)] dark:bg-[#0B1320] dark:bg-[radial-gradient(#23354F_1px,transparent_1px)] [background-size:24px_24px] flex flex-col justify-center items-center px-6 py-12">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl shadow-slate-900/10 dark:shadow-black/50 overflow-hidden"
      >
        <div className="h-[3px] w-full bg-[#E5980A]" aria-hidden="true" />
        <div className="p-8">
          <div className="flex items-center gap-2.5 mb-7">
            <div className="w-8 h-8 rounded-lg bg-[#1B6B3A] text-white ring-2 ring-[#F2B705]/85 dark:bg-[#1B6B3A] dark:text-[#F2B705] dark:ring-[#E5980A]/70 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4" />
            </div>
            <span className="font-display font-bold text-base tracking-tight text-[#1E293B]">
              NetGov Monitor
            </span>
          </div>

        <div>
          <h1 className="text-2xl font-display font-bold text-[#1E293B] tracking-tight">
            {needsBootstrap ? 'Buat Akun Admin' : 'Masuk'}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
            {needsBootstrap
              ? 'Buat akun Admin utama untuk mengelola sistem pemantauan.'
              : 'Masukkan username dan password Anda.'}
          </p>
        </div>

        {error && (
          <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {needsBootstrap && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nama Lengkap Admin
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Contoh: Koordinator Jaringan"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Username
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={needsBootstrap ? 'admin' : 'Masukkan username'}
                className="w-full pl-10 pr-3.5 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimal 6 karakter"
                className="w-full pl-10 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer"
                aria-label="Tampilkan password"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {needsBootstrap && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Konfirmasi Password
              </label>
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ulangi password"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0A589C]/20 focus:border-[#0A589C] dark:focus:ring-[#F2B705]/25 dark:focus:border-[#F2B705] transition-colors"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-lg bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#0A589C] dark:hover:bg-[#0D6BBD] active:scale-[0.99] disabled:opacity-60 text-white text-sm font-semibold transition-all cursor-pointer whitespace-nowrap mt-2"
          >
            {loading
              ? 'Memproses...'
              : needsBootstrap
                ? 'Buat Akun Admin & Masuk'
                : 'Masuk'}
          </button>
        </form>
        </div>
      </motion.div>
    </div>
  );
}
