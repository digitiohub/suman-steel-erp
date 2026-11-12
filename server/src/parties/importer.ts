// Import customers and vendors (C16, V12) from our Excel template, from
// Tally's ledger list exported to Excel, or from Tally's XML export.
//
//   read   → the file's columns and a proposed mapping (shown on screen)
//   check  → every row through exactly the same rules as the forms; nothing saved
//   commit → the ready rows in one transaction (all or none), as one import batch
//
// Files are read in memory and never written to disk. Formulas are read as
// their values. Re-importing the same file reports "already exists".

import ExcelJS from 'exceljs';
import { XMLParser } from 'fast-xml-parser';
import { FlowError } from '../auth/flows.js';
import type { Db } from '../db.js';
import { dbRefusalMessage, loadStates, ruleContext, tallyLedgerOwner, type State } from './common.js';
import { insertCustomer, insertPlant, nextSiteNo, type Ctx } from './customers.js';
import { addSheet, workbookBuffer } from './excel.js';
import { activeNames, countryCodeOf, entriesOf, entryByName, LIST_WORDS, nameKey, USE_WORDS, type ListKind, type Lookups } from './lists.js';
import { checkCustomer, checkVendor, clean, MAX_PLANTS, normaliseGstin, type Customer, type CustomerInput, type FieldErrors, type Plant, type RuleContext, type Vendor, type VendorInput } from './rules.js';
import { similarNote, similarParties } from './identity.js';
import { insertVendor } from './vendors.js';

export type Kind = 'customer' | 'vendor';
export type Source = 'excel' | 'tally_excel' | 'tally_xml';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const EXAMPLE_MARK = 'DELETE THIS ROW';

export interface FieldDef {
  key: string;
  label: string;
  required: boolean;
  help: string;
  example: string;
  synonyms: string[];
  /** Only in Tally files, not in our template. */
  tallyOnly?: boolean;
}

const common = {
  unregistered: { key: 'unregistered', label: 'Unregistered (Yes/No)', required: false, help: 'Yes if the party has no GSTIN. Leave empty or No when a GSTIN is given.', example: 'No', synonyms: ['unregistered', 'registration type', 'gst registration type', 'gstregistrationtype', 'type of registration'] },
  gstin: { key: 'gstin', label: 'GSTIN', required: false, help: '15 characters. Required unless Unregistered is Yes. The state and PAN are taken from it, and its check digit is checked.', example: '27AAPCP9001K1Z0', synonyms: ['gstin', 'gstin/uin', 'gstinuin', 'gst no', 'gst number', 'gstin no', 'partygstin', 'gst'] },
  state: { key: 'state', label: 'State (for unregistered)', required: false, help: 'Only for an unregistered party: the state name, for example Maharashtra.', example: '', synonyms: ['state', 'state name', 'ledstatename', 'statename'] },
  line1: { key: 'line1', label: 'Address line 1', required: true, help: 'Building, plot or street.', example: 'Plot T-21, MIDC Bhosari', synonyms: ['address', 'address 1', 'address line 1', 'address1', 'billing address', 'billing address line 1', 'addr1'] },
  line2: { key: 'line2', label: 'Address line 2', required: false, help: 'Area or landmark (optional).', example: 'Near Telco Road', synonyms: ['address 2', 'address line 2', 'address2', 'billing address line 2', 'addr2'] },
  city: { key: 'city', label: 'City', required: true, help: 'Town or city.', example: 'Pune', synonyms: ['city', 'town', 'place', 'billing city'] },
  pincode: { key: 'pincode', label: 'PIN code', required: true, help: '6 digits. For an overseas customer: the postal code, if the country has one (optional).', example: '411026', synonyms: ['pincode', 'pin code', 'pin', 'postal code', 'zip', 'billing pin code'] },
  contactName: { key: 'contactName', label: 'Contact person', required: false, help: 'Name of the person to talk to. Needed when a mobile or email is given.', example: 'Anil Kulkarni', synonyms: ['contact person', 'contact', 'contact name', 'ledgercontact'] },
  designation: { key: 'designation', label: 'Contact designation', required: false, help: 'Optional. One of the contact designations on the Lists screen (see the Lists sheet), for example Purchase.', example: 'Purchase', synonyms: ['designation', 'contact designation', 'post', 'role'] },
  mobile: { key: 'mobile', label: 'Mobile', required: false, help: '10 digits, starting 6, 7, 8 or 9. Needed when a contact person is given, unless there is an email.', example: '9000000001', synonyms: ['mobile', 'mobile no', 'mobile number', 'phone', 'phone no', 'telephone', 'ledgermobile', 'contact number'] },
  whatsapp: { key: 'whatsapp', label: 'WhatsApp (if not the mobile)', required: false, help: 'Leave empty when the WhatsApp number is the mobile (as the form’s “Same as mobile” tick). Otherwise 10 digits.', example: '', synonyms: ['whatsapp', 'whatsapp number', 'whatsapp no'] },
  email: { key: 'email', label: 'Email', required: false, help: 'Optional.', example: 'purchase@example.test', synonyms: ['email', 'e-mail', 'email id', 'e mail', 'mail'] },
  tallyLedger: { key: 'tallyLedger', label: 'Tally ledger name', required: false, help: 'The ledger name exactly as in Tally, so every voucher is linked to it (C14). Optional.', example: '', synonyms: ['tally ledger', 'tally ledger name', 'ledger name in tally'] },
  group: { key: 'group', label: 'Tally group', required: false, help: 'In Tally files only: rows not under Sundry Debtors / Sundry Creditors are skipped.', example: '', synonyms: ['group', 'under', 'parent', 'tally group'], tallyOnly: true },
} satisfies Record<string, FieldDef>;

