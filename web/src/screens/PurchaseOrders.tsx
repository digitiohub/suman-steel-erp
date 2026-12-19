// Phase 3a — purchase orders (O01–O16) and the purchase settings (O04, O14). The register filters and exports every
// order (O16). The form takes lines from submitted requisitions (R05) or directly; the rate starts blank with the
// last order's vendor, rate and date beside it (O01); weights, values and GST are worked out by the server as you
// type (O02, O05, P09). The order page confirms (one set of checks, O03), waits for the Owner above the limit (O04),
// sends (O10), revises (O13), cancels (O11) and short-closes (O12). Every button follows what the server says each
// person may do; the server checks again. Money, weights and quantities travel as text.

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, message, plain } from "../api";
import {
  ActButton,
  Badge,
  changedSinceOpened,
  Fact,
  Facts,
  FormField,
  Fields,
  History,
  ListPage,
  ProblemNote,
  ReasonAction,
  rupees,
  Section,
  when,
} from "../masters/kit";
import { navigate } from "../router";
import { HowToButton } from "../howto/HowTo";
import { Card, Notice, Problem } from "../ui";
import { dayText, usePurchaseProducts } from "./Requisitions";

interface Option {
  value: string;
  label: string;
}
interface Defaults {
  deliveryDate: string;
  today: string;
  units: Option[];
  bases: Option[];
  freightTerms: Option[];
  sendVia: Option[];
}
function useDefaults(): Defaults | null {
  const [d, setD] = useState<Defaults | null>(null);
  useEffect(() => {
    api<Defaults>("GET", "/purchase-orders/defaults")
      .then(setD)
      .catch(() => setD(null));
  }, []);
  return d;
}

const STATUS_KIND: Record<string, "plain" | "ok" | "warn" | "off" | "info"> = {
  draft: "plain",
  confirmed: "info",
  sent: "ok",
  partially_received: "warn",
  received: "ok",
  closed: "off",
  short_closed: "off",
  cancelled: "off",
};
/** A round-off may be below zero: "−₹0.26". */
const signed = (v: string) =>
  v.startsWith("-") ? `−${rupees(v.slice(1))}` : rupees(v);
const trimmed = (s: string | null | undefined) =>
  s === null || s === undefined
    ? ""
    : s.includes(".")
      ? s.replace(/\.?0+$/, "")
      : s;

// ---------- register (O16) ----------

interface OrderRow {
  id: number;
  number: string | null;
  draftNumber: string | null;
  vendorUnregistered: boolean;
  status: string;
  statusLabel: string;
  approval: string;
  approvalLabel: string;
  poDate: string;
  deliveryDate: string;
  vendor: string;
  products: string | null;
  grandTotal: string | null;
  revision: number;
}

export function PurchaseOrdersScreen({ canCreate }: { canCreate: boolean }) {
  return (
    <>
      <p className="muted">
        Every purchase order, newest first. An order gets its number
        PO/26-27/0001 when it is confirmed; above the Owner’s limit it waits for
        an Owner’s approval before it can be sent. <HowToButton slug="purchase-order" />
      </p>
      <ListPage<OrderRow>
        endpoint="/purchase-orders"
        dataKey="orders"
        noun={["purchase order", "purchase orders"]}
        searchHint="Search by number, vendor or product"
        filters={[
          {
            key: "status",
            label: "Status",
            options: [
              { value: "", label: "All" },
              { value: "draft", label: "Draft" },
              { value: "confirmed", label: "Confirmed" },
              { value: "sent", label: "Sent" },
              { value: "partially_received", label: "Partially received" },
              { value: "received", label: "Received" },
              { value: "short_closed", label: "Short-closed" },
              { value: "cancelled", label: "Cancelled" },
            ],
          },
          {
            key: "approval",
            label: "Approval",
            options: [
              { value: "", label: "All" },
              { value: "pending", label: "Waiting for the Owner" },
              { value: "approved", label: "Approved by the Owner" },
            ],
          },
        ]}
        dateFilters={[
          { key: "from", label: "From" },
          { key: "to", label: "To" },
        ]}
        columns={[
          {
            key: "number",
            label: "Number",
            render: (r) =>
              r.number ? (
                <code>
                  {r.number}
                  {r.revision ? ` Rev ${r.revision}` : ""}
                </code>
              ) : (
                <span className="muted">
                  Draft
                  {r.draftNumber ? (
                    <>
                      {" "}
                      · <code>{r.draftNumber}</code>
                    </>
                  ) : null}
                </span>
              ),
          },
          { key: "date", label: "Date", as: "line", render: (r) => dayText(r.poDate) },
          {
            key: "vendor",
            label: "Vendor",
            render: (r) => (
              <>
                {r.vendor}
                {r.vendorUnregistered ? (
                  <>
                    {" "}
                    <Badge kind="plain">Unregistered</Badge>
                  </>
                ) : null}
              </>
            ),
          },
          { key: "products", label: "Products", render: (r) => r.products },
          {
            key: "delivery",
            label: "Delivery",
            as: "line",
            render: (r) => dayText(r.deliveryDate),
          },
          {
            key: "total",
            label: "Total",
            as: "num",
            render: (r) => (r.grandTotal === null ? "—" : rupees(r.grandTotal)),
          },
          {
            key: "status",
            label: "Status",
            render: (r) => (
              <>
                <Badge kind={STATUS_KIND[r.status] ?? "plain"}>
                  {r.statusLabel}
                </Badge>{" "}
                {r.approval === "pending" ? (
                  <Badge kind="warn">{r.approvalLabel}</Badge>
                ) : null}
              </>
            ),
          },
        ]}
        open={(r) => `/purchase-orders/${r.id}`}
        greyed={(r) => r.status === "cancelled"}
        defaultSort="number"
        actions={
          canCreate ? (
            <button
              type="button"
              className="primary"
              onClick={() => navigate("/purchase-orders/new")}
            >
              Make a purchase order
            </button>
          ) : null
        }
      />
    </>
  );
}

// ---------- the form: new, change a draft, revise (O13) ----------

interface Line {
  id: number | null;
  productId: string;
  requisitionLineId: number | null;
  requisitionText: string | null;
  requiredBy: string | null;
  quantity: string;
  unit: string;
  lengthMm: string;
  weightKg: string;
  rate: string;
  rateBasis: string;
  received: string | null;
}
interface Header {
  vendorId: string;
  deliveryDate: string;
  deliveryLateReason: string;
  paymentDays: string;
  freightTerms: string;
  mtcRequired: boolean;
  note: string;
}
interface OpenLine {
  id: number;
  requisitionId: number;
  number: string;
  lineNo: number;
  productId: number;
  product: string;
  unit: string;
  unitWord: string;
  free: string;
  requiredBy: string;
}
interface VendorChoice {
  id: number;
  code: string;
  name: string;
  gstin: string | null;
  state: string;
  creditDays: number;
  problem: string | null;
  unregistered: boolean;
}
interface Preview {
  lines: {
    weightKg: string | null;
    amount: string | null;
    gstRate: string | null;
    cgst: string | null;
    sgst: string | null;
    igst: string | null;
    fits: boolean;
  }[];
  totals: {
    taxable: string;
    cgst: string;
    sgst: string;
    igst: string;
    roundOff: string;
    grandTotal: string;
  };
  lengths: (string | null)[];
  interState: boolean;
  /** Owner, 13 Nov 2026: an Unregistered supplier charges no GST. */
  noGst: boolean;
  approvalLimit: string;
  aboveLimit: boolean;
  problems?: Record<string, string>;
}
/** Owner, 13 Nov 2026 (the same words on the PDF and the WhatsApp text). */
const NO_GST = "Unregistered supplier — no GST charged";

