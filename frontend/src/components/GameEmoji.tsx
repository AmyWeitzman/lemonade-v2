import { Box, type SxProps, type Theme } from '@mui/material';

// These two icons are drawn in color so they don't depend on the OS emoji font.
export default function GameEmoji({ emoji, sx }: { emoji: string; sx?: SxProps<Theme> }) {
  const artwork = emoji === '🏠' ? <>
    <rect x="4" y="11" width="16" height="11" rx="1" fill="#ffdb9c" />
    <path d="M2 12 12 3l10 9" fill="#d65346" stroke="#ad392e" strokeWidth="1.6" strokeLinejoin="round" />
    <rect x="10" y="15" width="4" height="7" rx=".6" fill="#975432" />
    <path d="M6 14h3v4H6zm9 0h3v4h-3z" fill="#61b5e7" />
  </> : emoji === '🎨' ? <>
    <path d="M12 2.5c6 0 9.5 4.2 9.5 8.8 0 3.1-2.4 4.4-4.6 4.4h-2.1c-1.3 0-1.9 1.1-1.2 2.2 1.4 2.4-1 4.4-4 3.4A10 10 0 0 1 12 2.5Z" fill="#e6a968" stroke="#98602c" strokeWidth="1.15" />
    <circle cx="7" cy="9" r="1.95" fill="#e44453" /><circle cx="12" cy="6.4" r="1.95" fill="#ffe05b" />
    <circle cx="17" cy="8.5" r="1.95" fill="#3caa73" /><circle cx="18" cy="12.5" r="1.6" fill="#4299df" />
    <circle cx="8" cy="16" r="1.55" fill="#a16ad0" />
  </> : null;

  return <Box component="span" aria-hidden="true" sx={[
    { display: 'inline-flex', alignItems: 'center', verticalAlign: '-0.14em', lineHeight: 1,
      fontFamily: '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif', '& svg': { width: '1.2em', height: '1.2em' } },
    ...(Array.isArray(sx) ? sx : [sx ?? {}]),
  ]}>{artwork ? <svg viewBox="0 0 24 24" focusable="false">{artwork}</svg> : emoji}</Box>;
}