export const FIELDS: Record<Kind, FieldDef[]> = {
  customer: [
    { key: 'name', label: 'Customer name', required: true, help: 'The registered name, as on the GST certificate.', example: `${EXAMPLE_MARK} — DEMO Example Dies Pvt Ltd`, synonyms: ['customer name', 'name', 'particulars', 'ledger name', 'party name', 'customer', 'ledger'] },
    common.group,
    common.unregistered,
    common.gstin,
    common.state,
    { key: 'overseas', label: 'Overseas / export (Yes/No)', required: false, help: 'Yes for a customer abroad (export): no GSTIN, no PAN; give the Country. Leave empty or No for a customer in India.', example: 'No', synonyms: ['overseas', 'export', 'overseas customer', 'export customer'] },
    { key: 'country', label: 'Country (overseas only)', required: false, help: 'Only for an overseas customer: the country’s name, for example United Arab Emirates.', example: '', synonyms: ['country', 'country name', 'countryname', 'ledcountryname'] },
    { key: 'category', label: 'Customer category', required: false, help: 'Optional. One of the customer categories on the Lists screen (see the Lists sheet).', example: 'Die & Mould maker', synonyms: ['category', 'customer category', 'segment', 'industry'] },
    { key: 'salesPerson', label: 'Sales person', required: false, help: 'Optional. The full name of an active ERP user (see the Lists sheet).', example: '', synonyms: ['sales person', 'salesperson', 'sales executive', 'sales man', 'salesman'] },
    { key: 'plant', label: 'Plant name', required: false, help: 'The plant’s name heading, for example “Pune Precision Dies — Bhosari Plant”. Several rows with the same GSTIN and different plant names make one customer with several plants. Empty: the customer name is used.', example: 'DEMO Example Dies — Bhosari Plant', synonyms: ['plant', 'plant name', 'site', 'branch'] },
    common.line1,
    common.line2,
    common.city,
    common.pincode,
    { key: 'deliveryLine1', label: 'Delivery address line 1', required: false, help: 'Leave the four delivery columns empty when goods go to the billing address.', example: '', synonyms: ['delivery address', 'delivery address line 1', 'shipping address', 'ship to address'] },
    { key: 'deliveryLine2', label: 'Delivery address line 2', required: false, help: 'Optional.', example: '', synonyms: ['delivery address line 2', 'shipping address 2'] },
    { key: 'deliveryCity', label: 'Delivery city', required: false, help: 'Needed when a delivery address is given.', example: '', synonyms: ['delivery city', 'shipping city'] },
    { key: 'deliveryPincode', label: 'Delivery PIN code', required: false, help: 'Needed when a delivery address in India is given. Abroad: the postal code, if any.', example: '', synonyms: ['delivery pin code', 'delivery pincode', 'shipping pin code'] },
    { key: 'deliveryState', label: 'Delivery state', required: false, help: 'Optional: the state of a delivery address in India, when it is not the customer’s own. For an overseas customer with a consignee in India, write the Indian state here and India under Delivery country.', example: '', synonyms: ['delivery state', 'shipping state'] },
    { key: 'deliveryCountry', label: 'Delivery country (overseas only)', required: false, help: 'Only for an overseas customer: empty = the customer’s country; “India” for a consignee in India (then give the Delivery state and a 6-digit Delivery PIN code); or another country.', example: '', synonyms: ['delivery country', 'shipping country'] },
    common.contactName,
    common.designation,
    common.mobile,
    common.whatsapp,
    common.email,
    { key: 'forInvoice', label: 'Invoice & DC contact (Yes/No)', required: false, help: 'Yes when invoices and delivery challans go to this contact person (step 2r1). The person may be ticked for both columns, one, or neither.', example: 'Yes', synonyms: ['invoice & dc contact', 'invoice and dc contact', 'invoice contact', 'dc contact'] },
    { key: 'forOutstanding', label: 'Outstanding & Ledger contact (Yes/No)', required: false, help: 'Yes when outstanding reminders and the ledger go to this contact person.', example: 'No', synonyms: ['outstanding & ledger contact', 'outstanding and ledger contact', 'outstanding contact', 'ledger contact', 'accounts contact'] },
    { key: 'creditDays', label: 'Credit days (or Advance)', required: true, help: 'A number from 1 to 365, or the word Advance for customers who pay before delivery (C10).', example: '30', synonyms: ['credit days', 'credit period', 'billcreditperiod', 'default credit period', 'payment terms', 'days'] },
    { key: 'creditLimit', label: 'Credit limit (₹)', required: false, help: 'Amount in rupees, for example 300000. Needed before the first order (C09). “No limit” can be set by an Owner only.', example: '300000', synonyms: ['credit limit', 'creditlimit', 'limit'] },
    common.tallyLedger,
  ],
  vendor: [
    { key: 'name', label: 'Vendor name', required: true, help: 'The registered name, as on the GST certificate.', example: `${EXAMPLE_MARK} — DEMO Example Steel Mills`, synonyms: ['vendor name', 'name', 'particulars', 'ledger name', 'party name', 'supplier', 'vendor', 'ledger'] },
    common.group,
    { key: 'types', label: 'Types', required: true, help: 'One or more vendor types from the Lists screen (see the Lists sheet), separated by commas, for example “Supplier, Transporter” (V05).', example: 'Supplier', synonyms: ['types', 'type', 'vendor type', 'category'] },
    common.unregistered,
    common.gstin,
    common.state,
    { key: 'overseas', label: 'Overseas / import (Yes/No)', required: false, help: 'Yes for a vendor abroad (you import from it): no GSTIN, no PAN; give the Country. Leave empty or No for a vendor in India.', example: 'No', synonyms: ['overseas', 'import', 'overseas vendor', 'foreign vendor'] },
    { key: 'country', label: 'Country (overseas only)', required: false, help: 'Only for an overseas vendor: the country’s name, for example Sweden.', example: '', synonyms: ['country', 'country name', 'countryname', 'ledcountryname'] },
    { key: 'pan', label: 'PAN (unregistered only)', required: false, help: 'Optional, only for an unregistered vendor. For a registered vendor the PAN comes from the GSTIN.', example: '', synonyms: ['pan', 'pan no', 'income tax number', 'incometaxnumber', 'it pan'] },
    { ...common.line1, required: false, help: 'Optional. When an address is given, line 1, city and PIN code are all needed.' },
    common.line2,
    { ...common.city, required: false, help: 'Needed when an address is given.' },
    { ...common.pincode, required: false, help: 'Needed when an address is given.' },
    common.contactName,
    common.designation,
    common.mobile,
    common.whatsapp,
    common.email,
    { key: 'forPurchaseOrders', label: 'Purchase orders contact (Yes/No)', required: false, help: 'Yes when purchase orders go to this contact person (owner, 13 Nov 2026). The person may be ticked for both columns, one, or neither.', example: 'Yes', synonyms: ['purchase orders contact', 'purchase order contact', 'po contact', 'orders contact'] },
    { key: 'forPayments', label: 'Payments & ledger contact (Yes/No)', required: false, help: 'Yes when payment advice and the ledger go to this contact person.', example: 'No', synonyms: ['payments & ledger contact', 'payments and ledger contact', 'payment contact', 'payments contact'] },
    { key: 'bankName', label: 'Bank name', required: false, help: 'Optional bank account (V08): bank name, branch, name on the account, account number and IFSC go together. An imported account always waits for an Owner’s approval before any payment.', example: '', synonyms: ['bank name', 'bank'] },
    { key: 'bankBranch', label: 'Bank branch', required: false, help: 'Needed with a bank account.', example: '', synonyms: ['bank branch', 'branch'] },
    { key: 'accountName', label: 'Name on the bank account', required: false, help: 'Needed with a bank account: as on the cancelled cheque.', example: '', synonyms: ['account name', 'name on account', 'account holder', 'beneficiary name'] },
    { key: 'accountNumber', label: 'Bank account number', required: false, help: 'Needed with a bank account: 9 to 18 digits. Format the Excel column as Text so no digit is lost.', example: '', synonyms: ['account number', 'account no', 'bank account number', 'a/c no', 'ac no'] },
    { key: 'ifsc', label: 'IFSC', required: false, help: 'Needed with a bank account: 11 characters, for example HDFC0001234.', example: '', synonyms: ['ifsc', 'ifsc code', 'ifsccode'] },
    { key: 'creditDays', label: 'Credit days', required: false, help: 'Days from the vendor’s invoice date to payment (V07). Empty means 0.', example: '30', synonyms: ['credit days', 'credit period', 'billcreditperiod', 'default credit period', 'payment terms', 'days'] },
    { key: 'msmeUdyam', label: 'Udyam number', required: false, help: 'For MSME vendors, for example UDYAM-MH-26-0000001. With it, give size and activity too (V11).', example: '', synonyms: ['udyam', 'udyam number', 'udyam no', 'msme number', 'msme no', 'udyam registration number'] },
    { key: 'msmeSize', label: 'MSME size (Micro/Small/Medium)', required: false, help: 'Micro, Small or Medium.', example: '', synonyms: ['msme size', 'size', 'enterprise type', 'msme type'] },
    { key: 'msmeActivity', label: 'MSME activity (Manufacturing/Services/Trading)', required: false, help: 'Manufacturing, Services or Trading. Information only (owner, 25 Oct 2026).', example: '', synonyms: ['msme activity', 'activity', 'major activity'] },
    common.tallyLedger,
  ],
};

export function fieldsFor(kind: Kind): FieldDef[] {
  return FIELDS[kind];
}

export function templateFields(kind: Kind): FieldDef[] {
  return FIELDS[kind].filter((f) => !f.tallyOnly);
}

// ---------- reading a file ----------

export interface SheetRow {
  rowNumber: number;
  cells: Record<string, string>;
}
export interface Sheet {
  source: Source;
  headers: string[];
  rows: SheetRow[];
}

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText((v as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue); // formulas: the value, never the formula
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');
    if ('text' in v) return String((v as ExcelJS.CellHyperlinkValue).text);
    if ('error' in v) return '';
    return '';
  }
  // A number cell is read by its shortest exact form (300000.1000000001 stays 300000.1000000001), and the
  // rules count its decimals on that text. Never rounded here: ₹300000.105 must be refused, not cut.
  if (typeof v === 'number') return String(v);
  return String(v).trim();
}

export async function readFile(fileName: string, data: Buffer, kind: Kind): Promise<Sheet> {
  const lower = fileName.toLowerCase();
  if (data.length === 0) throw new FlowError(400, 'The file is empty.');
  if (data.length > MAX_FILE_BYTES) throw new FlowError(400, 'The file is larger than 5 MB. Split it into smaller files.');
  if (lower.endsWith('.xlsx')) {
    if (data[0] !== 0x50 || data[1] !== 0x4b) throw new FlowError(400, 'This is not an Excel .xlsx file. In Excel, use Save As → “Excel Workbook (.xlsx)”.');
    return readExcel(data, kind);
  }
  if (lower.endsWith('.xml')) return readTallyXml(data);
  throw new FlowError(400, 'Only Excel (.xlsx) files and Tally XML (.xml) files can be imported.');
}

async function readExcel(data: Buffer, kind: Kind): Promise<Sheet> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new FlowError(400, 'This file could not be read as Excel. Open it in Excel and save it again as “Excel Workbook (.xlsx)”.');
  }
  const ws = wb.worksheets.find((w) => /customer|vendor|ledger/i.test(w.name) && !/how to/i.test(w.name)) ?? wb.worksheets[0];
  if (!ws) throw new FlowError(400, 'The Excel file has no sheet.');
  const known = new Set(FIELDS[kind].flatMap((f) => [norm(f.label), ...f.synonyms.map(norm)]));

  // Tally exports start with a few title lines; the header is the first row that names known columns.
  let headerRow = 0;
  for (let r = 1; r <= Math.min(ws.rowCount, 20) && !headerRow; r++) {
    const values = (ws.getRow(r).values as ExcelJS.CellValue[]).slice(1).map(cellText).filter(Boolean);
    if (values.filter((v) => known.has(norm(v))).length >= 2) headerRow = r;
  }
  if (!headerRow) throw new FlowError(400, 'No column headings were found in the first 20 rows. Use the blank template, or a Tally ledger list with headings such as Name and GSTIN.');

  const headerCells = ws.getRow(headerRow).values as ExcelJS.CellValue[];
  const headers: string[] = [];
  const colOf = new Map<number, string>();
  headerCells.forEach((v, col) => {
    const h = cellText(v);
    if (!h || col === 0) return;
    let name = h;
    for (let n = 2; headers.includes(name); n++) name = `${h} (${n})`;
    headers.push(name);
    colOf.set(col, name);
  });

  const rows: SheetRow[] = [];
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: Record<string, string> = {};
    let any = false;
    for (const [col, name] of colOf) {
      const t = cellText(row.getCell(col).value);
      cells[name] = t;
      if (t) any = true;
    }
    if (!any) continue;
    rows.push({ rowNumber: r, cells });
    if (rows.length > MAX_ROWS) throw new FlowError(400, `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`);
  }
  const first = headers[0] ? norm(headers[0]) : '';
  const source: Source = first === norm(FIELDS[kind][0]!.label) ? 'excel' : 'tally_excel';
  return { source, headers, rows };
}

const TALLY_HEADERS = ['Name', 'Group', 'GSTIN', 'Registration type', 'State', 'Country', 'Address 1', 'Address 2', 'Pincode', 'Mobile', 'Email', 'PAN', 'Credit period', 'Credit limit', 'Contact person'];

export function xmlText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) {
    for (let i = v.length - 1; i >= 0; i--) {
      const t = xmlText(v[i]);
      if (t) return t;
    }
    return '';
  }
  if (typeof v === 'object') return xmlText((v as Record<string, unknown>)['#text']);
  return String(v).trim();
}

function xmlList(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr.map((x) => xmlText(x)).filter(Boolean);
}

/** Every <tag> element anywhere in a parsed Tally XML document (LEDGER, STOCKITEM …). */
export function findTagged(node: unknown, tag: string, out: Record<string, unknown>[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) findTagged(n, tag, out);
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === tag) for (const l of Array.isArray(v) ? v : [v]) out.push(l as Record<string, unknown>);
    else findTagged(v, tag, out);
  }
}

