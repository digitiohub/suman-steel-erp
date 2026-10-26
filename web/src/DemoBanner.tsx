import { useEffect, useState } from 'react';
import { fetchHealth } from './health';

export const DEMO_BANNER_TEXT = 'DEMO — never enter real customer, vendor or price data here';

/**
 * The orange banner on every screen of a demo server (ERP_ENV=demo), before and after login.
 * The server says whether it is one; there is no way to close the banner, and a test or live
 * server never says "demo", so it never appears there.
 */
export function DemoBanner() {
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetchHealth().then((r) => {
      if (alive && r.kind === 'answered' && r.health.demo === true) setDemo(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  if (!demo) return null;
  return (
    <div className="demo-banner" role="note" aria-label="Demo server">
      {DEMO_BANNER_TEXT}
    </div>
  );
}
