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
        <div className="min-h-screen bg-[#F4F6F9] dark:bg-[#0B1320] flex items-center justify-center px-6">
          <div className="max-w-md w-full bg-white dark:bg-[#132033] border border-slate-200 dark:border-[#1E2F47] rounded-2xl shadow-xl p-6 text-center space-y-4">
            <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">
              Terjadi kesalahan tampilan
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Muat ulang halaman untuk melanjutkan. Jika masalah berlanjut, hubungi administrator.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#0B3B70] text-white hover:bg-[#092f59] cursor-pointer"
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
