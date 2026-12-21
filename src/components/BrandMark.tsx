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
  const isSidebar = surface === 'sidebar';
  const isSmall = size === 'sm';

  const badgeSizeClass = isSmall ? 'w-7 h-7 rounded-lg' : 'w-8 h-8 rounded-[10px]';
  const svgSizeClass = isSmall ? 'w-4 h-4' : 'w-[18px] h-[18px]';
  const badgeSurfaceClass = isSidebar
    ? 'bg-white text-[#0A589C] ring-1 ring-white/30 shadow-xs dark:bg-[#16273F] dark:text-[#60A5FA] dark:ring-[#2C4364] dark:shadow-none'
    : 'bg-[#0A589C] text-white ring-1 ring-[#0A589C]/15 shadow-xs dark:bg-[#16273F] dark:text-[#60A5FA] dark:ring-[#2C4364] dark:shadow-none';

  const primaryWordClass = isSidebar
    ? 'text-white dark:text-slate-50'
    : 'text-[#0F172A] dark:text-slate-50';

  const accentWordClass = isSidebar
    ? 'text-[#F2B705] dark:text-[#60A5FA]'
    : 'text-[#0A589C] dark:text-[#60A5FA]';

  const accentDotClass = isSidebar
    ? 'fill-[#E5980A] dark:fill-[#F2B705]'
    : 'fill-[#F2B705] dark:fill-[#F2B705]';

  const titleSizeClass = isSmall ? 'text-[14px]' : 'text-[15.5px]';

  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <div
        className={`${badgeSizeClass} ${badgeSurfaceClass} flex items-center justify-center shrink-0 transition-colors duration-200`}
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
          <circle cx="12" cy="3.5" r="1.7" className={accentDotClass} />
        </svg>
      </div>

      {showText && (
        <div className="min-w-0 overflow-hidden whitespace-nowrap">
          <p
            className={`font-display ${titleSizeClass} leading-none tracking-[-0.025em] truncate`}
          >
            <span className={`font-extrabold ${primaryWordClass}`}>Sixtys</span>
            <span className={`font-semibold tracking-[-0.015em] ${accentWordClass}`}>
              Net
            </span>
          </p>
          {subtitle ? (
            <p
              className={`text-[11px] font-medium mt-1 truncate ${
                isSidebar
                  ? 'text-[#BFDBFE] dark:text-slate-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {subtitle}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
