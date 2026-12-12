import { useEffect, useState } from 'react';

/**
 * The phone around Nova's chat — 022Fixes / 02. Look only: the notification
 * bar shows real things (Nairobi time, whether Nova can be reached, questions
 * left today); the navigation bar does nothing. Loaded with the panel chunk.
 */

/** Questions left today as a battery level, 0 to 1. Full until the first answer says otherwise. */
export function batteryLevel(quota) {
  if (!quota) return 1;
  if (!(quota.share > 0)) return 0;
  return Math.min(1, Math.max(0, quota.left / quota.share));
}

/** Signal bars, 0 to 4: none when Nova can't be reached, half when it is busy. */
export function signalBars(failed) {
  if (failed?.kind === 'network') return 0;
  if (failed?.kind === 'busy') return 2;
  return 4;
}

const CLOCK = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Nairobi' });

/** "3:04": Nairobi time the way a phone's status bar shows it. */
export function clockText(date) {
  return CLOCK.format(date).replace(/\s?(am|pm)$/i, '');
}

/** The time, re-read at each minute boundary while mounted. */
function useMinuteClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer;
    const arm = () => {
      const t = new Date();
      timer = setTimeout(() => { setNow(new Date()); arm(); }, 60_000 - (t.getSeconds() * 1000 + t.getMilliseconds()));
    };
    arm();
    return () => clearTimeout(timer);
  }, []);
  return now;
}

function statusLabel(quota, failed) {
  const link = failed?.kind === 'network' ? 'No connection' : failed?.kind === 'busy' ? 'Weak connection' : 'Online';
  return quota ? `${link}, ${quota.left} questions left today` : link;
}

export function NovaStatusBar({ quota, failed }) {
  const now = useMinuteClock();
  const level = batteryLevel(quota);
  const bars = signalBars(failed);
  return (
    <div className="nova-statusbar" role="img" aria-label={statusLabel(quota, failed)}>
      <span className="nova-statusbar-time" aria-hidden="true">{clockText(now)}</span>
      <span className="nova-statusbar-camera" aria-hidden="true" />
      <span className="nova-statusbar-icons" aria-hidden="true">
        <i className={`bi bi-reception-${bars}`} />
        <span className="nova-battery-pct">{Math.round(level * 100)}%</span>
        <span className={level < 0.2 ? 'nova-battery nova-battery-low' : 'nova-battery'} style={{ '--level': level }} />
      </span>
    </div>
  );
}

/** One UI's three buttons (recents, home, back): decoration, so nothing here can be focused or pressed. */
export function NovaNavBar() {
  return (
    <div className="nova-navbar" aria-hidden="true">
      <i className="nova-nav-recents" />
      <i className="bi bi-app" />
      <i className="bi bi-chevron-left" />
    </div>
  );
}