function findLedgers(node: unknown, out: Record<string, unknown>[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) findLedgers(n, out);
    return;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'LEDGER') for (const l of Array.isArray(v) ? v : [v]) out.push(l as Record<string, unknown>);
    else findLedgers(v, out);
  }
}

/** A Tally XML export, parsed safely (UTF-16 or UTF-8; no entity declarations). */
export function parseTallyXml(data: Buffer, what: string): unknown {
  // Tally often writes XML as UTF-16 with a byte-order mark.
  let text: string;
  if (data[0] === 0xff && data[1] === 0xfe) text = data.subarray(2).toString('utf16le');
  else if (data[0] === 0xfe && data[1] === 0xff) text = Buffer.from(data.subarray(2)).swap16().toString('utf16le');
  else text = data.toString('utf8').replace(/^\uFEFF/, '');
  if (!/^\s*</.test(text)) throw new FlowError(400, `This is not an XML file. In Tally, export the ${what} as XML.`);
  // A Tally export never declares its own entities; refusing them keeps the parser safe.
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new FlowError(400, 'This XML file is not a Tally export (it declares its own entities).');
  try {
    return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, trimValues: true }).parse(text);
  } catch {
    throw new FlowError(400, `This XML file could not be read. Export the ${what} from Tally again.`);
  }
}

function readTallyXml(data: Buffer): Sheet {
  const doc = parseTallyXml(data, 'ledger list');
  const ledgers: Record<string, unknown>[] = [];
  findLedgers(doc, ledgers);
  if (ledgers.length === 0) throw new FlowError(400, 'No ledgers were found in this XML file. In Tally, export the list of ledgers (Sundry Debtors or Sundry Creditors).');
  if (ledgers.length > MAX_ROWS) throw new FlowError(400, `The file has more than ${MAX_ROWS} ledgers. Export one group at a time.`);
  const rows: SheetRow[] = ledgers.map((l, i) => {
    const mailing = (Array.isArray(l['LEDMAILINGDETAILS.LIST']) ? (l['LEDMAILINGDETAILS.LIST'] as unknown[]).at(-1) : l['LEDMAILINGDETAILS.LIST']) as Record<string, unknown> | undefined;
    const gst = (Array.isArray(l['LEDGSTREGDETAILS.LIST']) ? (l['LEDGSTREGDETAILS.LIST'] as unknown[]).at(-1) : l['LEDGSTREGDETAILS.LIST']) as Record<string, unknown> | undefined;
    const lang = l['LANGUAGENAME.LIST'] as Record<string, unknown> | undefined;
    const name = xmlText(l['@_NAME']) || xmlText(l.NAME) || xmlText((lang?.['NAME.LIST'] as Record<string, unknown> | undefined)?.NAME);
    const addressLines = xmlList((l['ADDRESS.LIST'] as Record<string, unknown> | undefined)?.ADDRESS);
    const mailLines = xmlList((mailing?.['ADDRESS.LIST'] as Record<string, unknown> | undefined)?.ADDRESS);
    const lines = addressLines.length ? addressLines : mailLines;
    return {
      rowNumber: i + 1,
      cells: {
        Name: name,
        Group: xmlText(l.PARENT),
        GSTIN: xmlText(l.PARTYGSTIN) || xmlText(gst?.GSTIN),
        'Registration type': xmlText(l.GSTREGISTRATIONTYPE) || xmlText(gst?.GSTREGISTRATIONTYPE),
        State: xmlText(l.LEDSTATENAME) || xmlText(l.STATENAME) || xmlText(mailing?.STATE) || xmlText(gst?.STATE),
        Country: xmlText(l.COUNTRYNAME) || xmlText(l.LEDCOUNTRYNAME) || xmlText(mailing?.COUNTRY),
        'Address 1': lines[0] ?? '',
        'Address 2': lines.slice(1).join(', '),
        Pincode: xmlText(l.PINCODE) || xmlText(mailing?.PINCODE),
        Mobile: xmlText(l.LEDGERMOBILE) || xmlText(l.LEDGERPHONE),
        Email: xmlText(l.EMAIL),
        PAN: xmlText(l.INCOMETAXNUMBER),
        'Credit period': xmlText(l.BILLCREDITPERIOD),
        'Credit limit': xmlText(l.CREDITLIMIT),
        'Contact person': xmlText(l.LEDGERCONTACT),
      },
    };
  });
  return { source: 'tally_xml', headers: TALLY_HEADERS, rows };
}

// ---------- mapping: which column feeds which field ----------

export type MappingEntry = { column: string } | { value: string } | null;
export type Mapping = Record<string, MappingEntry>;

export function proposeMapping(kind: Kind, sheet: Sheet): Mapping {
  const byNorm = new Map(sheet.headers.map((h) => [norm(h), h]));
  const used = new Set<string>();
  const mapping: Mapping = {};
  for (const f of FIELDS[kind]) {
    const candidates = [f.label, ...f.synonyms].map(norm);
    const hit = candidates.map((c) => byNorm.get(c)).find((h) => h && !used.has(h));
    mapping[f.key] = hit ? { column: hit } : null;
    if (hit) used.add(hit);
  }
  // In a Tally file the ledger's own name is the Tally ledger to link to (C14).
  if (sheet.source !== 'excel' && !mapping.tallyLedger && mapping.name && 'column' in mapping.name) mapping.tallyLedger = { column: mapping.name.column };
  return mapping;
}

export function cleanMapping(kind: Kind, sheet: Sheet, raw: unknown): Mapping {
  const out: Mapping = {};
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  for (const f of FIELDS[kind]) {
    const e = given[f.key] as Record<string, unknown> | null | undefined;
    if (e && typeof e.column === 'string' && sheet.headers.includes(e.column)) out[f.key] = { column: e.column };
    else if (e && typeof e.value === 'string' && e.value.trim() && e.value.length <= 200) out[f.key] = { value: e.value.trim() };
    else out[f.key] = null;
  }
  return out;
}

function valuesOf(kind: Kind, row: SheetRow, mapping: Mapping): Record<string, string> {
  const v: Record<string, string> = {};
  for (const f of FIELDS[kind]) {
    const m = mapping[f.key];
    v[f.key] = !m ? '' : 'column' in m ? clean(row.cells[m.column]) : clean(m.value);
  }
  return v;
}

// ---------- turning a row into form input ----------

// A value is changed on its way in only where Tally writes it its own way ("-500000.00 Dr", "30 Days",
// "Regular"); in our own template every value goes to the form's rules as written, so the import never
// accepts what the form would refuse.

/** Yes / No; Tally's GST registration types too, in a Tally file. undefined: not a yes or no. */
function yesNo(s: string, tally: boolean): boolean | null | undefined {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  if (['yes', 'y', 'true', '1'].includes(t) || (tally && ['unregistered', 'consumer', 'unknown'].includes(t))) return true;
  if (['no', 'n', 'false', '0'].includes(t) || (tally && ['regular', 'registered', 'composition'].includes(t))) return false;
  return undefined;
}

function stateCodeOf(s: string, states: State[]): string {
  const t = s.trim();
  if (!t) return '';
  if (/^\d{2}$/.test(t)) return t;
  const n = norm(t);
  return states.find((x) => norm(x.name) === n)?.code ?? `?${t}`;
}

function daysOf(s: string, tally: boolean): { advance: boolean; days: string } {
  const t = s.trim().toLowerCase();
  if (t === 'advance') return { advance: true, days: '' };
  // Tally writes the credit period as "30 Days".
  const m = tally ? /^(\d+)\s*(days?)?$/.exec(t) : null;
  return { advance: false, days: m ? m[1]! : s.trim() };
}

function limitOf(s: string, tally: boolean): { noLimit: boolean; limit: string } {
  const t = s.trim();
  if (/^no\s*limit$/i.test(t)) return { noLimit: true, limit: '' };
  // Tally writes a debit limit as a negative number ("-500000.00 Dr"); only a Tally file is turned round.
  return { noLimit: false, limit: tally ? t.replace(/\s*(dr|cr)$/i, '').replace(/^-/, '') : t };
}

/** A name from one of the editable lists → its id; -1 when the list has no such name (the rule then refuses it). */
function listId(l: Lookups, list: ListKind, name: string | undefined): number | null {
  const n = (name ?? '').trim();
  if (!n) return null;
  return entryByName(l, list, n)?.id ?? -1;
}

/** The ERP user with this full name; -1 when none or more than one have it. */
function userId(l: Lookups, name: string | undefined): number | null {
  const n = (name ?? '').trim();
  if (!n) return null;
  const hits = [...l.users.values()].filter((u) => nameKey(u.name) === nameKey(n));
  return hits.length === 1 ? hits[0]!.id : -1;
}

/** Overseas: Yes under Overseas; in a Tally file, also a country other than India. */
function isOverseas(v: Record<string, string>, l: Lookups, tally: boolean): boolean {
  if (yesNo(v.overseas ?? '', false)) return true;
  const country = (v.country ?? '').trim();
  return tally && Boolean(country) && countryCodeOf(l, country) !== 'IN';
}

function customerInput(v: Record<string, string>, states: State[], l: Lookups, tally: boolean): CustomerInput {
  const gstin = normaliseGstin(v.gstin);
  const unreg = yesNo(v.unregistered ?? '', tally);
  const overseas = isOverseas(v, l, tally);
  const days = daysOf(v.creditDays ?? '', tally);
  const lim = limitOf(v.creditLimit ?? '', tally);
  const deliveryCountry = (v.deliveryCountry ?? '').trim();
  const delivery = {
    line1: v.deliveryLine1,
    line2: v.deliveryLine2,
    city: v.deliveryCity,
    pincode: v.deliveryPincode,
    stateCode: (v.deliveryState ?? '').trim() ? stateCodeOf(v.deliveryState!, states) : null,
    countryCode: deliveryCountry ? (countryCodeOf(l, deliveryCountry) ?? `?${deliveryCountry}`) : null,
  };
  return {
    legalName: v.name,
    // A Tally export of a foreign party says "Unregistered" too: overseas decides.
    unregistered: overseas && tally ? false : (unreg ?? false),
    overseas,
    gstin: unreg || overseas ? (gstin || null) : gstin,
    stateCode: stateCodeOf(v.state ?? '', states),
    countryCode: overseas ? (countryCodeOf(l, v.country ?? '') ?? `?${v.country ?? ''}`) : null,
    categoryId: listId(l, 'customer_category', v.category),
    salesPersonId: userId(l, v.salesPerson),
    tallyLedger: null,
    plants: [
      {
        plantName: v.plant || v.name,
        creditBasis: v.creditDays ? (days.advance ? 'advance' : 'credit') : null,
        creditDays: days.advance ? null : days.days,
        creditLimit: lim.limit || null,
        noLimit: lim.noLimit,
        billing: { line1: v.line1, line2: v.line2, city: v.city, pincode: v.pincode },
        deliverySameAsBilling: !delivery.line1 && !delivery.city && !delivery.pincode,
        delivery,
        contact: contactOf(v, l, tally),
        tallyLedger: v.tallyLedger || null,
      },
    ],
  };
}

