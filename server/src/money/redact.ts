// Purchase rates and values are shown only to those who may see them (cost.view; for opening stock also
// opening_stock.value.approve). Every GRN, stock, opening-stock and rate-pending reply goes through this one helper
// before it leaves the server, so a rate carried along by an object spread can never reach someone who may not see
// it (Codex, 18 Nov 2026). The screens hide the columns too, but the server is what decides.

/** Field names that carry a purchase rate, value, amount or cost, at any depth of a reply. */
export const MONEY_KEYS: ReadonlySet<string> = new Set([
  'rate', 'rowRate', 'poRate', 'rateReason', 'value', 'pieceValue', 'lineValue', 'totalValue', 'amount', 'cost', 'price', 'ratePerKg', 'landedPerKg', 'freightPerKg', 'brokeragePct',
  'materialAmount', 'mgRate', 'mgPerPiece', 'mgAmount', 'cutRate', 'cutAmount', 'subTotal', 'gst', 'cgst', 'sgst', 'igst', 'roundOff', 'grandTotal', 'exposure', 'creditLimit',
]);

/** A copy of `data` with every money field set to null, at any depth — unless the person may see money. */
export function redactMoney<T>(data: T, mayView: boolean): T {
  if (mayView) return data;
  return strip(data) as T;
}

function strip(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(strip);
  if (x === null || typeof x !== 'object' || x instanceof Date || Buffer.isBuffer(x)) return x;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) out[k] = MONEY_KEYS.has(k) ? null : strip(v);
  return out;
}
