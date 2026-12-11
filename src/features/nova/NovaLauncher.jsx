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

/**
 * Nova's round button — 021Fixes / 05. The only part of Nova in the staff
 * shell: small and static. The panel loads on press, or early on hover or a
 * keyboard focus that lasts 150 ms.
 */
export default function NovaLauncher() {
  const { pathname } = useLocation();
  const auth = useAuthState();
  const on = useFlag('nova.enabled');
  const flags = useFlags();
  const plan = usePlan();
  const billing = useOptionalBilling();
  const [open, setOpen] = useState(false);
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

  if (!on || !auth?.user || !auth.isTeacher || !WHERE.test(pathname)) return null;

  const tab = pathname.startsWith('/billing') ? 'billing' : (tabFromPath(pathname) ?? 'students');
  const warm = () => { loadPanel().catch(() => {}); };

  return (
    <>
      {!open && (
        <button
          ref={buttonRef}
          type="button"
          className="nova-launcher"
          aria-label="Ask Nova, your assistant"
          title="Ask Nova"
          onClick={() => setOpen(true)}
          onMouseEnter={warm}
          onFocus={() => { focusTimer.current = setTimeout(warm, 150); }}
          onBlur={() => clearTimeout(focusTimer.current)}
        >
          <img src="/nova/nova-64.webp" alt="" width="40" height="40" />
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