/**
 * A Tally ledger has a mobile but often no contact person: there the party's name is used. Our template asks
 * for the person. An empty WhatsApp column means "same as the mobile", as the form's tick (owner, 25 Oct 2026).
 */
function contactOf(v: Record<string, string>, l: Lookups, tally: boolean) {
  return {
    name: v.contactName || (tally && (v.mobile || v.email) ? v.name! : ''),
    designationId: listId(l, 'contact_designation', v.designation),
    mobile: v.mobile!,
    whatsappSameAsMobile: !v.whatsapp,
    whatsapp: v.whatsapp || null,
    email: v.email!,
    // Step 2r1: the purposes of a customer's contact (Yes/No columns; checked as Yes or No before this).
    forInvoice: yesNo(v.forInvoice ?? '', false) === true,
    forOutstanding: yesNo(v.forOutstanding ?? '', false) === true,
    // Owner, 13 Nov 2026: the purposes of a vendor's contact (Yes/No columns; checked as Yes or No before this).
    forPurchaseOrders: yesNo(v.forPurchaseOrders ?? '', false) === true,
    forPayments: yesNo(v.forPayments ?? '', false) === true,
  };
}

/** The optional bank columns of a vendor row (step 2r1): one account, pending approval like one from the form. */
function bankOf(v: Record<string, string>) {
  const any = [v.bankName, v.bankBranch, v.accountName, v.accountNumber, v.ifsc].some((x) => (x ?? '').trim());
  return any ? [{ bankName: v.bankName, branch: v.bankBranch, accountName: v.accountName, accountNumber: v.accountNumber, ifsc: v.ifsc, isDefault: false }] : []; // pending: it becomes the default when an Owner approves it
}

/** The old fixed types of Phase 2a, as the owner mapped them on 25 Oct 2026, so an older file still reads. */
const OLD_TYPE_WORDS: Record<string, string> = { machining: 'Machining & Grinding', grinding: 'Machining & Grinding', 'heat treatment': 'Machining & Grinding', heat_treatment: 'Machining & Grinding' };