interface LastRate {
  number: string;
  poDate: string;
  vendor: string;
  rate: string;
  basisWord: string;
}

function LastRateHint({ productId }: { productId: string }) {
  const [last, setLast] = useState<LastRate | null | undefined>(undefined);
  useEffect(() => {
    if (!productId) return setLast(undefined);
    let live = true;
    api<{ last: LastRate | null }>(
      "GET",
      `/purchase-orders/last-rate?productId=${productId}`,
    )
      .then((r) => live && setLast(r.last))
      .catch(() => live && setLast(undefined));
    return () => {
      live = false;
    };
  }, [productId]);
  if (last === undefined) return null;
  return (
    <div className="small muted last-rate" role="note" aria-label="Last rate">
      {last
        ? `Last: ${rupees(last.rate)} ${last.basisWord.replace("₹ ", "")} — ${last.vendor}, ${dayText(last.poDate)} (${last.number})`
        : "Not ordered before"}
    </div>
  );
}

const newLine = (): Line => ({
  id: null,
  productId: "",
  requisitionLineId: null,
  requisitionText: null,
  requiredBy: null,
  quantity: "",
  unit: "",
  lengthMm: "",
  weightKg: "",
  rate: "",
  rateBasis: "",
  received: null,
});

export function PurchaseOrderFormScreen({
  id,
  revise,
}: {
  id?: number;
  revise?: boolean;
}) {
  const defaults = useDefaults();
  const products = usePurchaseProducts();
  const [vendors, setVendors] = useState<VendorChoice[]>([]);
  const [open, setOpen] = useState<OpenLine[]>([]);
  const [header, setHeader] = useState<Header>({
    vendorId: "",
    deliveryDate: "",
    deliveryLateReason: "",
    paymentDays: "",
    freightTerms: "paid",
    mtcRequired: false,
    note: "",
  });
  const [lines, setLines] = useState<Line[]>([]);
  const [version, setVersion] = useState<string | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(!id);
  const fromRequisition = useMemo(
    () =>
      Number(new URLSearchParams(window.location.search).get("requisition")) ||
      null,
    [],
  );

  useEffect(() => {
    api<{ vendors: VendorChoice[] }>("GET", "/purchase-orders/vendor-choices")
      .then((r) => setVendors(r.vendors))
      .catch(() => setVendors([]));
    api<{ lines: OpenLine[] }>("GET", "/requisitions/open-lines")
      .then((r) => setOpen(r.lines))
      .catch(() => setOpen([]));
  }, []);
  useEffect(() => {
    if (defaults && !id)
      setHeader((h) =>
        h.deliveryDate ? h : { ...h, deliveryDate: defaults.deliveryDate },
      );
  }, [defaults, id]);
  // A requisition's "Make a purchase order": its open lines come in at once (R05).
  useEffect(() => {
    if (!fromRequisition || id || lines.length) return;
    const mine = open.filter((l) => l.requisitionId === fromRequisition);
    if (mine.length) setLines(mine.map(lineFromOpen));
  }, [open, fromRequisition, id, lines.length]);

  useEffect(() => {
    // Only the latest load of this screen may fill it: a late copy never overwrites what was typed (step 2d).
    let live = true;
    if (!id) return;
    api<{
      order: Record<string, unknown> & {
        version: string;
        number: string | null;
      };
      lines: Record<string, unknown>[];
    }>("GET", `/purchase-orders/${id}`)
      .then((r) => {
        if (!live) return;
        const o = r.order;
        setHeader({
          vendorId: String(o.vendorId),
          deliveryDate: String(o.deliveryDate),
          deliveryLateReason: (o.deliveryLateReason as string) ?? "",
          paymentDays: String(o.paymentDays),
          freightTerms: String(o.freightTerms),
          mtcRequired: Boolean(o.mtcRequired),
          note: (o.note as string) ?? "",
        });
        setLines(
          r.lines.map((l) => ({
            id: l.id as number,
            productId: String(l.productId),
            requisitionLineId: (l.requisitionLineId as number) ?? null,
            requisitionText: l.requisitionNumber
              ? `${l.requisitionNumber} line ${l.requisitionLineNo}`
              : null,
            requiredBy: (l.requiredBy as string) ?? null,
            quantity: trimmed(l.quantity as string),
            unit: String(l.unit),
            lengthMm: (l.lengthMm as string) ?? "",
            weightKg: l.weightTyped ? trimmed(l.weightKg as string) : "",
            rate: trimmed(l.rate as string),
            rateBasis: (l.rateBasis as string) ?? "",
            received: (l.received as string) ?? null,
          })),
        );
        setVersion(o.version);
        setNumber(o.number);
        setLoaded(true);
      })
      .catch((err) => live && setProblem(message(err)));
    return () => {
      live = false;
    };
  }, [id]);

  function lineFromOpen(o: OpenLine): Line {
    const p = products.find((x) => x.id === o.productId);
    return {
      ...newLine(),
      productId: String(o.productId),
      requisitionLineId: o.id,
      requisitionText: `${o.number} line ${o.lineNo}`,
      requiredBy: o.requiredBy,
      quantity: o.free,
      unit: o.unit,
      rateBasis:
        p?.defaultBasis ??
        (o.unit === "pcs"
          ? "per_piece"
          : o.unit === "m"
            ? "per_metre"
            : "per_kg"),
    };
  }

  const body = useCallback(
    () => ({
      ...header,
      vendorId: header.vendorId ? Number(header.vendorId) : null,
      lines: lines.map((l) => ({
        id: l.id,
        productId: l.productId ? Number(l.productId) : null,
        requisitionLineId: l.requisitionLineId,
        quantity: l.quantity,
        unit: l.unit,
        lengthMm: l.lengthMm,
        weightKg: l.weightKg,
        rate: l.rate,
        rateBasis: l.rateBasis,
      })),
    }),
    [header, lines],
  );

  // The live working: weight, value, GST and the total, from the server, a moment after the last key.
  useEffect(() => {
    if (!lines.length) return setPreview(null);
    // Only the answer for the form as it is now may be shown. An answer for an earlier state of the form (sent
    // before the last key) that arrives late is dropped; otherwise a slow answer could put back an old total,
    // e.g. ₹0 from before the rate was typed (step 2d: found by CI, test O-LIVE).
    let current = true;
    const h = setTimeout(() => {
      api<Preview>("POST", "/purchase-orders/preview", {
        ...body(),
        orderId: id ?? null,
      })
        // While a line is still incomplete (e.g. just added, no product yet) the server answers with the
        // problems instead of the working: show no totals then, never a blank page (found in step 2r1).
        .then((r) => current && setPreview(Array.isArray(r?.lines) ? r : null))
        .catch(() => current && setPreview(null));
    }, 300);
    return () => {
      current = false;
      clearTimeout(h);
    };
  }, [body, id, lines.length]);

  const setLine = (i: number, patch: Partial<Line>) =>
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const vendor = vendors.find((v) => String(v.id) === header.vendorId);

  async function save() {
    setBusy(true);
    setProblem(null);
    setErrors({});
    setChanged(false);
    try {
      if (revise) {
        await api("POST", `/purchase-orders/${id}/revise`, {
          ...body(),
          reason,
          version,
        });
        navigate(`/purchase-orders/${id}`);
      } else if (id) {
        await api("PUT", `/purchase-orders/${id}`, body());
        navigate(`/purchase-orders/${id}`);
      } else {
        const r = await api<{ id: number }>("POST", "/purchase-orders", body());
        navigate(`/purchase-orders/${r.id}`);
      }
    } catch (err) {
      if (err instanceof ApiError) setErrors(err.fields);
      setProblem(message(err));
      setChanged(changedSinceOpened(err));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded || !defaults) return <Problem message={problem ?? "Loading…"} />;
  const err = (k: string) => errors[k] ?? preview?.problems?.[k];
  const unused = open.filter(
    (o) => !lines.some((l) => l.requisitionLineId === o.id),
  );
  return (
    <section className="card card-wide po-form">
      {revise ? (
        <Notice>
          Revising {number}: it is saved as the next revision with your reason,
          and the version before is kept. The vendor stays. A higher rate or
          quantity on an order above the Owner’s limit waits for the Owner again
         .
        </Notice>
      ) : null}
      <Section title="Vendor">
        <Fields>
          <FormField
            label="Vendor"
            required
            error={errors.vendorId}
            hint={
              vendor
                ? `${vendor.code} · ${vendor.gstin ?? ""} · ${vendor.state} · GST: ${vendor.unregistered ? NO_GST : preview?.interState ? "IGST" : "CGST + SGST"}`
                : "Only active suppliers of a “material purchase” type, not on purchase hold"
            }
          >
            <select
              name="vendorId"
              value={header.vendorId}
              disabled={Boolean(revise)}
              onChange={(e) => {
                const v = vendors.find((x) => String(x.id) === e.target.value);
                setHeader({
                  ...header,
                  vendorId: e.target.value,
                  paymentDays: v ? String(v.creditDays) : header.paymentDays,
                });
              }}
            >
              <option value="">Choose…</option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id} disabled={Boolean(v.problem)}>
                  {v.name}
                  {v.unregistered ? " (Unregistered)" : ""}
                  {v.problem ? " — cannot be used" : ""}
                </option>
              ))}
            </select>
          </FormField>
        </Fields>
        {vendors
          .filter((v) => v.problem)
          .map((v) => (
            <p key={v.id} className="small muted">
              {plain(v.problem!)}
            </p>
          ))}
      </Section>
      <Section
        title="Lines"
        aside="The rate starts blank; the last order’s rate is shown beside it"
      >
        {errors.lines ? <p className="field-error">{errors.lines}</p> : null}
        <table className="lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>Quantity</th>
              <th>Length (mm)</th>
              <th>Weight (kg)</th>
              <th>Rate basis</th>
              <th>Rate (₹)</th>
              <th>GST</th>
              <th>Value</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const n = i + 1;
              const prod = products.find((p) => String(p.id) === l.productId);
              const pv = preview?.lines[i];
              const pieces = l.unit === "pcs" || l.unit === "bar";
              return (
                <tr key={i}>
                  <td>{n}</td>
                  <td>
                    {l.requisitionLineId ? (
                      <>
                        {prod?.label ?? "…"}
                        <div className="small muted">
                          From {l.requisitionText}
                          {l.requiredBy
                            ? `, required by ${dayText(l.requiredBy)}`
                            : ""}
                        </div>
                      </>
                    ) : (
                      <select
                        name={`lines.${i}.productId`}
                        aria-label={`Line ${n} product`}
                        value={l.productId}
                        onChange={(e) => {
                          const p = products.find(
                            (x) => String(x.id) === e.target.value,
                          );
                          setLine(i, {
                            productId: e.target.value,
                            unit: p?.buyUnit ?? "",
                            rateBasis: p?.defaultBasis ?? "",
                            lengthMm: "",
                          });
                        }}
                      >
                        <option value="">Choose…</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {err(`lines.${n}.productId`) ||
                    err(`lines.${n}.requisitionLineId`) ? (
                      <div className="field-error">
                        {err(`lines.${n}.productId`) ??
                          err(`lines.${n}.requisitionLineId`)}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <input
                      name={`lines.${i}.quantity`}
                      aria-label={`Line ${n} quantity`}
                      inputMode="decimal"
                      size={8}
                      value={l.quantity}
                      onChange={(e) => setLine(i, { quantity: e.target.value })}
                    />{" "}
                    <select
                      name={`lines.${i}.unit`}
                      aria-label={`Line ${n} unit`}
                      value={l.unit}
                      disabled={Boolean(l.requisitionLineId)}
                      onChange={(e) =>
                        setLine(i, { unit: e.target.value, lengthMm: "" })
                      }
                    >
                      {defaults.units.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                    {l.received && l.received !== "0" ? (
                      <div className="small muted">{l.received} received</div>
                    ) : null}
                    {err(`lines.${n}.quantity`) ? (
                      <div className="field-error">
                        {err(`lines.${n}.quantity`)}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {pieces ? (
                      <input
                        name={`lines.${i}.lengthMm`}
                        aria-label={`Line ${n} length`}
                        inputMode="decimal"
                        size={6}
                        placeholder={
                          preview?.lengths[i] ?? prod?.millLength ?? ""
                        }
                        value={l.lengthMm}
                        onChange={(e) =>
                          setLine(i, { lengthMm: e.target.value })
                        }
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    {l.unit === "kg" ? (
                      <span>{pv?.weightKg ?? "—"}</span>
                    ) : (
                      <input
                        name={`lines.${i}.weightKg`}
                        aria-label={`Line ${n} weight`}
                        inputMode="decimal"
                        size={8}
                        placeholder={pv?.weightKg ?? "type it"}
                        value={l.weightKg}
                        onChange={(e) =>
                          setLine(i, { weightKg: e.target.value })
                        }
                      />
                    )}
                    {err(`lines.${n}.weightKg`) ? (
                      <div className="field-error">
                        {err(`lines.${n}.weightKg`)}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <select
                      name={`lines.${i}.rateBasis`}
                      aria-label={`Line ${n} rate basis`}
                      value={l.rateBasis}
                      onChange={(e) =>
                        setLine(i, { rateBasis: e.target.value })
                      }
                    >
                      <option value="">Choose…</option>
                      {defaults.bases.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                    {pv && l.rateBasis && !pv.fits ? (
                      <div className="field-error">Does not fit the unit</div>
                    ) : null}
                  </td>
                  <td>
                    <input
                      name={`lines.${i}.rate`}
                      aria-label={`Line ${n} rate`}
                      inputMode="decimal"
                      size={8}
                      value={l.rate}
                      onChange={(e) => setLine(i, { rate: e.target.value })}
                    />
                    <LastRateHint productId={l.productId} />
                    {err(`lines.${n}.rate`) ? (
                      <div className="field-error">
                        {err(`lines.${n}.rate`)}
                      </div>
                    ) : null}
                  </td>
                  <td>{pv?.gstRate && !preview?.noGst ? `${trimmed(pv.gstRate)}%` : "—"}</td>
                  <td className="num">
                    {pv?.amount ? rupees(pv.amount) : "—"}
                  </td>
                  <td>
                    {!l.received || l.received === "0" ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() =>
                          setLines(lines.filter((_, j) => j !== i))
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="row">
          <button
            type="button"
            className="secondary"
            onClick={() => setLines([...lines, newLine()])}
          >
            Add a line
          </button>
        </div>
        {unused.length ? (
          <div className="open-lines">
            <p className="small">
              Lines of submitted requisitions still to order:
            </p>
            <ul>
              {unused.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setLines([...lines, lineFromOpen(o)])}
                  >
                    Add {o.number} line {o.lineNo}: {o.product}, {o.free}{" "}
                    {o.unitWord}
                  </button>{" "}
                  <span className="small muted">
                    required by {dayText(o.requiredBy)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {preview ? (
          <dl className="facts totals" aria-label="Totals">
            <Fact label={preview.noGst ? "Value" : "Value before GST"}>
              {rupees(preview.totals.taxable)}
            </Fact>
            {preview.noGst ? (
              <Fact label={"GST"}>{NO_GST}</Fact>
            ) : preview.interState ? (
              <>
                <Fact label={"IGST"}>{rupees(preview.totals.igst)}</Fact>
              </>
            ) : (
              <>
                <Fact label={"CGST"}>{rupees(preview.totals.cgst)}</Fact>
                <Fact label={"SGST"}>{rupees(preview.totals.sgst)}</Fact>
              </>
            )}
            <Fact label={"Round-off"}>{signed(preview.totals.roundOff)}</Fact>
            <Fact label={"Total"}>
              <strong>{rupees(preview.totals.grandTotal)}</strong>
              {preview.aboveLimit ? (
                <>
                  {" "}
                  <Badge kind="warn">
                    Above the Owner’s limit of {rupees(preview.approvalLimit)}:
                    an Owner approves it before it is sent
                  </Badge>
                </>
              ) : null}
            </Fact>
          </dl>
        ) : null}
      </Section>
      <Section title="Delivery and terms">
        <Fields>
          <FormField
            label="Delivery date"
            required
            error={errors.deliveryDate}
            hint="Next working day by default; a Sunday moves to Monday"
          >
            <input
              type="date"
              name="deliveryDate"
              value={header.deliveryDate}
              onChange={(e) =>
                setHeader({ ...header, deliveryDate: e.target.value })
              }
            />
          </FormField>
          <FormField
            label="Reason, if later than a requisition’s required-by date"
            error={errors.deliveryLateReason}
          >
            <input
              name="deliveryLateReason"
              value={header.deliveryLateReason}
              onChange={(e) =>
                setHeader({ ...header, deliveryLateReason: e.target.value })
              }
            />
          </FormField>
        </Fields>
        <Fields>
          <FormField
            label="Payment terms (days)"
            error={errors.paymentDays}
            hint="From the vendor’s credit days"
          >
            <input
              name="paymentDays"
              inputMode="numeric"
              value={header.paymentDays}
              onChange={(e) =>
                setHeader({ ...header, paymentDays: e.target.value })
              }
            />
          </FormField>
          <FormField label="Freight" required error={errors.freightTerms}>
            <select
              name="freightTerms"
              value={header.freightTerms}
              onChange={(e) =>
                setHeader({ ...header, freightTerms: e.target.value })
              }
            >
              {defaults.freightTerms.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Mill test certificate">
            <label className="check">
              <input
                type="checkbox"
                name="mtcRequired"
                checked={header.mtcRequired}
                onChange={(e) =>
                  setHeader({ ...header, mtcRequired: e.target.checked })
                }
              />{" "}
              MTC required
            </label>
          </FormField>
        </Fields>
        <FormField label="Terms for the vendor" error={errors.note} wide>
          <input
            name="note"
            value={header.note}
            onChange={(e) => setHeader({ ...header, note: e.target.value })}
          />
        </FormField>
        {revise ? (
          <FormField
            label="Reason for the revision"
            required
            error={errors.reason}
            wide
          >
            <input
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </FormField>
        ) : null}
      </Section>
      {problem ? (
        <ProblemNote
          text={
            Object.keys(errors).length
              ? `${problem} ${Object.values(errors).join(" ")}`
              : problem
          }
          changed={changed}
        />
      ) : null}
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void save()}
        >
          {revise ? "Save the revision" : "Save draft"}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() =>
            navigate(id ? `/purchase-orders/${id}` : "/purchase-orders")
          }
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

// ---------- the order page ----------

interface OrderLineView {
  id: number;
  lineNo: number;
  product: string;
  quantityText: string;
  unitWord: string;
  lengthMm: string | null;
  weightKg: string | null;
  rate: string | null;
  basisWord: string | null;
  hsn: string;
  gstRate: string | null;
  amount: string | null;
  received: string;
  returned: string;
  requisitionId: number | null;
  requisitionNumber: string | null;
  requisitionLineNo: number | null;
  /** O12 (owner, 13 Nov 2026): the balance of one line closed with a reason. */
  closed: string;
  closeChoice: "return" | "close" | null;
  closeReason: string | null;
  closedBy: string | null;
  closedOn: string | null;
  balance: string;
  mayCloseBalance: boolean;
}
interface OrderView {
  order: Record<string, unknown> & {
    id: number;
    number: string | null;
    status: string;
    statusLabel: string;
    approval: string;
    approvalLabel: string;
    version: string;
    vendor: string;
    vendorId: number;
    revision: number;
    confirmProblems: string[];
    grandTotal: string | null;
    approvalLimit: string;
    aboveLimit: boolean;
    draftNumber: string | null;
    draftRateWordingLabel: string | null;
    ownerConfirmApproves: boolean;
    vendorUnregistered: boolean;
  };
  lines: OrderLineView[];
  sends: {
    id: number;
    revision: number;
    draft: boolean;
    viaLabel: string;
    sentAt: string;
    note: string | null;
    recordedBy: string;
  }[];
  revisions: {
    revision: number;
    reason: string;
    revisedBy: string;
    revisedAt: string;
    grandTotal: string | null;
  }[];
  may: Record<string, boolean>;
}

function SendBox({
  order,
  onDone,
  draft = false,
}: {
  order: OrderView["order"];
  onDone: (t: string) => Promise<void>;
  /** A draft sent before its rates are final (owner, 12 Nov 2026): it takes its DPO reference at the first send. */
  draft?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [wording, setWording] = useState(
    order.draftRateWordingLabel === "Through broker"
      ? "through_broker"
      : "as_negotiated",
  );
  const [via, setVia] = useState("email");
  const [sentAt, setSentAt] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  if (!open)
    return (
      <button
        type="button"
        className={draft ? "secondary" : "primary"}
        onClick={() => setOpen(true)}
      >
        {draft ? "Send draft to vendor" : "Mark as sent"}
      </button>
    );
  const canShare = !draft || Boolean(order.draftNumber);
  return (
    <div className="send-box card">
      {draft ? (
        <>
          <p className="small">
            The vendor gets a{" "}
            <strong>DRAFT PURCHASE ORDER — rate to be confirmed</strong>,
            without totals.{" "}
            {order.draftNumber ? (
              <>
                This draft is <code>{order.draftNumber}</code>.
              </>
            ) : (
              <>
                The first send gives it its permanent draft reference (DPO);
                then download the draft PDF or share the WhatsApp text.
              </>
            )}{" "}
            Enter the rates later and Confirm as usual: the purchase order then
            says “against draft”.
          </p>
          <FormField label="Where a line has no rate yet, the rate column shows">
            <span
              className="checks"
              role="radiogroup"
              aria-label="Rate column of the draft"
            >
              <label>
                <input
                  type="radio"
                  name="rateWording"
                  value="as_negotiated"
                  checked={wording === "as_negotiated"}
                  onChange={() => setWording("as_negotiated")}
                />{" "}
                As negotiated
              </label>{" "}
              <label>
                <input
                  type="radio"
                  name="rateWording"
                  value="through_broker"
                  checked={wording === "through_broker"}
                  onChange={() => setWording("through_broker")}
                />{" "}
                Through broker
              </label>
            </span>
          </FormField>
        </>
      ) : (
        <p className="small">
          Download the PDF or share the WhatsApp text, send it from your own
          email or phone, then record how and when it went. Sending by
          email from the ERP comes when the e-mail server is set up.
        </p>
      )}
      {canShare ? (
        <div className="row">
          <button
            type="button"
            className="secondary"
            onClick={() =>
              api<{ text: string }>(
                "GET",
                `/purchase-orders/${order.id}/whatsapp`,
              )
                .then((r) => setText(r.text))
                .catch((err) => setProblem(message(err)))
            }
          >
            WhatsApp text
          </button>
          {text ? (
            <a
              className="button-link"
              href={`https://wa.me/?text=${encodeURIComponent(text)}`}
              target="_blank"
              rel="noreferrer"
            >
              Open WhatsApp
            </a>
          ) : null}
        </div>
      ) : null}
      {text ? (
        <textarea aria-label="WhatsApp text" readOnly rows={7} value={text} />
      ) : null}
      <Fields>
        <FormField label="How">
          <select
            name="via"
            value={via}
            onChange={(e) => setVia(e.target.value)}
          >
            <option value="email">By email</option>
            <option value="whatsapp">On WhatsApp</option>
            <option value="hand">By hand</option>
            <option value="other">Other</option>
          </select>
        </FormField>
        <FormField label="When" hint="Leave empty for now">
          <input
            type="datetime-local"
            name="sentAt"
            value={sentAt}
            onChange={(e) => setSentAt(e.target.value)}
          />
        </FormField>
        <FormField label="Note">
          <input
            name="sendNote"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </FormField>
      </Fields>
      <div className="row">
        <ActButton
          label={draft ? "Record the draft as sent" : "Record as sent"}
          kind="primary"
          run={() =>
            draft
              ? api<{ draftNumber: string }>(
                  "POST",
                  `/purchase-orders/${order.id}/send-draft`,
                  {
                    via,
                    sentAt: sentAt ? new Date(sentAt).toISOString() : "",
                    note,
                    rateWording: wording,
                  },
                ).then(async (r) => {
                  setOpen(false);
                  await onDone(
                    `Draft ${r.draftNumber} recorded as sent: who, how and when are on the order. It stays a draft until the rates are entered and it is confirmed.`,
                  );
                })
              : api("POST", `/purchase-orders/${order.id}/send`, {
                  via,
                  sentAt: sentAt ? new Date(sentAt).toISOString() : "",
                  note,
                }).then(async () => {
                  setOpen(false);
                  await onDone(
                    "Recorded as sent: who, how and when are on the order.",
                  );
                })
          }
        />
        <button
          type="button"
          className="link-button"
          onClick={() => setOpen(false)}
        >
          Cancel
        </button>
      </div>
      <Problem message={problem} />
    </div>
  );
}

function ShortCloseBox({
  id,
  onDone,
}: {
  id: number;
  onDone: (t: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState("");
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Short-close
      </button>
    );
  return (
    <div className="send-box card">
      <p className="small">
        Nothing more will be received against this order. What happens to
        the unreceived balance?
      </p>
      <label className="check">
        <input
          type="radio"
          name="choice"
          value="return"
          checked={choice === "return"}
          onChange={() => setChoice("return")}
        />{" "}
        Send it back to the requisition, to be ordered again
      </label>
      <label className="check">
        <input
          type="radio"
          name="choice"
          value="close"
          checked={choice === "close"}
          onChange={() => setChoice("close")}
        />{" "}
        Close it completely
      </label>
      <FormField label="Reason" required>
        <input
          name="shortCloseReason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      <div className="row">
        <ActButton
          label="Short-close the order"
          kind="primary"
          run={() =>
            api("POST", `/purchase-orders/${id}/short-close`, {
              reason,
              choice,
            }).then(async () => {
              setOpen(false);
              await onDone(
                choice === "return"
                  ? "Short-closed: the unreceived balance is back on its requisition."
                  : "Short-closed: the unreceived balance is closed.",
              );
            })
          }
        />
        <button
          type="button"
          className="link-button"
          onClick={() => setOpen(false)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * O12 / N05 (owner, 13 Nov 2026): less than ordered on one line. The balance stays open for the next GRN, until
 * Purchase or an Owner closes it with a reason: back to the requisition (to be ordered again), or closed.
 */
function CloseBalanceBox({ orderId, version, line, onDone }: { orderId: number; version: string; line: OrderLineView; onDone: (t: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<"return" | "close" | "">("");
  const [reason, setReason] = useState("");
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Close the balance
      </button>
    );
  return (
    <div className="send-box card" aria-label={`Close the balance of line ${line.lineNo}`}>
      <p className="small">
        {line.balance} {line.unitWord} of line {line.lineNo} are still to come. Close the balance?
      </p>
      {line.requisitionId ? (
        <label className="check">
          <input type="radio" name={`closeChoice${line.id}`} value="return" checked={choice === "return"} onChange={() => setChoice("return")} /> Send it back to the requisition, to be ordered again
        </label>
      ) : null}
      <label className="check">
        <input type="radio" name={`closeChoice${line.id}`} value="close" checked={choice === "close"} onChange={() => setChoice("close")} /> Close it — nothing more comes on this line
      </label>
      <FormField label="Reason" required>
        <input type="text" name={`closeReason${line.id}`} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <div className="row">
        <ActButton
          label="Close the balance"
          kind="primary"
          run={() =>
            api<{ closed: string; orderStatus: string }>("POST", `/purchase-orders/${orderId}/lines/${line.id}/close-balance`, { reason, choice, version }).then(async (r) => {
              setOpen(false);
              await onDone(
                `Line ${line.lineNo}: ${r.closed} ${line.unitWord} ${choice === "return" ? "sent back to the requisition" : "closed"}.${r.orderStatus === "received" ? " Nothing else is open: the order is Received." : ""}`,
              );
            })
          }
        />
        <button type="button" className="link-button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function RevisionView({ id, revision }: { id: number; revision: number }) {
  const [snap, setSnap] = useState<{
    snapshot: {
      lines: Record<string, string>[];
      totals: Record<string, string | null>;
      deliveryDate: string;
    };
    reason: string;
  } | null>(null);
  useEffect(() => {
    api<{ revision: typeof snap }>(
      "GET",
      `/purchase-orders/${id}/revisions/${revision}`,
    )
      .then((r) => setSnap(r.revision))
      .catch(() => setSnap(null));
  }, [id, revision]);
  if (!snap) return <p className="muted">Loading…</p>;
  return (
    <div className="revision-view" aria-label={`Rev ${revision}`}>
      <table className="list">
        <thead>
          <tr>
            <th>#</th>
            <th>Product</th>
            <th>Quantity</th>
            <th>Rate</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {snap.snapshot.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.lineNo}</td>
              <td>{l.product}</td>
              <td>
                {trimmed(l.quantity)} {l.unit}
              </td>
              <td>{l.rate ? rupees(l.rate) : "—"}</td>
              <td>{l.amount ? rupees(l.amount) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        Total{" "}
        {snap.snapshot.totals.grandTotal
          ? rupees(snap.snapshot.totals.grandTotal)
          : "—"}{" "}
        · delivery {dayText(snap.snapshot.deliveryDate)}
      </p>
    </div>
  );
}

export function PurchaseOrderViewScreen({ id }: { id: number }) {
  const [data, setData] = useState<OrderView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [shown, setShown] = useState<number | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api("GET", `/purchase-orders/${id}`));
      setHistoryKey((n) => n + 1);
    } catch (err) {
      setProblem(message(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const done = async (t: string) => {
    setNotice(t);
    await load();
  };
  if (!data) return <Problem message={problem ?? "Loading…"} />;
  const o = data.order;
  const money = data.may.money;
  return (
    <div className="view">
      <div className="view-head card card-wide">
        <div>
          <div className="small muted">
            <a
              href="/purchase-orders"
              onClick={(e) => (
                e.preventDefault(),
                navigate("/purchase-orders")
              )}
            >
              Purchase orders
            </a>
          </div>
          <h2>
            {o.number ? (
              <code>{o.number}</code>
            ) : o.draftNumber ? (
              <>
                Draft purchase order <code>{o.draftNumber}</code>
              </>
            ) : (
              "Draft purchase order"
            )}
            {o.revision ? ` Rev ${o.revision}` : ""}
          </h2>
          {o.number && o.draftNumber ? (
            <div className="small">
              Against draft <code>{o.draftNumber}</code>
            </div>
          ) : null}
          <div>
            <Badge kind={STATUS_KIND[o.status] ?? "plain"}>
              {o.statusLabel}
            </Badge>{" "}
            {o.approval === "pending" ? (
              <Badge kind="warn">{o.approvalLabel}</Badge>
            ) : null}
            {o.approval === "approved" ? (
              <Badge kind="ok">Approved by {String(o.approvedBy)}</Badge>
            ) : null}{" "}
            <span className="small muted">
              {o.vendor} · {String(o.gstKind)}
            </span>
            {o.vendorUnregistered ? (
              <>
                {" "}
                <Badge kind="plain">Unregistered</Badge>
              </>
            ) : null}
          </div>
          {o.statusReason ? (
            <div className="small">
              Reason: {String(o.statusReason)}
              {o.shortCloseChoice === "return"
                ? " — balance back to the requisition"
                : o.shortCloseChoice === "close"
                  ? " — balance closed"
                  : ""}
            </div>
          ) : null}
          {o.revisionReason ? (
            <div className="small">
              Rev {o.revision}: {String(o.revisionReason)}
            </div>
          ) : null}
        </div>
        <div className="view-actions">
          {data.may.edit ? (
            <button
              type="button"
              className="secondary"
              onClick={() => navigate(`/purchase-orders/${id}/edit`)}
            >
              Change
            </button>
          ) : null}
          {data.may.confirm ? (
            <ActButton
              label="Confirm"
              kind="primary"
              run={() =>
                api<{ number: string; approval: string }>(
                  "POST",
                  `/purchase-orders/${id}/confirm`,
                  { version: o.version },
                ).then((r) =>
                  done(
                    r.approval === "pending"
                      ? `Confirmed as ${r.number}. It is above the Owner’s limit: an Owner approves it before it can be sent.`
                      : r.approval === "approved"
                        ? `Confirmed as ${r.number}. As an Owner, your Confirm also approves it: it can be sent now. This is in the History.`
                        : `Confirmed as ${r.number}. It can be sent now.`,
                  ),
                )
              }
            />
          ) : null}
          {data.may.approve ? (
            <ActButton
              label="Approve"
              kind="primary"
              run={() =>
                api("POST", `/purchase-orders/${id}/approve`, {
                  version: o.version,
                }).then(() => done("Approved. Purchase can send it now."))
              }
            />
          ) : null}
          {data.may.pdf ? (
            <a
              className="button-link"
              href={`/purchase-orders/${id}/order.pdf`}
            >
              Download PDF
            </a>
          ) : null}
          {data.may.draftPdf ? (
            <a
              className="button-link"
              href={`/purchase-orders/${id}/order.pdf`}
            >
              Download draft PDF
            </a>
          ) : null}
          {data.may.sendDraft ? (
            <SendBox order={o} onDone={done} draft />
          ) : null}
          {data.may.send ? <SendBox order={o} onDone={done} /> : null}
          {data.may.revise ? (
            <button
              type="button"
              className="secondary"
              onClick={() => navigate(`/purchase-orders/${id}/revise`)}
            >
              Revise
            </button>
          ) : null}
          {data.may.shortClose ? <ShortCloseBox id={id} onDone={done} /> : null}
          {data.may.repeat ? (
            <ActButton
              label="Repeat order"
              run={() =>
                api<{ id: number }>(
                  "POST",
                  `/purchase-orders/${id}/repeat`,
                  {},
                ).then((r) => navigate(`/purchase-orders/${r.id}`))
              }
            />
          ) : null}
          {data.may.cancel ? (
            <ReasonAction
              label="Cancel the order"
              placeholder="Why is it cancelled?"
              kind="danger"
              onConfirm={(reason) =>
                api("POST", `/purchase-orders/${id}/cancel`, { reason }).then(
                  () =>
                    done("Cancelled. The order and its number stay on record."),
                )
              }
            />
          ) : null}
        </div>
      </div>
      {notice ? <Notice>{notice}</Notice> : null}
      {o.status === "draft" && o.aboveLimit && o.ownerConfirmApproves ? (
        <div className="notice" role="note" aria-label="Owner's own order">
          This order is above the Owner’s limit. As an Owner, your Confirm also
          approves it — no separate Approve step. It is recorded in the
          History.
        </div>
      ) : null}
      {o.status === "draft" && o.confirmProblems.length ? (
        <div
          className="notice notice-warn"
          role="status"
          aria-label="Before it can be confirmed"
        >
          <strong>Before it can be confirmed:</strong>
          <ul>
            {o.confirmProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {o.approval === "pending" ? (
        <Notice>
          This order’s total {o.grandTotal ? rupees(o.grandTotal) : ""} is above
          the Owner’s limit of {rupees(o.approvalLimit)}: it cannot be sent
          until an Owner approves exactly this version.
        </Notice>
      ) : null}
      <Card title="Order" wide>
        <Facts>
          <Fact label={"Vendor"}>
            {o.vendor} ({String(o.vendorCode)}) · {String(o.vendorGstin ?? "")}{" "}
            · {String(o.vendorState)}
          </Fact>
          <Fact label={"Order date"}>{dayText(String(o.poDate))}</Fact>
          <Fact label={"Delivery"}>
            {dayText(String(o.deliveryDate))}
            {o.deliveryLateReason ? ` — ${String(o.deliveryLateReason)}` : ""}
          </Fact>
          <Fact label={"Payment"}>
            {Number(o.paymentDays) === 0
              ? "On delivery"
              : `${String(o.paymentDays)} days`}
          </Fact>
          <Fact label={"Freight"}>{String(o.freightLabel)}</Fact>
          <Fact label={"MTC"}>{o.mtcRequired ? "Required" : "Not asked"}</Fact>
          {o.note ? (
            <>
              <Fact label={"Terms"}>{String(o.note)}</Fact>
            </>
          ) : null}
          {o.confirmedBy ? (
            <>
              <Fact label={"Confirmed"}>
                {when(String(o.confirmedAt))} by {String(o.confirmedBy)}
              </Fact>
            </>
          ) : null}
          {o.repeatOfNumber ? (
            <>
              <Fact label={"Repeat of"}>{String(o.repeatOfNumber)}</Fact>
            </>
          ) : null}
        </Facts>
      </Card>
      <Card title="Lines" wide>
        <table className="list lines-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Product</th>
              <th>HSN</th>
              <th>Quantity</th>
              <th>Approx. kg</th>
              {money ? <th>Rate</th> : null}
              <th>GST</th>
              {money ? <th>Value</th> : null}
              <th>Received</th>
              <th>Requisition</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.lineNo}</td>
                <td>{l.product}</td>
                <td>
                  <code>{l.hsn}</code>
                </td>
                <td>
                  {l.quantityText} {l.unitWord}
                  {l.lengthMm && (l.unitWord === "pcs" || l.unitWord === "bars")
                    ? ` × ${l.lengthMm} mm`
                    : ""}
                </td>
                <td>{l.weightKg ?? <Badge kind="missing">no weight</Badge>}</td>
                {money ? (
                  <td>
                    {l.rate ? (
                      `${rupees(l.rate)} ${l.basisWord?.replace("₹ ", "") ?? ""}`
                    ) : (
                      <Badge kind="missing">no rate</Badge>
                    )}
                  </td>
                ) : null}
                <td>{l.gstRate && !o.noGst ? `${trimmed(l.gstRate)}%` : "—"}</td>
                {money ? (
                  <td className="num">{l.amount ? rupees(l.amount) : "—"}</td>
                ) : null}
                <td>
                  {l.received === "0" ? "—" : l.received}
                  {l.returned !== "0" && !l.closeChoice ? (
                    <div className="small muted">
                      {l.returned} back to the requisition
                    </div>
                  ) : null}
                  {l.closeChoice ? (
                    <div className="small">
                      <Badge kind="off">Balance closed</Badge> {l.closed} {l.closeChoice === "return" ? "back to the requisition" : "closed"} by {l.closedBy}: {l.closeReason}
                    </div>
                  ) : l.received !== "0" && l.balance !== "0" ? (
                    <div className="small muted">{l.balance} still to come</div>
                  ) : null}
                  {l.mayCloseBalance ? <CloseBalanceBox orderId={id} version={String(o.version)} line={l} onDone={done} /> : null}
                </td>
                <td className="small">
                  {l.requisitionId ? (
                    <a
                      href={`/requisitions/${l.requisitionId}`}
                      onClick={(e) => (
                        e.preventDefault(),
                        navigate(`/requisitions/${l.requisitionId}`)
                      )}
                    >
                      {l.requisitionNumber} line {l.requisitionLineNo}
                    </a>
                  ) : (
                    "Direct"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {money ? (
          <dl className="facts totals" aria-label="Totals">
            <Fact label={o.noGst ? "Value" : "Value before GST"}>{rupees(String(o.taxable))}</Fact>
            {o.noGst ? (
              <Fact label={"GST"}>{NO_GST}</Fact>
            ) : o.interState ? (
              <>
                <Fact label={"IGST"}>{rupees(String(o.igst))}</Fact>
              </>
            ) : (
              <>
                <Fact label={"CGST"}>{rupees(String(o.cgst))}</Fact>
                <Fact label={"SGST"}>{rupees(String(o.sgst))}</Fact>
              </>
            )}
            <Fact label={"Round-off"}>{signed(String(o.roundOff))}</Fact>
            <Fact label={"Total"}>
              <strong>{rupees(String(o.grandTotal))}</strong>
            </Fact>
          </dl>
        ) : (
          <p className="small muted">
            Rates and values are shown to those who may see purchase rates.
          </p>
        )}
      </Card>
      {data.sends.length ? (
        <Card title="Sent to the vendor" wide>
          <ul className="status-list">
            {data.sends.map((s) => (
              <li key={s.id}>
                {s.draft ? (
                  <>
                    <Badge kind="plain">Draft</Badge>{" "}
                  </>
                ) : null}
                {s.viaLabel}, {when(s.sentAt)} — recorded by {s.recordedBy}
                {s.revision ? ` (Rev ${s.revision})` : ""}
                {s.note ? `: ${s.note}` : ""}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {data.revisions.length ? (
        <Card title="Earlier versions" wide>
          <ul className="status-list">
            {data.revisions.map((r) => (
              <li key={r.revision}>
                <button
                  type="button"
                  className="link-button"
                  onClick={() =>
                    setShown(shown === r.revision ? null : r.revision)
                  }
                >
                  {r.revision === 0
                    ? "Original order (Rev 0)"
                    : `Rev ${r.revision}`}
                </button>{" "}
                {r.grandTotal ? `total ${rupees(r.grandTotal)}, ` : ""}replaced{" "}
                {when(r.revisedAt)} by {r.revisedBy}: {r.reason}
                {shown === r.revision ? (
                  <RevisionView id={id} revision={r.revision} />
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {data.may.history ? (
        <Card title="History" wide>
          <History
            key={historyKey}
            endpoint={`/purchase-orders/${id}/history`}
          />
        </Card>
      ) : null}
    </div>
  );
}

// ---------- purchase settings (O04, O14) ----------

export function PurchaseSettingsScreen() {
  const [data, setData] = useState<{
    settings: {
      approvalLimit: string;
      staffPct: string;
      ownerPct: string | null;
      tolerancePct: string;
      calcTolerancePct: string;
      weightLimitPct: string;
      updatedBy: string | null;
      updatedAt: string | null;
    };
    may: { edit: boolean; history: boolean };
  } | null>(null);
  const [form, setForm] = useState({
    approvalLimit: "",
    staffPct: "",
    ownerPct: "",
    tolerancePct: "",
    calcTolerancePct: "",
    weightLimitPct: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const load = useCallback(async (live: () => boolean = () => true) => {
    const r = await api<NonNullable<typeof data>>("GET", "/purchase-settings");
    if (!live()) return; // a late answer never overwrites what is being typed
    setData(r);
    setForm({
      approvalLimit: trimmed(r.settings.approvalLimit),
      staffPct: trimmed(r.settings.staffPct),
      ownerPct: trimmed(r.settings.ownerPct),
      tolerancePct: trimmed(r.settings.tolerancePct),
      calcTolerancePct: trimmed(r.settings.calcTolerancePct),
      weightLimitPct: trimmed(r.settings.weightLimitPct),
    });
    setKey((n) => n + 1);
  }, []);
  useEffect(() => {
    let on = true;
    load(() => on).catch((err) => on && setProblem(message(err)));
    return () => {
      on = false;
    };
  }, [load]);
  if (!data) return <Problem message={problem ?? "Loading…"} />;
  const s = data.settings;
  return (
    <>
      <Card title="Approval of large orders" wide>
        <p>
          An order whose total, with GST, is above this amount waits for an
          Owner’s approval before it can be sent. Below it, Purchase confirms
          and sends on its own.
        </p>
        <FormField label="Approval limit (₹)" error={errors.approvalLimit}>
          <input
            name="approvalLimit"
            inputMode="decimal"
            disabled={!data.may.edit}
            value={form.approvalLimit}
            onChange={(e) =>
              setForm({ ...form, approvalLimit: e.target.value })
            }
          />
        </FormField>
      </Card>
      <Card title="Weight checks at receipt" wide>
        <p>
          Every GRN line is weighed here and checked twice: against the
          vendor’s weight (check A) and against the weight calculated from
          the bars as measured (check B). Within both tolerances it posts
          normally. Above a tolerance, up to the upper limit, Stores posts it
          with a reason and the weighbridge photo, and an Owner is told at
          once. Above the upper limit it waits for an Owner’s approval.
        </p>
        <Fields>
          <FormField
            label="Tolerance A — against the vendor’s weight (%)"
            error={errors.tolerancePct}
            hint="Example: 2 — 500 kg on the challan, 515 kg weighed (3%) needs a reason"
          >
            <input
              name="tolerancePct"
              inputMode="decimal"
              disabled={!data.may.edit}
              value={form.tolerancePct}
              onChange={(e) => setForm({ ...form, tolerancePct: e.target.value })}
            />
          </FormField>
          <FormField
            label="Tolerance B — against the calculated weight (%)"
            error={errors.calcTolerancePct}
          >
            <input
              name="calcTolerancePct"
              inputMode="decimal"
              disabled={!data.may.edit}
              value={form.calcTolerancePct}
              onChange={(e) => setForm({ ...form, calcTolerancePct: e.target.value })}
            />
          </FormField>
          <FormField
            label="Upper limit — above it an Owner approves (%)"
            error={errors.weightLimitPct}
            hint="Never below a tolerance. Example: 5 — 530 kg weighed for 500 kg (6%) waits for an Owner"
          >
            <input
              name="weightLimitPct"
              inputMode="decimal"
              disabled={!data.may.edit}
              value={form.weightLimitPct}
              onChange={(e) => setForm({ ...form, weightLimitPct: e.target.value })}
            />
          </FormField>
        </Fields>
      </Card>
      <Card title="Receiving more than ordered" wide>
        <p>
          Used by the goods receipt (GRN). Example: ordered 500
          kg; 520 kg arrive (4% extra) — Purchase or an Owner may accept; 540 kg
          (8%) — only an Owner.
        </p>
        <Fields>
          <FormField
            label="Purchase or an Owner may accept up to (%)"
            error={errors.staffPct}
          >
            <input
              name="staffPct"
              inputMode="decimal"
              disabled={!data.may.edit}
              value={form.staffPct}
              onChange={(e) => setForm({ ...form, staffPct: e.target.value })}
            />
          </FormField>
          <FormField
            label="Above that, only an Owner, up to (%)"
            error={errors.ownerPct}
            hint="Empty: an Owner may accept any extra"
          >
            <input
              name="ownerPct"
              inputMode="decimal"
              disabled={!data.may.edit}
              value={form.ownerPct}
              onChange={(e) => setForm({ ...form, ownerPct: e.target.value })}
            />
          </FormField>
        </Fields>
        {s.updatedBy ? (
          <p className="small muted">
            Last set by {s.updatedBy}
            {s.updatedAt ? `, ${when(s.updatedAt)}` : ""}.
          </p>
        ) : (
          <p className="small muted">
            These are example values until an Owner sets them.
          </p>
        )}
        {data.may.edit ? (
          <ActButton
            label="Save the purchase settings"
            kind="primary"
            run={async () => {
              setErrors({});
              try {
                await api("PUT", "/purchase-settings", form);
                setNotice("Saved. The change is in the History.");
                await load();
              } catch (err) {
                if (err instanceof ApiError) setErrors(err.fields);
                throw err;
              }
            }}
          />
        ) : (
          <p className="small muted">
            Only an Owner changes these (company settings).
          </p>
        )}
        {notice ? <Notice>{notice}</Notice> : null}
      </Card>
      <HolidayList />
      {data.may.history ? (
        <Card title="History" wide>
          <History key={key} endpoint="/purchase-settings/history" />
        </Card>
      ) : null}
    </>
  );
}

/** O06 (owner, 12 Nov 2026): public holidays kept by the Owners; "next working day" skips Sundays and these days. */
function HolidayList() {
  const [data, setData] = useState<{
    holidays: {
      id: number;
      date: string;
      name: string;
      isActive: boolean;
      statusReason: string | null;
      addedBy: string | null;
    }[];
    may: { edit: boolean };
  } | null>(null);
  const [form, setForm] = useState({ date: "", name: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    setData(await api("GET", "/purchase-settings/holidays"));
  }, []);
  useEffect(() => {
    load().catch((err) => setProblem(message(err)));
  }, [load]);
  if (!data) return <Problem message={problem ?? "Loading…"} />;
  return (
    <Card title="Holidays" wide>
      <p>
        The delivery date of a new purchase order starts at the next working
        day: Sundays and the holidays below are skipped.
      </p>
      {data.holidays.length ? (
        <table className="list" aria-label="Holidays">
          <thead>
            <tr>
              <th>Date</th>
              <th>Holiday</th>
              <th>Added by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.holidays.map((h) => (
              <tr key={h.id}>
                <td>{dayText(h.date)}</td>
                <td>
                  {h.name}{" "}
                  {h.isActive ? null : <Badge kind="off">Removed</Badge>}
                  {h.statusReason ? (
                    <span className="muted"> — {h.statusReason}</span>
                  ) : null}
                </td>
                <td>{h.addedBy ?? "—"}</td>
                <td>
                  {data.may.edit && h.isActive ? (
                    <ReasonAction
                      label="Remove"
                      placeholder="Why is it no longer a holiday?"
                      onConfirm={(reason) =>
                        api(
                          "POST",
                          `/purchase-settings/holidays/${h.id}/deactivate`,
                          { reason },
                        ).then(async () => {
                          setNotice(
                            `${h.name} removed from the holiday list. The change is in the History.`,
                          );
                          await load();
                        })
                      }
                    />
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No holidays yet: only Sundays are skipped.</p>
      )}
      {data.may.edit ? (
        <>
          <Fields>
            <FormField label="Date" error={errors.date}>
              <input
                type="date"
                name="holidayDate"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </FormField>
            <FormField label="Holiday" error={errors.name}>
              <input
                name="holidayName"
                placeholder="e.g. Diwali"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </FormField>
          </Fields>
          <ActButton
            label="Add the holiday"
            run={async () => {
              setErrors({});
              try {
                await api("POST", "/purchase-settings/holidays", form);
                setNotice(
                  `${form.name} added. New purchase orders skip that day.`,
                );
                setForm({ date: "", name: "" });
                await load();
              } catch (err) {
                if (err instanceof ApiError) setErrors(err.fields);
                throw err;
              }
            }}
          />
        </>
      ) : (
        <p className="small muted">
          Only an Owner keeps the holiday list (company settings).
        </p>
      )}
      {notice ? <Notice>{notice}</Notice> : null}
    </Card>
  );
}
