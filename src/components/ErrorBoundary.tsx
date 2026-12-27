import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-white dark:bg-[#0D1117] flex items-center justify-center px-6">
          <div className="max-w-md w-full bg-[#F8FAFC] dark:bg-[#131922] border border-slate-200 dark:border-white/[0.08] rounded-lg p-6 text-center space-y-4">
            <h1 className="text-base font-display font-semibold text-slate-900 dark:text-[#F0F4F8]">
              Terjadi kesalahan tampilan
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Muat ulang halaman untuk melanjutkan. Jika masalah berlanjut, hubungi administrator.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-md text-xs font-semibold bg-[#0A589C] hover:bg-[#08467C] dark:bg-[#1D4ED8] dark:hover:bg-[#1E40AF] text-white cursor-pointer transition-colors"
            >
              Muat Ulang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
