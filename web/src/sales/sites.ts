// The customers and plants a challan or a complaint can be made for.
import { useEffect, useState } from 'react';
import { api } from '../api';

interface Address { id: number; kind: string; isDefault: boolean; text: string }
export interface SiteChoice { id: number; customer: string; plant: string; addresses: Address[] }

export function useSites(): SiteChoice[] | null {
  const [sites, setSites] = useState<SiteChoice[] | null>(null);
  useEffect(() => {
    api<{ sites: SiteChoice[] }>('GET', '/sales/sites').then((r) => setSites(r.sites)).catch(() => setSites([]));
  }, []);
  return sites;
}
export const siteLabel = (s: SiteChoice) => `${s.customer} · ${s.plant}`;
