import { useId } from 'react';
import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };

const base = (size = 20, rest: SVGProps<SVGSVGElement>) => ({
  width: size,
  height: size,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  ...rest,
});

export const Ellipsis = ({ size = 22, ...r }: P) => (
  <svg viewBox="0 0 22 22" {...base(size, r)} stroke="none" fill="currentColor">
    <circle cx="4.5" cy="11" r="1.9" />
    <circle cx="11" cy="11" r="1.9" />
    <circle cx="17.5" cy="11" r="1.9" />
  </svg>
);

export const Chevron = ({ size = 13, up, ...r }: P & { up?: boolean }) => (
  <svg viewBox="0 0 13 7" width={size} height={(size * 7) / 13} aria-hidden {...r}>
    <polyline
      points={up ? '1,6 6.5,1 12,6' : '1,1 6.5,6 12,1'}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const QuestionCircle = ({ size = 15, ...r }: P) => (
  <svg viewBox="0 0 16 16" {...base(size, r)} strokeWidth={1.3}>
    <circle cx="8" cy="8" r="6.6" />
    <path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.75c-.5.2-.8.6-.8 1.1v.4" />
    <circle cx="8" cy="11.6" r=".45" fill="currentColor" />
  </svg>
);

export const ArrowUpRight = ({ size = 12, ...r }: P) => (
  <svg viewBox="0 0 12 12" {...base(size, r)} strokeWidth={1.4}>
    <path d="M3 9l6-6M4.2 3H9v4.8" />
  </svg>
);

export const CloudGlyph = ({ size = 20, ...r }: P) => (
  <svg viewBox="0 0 24 16" width={size} height={(size * 16) / 24} aria-hidden {...r}>
    <path
      fill="currentColor"
      d="M6.3 15.5C3 15.5.6 13.2.6 10.3c0-2.6 1.9-4.7 4.5-5.1C6 2.4 8.5.5 11.6.5c3.5 0 6.4 2.4 7 5.6 2.6.2 4.8 2.2 4.8 4.8 0 2.6-2.2 4.6-4.9 4.6H6.3z"
    />
  </svg>
);

/* Mboux logo: a jewel-toned tile with a polished silver "M" that doubles as an envelope flap,
   a sweep of light across it and twinkling glitter. */
const SPARKS: [number, number, number, number][] = [
  // x, y, size, delay (s)
  [79, 19, 9, 0],
  [19, 79, 6.5, 0.9],
  [85, 76, 5, 1.7],
  [27, 16, 4.5, 2.4],
];
const GLITTER: [number, number, number, number][] = [
  [12, 30, 1.1, 0.3], [88, 40, 1, 1.2], [60, 12, 0.9, 2.1], [40, 88, 1, 0.6], [70, 88, 0.8, 1.6],
  [10, 58, 0.8, 2.6], [92, 58, 0.9, 0.2], [50, 8, 0.7, 1.9], [33, 84, 0.7, 2.9], [66, 22, 0.8, 0.9],
];
const star = (x: number, y: number, s: number) =>
  `M${x} ${y - s}C${x + s * 0.12} ${y - s * 0.12} ${x + s * 0.12} ${y - s * 0.12} ${x + s} ${y}C${x + s * 0.12} ${y + s * 0.12} ${x + s * 0.12} ${y + s * 0.12} ${x} ${y + s}C${x - s * 0.12} ${y + s * 0.12} ${x - s * 0.12} ${y + s * 0.12} ${x - s} ${y}C${x - s * 0.12} ${y - s * 0.12} ${x - s * 0.12} ${y - s * 0.12} ${x} ${y - s}Z`;

export const MbouxLogo = ({ size = 100, still = false }: { size?: number; still?: boolean }) => {
  const id = 'mbx' + useId().replace(/:/g, '');
  const small = size < 40;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden className={`mbx-logo ${still ? 'still' : ''}`}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#27c4ff" />
          <stop offset="0.38" stopColor="#2a7bff" />
          <stop offset="0.72" stopColor="#6b4dff" />
          <stop offset="1" stopColor="#c64bff" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="0.3" cy="0.2" r="0.8">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
          <stop offset="0.45" stopColor="#ffffff" stopOpacity="0.08" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.45" stopColor="#eef4ff" />
          <stop offset="0.55" stopColor="#cfe0ff" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
        <linearGradient id={`${id}-sheen`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.7" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}-clip`}>
          <rect width="100" height="100" rx="22.5" />
        </clipPath>
        <filter id={`${id}-shadow`} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="1.6" stdDeviation="1.6" floodColor="#1a1060" floodOpacity="0.35" />
        </filter>
      </defs>
      <rect width="100" height="100" rx="22.5" fill={`url(#${id}-bg)`} />
      <rect width="100" height="100" rx="22.5" fill={`url(#${id}-glow)`} />
      <rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.8" fill="none" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="1.5" />
      <g filter={`url(#${id}-shadow)`}>
        <rect x="17" y="25" width="66" height="50" rx="9" fill="none" stroke={`url(#${id}-metal)`} strokeOpacity="0.55" strokeWidth="4" />
        <path d="M27 69V33l23 19 23-19v36" fill="none" stroke={`url(#${id}-metal)`} strokeWidth="8.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <g clipPath={`url(#${id}-clip)`}>
        <rect className="mbx-sheen" x="-60" y="-20" width="34" height="140" fill={`url(#${id}-sheen)`} transform="rotate(20 50 50)" />
        {!small &&
          GLITTER.map(([x, y, r, d], i) => (
            <circle key={i} className="mbx-glitter" cx={x} cy={y} r={r} fill="#fff" style={{ animationDelay: `${d}s` }} />
          ))}
      </g>
      {SPARKS.slice(0, small ? 2 : 4).map(([x, y, s, d], i) => (
        <path key={i} className="mbx-spark" d={star(x, y, small ? s * 1.3 : s)} fill="#fff" style={{ animationDelay: `${d}s` }} />
      ))}
    </svg>
  );
};

/* The same logo as a single picture (for the big hero icon), with its shine and glitter built in. */
export function mbouxLogoUrl(): string {
  const spark = SPARKS.map(
    ([x, y, s, d]) =>
      `<path d="${star(x, y, s)}" fill="#fff" opacity="0.2"><animate attributeName="opacity" values="0.15;1;0.15" dur="2.8s" begin="${d}s" repeatCount="indefinite"/></path>`,
  ).join('');
  const glitter = GLITTER.map(
    ([x, y, r, d]) =>
      `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" opacity="0.2"><animate attributeName="opacity" values="0.1;1;0.1" dur="2.2s" begin="${d}s" repeatCount="indefinite"/></circle>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#27c4ff"/><stop offset="0.38" stop-color="#2a7bff"/><stop offset="0.72" stop-color="#6b4dff"/><stop offset="1" stop-color="#c64bff"/></linearGradient>
<radialGradient id="glow" cx="0.3" cy="0.2" r="0.8"><stop offset="0" stop-color="#fff" stop-opacity="0.45"/><stop offset="0.45" stop-color="#fff" stop-opacity="0.08"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="0.45" stop-color="#eef4ff"/><stop offset="0.55" stop-color="#cfe0ff"/><stop offset="1" stop-color="#fff"/></linearGradient>
<linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.7"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<clipPath id="clip"><rect width="100" height="100" rx="22.5"/></clipPath>
<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.6" flood-color="#1a1060" flood-opacity="0.35"/></filter>
</defs>
<rect width="100" height="100" rx="22.5" fill="url(#bg)"/>
<rect width="100" height="100" rx="22.5" fill="url(#glow)"/>
<rect x="0.75" y="0.75" width="98.5" height="98.5" rx="21.8" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="1.5"/>
<g filter="url(#sh)"><rect x="17" y="25" width="66" height="50" rx="9" fill="none" stroke="url(#metal)" stroke-opacity="0.55" stroke-width="4"/><path d="M27 69V33l23 19 23-19v36" fill="none" stroke="url(#metal)" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round"/></g>
<g clip-path="url(#clip)"><g transform="rotate(20 50 50)"><rect x="-70" y="-20" width="34" height="140" fill="url(#sheen)"><animateTransform attributeName="transform" type="translate" values="0 0;195 0;195 0" keyTimes="0;0.55;1" dur="3.6s" repeatCount="indefinite"/></rect></g>${glitter}</g>
${spark}
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const MbouxGlyph =({ size = 20 }: { size?: number }) => <MbouxLogo size={size} />;

/* Mail app icon: a rounded blue square with a white envelope (original drawing). */
export const MailAppIcon = ({ size = 100 }: { size?: number }) => (
  <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden>
    <defs>
      <linearGradient id="mi-bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#1ab9ff" />
        <stop offset="1" stopColor="#0866f5" />
      </linearGradient>
      <linearGradient id="mi-env" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset="1" stopColor="#d9ecff" />
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="100" height="100" rx="22.5" fill="url(#mi-bg)" />
    <rect x="14" y="25" width="72" height="50" rx="7" fill="url(#mi-env)" />
    <path d="M15.5 27.5L50 54l34.5-26.5" fill="none" stroke="#a8d2fb" strokeWidth="2.6" strokeLinejoin="round" />
    <path d="M15.5 73L40 50.5M84.5 73L60 50.5" fill="none" stroke="#c4e0fc" strokeWidth="2" />
  </svg>
);

/* ---- Tile icons (60 x 60, blue) ---- */
const tileStroke = { fill: 'none', stroke: '#3a8ef6', strokeWidth: 3, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export const TileEnvelope = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <rect x="8" y="16" width="40" height="28" rx="5" fill="#3a8ef6" />
    <path d="M10 19l18 13 18-13" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinejoin="round" />
  </svg>
);

export const TilePersonShield = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <circle cx="23" cy="20" r="8" fill="#3a8ef6" />
    <path d="M8 44c0-8.3 6.7-14 15-14 3.2 0 6.1.8 8.4 2.3V44H8z" fill="#3a8ef6" />
    <circle cx="40" cy="38" r="9.5" fill="#3a8ef6" stroke="#fff" strokeWidth="2.5" />
    <path d="M35.8 38.2l3 3 5.4-6" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const TileSparkleTray = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <path d="M10 30h11l3 6h12l3-6h11v12a5 5 0 0 1-5 5H15a5 5 0 0 1-5-5V30z" fill="#3a8ef6" />
    <path d="M30 9l2.3 6.2L38.5 17.5l-6.2 2.3L30 26l-2.3-6.2-6.2-2.3 6.2-2.3z" fill="#3a8ef6" />
    <path d="M44 14l1.1 3 3 1.1-3 1.1L44 22l-1.1-3-3-1.1 3-1.1z" fill="#3a8ef6" />
  </svg>
);

export const TileHand = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <rect x="8" y="8" width="38" height="38" rx="9" fill="#3a8ef6" />
    <path
      d="M21 33V20.5a1.8 1.8 0 0 1 3.6 0V28m0-10.5a1.8 1.8 0 0 1 3.6 0V28m0-9a1.8 1.8 0 0 1 3.6 0V28m0-6.5a1.8 1.8 0 0 1 3.6 0V32c0 5-3.4 8.5-8.2 8.5-3.2 0-5.2-1.4-6.9-3.8l-3.4-4.9a1.9 1.9 0 0 1 3-2.3L21 32"
      fill="#fff"
      stroke="#fff"
      strokeWidth="0.6"
      strokeLinejoin="round"
    />
  </svg>
);

export const TileEnvelopeShield = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <path d="M6 16h34l-17 12L6 16z" fill="#3a8ef6" />
    <path d="M6 19.5l17 12 17-12V40H6z" fill="#3a8ef6" />
    <path d="M42 24l9 3.5v7c0 6-4 9.6-9 11.5-5-1.9-9-5.5-9-11.5v-7z" fill="#3a8ef6" stroke="#fff" strokeWidth="2.4" strokeLinejoin="round" />
  </svg>
);

export const TileGlobe = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <circle cx="27" cy="27" r="18" {...tileStroke} />
    <path d="M9 27h36M27 9c5 5 7.5 11 7.5 18S32 40 27 45c-5-5-7.5-11-7.5-18S22 14 27 9z" {...tileStroke} />
  </svg>
);

export const TileShieldCheck = () => (
  <svg viewBox="0 0 60 60" width="60" height="60" aria-hidden>
    <path d="M27 7l17 6.5v12c0 11-7.3 17.7-17 21.5-9.7-3.8-17-10.5-17-21.5v-12z" fill="#3a8ef6" />
    <path d="M19.5 27l5.5 5.5 10-11" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* ---- Mail app glyphs (20 x 20 line icons) ---- */
export const IInbox = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M3 11.5V15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3.5" />
    <path d="M3 11.5L5.2 4.6A1.6 1.6 0 0 1 6.7 3.5h6.6a1.6 1.6 0 0 1 1.5 1.1l2.2 6.9h-4.3l-1 2h-3.4l-1-2z" />
  </svg>
);
export const IStar = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7z" />
  </svg>
);
export const IFlag = ({ filled, ...p }: P & { filled?: boolean }) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} fill={filled ? 'currentColor' : 'none'}>
    <path d="M4.5 17.5V3.2M4.5 3.5c4-2 6.5 2 11 0v8c-4.5 2-7-2-11 0" />
  </svg>
);
export const IDoc = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M5 2.5h6.5L15.5 6.5V17a.6.6 0 0 1-.6.6H5.1a.6.6 0 0 1-.6-.6V3.1a.6.6 0 0 1 .5-.6z" />
    <path d="M11.5 2.5v4h4M7.5 10h5M7.5 13h5" />
  </svg>
);
export const ISend = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M17.5 2.5L8.7 11.3M17.5 2.5l-5.3 15-3.5-6.2-6.2-3.5z" />
  </svg>
);
export const IJunk = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="3" y="3" width="14" height="14" rx="2.5" />
    <path d="M6.7 6.7l6.6 6.6M13.3 6.7l-6.6 6.6" />
  </svg>
);
export const ITrash = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M3.5 5.2h13M8 5V3.6c0-.4.3-.6.6-.6h2.8c.3 0 .6.2.6.6V5M5 5.2l.8 11a1.5 1.5 0 0 0 1.5 1.3h5.4a1.5 1.5 0 0 0 1.5-1.3l.8-11M8.3 8.5v6M11.7 8.5v6" />
  </svg>
);
export const IArchive = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="3.5" width="15" height="4" rx="1" />
    <path d="M4 7.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15V7.5M8 10.5h4" />
  </svg>
);
export const IFolder = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M2.5 6V15a1.5 1.5 0 0 0 1.5 1.5h12A1.5 1.5 0 0 0 17.5 15V7.5A1.5 1.5 0 0 0 16 6H9.5L8 4H4a1.5 1.5 0 0 0-1.5 1.5z" />
  </svg>
);
export const IFolderMove = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M2.5 6V15a1.5 1.5 0 0 0 1.5 1.5h12A1.5 1.5 0 0 0 17.5 15V7.5A1.5 1.5 0 0 0 16 6H9.5L8 4H4a1.5 1.5 0 0 0-1.5 1.5z" />
    <path d="M7.5 11.2h5M10.5 9l2.2 2.2-2.2 2.2" />
  </svg>
);
export const IReply = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M8 4.5L3 9.3l5 4.7M3.3 9.3h7.2c3.5 0 6.2 2.4 6.2 6.2" />
  </svg>
);
export const IReplyAll = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M9.5 4.5L4.8 9.3l4.7 4.7M6 4.5L1.3 9.3 6 14M5 9.3h6.5c3.3 0 6 2.4 6 6.2" />
  </svg>
);
export const IForward = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M12 4.5l5 4.8-5 4.7M16.7 9.3H9.5c-3.5 0-6.2 2.4-6.2 6.2" />
  </svg>
);
export const ICompose = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M9.5 3.5H5A1.5 1.5 0 0 0 3.5 5v10A1.5 1.5 0 0 0 5 16.5h10a1.5 1.5 0 0 0 1.5-1.5v-4.5" />
    <path d="M14.8 2.8a1.4 1.4 0 0 1 2 2L10 11.6l-2.7.7.7-2.7z" />
  </svg>
);
export const ISidebar = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
    <path d="M7.5 3.5v13M4.5 6.5h1M4.5 8.8h1" />
  </svg>
);
export const IFilter = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M6.2 7.8h7.6M7.4 10.3h5.2M8.7 12.8h2.6" />
  </svg>
);
export const ISearch = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="8.6" cy="8.6" r="5.6" />
    <path d="M12.8 12.8l4.2 4.2" />
  </svg>
);
export const IPlus = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M10 4v12M4 10h12" />
  </svg>
);
export const IClose = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M5 5l10 10M15 5L5 15" />
  </svg>
);
export const IBack = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={2}>
    <path d="M12.5 3.5L6 10l6.5 6.5" />
  </svg>
);
export const IGear = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="2.6" />
    <path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" />
    <circle cx="10" cy="10" r="5.2" />
  </svg>
);
export const IMore = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.5" />
    <circle cx="6.6" cy="10" r=".6" fill="currentColor" />
    <circle cx="10" cy="10" r=".6" fill="currentColor" />
    <circle cx="13.4" cy="10" r=".6" fill="currentColor" />
  </svg>
);
export const IPaperclip = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M15.5 9.5l-6 6a3.8 3.8 0 0 1-5.4-5.4l6.6-6.6a2.5 2.5 0 0 1 3.6 3.6l-6.4 6.4a1.3 1.3 0 0 1-1.8-1.8l5.7-5.7" />
  </svg>
);
export const IEnvelopeOpen = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M2.5 8.2V16a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1V8.2L10 3z" />
    <path d="M2.8 8.4L10 13l7.2-4.6" />
  </svg>
);
export const IEnvelope = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
    <path d="M3 5.5l7 5.3 7-5.3" />
  </svg>
);
export const ICheck = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={2}>
    <path d="M4.5 10.5l3.5 3.5 7.5-8" />
  </svg>
);
export const IGrid = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    {[4, 10, 16].flatMap((y) => [4, 10, 16].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
  </svg>
);
export const IPrinter = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M5.5 7.5V3h9v4.5M5.5 14.5h-2v-6a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v6h-2M5.5 12h9v5h-9z" />
  </svg>
);
export const ITextFormat = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M2.5 15.5L7 4.5l4.5 11M4.2 11.5h5.6M13 10.5c.5-1 1.4-1.4 2.4-1.4 1.4 0 2.1.8 2.1 2.1v4.3M17.5 13c-2.8 0-4.3.6-4.3 1.6 0 .8.6 1.1 1.4 1.1 1.4 0 2.9-.9 2.9-2.7" />
  </svg>
);
export const IUndo = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M6.5 4.5L3 8l3.5 3.5M3.3 8H12a4.5 4.5 0 0 1 0 9H8" />
  </svg>
);
export const IVip = IStar;
export const IClock = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.3" />
    <path d="M10 5.6V10l-2.6 2" />
  </svg>
);
export const IHeaders = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
    <path d="M5.5 7h1.2M8.5 7h6M5.5 10h1.2M8.5 10h6M5.5 13h1.2M8.5 13h4" />
  </svg>
);
export const IDownload = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M10 2.8v12M5 10l5 5 5-5M3.5 17.5h13" />
  </svg>
);
export const IAt = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="3.2" />
    <path d="M13.2 10v1.3a2.2 2.2 0 0 0 4.3 0V10a7.5 7.5 0 1 0-3 6" />
  </svg>
);
export const IPlane = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M17.5 2.5L2.8 8.3l5.6 2.3 2.3 5.6zM8.4 10.6l4.2-4.2" />
    <path d="M4 16l2.5-2.5M2.5 13l2-2" />
  </svg>
);
export const IImport = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M10 6v7.5M6.8 10.5L10 13.6l3.2-3.1" />
  </svg>
);
export const IHand = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M7 11V4.2a1.2 1.2 0 0 1 2.4 0V9m0-5.6a1.2 1.2 0 0 1 2.4 0V9m0-4.2a1.2 1.2 0 0 1 2.4 0v5.6m0-3a1.2 1.2 0 0 1 2.4 0v4.4c0 3.6-2.4 6-5.6 6-2.2 0-3.6-1-4.7-2.6l-2.4-3.5a1.3 1.3 0 0 1 2-1.6L7 12" />
  </svg>
);
export const IGlasses = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="5.5" cy="11" r="3" />
    <circle cx="14.5" cy="11" r="3" />
    <path d="M8.5 11c.9-.8 2.1-.8 3 0M2.5 10.5L2 9M17.5 10.5L18 9" />
  </svg>
);
export const ISparkles = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <path d="M8 2.5l1.4 4 4 1.5-4 1.5L8 13.5l-1.4-4-4-1.5 4-1.5zM14.6 11.5l.8 2.2 2.1.8-2.1.8-.8 2.2-.8-2.2-2.1-.8 2.1-.8z" />
  </svg>
);
export const IPlusRing = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M10 6.5v7M6.5 10h7" />
  </svg>
);
export const IAppGrid = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    {[3.5, 8.2, 12.9].flatMap((y) => [3.5, 8.2, 12.9].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3.4" height="3.4" rx="0.8" />))}
  </svg>
);
export const IChevLeft = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={1.9}>
    <path d="M12.5 4L6.5 10l6 6" />
  </svg>
);
export const IChevUp = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={1.9}>
    <path d="M4 12.5L10 6.5l6 6" />
  </svg>
);
export const IChevDown = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={1.9}>
    <path d="M4 7.5L10 13.5l6-6" />
  </svg>
);
export const IDoubleRight = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} strokeWidth={1.8}>
    <path d="M4.5 4.5L10 10l-5.5 5.5M10.5 4.5L16 10l-5.5 5.5" />
  </svg>
);
export const IJunkBox = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="3.5" width="15" height="4" rx="1" />
    <path d="M4 7.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15V7.5M8 10l4 4M12 10l-4 4" />
  </svg>
);
export const IMarkUnread = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M13 5.5H4A1.5 1.5 0 0 0 2.5 7v7.5A1.5 1.5 0 0 0 4 16h11.5a1.5 1.5 0 0 0 1.5-1.5V10" />
    <path d="M3 6.5l6.7 5 4-3" />
    <circle cx="16" cy="5" r="2.4" fill="currentColor" stroke="none" />
  </svg>
);
export const ISettingsDial = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <circle cx="10" cy="10" r="7.3" />
    <circle cx="10" cy="10" r="2.3" />
    <path d="M10 2.7v2.4M10 14.9v2.4M2.7 10h2.4M14.9 10h2.4M4.8 4.8l1.7 1.7M13.5 13.5l1.7 1.7M4.8 15.2l1.7-1.7M13.5 6.5l1.7-1.7" />
  </svg>
);
export const ICleanup = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M3 10.5h4l1.2 2.2h3.6L13 10.5h4V15a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 15z" />
    <path d="M10 2.5l1 2.6 2.6 1-2.6 1L10 9.7l-1-2.6-2.6-1 2.6-1zM15.3 3.5l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" />
  </svg>
);
export const IPlusCircle = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <path d="M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15zm.8 3.8H9.2v2.9H6.3v1.6h2.9v2.9h1.6v-2.9h2.9V9.2h-2.9z" />
  </svg>
);
export const IPerson = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <circle cx="10" cy="6.5" r="3.5" />
    <path d="M3.5 16.5c0-3.6 2.9-5.6 6.5-5.6s6.5 2 6.5 5.6z" />
  </svg>
);
export const ICalendar = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" />
    <path d="M3 8.5h14M7 3v3M13 3v3" />
  </svg>
);
export const ILayers = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <path d="M10 2.5l7.5 4-7.5 4-7.5-4z" />
    <path d="M4.2 9.6L10 12.7l5.8-3.1 1.7.9-7.5 4-7.5-4zM4.2 13.1L10 16.2l5.8-3.1 1.7.9-7.5 4-7.5-4z" opacity="0.75" />
  </svg>
);
export const IHistory = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M3.5 10a6.5 6.5 0 1 0 2-4.7M3 3.5v3.3h3.3M10 6.5V10l2.6 1.6" />
  </svg>
);
export const IFwdSmall = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <path d="M11 4.5l6 5.5-6 5.5v-3.3c-4 0-6.5 1-8 3.8.4-4.7 3-7.8 8-8.4z" />
  </svg>
);
export const IReplySmall = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)} stroke="none" fill="currentColor">
    <path d="M9 4.5L3 10l6 5.5v-3.3c4 0 6.5 1 8 3.8-.4-4.7-3-7.8-8-8.4z" />
  </svg>
);
export const IViewColumns = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
    <path d="M7.5 3.5v13M11.5 3.5v13" />
  </svg>
);
export const IViewList = (p: P) => (
  <svg viewBox="0 0 20 20" {...base(p.size, p)}>
    <path d="M6.5 5.5h11M6.5 10h11M6.5 14.5h11" />
    <circle cx="3.2" cy="5.5" r=".9" fill="currentColor" />
    <circle cx="3.2" cy="10" r=".9" fill="currentColor" />
    <circle cx="3.2" cy="14.5" r=".9" fill="currentColor" />
  </svg>
);
export const ISortArrow = ({ up, ...p }: P & { up?: boolean }) => (
  <svg viewBox="0 0 10 10" {...base(p.size ?? 9, p)} strokeWidth={1.6}>
    <path d={up ? 'M2 6.5L5 3.5l3 3' : 'M2 3.5L5 6.5l3-3'} />
  </svg>
);