function vendorTypeIds(text: string, l: Lookups): number[] {
  return text
    .split(/[,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => entryByName(l, 'vendor_type', t)?.id ?? entryByName(l, 'vendor_type', OLD_TYPE_WORDS[nameKey(t)] ?? '')?.id ?? -1);
}

function vendorInput(v: Record<string, string>, states: State[], l: Lookups, tally: boolean): VendorInput {
  const gstin = normaliseGstin(v.gstin);
  const unreg = yesNo(v.unregistered ?? '', tally);
  const overseas = isOverseas(v, l, tally);
  return {
    legalName: v.name,
    typeIds: vendorTypeIds(v.types ?? '', l),
    unregistered: overseas && tally ? false : (unreg ?? false),
    overseas,
    countryCode: overseas ? (countryCodeOf(l, v.country ?? '') ?? `?${v.country ?? ''}`) : null,
    gstin: unreg || overseas ? (gstin || null) : gstin,
    stateCode: stateCodeOf(v.state ?? '', states),
    pan: v.pan || null,
    creditDays: daysOf(v.creditDays ?? '', tally).days,
    msmeUdyam: v.msmeUdyam,
    msmeSize: v.msmeSize,
    msmeActivity: v.msmeActivity,
    address: { line1: v.line1, line2: v.line2, city: v.city, pincode: v.pincode },
    contact: { ...contactOf(v, l, tally), forInvoice: false, forOutstanding: false },
    bankAccounts: bankOf(v),
    tallyLedger: v.tallyLedger || null,
  };
}

/** The Overseas and Country columns: Yes or No; a country (or a delivery country) only for an overseas party. */
function overseasColumnsProblem(noun: 'customer' | 'vendor', v: Record<string, string>, ourTemplate: boolean): string | null {
  if (yesNo(v.overseas ?? '', false) === undefined) return `Overseas must be Yes or No, not “${v.overseas}”.`;
  const overseas = Boolean(yesNo(v.overseas ?? '', false));
  if (ourTemplate && (v.country ?? '').trim() && !overseas) return `A country is given only for an overseas ${noun}: write Yes under Overseas, or clear the country.`;
  if ((v.deliveryCountry ?? '').trim() && !overseas) return 'A delivery country is given only for an overseas customer: write Yes under Overseas, or clear the delivery country.';
  return null;
}

function notInList(l: Lookups, list: ListKind, name: string): string {
  return `${LIST_WORDS[list].one[0]!.toUpperCase()}${LIST_WORDS[list].one.slice(1)} “${name}” is not in the list. Use one of: ${activeNames(l, list)} — or add it on the Lists screen first.`;
}

/** Plain reasons from the form's field errors, with the column name where it helps. */
function reasonsFrom(errors: FieldErrors, kind: Kind, v: Record<string, string>, l: Lookups): string[] {
  const out: string[] = [];
  for (const [path, msg] of Object.entries(errors)) {
    let m = msg;
    if (path.endsWith('gstin') && !v.gstin && kind) m = 'GSTIN missing: enter the GSTIN, or write Yes under Unregistered.';
    if (path.endsWith('billing.stateCode')) continue; // the billing address's state follows the customer's
    if (path.endsWith('delivery.stateCode')) m = (v.deliveryState ?? '').trim() ? `Delivery state “${v.deliveryState}” is not an Indian state name.` : 'Delivery state missing: a delivery address in India needs its state.';
    if (path.endsWith('delivery.countryCode') && (v.deliveryCountry ?? '').trim() && countryCodeOf(l, v.deliveryCountry!) === null) m = `Delivery country “${v.deliveryCountry}” is not in the country list: write its English name.`;
    if (path.endsWith('delivery.countryCode') && !(v.deliveryCountry ?? '').trim() && !(v.overseas ?? '').trim()) m = 'A delivery country is only for an overseas customer.';
    if (path === 'stateCode' && (v.state ?? '').trim()) m = `State “${v.state}” is not an Indian state name.`;
    if (path === 'countryCode' && (v.country ?? '').trim()) {
      m = countryCodeOf(l, v.country!) === 'IN'
        ? 'The country is India: an overseas customer is abroad. Write its country, or No under Overseas.'
        : `Country “${v.country}” is not in the country list: write its English name, for example United Arab Emirates.`;
    }
    if (path === 'countryCode' && !(v.country ?? '').trim()) m = `Country missing: an overseas ${kind} needs its country.`;
    if (path.endsWith('creditBasis')) m = 'Credit days missing: write the number of days, or Advance.';
    if (path.endsWith('creditLimit')) m = m.replace(' — round it to ', ' — round it in Excel to ');
    if (path.endsWith('contact.name') && !v.contactName) {
      m = (v.mobile || v.email || v.whatsapp) ? 'Contact person missing for the mobile or email given.' : kind === 'vendor'
          ? 'Contact person missing: a contact ticked Yes for Purchase orders or Payments & ledger needs a name and a mobile or email.'
          : 'Contact person missing: a contact ticked Yes for Invoice & DC or Outstanding & Ledger needs a name and a mobile or email.';
    }
    if (/^bankAccounts\.0\./.test(path)) m = `Bank account: ${m.charAt(0).toLowerCase()}${m.slice(1)}`;
    if (path === 'categoryId' && /from the list/.test(m)) m = notInList(l, 'customer_category', v.category ?? '');
    if (path.endsWith('designationId') && /from the list/.test(m)) m = notInList(l, 'contact_designation', v.designation ?? '');
    if (path === 'salesPersonId' && /from the list/.test(m)) {
      const n = [...l.users.values()].filter((u) => nameKey(u.name) === nameKey(v.salesPerson ?? '')).length;
      m = n > 1 ? `Two ERP users are called “${v.salesPerson}”: choose the sales person on the screen instead.` : `Sales person “${v.salesPerson}” is not an ERP user: write the user’s full name as on the Users screen.`;
    }
    if (path === 'types' && /from the list/.test(m)) {
      const unknown = (v.types ?? '').split(/[,;]+/).map((t) => t.trim()).filter((t) => t && !entryByName(l, 'vendor_type', t) && !entryByName(l, 'vendor_type', OLD_TYPE_WORDS[nameKey(t)] ?? ''));
      m = notInList(l, 'vendor_type', unknown.join(', '));
    }
    if (path === 'types' && /at least one/.test(m)) m = `Types missing: write one or more of ${activeNames(l, 'vendor_type')}.`;
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

// ---------- checking ----------

export type RowStatus = 'ready' | 'problem' | 'exists' | 'skipped';

export interface RowResult {
  rowNumber: number;
  status: RowStatus;
  label: string;
  gstin: string;
  reasons: string[];
  note: string | null;
  values: Record<string, string>;
}

/**
 * Every unique rule on the tables the import writes, and how Check keeps Import from ever hitting it
 * (a green Check never fails at Import). The test "C16 / V12 — Every unique rule …" compares this list
 * with the database: a new unique index on these tables fails the tests until it is checked here.
 * Step 2r1: a vendor row may bring one bank account (vendor_bank_account), always pending approval.
 */
export const IMPORT_UNIQUE_RULES: Record<string, { checkedAgainstErp: string; checkedInFile: string }> = {
  // Step 2r1: a vendor row's bank account belongs to a new vendor, so it can clash with nothing in the ERP.
  vendor_bank_account_live_uq: { checkedAgainstErp: 'by construction: the account belongs to the new vendor of its row', checkedInFile: 'by construction: one account per vendor row' },
  vendor_bank_default_uq: { checkedAgainstErp: 'by construction: the new vendor’s one account is its default', checkedInFile: 'by construction: one account per vendor row' },
  vendor_bank_replacement_uq: { checkedAgainstErp: 'by construction: an imported account replaces nothing', checkedInFile: 'by construction' },
  customer_gstin_uq: { checkedAgainstErp: 'joins the existing customer as a plant; a different name is a problem row', checkedInFile: 'rows join one customer; a different name is a problem row ("Same GSTIN as row N")' },
  customer_site_name_uq: { checkedAgainstErp: '"already in the ERP"', checkedInFile: 'problem row ("Same GSTIN and plant name as row N")' },
  customer_ledger_one_party: { checkedAgainstErp: 'problem row ("already linked to …")', checkedInFile: 'problem row ("Same Tally ledger as row N" / "named on two plants")' },
  customer_ledger_uq: { checkedAgainstErp: 'by construction: plants added to a customer are linked plant-wise', checkedInFile: 'by construction: customerLevelLedger() links a customer at most once' },
  tally_ledger_name_uq: { checkedAgainstErp: 'by construction: linkTallyLedger() reuses a ledger of the same name', checkedInFile: 'by construction: the same' },
  customer_code_key: { checkedAgainstErp: 'by construction: the code is generated', checkedInFile: 'by construction' },
  customer_site_customer_id_site_no_key: { checkedAgainstErp: 'by construction: nextSiteNo()', checkedInFile: 'by construction' },
  address_default_site_uq: { checkedAgainstErp: 'by construction: one default billing and one delivery address per new plant', checkedInFile: 'by construction' },
  contact_primary_site_uq: { checkedAgainstErp: 'by construction: one main contact per new plant', checkedInFile: 'by construction' },
  vendor_gstin_uq: { checkedAgainstErp: '"already in the ERP"', checkedInFile: 'problem row ("Same GSTIN as row N")' },
  vendor_pan_unregistered_uq: { checkedAgainstErp: '"already in the ERP"', checkedInFile: 'problem row ("Same PAN as row N")' },
  vendor_ledger_ledger_id_key: { checkedAgainstErp: 'problem row ("already linked to …")', checkedInFile: 'problem row ("Same Tally ledger as row N")' },
  vendor_code_key: { checkedAgainstErp: 'by construction: the code is generated', checkedInFile: 'by construction' },
  address_default_vendor_uq: { checkedAgainstErp: 'by construction: one default address per new vendor', checkedInFile: 'by construction' },
  contact_primary_vendor_uq: { checkedAgainstErp: 'by construction: one main contact per new vendor', checkedInFile: 'by construction' },
};
export const IMPORT_TABLES = ['customer', 'customer_site', 'vendor', 'address', 'contact', 'tally_ledger', 'customer_ledger', 'vendor_ledger', 'vendor_bank_account'];

/**
 * Every CHECK constraint on the same tables, and the shared rule in rules.ts (the same for the form and the
 * import) or the import step that keeps a green row from breaking it. Compared with the database by the
 * same test: a new CHECK fails the tests until it is listed here and checked.
 */
export const IMPORT_CHECK_RULES: Record<string, string> = {
  bank_branch_given: 'checkBankAccount: the branch, at most 100 characters',
  bank_decided: 'by construction: an imported account is pending (not decided)',
  bank_maker_checker: 'by construction: an imported account is not decided, so no one approves it at import',
  bank_name_given: 'checkBankAccount: the bank’s name, at most 100 characters',
  bank_replaces_other: 'by construction: an imported account replaces nothing',
  bank_retired: 'by construction: an imported account is pending, never retired',
  contact_purposes_customer_only: 'checkContact: the Invoice & DC and Outstanding & Ledger ticks only on a customer’s contact (a vendor row never carries them)',
  contact_purposes_vendor_only: 'checkContact: the Purchase orders and Payments & ledger ticks only on a vendor’s contact (a customer row never carries them)',
  vendor_bank_account_account_number_check: 'checkBankAccount: 9 to 18 digits',
  vendor_bank_account_ifsc_check: 'checkBankAccount: 4 letters, a zero, 6 letters or digits',
  vendor_bank_account_status_check: 'by construction: pending',
  address_india_or_abroad: 'checkAddress: in India a state and a 6-digit PIN; abroad (overseas customers and vendors) a country and a postal code of at most 20 characters',
  address_kind_check: 'by construction: billing or delivery',
  address_line1_check: 'checkAddress: line 1 required',
  address_one_owner: 'by construction: an address belongs to the new plant or vendor',
  address_pincode_check: 'checkAddress: 6-digit PIN not starting with 0',
  contact_email_check: 'checkContact: email format',
  contact_mobile_format: 'checkContact: 10-digit mobile starting 6–9 (+91 removed), or E.164 for an overseas party’s contact',
  contact_name_check: 'checkContact: a contact needs a name',
  contact_one_owner: 'by construction: a contact belongs to the new plant or vendor',
  contact_reachable: 'checkContact: a mobile, WhatsApp or email',
  contact_whatsapp_format: 'checkContact: WhatsApp number format, as the mobile',
  customer_registration: 'checkRegistration: a GSTIN, Unregistered or Overseas — exactly one',
  customer_overseas: 'checkRegistration: overseas — a foreign country, state 96, no PAN; otherwise an Indian state (stateCodes() leaves out 96)',
  customer_gstin_valid: 'checkRegistration: GSTIN format and check digit',
  customer_hold_reason: 'by construction: the import never puts a customer on hold',
  customer_legal_name_check: 'checkCustomer: name required',
  customer_pan_from_gstin: 'checkRegistration: PAN taken from the GSTIN',
  customer_pan_valid: 'checkRegistration: PAN format',
  customer_replaced_inactive: 'by construction: the import never sets "Replaced by"',
  customer_state_from_gstin: 'checkRegistration: state taken from the GSTIN',
  customer_status_check: 'by construction: imported customers are active',
  customer_status_reason: 'by construction: imported customers are active',
  customer_site_credit_basis_check: 'checkCredit: Credit or Advance',
  customer_site_credit_days_check: 'checkCredit: 1 to 365 days',
  customer_site_credit_limit_check: 'checkCredit: an exact amount above 0 that fits numeric(14,2)',
  customer_site_plant_name_check: 'checkPlant: plant name required',
  customer_site_site_no_check: 'checkCustomers: at most 99 plants per customer, counting those in the ERP (MAX_PLANTS)',
  site_credit_days: 'checkCredit: days for Credit, none for Advance',
  site_no_limit: 'checkCredit: a limit or "No limit", not both',
  site_no_limit_by: 'checkCustomers: "No limit" only when an Owner imports (recorded as approved by them)',
  tally_ledger_name_check: 'clean(): a blank ledger name is no ledger',
  tally_ledger_group_given: 'by construction: linkTallyLedger() gives Sundry Debtors or Sundry Creditors',
  tally_ledger_name_length: 'checkPlant / checkCustomer / checkVendor: a Tally ledger name of at most 200 characters',
  vendor_credit_days_check: 'checkVendor: 0 to 365 days',
  vendor_registration: 'checkRegistration: a GSTIN, Unregistered or Overseas — exactly one',
  vendor_overseas: 'checkRegistration: overseas — a foreign country, state 96, no PAN; otherwise an Indian state (stateCodes() leaves out 96)',
  vendor_gstin_valid: 'checkRegistration: GSTIN format and check digit',
  vendor_legal_name_check: 'checkVendor: name required',
  vendor_msme_activity_check: 'checkVendor: manufacturing, services or trading',
  vendor_msme_complete: 'checkVendor: Udyam number, size and activity together',
  vendor_msme_size_check: 'checkVendor: micro, small or medium',
  vendor_msme_udyam_check: 'checkVendor: UDYAM-XX-00-0000000',
  vendor_pan_from_gstin: 'checkRegistration: PAN taken from the GSTIN',
  vendor_pan_valid: 'checkRegistration / checkVendor: PAN format',
  vendor_payment_hold_reason: 'by construction: the import never puts a vendor on hold',
  vendor_purchase_hold_reason: 'by construction: the import never puts a vendor on hold',
  vendor_replaced_inactive: 'by construction: the import never sets "Replaced by"',
  vendor_types_given: 'checkVendorTypes: at least one type from the list, each once',
  vendor_state_from_gstin: 'checkRegistration: state taken from the GSTIN',
  vendor_status_check: 'by construction: imported vendors are active',
  vendor_status_reason: 'by construction: imported vendors are active',
};

/**
 * Every trigger that can refuse a row on the same tables (activity-log triggers aside), and how Check keeps a
 * green row from tripping it. Compared with the database by the same test as the two lists above (since the
 * owner's field review of 25 Oct 2026 added triggers that refuse inactive list entries).
 */
export const IMPORT_TRIGGER_RULES: Record<string, string> = {
  bank_replacement_approved: 'never refuses: it acts when a replacement account is approved; the import inserts',
  vendor_bank_account_no_delete: 'by construction: the import never deletes',
  vendor_bank_guard: 'by construction: an imported account is new and pending, replaces nothing and is not changed afterwards',
  zz_vendor_bank_account_review_guard: 'never refuses an insert: it acts on approvals (013)',
  zz_vendor_bank_account_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  address_country_guard: 'checkCustomer / checkVendor: an overseas party’s addresses abroad (an overseas customer’s delivery address may be in India); every other address in India (checkAddress)',
  address_no_delete: 'by construction: the import never deletes',
  address_unregistered_twin: 'unregisteredClashes(): an unregistered or overseas row whose name and state match another is a problem row',
  contact_choice_guard: 'checkContact: the designation from the list and active (checkChoice)',
  contact_phone_guard: 'checkContact: an international number only for an overseas party’s contact (international flag)',
  contact_no_delete: 'by construction: the import never deletes',
  customer_choice_guard: 'checkCustomer: category from the list and active; the sales person an active user; the country never changes (new rows only)',
  customer_code_fixed: 'by construction: the code is generated, never changed',
  customer_complete: 'checkCustomer: every new customer has a plant with a billing address',
  customer_ledger_not_tax: 'tallyLedgerOwner(): a ledger used as a GST head, round-off or charge ledger is a problem row ("already linked to …", TL04)',
  customer_guard: 'by construction: the import never reactivates, releases a hold or changes a GSTIN',
  customer_no_delete: 'by construction: the import never deletes',
  customer_preferred_transporter: 'by construction: the import never sets a preferred transporter',
  customer_site_complete: 'checkCustomer: every new plant has a billing address',
  customer_site_guard: 'checkCustomers: "No limit" only when an Owner imports; the import never changes existing credit terms',
  customer_site_no_delete: 'by construction: the import never deletes',
  customer_unregistered_twin: 'unregisteredClashes(): never joins or duplicates an unregistered or overseas party',
  tally_ledger_no_delete: 'by construction: the import never deletes',
  vendor_code_fixed: 'by construction: the code is generated, never changed',
  vendor_country_guard: 'by construction: the import never changes an existing vendor',
  vendor_ledger_not_tax: 'tallyLedgerOwner(): a ledger used as a GST head, round-off or charge ledger is a problem row ("already linked to …", TL04)',
  vendor_guard: 'by construction: the import never reactivates or changes a GSTIN',
  vendor_no_delete: 'by construction: the import never deletes',
  vendor_types_guard: 'checkVendorTypes: types from the list, each once, active',
  vendor_unregistered_twin: 'unregisteredClashes(): never joins or duplicates an unregistered vendor',
  zz_address_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_contact_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_customer_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_customer_ledger_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_customer_site_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_tally_ledger_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
  zz_vendor_row_version: 'never refuses: it raises the record’s version on a change, for approvals (013); the import inserts',
};

interface CustomerPlanItem {
  key: string;
  existingId: number | null;
  customer: Customer;
  plants: { row: number; plant: Plant }[];
}

/**
 * The linking plan for Tally ledgers (C14), used by both Check and Import so that they always agree:
 * a new customer whose every plant names the same ledger is linked once, at customer level; otherwise
 * each plant is linked to its own ledger.
 */
function customerLevelLedger(item: CustomerPlanItem, low: Lower): string | null {
  const named = new Set(item.plants.map((p) => (p.plant.tallyLedger ? low(p.plant.tallyLedger) : '')));
  return item.existingId === null && named.size === 1 && item.plants[0]!.plant.tallyLedger ? item.plants[0]!.plant.tallyLedger : null;
}

/** Lower case exactly as the database's unique indexes see it (`lower()`), never JavaScript's own rules. */
export type Lower = (s: string) => string;

/**
 * The database's `lower()` of every name the import compares (plant names, Tally ledgers). JavaScript
 * lower-cases some letters differently (“İ” becomes “i̇”, the database gives “i”), so a key made in
 * JavaScript could call two names different that a unique index then calls the same.
 */
export async function dbLower(db: Db, names: string[]): Promise<Lower> {
  const list = [...new Set(names)];
  const map = new Map<string, string>();
  if (list.length) {
    const { rows } = await db.query<{ a: string; l: string }>('SELECT a, lower(a) AS l FROM unnest($1::text[]) AS a', [list]);
    for (const r of rows) map.set(r.a, r.l);
  }
  return (s) => {
    const l = map.get(s);
    if (l === undefined) throw new Error(`dbLower: “${s}” was not looked up`);
    return l;
  };
}

export interface CheckOutcome {
  low: Lower;
  results: RowResult[];
  counts: Record<RowStatus, number>;
  customerPlan: CustomerPlanItem[];
  vendorPlan: { row: number; vendor: Vendor }[];
}

function counts(results: RowResult[]): Record<RowStatus, number> {
  const c: Record<RowStatus, number> = { ready: 0, problem: 0, exists: 0, skipped: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

function skipReason(kind: Kind, v: Record<string, string>, row: SheetRow): string | null {
  if (Object.values(row.cells).some((c) => c.toUpperCase().includes(EXAMPLE_MARK))) return 'The example row of the template — not imported.';
  const group = (v.group ?? '').trim();
  if (group) {
    const want = kind === 'customer' ? /debtor/i : /creditor/i;
    if (!want.test(group)) return `Tally group is “${group}”, not ${kind === 'customer' ? 'Sundry Debtors' : 'Sundry Creditors'}.`;
  }
  return null;
}

export async function checkSheet(db: Db, kind: Kind, sheet: Sheet, mapping: Mapping, ctx: Ctx): Promise<CheckOutcome> {
  const states = await loadStates(db);
  const rules = await ruleContext(db);
  return kind === 'customer' ? checkCustomers(db, sheet, mapping, ctx, states, rules) : checkVendors(db, sheet, mapping, states, rules);
}

async function ledgerOwners(db: Db, names: string[], low: Lower): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const n of [...new Set(names.map(low))]) {
    const owner = await tallyLedgerOwner(db, n);
    if (owner) out.set(n, owner.label);
  }
  return out;
}

async function checkCustomers(db: Db, sheet: Sheet, mapping: Mapping, ctx: Ctx, states: State[], rules: RuleContext): Promise<CheckOutcome> {
  const results: RowResult[] = [];
  const checked: { result: RowResult; customer: Customer }[] = [];
  for (const row of sheet.rows) {
    const v = valuesOf('customer', row, mapping);
    const result: RowResult = { rowNumber: row.rowNumber, status: 'ready', label: [v.name, v.plant && v.plant !== v.name ? v.plant : ''].filter(Boolean).join(' — '), gstin: normaliseGstin(v.gstin), reasons: [], note: null, values: v };
    results.push(result);
    const skip = skipReason('customer', v, row);
    if (skip) {
      result.status = 'skipped';
      result.reasons = [skip];
      continue;
    }
    if (yesNo(v.unregistered ?? '', sheet.source !== 'excel') === undefined) {
      result.status = 'problem';
      result.reasons = [`Unregistered must be Yes or No, not “${v.unregistered}”.`];
      continue;
    }
    const purposeProblem = (['forInvoice', 'forOutstanding'] as const).find((k) => yesNo(v[k] ?? '', false) === undefined);
    if (purposeProblem) {
      result.status = 'problem';
      result.reasons = [`${purposeProblem === 'forInvoice' ? 'Invoice & DC contact' : 'Outstanding & Ledger contact'} must be Yes or No, not “${v[purposeProblem]}”.`];
      continue;
    }
    const overseasProblem = overseasColumnsProblem('customer', v, sheet.source === 'excel');
    if (overseasProblem) {
      result.status = 'problem';
      result.reasons = [overseasProblem];
      continue;
    }
    const { errors, value } = checkCustomer(customerInput(v, states, rules.lookups, sheet.source !== 'excel'), rules);
    if (!value) {
      result.status = 'problem';
      result.reasons = reasonsFrom(errors, 'customer', v, rules.lookups);
      continue;
    }
    if (value.plants[0]!.noLimit && !ctx.isOwner) {
      result.status = 'problem';
      result.reasons = ['Only an Owner can set “No limit”.'];
      continue;
    }
    checked.push({ result, customer: value });
  }

  // What is already in the ERP: by GSTIN, or by name and state for unregistered customers.
  const gstins = [...new Set(checked.map((c) => c.customer.gstin).filter((g): g is string => Boolean(g)))];
  const byGstin = new Map<string, { id: number; code: string; legal_name: string }>();
  if (gstins.length) {
    const { rows } = await db.query<{ id: number; code: string; legal_name: string; gstin: string }>('SELECT id, code, legal_name, gstin FROM erp.customer WHERE gstin = ANY ($1)', [gstins]);
    for (const r of rows) byGstin.set(r.gstin, r);
  }
  // Unregistered rows are never joined to a party by the import (owner, 24 Oct 2026): see unregisteredClashes().
  const clash = await unregisteredClashes(db, 'customer', checked.filter((x) => !x.customer.gstin).map((x) => ({ ref: x.customer, row: x.result.rowNumber, name: x.customer.legalName, state: x.customer.stateCode, country: x.customer.countryCode, overseas: x.customer.overseas })));
  const existingIds = [...byGstin.values()].map((c) => c.id);
  const plantsOf = new Map<number, Set<string>>();
  if (existingIds.length) {
    const { rows } = await db.query<{ customer_id: number; n: string }>('SELECT customer_id, lower(btrim(plant_name)) AS n FROM erp.customer_site WHERE customer_id = ANY ($1)', [existingIds]);
    for (const r of rows) (plantsOf.get(r.customer_id) ?? plantsOf.set(r.customer_id, new Set()).get(r.customer_id)!).add(r.n);
  }
  const low = await dbLower(db, checked.flatMap((c) => [c.customer.plants[0]!.plantName, c.customer.plants[0]!.tallyLedger ?? '']));
  const owners = await ledgerOwners(db, checked.map((c) => c.customer.plants[0]!.tallyLedger).filter((x): x is string => Boolean(x)), low);

  const plan = new Map<string, CustomerPlanItem>();
  const firstRowOf = new Map<string, { row: number; name: string }>();
  const plantRow = new Map<string, number>();
  const ledgerRow = new Map<string, { row: number; key: string }>();
  for (const { result, customer } of checked) {
    const plant = customer.plants[0]!;
    const clashWhy = customer.gstin ? null : clash.get(customer);
    if (clashWhy) {
      result.status = 'problem';
      result.reasons = [clashWhy];
      continue;
    }
    // A registered row is keyed by its GSTIN, or by the ERP customer it belongs to; an unregistered row is
    // always a new customer of its own.
    const existing = customer.gstin ? byGstin.get(customer.gstin) : undefined;
    const key = existing ? `customer:${existing.id}` : (customer.gstin ?? `unregistered|${result.rowNumber}`);
    const plantKey = `${key}|${low(plant.plantName)}`;

    if (existing && customer.gstin && existing.legal_name.trim().toLowerCase() !== customer.legalName.toLowerCase()) {
      result.status = 'problem';
      result.reasons = [`This GSTIN belongs to ${existing.legal_name} (${existing.code}) in the ERP, but the file says “${customer.legalName}”. Check the GSTIN, or write the name as it is in the ERP.`];
      continue;
    }
    if (existing && plantsOf.get(existing.id)?.has(low(plant.plantName))) {
      result.status = 'exists';
      result.reasons = [`Already in the ERP: ${existing.legal_name} (${existing.code}) — ${plant.plantName}.`];
      continue;
    }
    const first = firstRowOf.get(key);
    if (first && first.name.toLowerCase() !== customer.legalName.toLowerCase() && customer.gstin) {
      result.status = 'problem';
      result.reasons = [`Same GSTIN as row ${first.row} but a different customer name (“${first.name}”).`];
      continue;
    }
    if (plantRow.has(plantKey)) {
      result.status = 'problem';
      result.reasons = [`Same GSTIN and plant name as row ${plantRow.get(plantKey)}.`];
      continue;
    }
    if (plant.tallyLedger) {
      const lk = low(plant.tallyLedger);
      const owner = owners.get(lk);
      const earlier = ledgerRow.get(lk);
      if (owner) {
        result.status = 'problem';
        result.reasons = [`The Tally ledger “${plant.tallyLedger}” is already linked to ${owner}.`];
        continue;
      }
      if (earlier && earlier.key !== key) {
        result.status = 'problem';
        result.reasons = [`Same Tally ledger as row ${earlier.row} (“${plant.tallyLedger}”), for another customer: a ledger belongs to one party.`];
        continue;
      }
      ledgerRow.set(lk, { row: result.rowNumber, key });
    }
    if (!first) firstRowOf.set(key, { row: result.rowNumber, name: customer.legalName });
    plantRow.set(plantKey, result.rowNumber);
    if (existing) result.note = `Adds a plant to ${existing.legal_name} (${existing.code}).`;
    else if (first) result.note = `A further plant of the customer in row ${first.row}.`;
    const item = plan.get(key) ?? { key, existingId: existing?.id ?? null, customer, plants: [] };
    item.plants.push({ row: result.rowNumber, plant });
    plan.set(key, item);
  }
  // Plant numbers run from 01 to 99 (customer_site.site_no): count the plants the import would add to each
  // customer, after those already in the ERP, and refuse the rows beyond the last number.
  const usedSites = new Map<number, number>();
  if (existingIds.length) {
    const { rows } = await db.query<{ customer_id: number; n: number }>('SELECT customer_id, coalesce(max(site_no), 0)::int AS n FROM erp.customer_site WHERE customer_id = ANY ($1) GROUP BY customer_id', [existingIds]);
    for (const r of rows) usedSites.set(r.customer_id, r.n);
  }
  for (const item of plan.values()) {
    const used = item.existingId === null ? 0 : (usedSites.get(item.existingId) ?? 0);
    item.plants = item.plants.filter(({ row }, i) => {
      if (used + i + 1 <= MAX_PLANTS) return true;
      const r = results.find((x) => x.rowNumber === row)!;
      r.status = 'problem';
      r.note = null;
      r.reasons = [`A customer has at most ${MAX_PLANTS} plants: this would be plant ${used + i + 1} of ${item.customer.legalName}.`];
      return false;
    });
  }
  for (const [key, item] of plan) if (item.plants.length === 0) plan.delete(key);
  // A ledger named on several plants of one customer is linked once for the whole customer, and only when
  // every plant names it (C14). Otherwise each plant needs its own ledger: the repeats are problem rows,
  // found here rather than refused by the database at import time.
  for (const item of plan.values()) {
    if (customerLevelLedger(item, low)) continue;
    const firstRow = new Map<string, number>();
    item.plants = item.plants.filter(({ row, plant }) => {
      const lk = plant.tallyLedger ? low(plant.tallyLedger) : null;
      if (!lk) return true;
      const earlier = firstRow.get(lk);
      if (earlier === undefined) {
        firstRow.set(lk, row);
        return true;
      }
      const r = results.find((x) => x.rowNumber === row)!;
      r.status = 'problem';
      r.note = null;
      r.reasons = [`Tally ledger “${plant.tallyLedger}” is named on two plants of this customer (rows ${earlier} and ${row}); give each plant its own ledger, or the same ledger on every plant.`];
      return false;
    });
  }
  // A similar name is a warning, never a refusal. Only for the first new customers, to keep the check fast.
  for (const item of [...plan.values()].filter((i) => i.existingId === null).slice(0, 300)) {
    const note = similarNote(await similarParties(db, 'customer', item.customer.legalName), 'customer');
    if (note) {
      const r = results.find((x) => x.rowNumber === item.plants[0]!.row)!;
      r.note = r.note ? `${r.note} ${note}` : note;
    }
  }
  return { low, results, counts: counts(results), customerPlan: [...plan.values()], vendorPlan: [] };
}

/**
 * Unregistered parties in an import (owner, 24 Oct 2026): the import never joins an unregistered row to a
 * party in the ERP or to another row of the file. A row whose name + state (the database's name_key(), as
 * the form compares) matches an unregistered party in the ERP, or another unregistered row of the file, is a
 * problem row: such a plant or party is added on the screen, where the form's full rule (name + state +
 * city or PIN) decides. Rows with no such match are new parties.
 */
async function unregisteredClashes(db: Db, noun: 'customer' | 'vendor', rows: { ref: object; row: number; name: string; state: string; country: string | null; overseas?: boolean }[]): Promise<WeakMap<object, string>> {
  const out = new WeakMap<object, string>();
  if (rows.length === 0) return out;
  const keys = await db.query<{ i: number; k: string }>('SELECT i, erp.name_key(n) AS k FROM unnest($1::int[], $2::text[]) AS f(i, n)', [rows.map((_, i) => i), rows.map((r) => r.name)]);
  // Overseas parties: the country is part of the key — London (UK) and London (Canada) are two parties (review, 25 Oct 2026).
  const keyOf = new Map(keys.rows.map((r) => [r.i, `${r.k}|${rows[r.i]!.state}|${rows[r.i]!.country ?? ''}`]));
  const table = noun === 'customer' ? 'erp.customer' : 'erp.vendor';
  const erp = await db.query<{ i: number; label: string }>(
    `SELECT f.i, p.code || ' ' || p.legal_name AS label
       FROM unnest($1::int[], $2::text[], $3::text[], $4::text[]) AS f(i, n, s, c)
       JOIN ${table} p ON p.gstin IS NULL AND p.state_code = f.s AND p.country_code IS NOT DISTINCT FROM f.c::char(2) AND erp.name_key(p.legal_name) = erp.name_key(f.n)
      ORDER BY f.i, p.id`,
    [rows.map((_, i) => i), rows.map((r) => r.name), rows.map((r) => r.state), rows.map((r) => r.country)],
  );
  const inErp = new Map<number, string[]>();
  for (const r of erp.rows) (inErp.get(r.i) ?? inErp.set(r.i, []).get(r.i)!).push(r.label);
  const byKey = new Map<string, number[]>();
  rows.forEach((r, i) => (byKey.get(keyOf.get(i)!) ?? byKey.set(keyOf.get(i)!, []).get(keyOf.get(i)!)!).push(r.row));
  rows.forEach((r, i) => {
    const others = byKey.get(keyOf.get(i)!)!.filter((n) => n !== r.row);
    const existing = inErp.get(i) ?? [];
    if (existing.length === 0 && others.length === 0) return;
    const list = (ns: number[]) => (ns.length === 1 ? `row ${ns[0]}` : `rows ${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}`);
    const where = [existing.length ? `already exists (${existing.join(', ')})` : '', others.length ? `is in ${list(others)}` : ''].filter(Boolean).join(' and ');
    const what = noun === 'customer' ? 'this plant or customer' : 'this vendor';
    out.set(r.ref, `A similar ${r.overseas ? 'overseas' : 'unregistered'} ${noun} ${where} — add ${what} on the screen instead.`);
  });
  return out;
}

async function checkVendors(db: Db, sheet: Sheet, mapping: Mapping, states: State[], rules: RuleContext): Promise<CheckOutcome> {
  const results: RowResult[] = [];
  const checked: { result: RowResult; vendor: Vendor }[] = [];
  for (const row of sheet.rows) {
    const v = valuesOf('vendor', row, mapping);
    const result: RowResult = { rowNumber: row.rowNumber, status: 'ready', label: v.name ?? '', gstin: normaliseGstin(v.gstin), reasons: [], note: null, values: v };
    results.push(result);
    const skip = skipReason('vendor', v, row);
    if (skip) {
      result.status = 'skipped';
      result.reasons = [skip];
      continue;
    }
    if (yesNo(v.unregistered ?? '', sheet.source !== 'excel') === undefined) {
      result.status = 'problem';
      result.reasons = [`Unregistered must be Yes or No, not “${v.unregistered}”.`];
      continue;
    }
    const vendorPurposeProblem = (['forPurchaseOrders', 'forPayments'] as const).find((k) => yesNo(v[k] ?? '', false) === undefined);
    if (vendorPurposeProblem) {
      result.status = 'problem';
      result.reasons = [`${vendorPurposeProblem === 'forPurchaseOrders' ? 'Purchase orders contact' : 'Payments & ledger contact'} must be Yes or No, not “${v[vendorPurposeProblem]}”.`];
      continue;
    }
    const overseasProblem = overseasColumnsProblem('vendor', v, sheet.source === 'excel');
    if (overseasProblem) {
      result.status = 'problem';
      result.reasons = [overseasProblem];
      continue;
    }
    const { errors, value } = checkVendor(vendorInput(v, states, rules.lookups, sheet.source !== 'excel'), rules);
    if (!value) {
      result.status = 'problem';
      result.reasons = reasonsFrom(errors, 'vendor', v, rules.lookups);
      continue;
    }
    checked.push({ result, vendor: value });
  }
  const gstins = checked.map((c) => c.vendor.gstin).filter((g): g is string => Boolean(g));
  const byGstin = new Map<string, { code: string; legal_name: string }>();
  if (gstins.length) {
    const { rows } = await db.query<{ code: string; legal_name: string; gstin: string }>('SELECT code, legal_name, gstin FROM erp.vendor WHERE gstin = ANY ($1)', [gstins]);
    for (const r of rows) byGstin.set(r.gstin, r);
  }
  // Unregistered rows are never joined to a party by the import (owner, 24 Oct 2026); an unregistered
  // vendor's PAN stays unique.
  const clash = await unregisteredClashes(db, 'vendor', checked.filter((x) => !x.vendor.gstin).map((x) => ({ ref: x.vendor, row: x.result.rowNumber, name: x.vendor.legalName, state: x.vendor.stateCode, country: x.vendor.countryCode, overseas: x.vendor.overseas })));
  const byPan = new Map<string, { code: string; legal_name: string }>();
  for (const c of checked.filter((x) => !x.vendor.gstin)) {
    if (c.vendor.pan && !byPan.has(c.vendor.pan)) {
      const { rows } = await db.query<{ code: string; legal_name: string }>('SELECT code, legal_name FROM erp.vendor WHERE gstin IS NULL AND pan = $1', [c.vendor.pan]);
      if (rows[0]) byPan.set(c.vendor.pan, rows[0]);
    }
  }
  const low = await dbLower(db, checked.map((c) => c.vendor.tallyLedger ?? ''));
  const owners = await ledgerOwners(db, checked.map((c) => c.vendor.tallyLedger).filter((x): x is string => Boolean(x)), low);
  const seen = new Map<string, number>();
  const ledgerSeen = new Map<string, number>();
  const panSeen = new Map<string, number>();
  const plan: { row: number; vendor: Vendor }[] = [];
  for (const { result, vendor } of checked) {
    const key = vendor.gstin ?? `unregistered|${result.rowNumber}`;
    const clashWhy = vendor.gstin ? null : clash.get(vendor);
    if (clashWhy) {
      result.status = 'problem';
      result.reasons = [clashWhy];
      continue;
    }
    const existing = vendor.gstin ? byGstin.get(vendor.gstin) : vendor.pan ? byPan.get(vendor.pan) : undefined;
    if (existing) {
      result.status = 'exists';
      result.reasons = [`Already in the ERP: ${existing.legal_name} (${existing.code}).`];
      continue;
    }
    if (seen.has(key)) {
      result.status = 'problem';
      result.reasons = [`Same GSTIN as row ${seen.get(key)}.`];
      continue;
    }
    // An unregistered vendor's PAN is unique (V04, as on the form), within the file as against the ERP.
    if (!vendor.gstin && vendor.pan && panSeen.has(vendor.pan)) {
      result.status = 'problem';
      result.reasons = [`Same PAN as row ${panSeen.get(vendor.pan)} (${vendor.pan}): an unregistered vendor's PAN is unique.`];
      continue;
    }
    if (vendor.tallyLedger) {
      const lk = low(vendor.tallyLedger);
      if (owners.has(lk) || ledgerSeen.has(lk)) {
        result.status = 'problem';
        result.reasons = [owners.has(lk) ? `The Tally ledger “${vendor.tallyLedger}” is already linked to ${owners.get(lk)}.` : `Same Tally ledger as row ${ledgerSeen.get(lk)} (“${vendor.tallyLedger}”): a ledger belongs to one party.`];
        continue;
      }
      ledgerSeen.set(lk, result.rowNumber);
    }
    seen.set(key, result.rowNumber);
    if (!vendor.gstin && vendor.pan) panSeen.set(vendor.pan, result.rowNumber);
    plan.push({ row: result.rowNumber, vendor });
  }
  // V04: a similar name is a warning, never a refusal. Only for the first rows, to keep the check fast.
  for (const item of plan.slice(0, 300)) {
    const note = similarNote(await similarParties(db, 'vendor', item.vendor.legalName), 'vendor');
    if (note) results.find((x) => x.rowNumber === item.row)!.note = note;
  }
  return { low, results, counts: counts(results), customerPlan: [], vendorPlan: plan };
}

// ---------- saving ----------

export async function commitImport(
  db: Db,
  kind: Kind,
  sheet: Sheet,
  mapping: Mapping,
  ctx: Ctx,
  fileName: string,
): Promise<{ batchId: number; imported: number; exists: number; problems: number; skipped: number }> {
  const outcome = await checkSheet(db, kind, sheet, mapping, ctx);
  const ready = outcome.counts.ready;
  if (ready === 0) throw new FlowError(409, 'There are no rows ready to import.');
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO erp.import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [kind, sheet.source, fileName.slice(0, 255), outcome.results.length, ready, outcome.counts.exists, outcome.counts.problem, ctx.userId],
  );
  const batchId = rows[0]!.id;
  await db.query(`SELECT set_config('erp.reason', $1, true)`, [`Import #${batchId}: ${fileName.slice(0, 200)}`]);
  const batchCtx: Ctx = { ...ctx, batchId };
  let current = 0;
  try {
    if (kind === 'customer') {
      for (const item of outcome.customerPlan) {
        current = item.plants[0]!.row;
        // The same linking plan as the check: one ledger for the whole customer, or plant-wise ledgers.
        const customerLedger = customerLevelLedger(item, outcome.low);
        const plants = item.plants.map((p) => ({ ...p, plant: { ...p.plant, tallyLedger: customerLedger ? null : p.plant.tallyLedger } }));
        if (item.existingId === null) {
          await insertCustomer(db, { ...item.customer, tallyLedger: customerLedger, plants: plants.map((p) => p.plant) }, batchCtx);
        } else {
          for (const p of plants) {
            current = p.row;
            await insertPlant(db, item.existingId, await nextSiteNo(db, item.existingId), p.plant, batchCtx);
          }
        }
      }
    } else {
      for (const item of outcome.vendorPlan) {
        current = item.row;
        await insertVendor(db, item.vendor, batchCtx);
      }
    }
  } catch (err) {
    const why = dbRefusalMessage(err) ?? 'the database refused it';
    throw new FlowError(409, `Nothing was imported: row ${current} was refused (${why.replace(/\.$/, '')}). Check the file again.`);
  }
  return { batchId, imported: ready, exists: outcome.counts.exists, problems: outcome.counts.problem, skipped: outcome.counts.skipped };
}

// ---------- the template and the problem rows ----------

export async function templateWorkbook(kind: Kind, lookups: Lookups): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fields = templateFields(kind);
  const example = Object.fromEntries(fields.map((f) => [f.key, f.example]));
  const ws = addSheet(wb, kind === 'customer' ? 'Customers' : 'Vendors', fields.map((f) => [f.required ? `${f.label}` : f.label, f.key]), [example]);
  fields.forEach((f, i) => {
    if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FF0B2A5B' } };
  });
  ws.getRow(2).font = { italic: true, color: { argb: 'FFB42318' } };
  const help = wb.addWorksheet('How to fill');
  help.columns = [
    { header: 'Column', key: 'label', width: 40 },
    { header: 'Required?', key: 'required', width: 12 },
    { header: 'What to write', key: 'help', width: 90 },
    { header: 'Example', key: 'example', width: 30 },
  ];
  help.getRow(1).font = { bold: true };
  help.addRow({ label: 'Row 2 of the first sheet', required: '', help: `An example. Delete it, or leave it: a row containing “${EXAMPLE_MARK}” is never imported.`, example: '' });
  if (kind === 'customer') help.addRow({ label: 'One row = one plant', required: '', help: 'Several rows with the same GSTIN and different plant names make one customer with several plants (C06).', example: '' });
  for (const f of fields) help.addRow({ label: f.label, required: f.required ? 'Yes' : '', help: f.help, example: f.example.replace(`${EXAMPLE_MARK} — `, '') });
  help.getColumn('help').alignment = { wrapText: true, vertical: 'top' };
  // The names the list columns accept today (they change on the Lists screen).
  const lists = wb.addWorksheet('Lists');
  const columns: [string, string[]][] = [
    ...(kind === 'customer'
      ? ([['Customer category', entriesOf(lookups, 'customer_category').filter((e) => e.isActive).map((e) => e.name)],
          ['Sales person', [...lookups.users.values()].filter((u) => u.isActive).map((u) => u.name)],
          ['Country (overseas only)', [...lookups.countries.entries()].filter(([c]) => c !== 'IN').map(([, n]) => n)]] as [string, string[]][])
      : ([['Country (overseas only)', [...lookups.countries.entries()].filter(([c]) => c !== 'IN').map(([, n]) => n)],
          ['Types', entriesOf(lookups, 'vendor_type').filter((e) => e.isActive).map((e) => `${e.name} — ${e.uses.map((u) => USE_WORDS[u as keyof typeof USE_WORDS] ?? u).join(', ')}`)]] as [string, string[]][])),
    ['Contact designation', entriesOf(lookups, 'contact_designation').filter((e) => e.isActive).map((e) => e.name)],
  ];
  lists.columns = columns.map(([header], i) => ({ header, key: String(i), width: 45 }));
  lists.getRow(1).font = { bold: true };
  const longest = Math.max(...columns.map(([, values]) => values.length));
  for (let r = 0; r < longest; r++) lists.addRow(Object.fromEntries(columns.map(([, values], i) => [String(i), values[r] ?? null])));
  return workbookBuffer(wb);
}

export async function problemsWorkbook(kind: Kind, results: RowResult[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const fields = templateFields(kind);
  const rows = results
    .filter((r) => r.status === 'problem')
    .map((r) => ({ ...r.values, __row: r.rowNumber, __reason: r.reasons.join(' ') }));
  addSheet(wb, kind === 'customer' ? 'Customers' : 'Vendors', [...fields.map((f) => [f.label, f.key] as [string, string]), ['Row in your file', '__row'], ['Reason', '__reason']], rows);
  return workbookBuffer(wb);
}
