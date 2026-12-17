import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthState } from '@features/auth/context/AuthContext';
import { useFlag, useFlags } from '@shared/config/FlagsContext';
import { usePlan } from '@features/billing/hooks/usePlan';
import { useOptionalBilling } from '@features/billing/context/billingContextValue';
import { tabFromPath } from '@features/dashboard/nav/dashboardTabs';
import './nova-launcher.css';

const loadPanel = () => import('./NovaPanel');
const NovaPanel = lazy(loadPanel);

/** Dashboard tabs and Billing only: never login, the superadmin page or public pages. */
const WHERE = /^\/(dashboard|billing)(\/|$)/;

/** The "Ask Nova" label slides out once per page load (022Fixes / 01). */
let introPlayed = false;
/** Tests only: a fresh page load. */
export function __resetNovaIntro() { introPlayed = false; }
function takeIntro() {
  if (introPlayed) return false;
  introPlayed = true;
  return true;
}

/**
 * Nova's round button — 021Fixes / 05, 022Fixes / 01. The only part of Nova
 * in the staff shell: small, CSS-animated only. The panel loads on press, or
 * early on hover or a keyboard focus that lasts 150 ms.
 */
export default function NovaLauncher() {
  const { pathname } = useLocation();
  const auth = useAuthState();
  const on = useFlag('nova.enabled');
  const flags = useFlags();
  const plan = usePlan();
  const billing = useOptionalBilling();
  const [open, setOpen] = useState(false);
  // Taken on the first render that shows the button, so a launcher mounted
  // while Nova is off or on another page doesn't spend the page's one intro.
  const [intro, setIntro] = useState(false);
  const shown = on && auth?.user && auth.isTeacher && WHERE.test(pathname);
  useEffect(() => { if (shown && !open && takeIntro()) setIntro(true); }, [shown, open]);
  const buttonRef = useRef(null);
  const focusTimer = useRef(null);

  const close = useCallback(() => setOpen(false), []);

  // The button is not rendered while the panel is open: focus it once it is back.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      buttonRef.current?.focus();
    }
  }, [open]);

  if (!shown) return null;

  const tab = pathname.startsWith('/billing') ? 'billing' : (tabFromPath(pathname) ?? 'students');
  const warm = () => { loadPanel().catch(() => {}); };

  return (
    <>
      {!open && (
        <button
          ref={buttonRef}
          type="button"
          className={intro ? 'nova-launcher nova-launcher-intro' : 'nova-launcher'}
          aria-label="Ask Nova, your assistant"
          onClick={() => { setIntro(false); setOpen(true); }}
          onAnimationEnd={(e) => { if (e.animationName === 'nova-intro-pill') setIntro(false); }}
          onMouseEnter={warm}
          onFocus={() => { focusTimer.current = setTimeout(warm, 150); }}
          onBlur={() => clearTimeout(focusTimer.current)}
        >
          <img src="/nova/nova-64.webp" alt="" width="48" height="48" />
          <span className="nova-launcher-pill" aria-hidden="true">Ask Nova</span>
        </button>
      )}
      {open && (
        <Suspense fallback={null}>
          <NovaPanel tab={tab} uid={auth.user.uid} plan={plan} flags={flags} locked={billing?.isLocked === true || billing?.isExpired === true} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
