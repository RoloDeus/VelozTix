import React, { useId } from 'react';
import { PosterTheme } from '../types/veloztix';

interface EventPosterArtProps {
  theme: PosterTheme;
  emoji: string;
  category: string;
  shortDate: string;
  title?: string;
  venue?: string;
  organizerName?: string;
  className?: string;
  size?: 'card' | 'hero' | 'mini';
}

const themeSurfaces: Record<PosterTheme, string> = {
  violet: 'from-[#1a1033] via-[#120d24] to-[#111114]',
  emerald: 'from-[#092822] via-[#0b1b19] to-[#111114]',
  amber: 'from-[#2b180b] via-[#19110d] to-[#111114]',
  rose: 'from-[#2e0e22] via-[#1a0d19] to-[#111114]',
};

const themeAccentLine: Record<PosterTheme, string> = {
  violet: 'via-violet-400/50',
  emerald: 'via-emerald-400/50',
  amber: 'via-amber-400/50',
  rose: 'via-rose-400/50',
};

const renderPosterArtwork = (
  theme: PosterTheme,
  uid: string,
  compact: boolean = false
) => {
  switch (theme) {
    case 'violet':
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 600 320"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <radialGradient id={`${uid}-vg`} cx="75%" cy="22%" r="65%">
              <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.45" />
              <stop offset="55%" stopColor="#10B981" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#09090B" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={`${uid}-vl`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#A78BFA" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#34D399" stopOpacity="0.35" />
            </linearGradient>
          </defs>
          <rect width="600" height="320" fill={`url(#${uid}-vg)`} />
          {/* Isometric Perspective Grid */}
          <g stroke="#A78BFA" strokeOpacity={compact ? '0.28' : '0.18'} strokeWidth="1">
            <path d="M0 240 L600 120" />
            <path d="M0 280 L600 160" />
            <path d="M0 320 L600 200" />
            <path d="M120 320 L360 90" />
            <path d="M240 320 L480 90" />
            <path d="M360 320 L580 110" />
            <path d="M0 200 L440 80" />
          </g>
          {/* Prismatic Arcs */}
          <path
            d="M310 310 C310 185 410 85 560 85"
            fill="none"
            stroke={`url(#${uid}-vl)`}
            strokeWidth={compact ? '6' : '2.2'}
          />
          <path
            d="M355 310 C355 210 435 130 565 130"
            fill="none"
            stroke="#34D399"
            strokeOpacity="0.4"
            strokeWidth={compact ? '4' : '1.5'}
          />
          <circle
            cx="455"
            cy="145"
            r={compact ? '42' : '28'}
            fill="none"
            stroke="#C4B5FD"
            strokeOpacity="0.35"
            strokeWidth="1.25"
          />
          <rect
            x="443"
            y="133"
            width="24"
            height="24"
            transform="rotate(45 455 145)"
            fill="none"
            stroke="#34D399"
            strokeOpacity="0.6"
            strokeWidth="1.25"
          />
        </svg>
      );

    case 'emerald':
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 600 320"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <radialGradient id={`${uid}-eg`} cx="72%" cy="35%" r="65%">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.42" />
              <stop offset="55%" stopColor="#7C3AED" stopOpacity="0.12" />
              <stop offset="100%" stopColor="#09090B" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="600" height="320" fill={`url(#${uid}-eg)`} />
          {/* Vinyl Grooves */}
          <g fill="none" stroke="#34D399">
            <circle cx="440" cy="148" r="142" strokeOpacity="0.16" strokeWidth="1.2" />
            <circle cx="440" cy="148" r="114" strokeOpacity="0.22" strokeWidth="1.2" />
            <circle cx="440" cy="148" r="86" strokeOpacity="0.28" strokeWidth="1.4" />
            <circle cx="440" cy="148" r="58" strokeOpacity="0.38" strokeWidth="1.5" />
            <circle cx="440" cy="148" r="24" stroke="#A7F3D0" strokeOpacity="0.55" strokeWidth="1.5" />
          </g>
          {/* Stylized Ávila Geometric Horizon */}
          <path
            d="M0 248 L110 212 L195 232 L305 184 L410 222 L515 196 L600 228 L600 320 L0 320 Z"
            fill="#09090B"
            fillOpacity="0.45"
          />
          <path
            d="M0 248 L110 212 L195 232 L305 184 L410 222 L515 196 L600 228"
            fill="none"
            stroke="#6EE7B7"
            strokeOpacity="0.42"
            strokeWidth={compact ? '3' : '1.4'}
          />
        </svg>
      );

    case 'amber':
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 600 320"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <radialGradient id={`${uid}-ag`} cx="58%" cy="18%" r="72%">
              <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.38" />
              <stop offset="60%" stopColor="#EA580C" stopOpacity="0.14" />
              <stop offset="100%" stopColor="#09090B" stopOpacity="0" />
            </radialGradient>
            <linearGradient id={`${uid}-ab`} x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor="#FCD34D" stopOpacity="0.26" />
              <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
            </linearGradient>
          </defs>
          <rect width="600" height="320" fill={`url(#${uid}-ag)`} />
          {/* Stage Spotlight Cones */}
          <polygon points="360,0 205,320 515,320" fill={`url(#${uid}-ab)`} />
          <polygon points="480,0 385,320 600,320" fill={`url(#${uid}-ab)`} opacity="0.65" />
          {/* Minimalist Stage Arches */}
          <g fill="none" stroke="#FBBF24">
            <path d="M235 320 A165 165 0 0 1 565 320" strokeOpacity="0.28" strokeWidth="1.5" />
            <path d="M285 320 A115 115 0 0 1 515 320" strokeOpacity="0.22" strokeWidth="1.2" />
            <line x1="80" y1="268" x2="520" y2="268" strokeOpacity="0.18" strokeWidth="1" />
          </g>
        </svg>
      );

    case 'rose':
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 600 320"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            <radialGradient id={`${uid}-rg`} cx="70%" cy="48%" r="68%">
              <stop offset="0%" stopColor="#F43F5E" stopOpacity="0.42" />
              <stop offset="50%" stopColor="#A855F7" stopOpacity="0.2" />
              <stop offset="100%" stopColor="#09090B" stopOpacity="0" />
            </radialGradient>
          </defs>
          <rect width="600" height="320" fill={`url(#${uid}-rg)`} />
          {/* 360 Acoustic Rings & Radial Booth Lines */}
          <g fill="none" stroke="#FB7185">
            <circle cx="430" cy="160" r="135" strokeOpacity="0.16" strokeWidth="1.2" strokeDasharray="6 6" />
            <circle cx="430" cy="160" r="98" strokeOpacity="0.28" strokeWidth="1.5" />
            <circle cx="430" cy="160" r="62" strokeOpacity="0.42" strokeWidth="1.6" />
            <circle cx="430" cy="160" r="28" stroke="#C084FC" strokeOpacity="0.6" strokeWidth="1.6" />
          </g>
          <g stroke="#FDA4AF" strokeOpacity="0.22" strokeWidth="1">
            <line x1="250" y1="160" x2="600" y2="160" />
            <line x1="430" y1="0" x2="430" y2="320" />
            <line x1="300" y1="30" x2="560" y2="290" />
            <line x1="300" y1="290" x2="560" y2="30" />
          </g>
        </svg>
      );
  }
};

