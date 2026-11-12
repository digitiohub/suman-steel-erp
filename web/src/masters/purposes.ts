// Step 2r1 — the soft warnings about contact purposes, exactly as the server words them (purposeWarnings in
// server/src/parties/customers.ts): never a block, shown on the form and on the customer's page.

export interface PlantPurposes {
  plantName: string;
  isActive?: boolean;
  contacts: { isActive?: boolean; forInvoice: boolean; forOutstanding: boolean }[];
}

export function purposeWarnings(plants: PlantPurposes[]): string[] {
  const out: string[] = [];
  const active = plants.filter((p) => p.isActive !== false);
  for (const p of active) {
    if (!p.contacts.some((c) => c.isActive !== false && c.forInvoice)) out.push(`${p.plantName || 'This plant'}: no contact is ticked for Invoice & DC.`);
  }
  if (active.length && !active.some((p) => p.contacts.some((c) => c.isActive !== false && c.forOutstanding))) out.push('No contact of this customer is ticked for Outstanding & Ledger.');
  return out;
}

/** A vendor's contacts (owner, 13 Nov 2026), worded as the server's vendorPurposeWarnings. Never a block. */
export function vendorPurposeWarnings(contacts: { isActive?: boolean; forPurchaseOrders: boolean; forPayments: boolean }[]): string[] {
  const active = contacts.filter((c) => c.isActive !== false);
  const out: string[] = [];
  if (!active.some((c) => c.forPurchaseOrders)) out.push('No contact of this vendor is ticked for Purchase orders.');
  if (!active.some((c) => c.forPayments)) out.push('No contact of this vendor is ticked for Payments & ledger.');
  return out;
}
