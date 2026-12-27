import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'success' | 'error' | 'info';
}

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: number) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  return (
    <div
      className="fixed bottom-5 right-5 z-[70] flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const isErr = toast.tone === 'error';
          const isSuccess = toast.tone === 'success';
          return (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg border bg-white dark:bg-[#131922] text-xs ${
                isErr
                  ? 'border-[#DC2626]/40 dark:border-[#BE123C]/50 text-slate-900 dark:text-[#F0F4F8]'
                  : isSuccess
                    ? 'border-[#16A34A]/40 dark:border-[#0D9488]/50 text-slate-900 dark:text-[#F0F4F8]'
                    : 'border-slate-200 dark:border-white/[0.12] text-slate-900 dark:text-[#F0F4F8]'
              }`}
            >
              {isErr ? (
                <AlertCircle className="w-4 h-4 text-[#DC2626] dark:text-[#E15370] shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    isSuccess
                      ? 'text-[#16A34A] dark:text-[#2DD4BF]'
                      : 'text-[#0A589C] dark:text-[#3B82F6]'
                  }`}
                />
              )}
              <span className="flex-1 leading-relaxed font-medium">{toast.text}</span>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                className="p-0.5 text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200 rounded cursor-pointer shrink-0 transition-colors"
                aria-label="Tutup notifikasi"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
