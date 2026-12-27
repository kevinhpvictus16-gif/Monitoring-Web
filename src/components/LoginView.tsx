import { useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Eye, EyeOff, Lock, User } from 'lucide-react';
import type { AppUser } from '../types/monitoring';
import { BrandMark } from './BrandMark';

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
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Gagal memproses autentikasi.');
        return;
      }
      onAuthenticated(data.token, data.user);
    } catch {
      setError('Gagal terhubung ke server. Periksa koneksi lalu coba lagi.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center items-center px-5 py-12 bg-[#F8FAFC] dark:bg-[#0D1117]">
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="w-full max-w-[384px]"
      >
        <div className="rounded-2xl bg-white dark:bg-[#11161F] border border-slate-200 dark:border-white/[0.09] p-7 sm:p-8">
          {/* Unified Brand Header */}
          <div className="flex items-center gap-2.5">
            <BrandMark surface="card" size="md" showText={false} />
            <p className="font-display text-[17px] leading-none tracking-[-0.025em]">
              <span className="font-bold text-slate-900 dark:text-[#F0F4F8]">Sixtys</span>
              <span className="font-semibold text-[#0A589C] dark:text-[#60A5FA]">Net</span>
            </p>
          </div>

          <div className="mt-7">
            <h1 className="text-xl font-display font-bold text-slate-900 dark:text-[#F0F4F8] tracking-tight">
              {needsBootstrap ? 'Buat Akun Admin' : 'Masuk'}
            </h1>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              {needsBootstrap
                ? 'Siapkan akun Admin utama untuk mulai memantau jaringan.'
                : 'Masukkan kredensial akun Anda untuk melanjutkan.'}
            </p>
          </div>

          {error && (
            <div className="mt-5 p-3 rounded-lg bg-[#DC2626]/[0.07] dark:bg-[#BE123C]/[0.12] border border-[#DC2626]/25 dark:border-[#BE123C]/30 text-xs text-[#DC2626] dark:text-[#E15370] leading-relaxed">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {needsBootstrap && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Nama Lengkap Admin
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Contoh: Koordinator Jaringan"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-white/[0.1] rounded-lg bg-slate-50/70 dark:bg-[#0B0F15] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] focus:ring-2 focus:ring-[#0A589C]/15 dark:focus:ring-[#3B82F6]/20 transition-colors"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm font-mono border border-slate-200 dark:border-white/[0.1] rounded-lg bg-slate-50/70 dark:bg-[#0B0F15] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] focus:ring-2 focus:ring-[#0A589C]/15 dark:focus:ring-[#3B82F6]/20 transition-colors"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={needsBootstrap ? 8 : undefined}
                  autoComplete={needsBootstrap ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-10 pr-10 py-2.5 text-sm border border-slate-200 dark:border-white/[0.1] rounded-lg bg-slate-50/70 dark:bg-[#0B0F15] text-slate-900 dark:text-[#F0F4F8] focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] focus:ring-2 focus:ring-[#0A589C]/15 dark:focus:ring-[#3B82F6]/20 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                  aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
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
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Konfirmasi Password
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Minimal 8 karakter"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 dark:border-white/[0.1] rounded-lg bg-slate-50/70 dark:bg-[#0B0F15] text-slate-900 dark:text-[#F0F4F8] placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-[#0A589C] dark:focus:border-[#3B82F6] focus:ring-2 focus:ring-[#0A589C]/15 dark:focus:ring-[#3B82F6]/20 transition-colors"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="group w-full mt-2 py-2.5 px-4 rounded-lg bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <span>
                {loading
                  ? 'Memproses...'
                  : needsBootstrap
                    ? 'Buat Akun Admin & Masuk'
                    : 'Masuk'}
              </span>
              {!loading && (
                <ArrowRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5" />
              )}
            </button>
          </form>
        </div>

        <p className="mt-5 text-center text-[11px] font-mono text-slate-400 dark:text-slate-500 tracking-wide">
          SixtysNet · Pemantauan Jaringan
        </p>
      </motion.div>
    </div>
  );
}
