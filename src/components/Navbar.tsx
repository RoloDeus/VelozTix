import React, { useEffect, useState } from 'react';
import { Compass, LayoutDashboard } from 'lucide-react';
import { AppRole } from '../types/veloztix';

interface NavbarProps {
  activeRole: AppRole;
  onChangeRole: (role: AppRole) => void;
  onGoHome: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeRole,
  onChangeRole,
  onGoHome,
}) => {
  const [isScrolled, setIsScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 12);
    };

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-40 transition-[background-color,border-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isScrolled
          ? 'border-b border-white/[0.08] bg-[#09090b]/85 backdrop-blur-xl'
          : 'border-b border-transparent bg-transparent'
      }`}
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:flex-nowrap sm:px-6">
        {/* Commercial Brand Wordmark */}
        <button
          type="button"
          onClick={onGoHome}
          className="group flex shrink-0 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090b]"
        >
          <span
            aria-hidden="true"
            className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.12] bg-[#111114] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.04]"
          >
            <svg
              viewBox="0 0 28 28"
              fill="none"
              className="h-5 w-5"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M4.5 8.5C4.5 7.39543 5.39543 6.5 6.5 6.5H21.5C22.6046 6.5 23.5 7.39543 23.5 8.5V11.25C22.2574 11.25 21.25 12.2574 21.25 13.5C21.25 14.7426 22.2574 15.75 23.5 15.75V19.5C23.5 20.6046 22.6046 21.5 21.5 21.5H6.5C5.39543 21.5 4.5 20.6046 4.5 19.5V15.75C5.74264 15.75 6.75 14.7426 6.75 13.5C6.75 12.2574 5.74264 11.25 4.5 11.25V8.5Z"
                stroke="url(#vt-mark-grad)"
                strokeWidth="1.75"
              />
              <path
                d="M15.2 9.5L11.4 14.1H14.2L12.8 18.5L16.8 13.7H14L15.2 9.5Z"
                fill="#34D399"
              />
              <defs>
                <linearGradient
                  id="vt-mark-grad"
                  x1="4.5"
                  y1="6.5"
                  x2="23.5"
                  y2="21.5"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stopColor="#A78BFA" />
                  <stop offset="1" stopColor="#34D399" />
                </linearGradient>
              </defs>
            </svg>
          </span>

          <span className="flex items-baseline gap-2.5">
            <span className="font-display text-xl font-bold tracking-[-0.03em] text-zinc-50 sm:text-2xl">
              Veloz<span className="text-emerald-400">Tix</span>
            </span>
            <span
              aria-hidden="true"
              className="hidden h-3.5 w-px bg-white/15 md:inline-block"
            />
            <span className="hidden text-[13px] font-medium text-zinc-400 md:inline">
              Entradas al instante
            </span>
          </span>
        </button>

        {/* Connected 2-Role Segmented Switch */}
        <nav
          aria-label="Selector de vista"
          className="flex w-full items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] p-1 sm:w-auto"
        >
          <button
            type="button"
            onClick={() => onChangeRole('buyer')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] sm:flex-initial sm:px-3.5 sm:text-sm ${
              activeRole === 'buyer'
                ? 'bg-zinc-100 text-zinc-950 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Compass className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="whitespace-nowrap">
              Explorar Eventos
              <span className="hidden opacity-75 lg:inline">
                {' '}
                (Vista Comprador)
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChangeRole('organizer')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] sm:flex-initial sm:px-3.5 sm:text-sm ${
              activeRole === 'organizer'
                ? 'bg-violet-600 text-white shadow-sm shadow-violet-600/25'
                : 'text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <LayoutDashboard className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="whitespace-nowrap">
              Portal Organizador
              <span className="hidden opacity-75 lg:inline">
                {' '}
                (Gestión y Ventas)
              </span>
            </span>
          </button>
        </nav>
      </div>
    </header>
  );
};
