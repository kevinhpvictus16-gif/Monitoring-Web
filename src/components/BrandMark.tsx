interface BrandMarkProps {
  surface?: 'sidebar' | 'card';
  size?: 'sm' | 'md';
  showText?: boolean;
  subtitle?: string | null;
}

export function BrandMark({
  surface = 'sidebar',
  size = 'md',
  showText = true,
  subtitle = '60s Network Monitoring',
}: BrandMarkProps) {
  const isSmall = size === 'sm';
  const badgeSizeClass = isSmall ? 'w-7 h-7 rounded-md' : 'w-8 h-8 rounded-lg';
  const svgSizeClass = isSmall ? 'w-4 h-4' : 'w-[18px] h-[18px]';
  const badgeSurfaceClass =
    surface === 'sidebar'
      ? 'bg-white/15 text-white border border-white/25 dark:bg-white/[0.04] dark:text-[#3B82F6] dark:border-white/[0.1]'
      : 'bg-[#0A589C]/10 text-[#0A589C] border border-[#0A589C]/25 dark:bg-[#1D4ED8]/15 dark:text-[#60A5FA] dark:border-[#3B82F6]/35';

  const titleSizeClass = isSmall ? 'text-[14px]' : 'text-[15px]';

  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <div
        className={`${badgeSizeClass} ${badgeSurfaceClass} flex items-center justify-center shrink-0`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={svgSizeClass}
        >
          {/* 60-second sweep ring anchored at :00 */}
          <path
            d="M15.4 4.15A8.5 8.5 0 1 1 6.3 5.7"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeOpacity="0.9"
          />
          {/* Telemetry pulse across network nodes */}
          <path
            d="M6.5 13H9.2L10.9 9.5L13.1 15.2L14.8 11.8H17.5"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* :00 minute-boundary beacon */}
          <circle
            cx="12"
            cy="3.5"
            r="1.7"
            className={
              surface === 'sidebar'
                ? 'fill-[#FBBF24] dark:fill-[#0D9488]'
                : 'fill-[#16A34A] dark:fill-[#0D9488]'
            }
          />
        </svg>
      </div>

      {showText && (
        <div className="min-w-0 overflow-hidden whitespace-nowrap">
          <p
            className={`font-display ${titleSizeClass} leading-none tracking-[-0.025em] truncate`}
          >
            <span
              className={
                surface === 'sidebar'
                  ? 'font-bold text-white dark:text-[#F0F4F8]'
                  : 'font-bold text-slate-900 dark:text-[#F0F4F8]'
              }
            >
              Sixtys
            </span>
            <span
              className={
                surface === 'sidebar'
                  ? 'font-semibold text-[#FDE68A] dark:text-[#3B82F6]'
                  : 'font-semibold text-[#0A589C] dark:text-[#3B82F6]'
              }
            >
              Net
            </span>
          </p>
          {subtitle ? (
            <p className="text-[11px] font-medium mt-1 truncate text-slate-500 dark:text-slate-400">
              {subtitle}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