export const EventPosterArt: React.FC<EventPosterArtProps> = ({
  theme,
  category,
  shortDate,
  title,
  venue,
  organizerName,
  className = '',
  size = 'card',
}) => {
  const rawId = useId();
  const uid = rawId.replace(/:/g, '');

  if (size === 'mini') {
    const [dayPart, monthPart] = shortDate.split(' ');
    return (
      <div
        className={`relative flex h-14 w-14 shrink-0 flex-col items-center justify-center overflow-hidden rounded-xl border border-white/[0.1] bg-gradient-to-br ${themeSurfaces[theme]} ${className}`}
      >
        {renderPosterArtwork(theme, uid, true)}
        <div className="pointer-events-none absolute inset-0 bg-zinc-950/35" />
        <div className="relative z-10 flex flex-col items-center text-center">
          <span className="font-display text-sm font-bold leading-none tracking-tight text-white tabular-nums">
            {dayPart || shortDate}
          </span>
          {monthPart && (
            <span className="mt-0.5 font-display text-[10px] font-semibold uppercase tracking-wider text-zinc-200/90">
              {monthPart}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden bg-gradient-to-br ${themeSurfaces[theme]} ${
        size === 'hero' ? 'min-h-[16rem] sm:min-h-[19rem]' : 'min-h-[12.5rem]'
      } ${className}`}
    >
      {renderPosterArtwork(theme, uid, false)}

      {/* Architectural top hairline */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent ${themeAccentLine[theme]} to-transparent`}
      />

      {/* Editorial top metadata bar (no decorative capsules or badges) */}
      <div className="relative z-10 flex items-baseline justify-between gap-4 px-5 pt-5 sm:px-6">
        <span className="text-[13px] font-medium text-zinc-200/90">
          {category}
        </span>
        <span className="shrink-0 font-display text-base font-bold tracking-[-0.02em] text-zinc-50 tabular-nums">
          {shortDate}
        </span>
      </div>

      {/* Poster bottom typographic composition */}
      <div className="relative z-10 mt-auto bg-gradient-to-t from-[#111114] via-[#111114]/80 to-transparent px-5 pb-4 pt-10 sm:px-6">
        {organizerName && (
          <p className="text-[13px] font-medium text-emerald-400/95">
            {organizerName}
          </p>
        )}
        {size === 'hero' && venue && (
          <p className="mt-0.5 text-[13px] font-medium text-zinc-300">
            {venue}
          </p>
        )}
        {size === 'card' && !organizerName && title && (
          <p className="mt-0.5 line-clamp-1 font-display text-base font-semibold tracking-[-0.02em] text-white/95">
            {title}
          </p>
        )}
      </div>
    </div>
  );
};
