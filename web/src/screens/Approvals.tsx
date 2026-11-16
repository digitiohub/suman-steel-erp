// Everything waiting for a second person: customer reactivations and credit
// terms (C07, C11), vendor reactivations (V06), and new vendor bank accounts
// (V08). Nobody approves their own request; an Owner's own changes apply at
// once and never come here — except a bank account, which another Owner
// approves. Bank accounts are shown to Owners only (owner, 24 Oct 2026).
// Equivalent grades (P04) wait here for an Owner (grade.manage, step 2b2).

import { useCallback, useEffect, useState } from 'react';
import { api, message } from '../api';
import { ActButton, Badge, ReasonAction, when } from '../masters/kit';
import { navigate } from '../router';
import { HowToButton } from '../howto/HowTo';
import { Card, Notice, Problem } from '../ui';
import { creditText } from './Customers';
import { CopyLinks, type BankDocument } from './Vendors';
import { EquivalentApprovals } from './Products';

interface CustomerRequest {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  kind: 'reactivate' | 'credit_terms';
  proposed: { creditBasis: string; creditDays: number | null; creditLimit: string | number | null; noLimit: boolean };
  reason: string;
  requestedAt: string;
  requestedBy: string;
  requestedById: number;
  customerId: number;
  code: string;
  legalName: string;
  plantName: string | null;
  currentBasis: string | null;
  currentDays: number | null;
  currentLimit: string | null;
  currentNoLimit: boolean | null;
  currentStatus: string;
  currentStatusReason: string | null;
}

interface VendorRequest {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  kind: 'reactivate';
  reason: string;
  requestedAt: string;
  requestedBy: string;
  requestedById: number;
  vendorId: number;
  code: string;
  legalName: string;
  currentStatus: string;
  currentStatusReason: string | null;
}

interface BankRequest {
  id: number;
  /** The version on screen, sent back with the decision: a record changed since is refused (013). */
  version: string;
  bankName: string;
  branch: string;
  documents: BankDocument[];
  accountName: string;
  accountNumber: string;
  ifsc: string;
  requestedAt: string;
  requestedBy: string;
  requestedById: number;
  vendorId: number;
  code: string;
  legalName: string;
  currentAccount: string | null;
}

export function ApprovalsScreen({ grades = false }: { grades?: boolean }) {
  const [data, setData] = useState<{ me: number; customerRequests?: CustomerRequest[]; vendorRequests?: VendorRequest[]; bankAccounts?: BankRequest[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api('GET', '/approvals'));
      setProblem(null);
    } catch (err) {
      setProblem(message(err));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (!data) return <Problem message={problem ?? 'Loading…'} />;
  const done = (text: string) => async () => {
    setNotice(text);
    await reload();
  };
  const open = (path: string) => (e: { preventDefault(): void }) => (e.preventDefault(), navigate(path));

  return (
    <>
      <p className="muted">
        Everything waiting for your decision, with what changed. <HowToButton slug="approvals" />
      </p>
      {notice ? <Notice>{notice}</Notice> : null}
      <Problem message={problem} />
      {data.customerRequests ? (
        <Card title={`Customers (${data.customerRequests.length})`} wide>
          {data.customerRequests.length === 0 ? (
            <p className="muted">Nothing is waiting.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Asked for</th>
                  <th>Now</th>
                  <th>Asked by</th>
                  <th>Reason</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.customerRequests.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <a href={`/customers/${r.customerId}`} onClick={open(`/customers/${r.customerId}`)}>
                        {r.legalName}
                      </a>
                      <div className="small muted">
                        {r.code}
                        {r.plantName ? ` · ${r.plantName}` : ''}
                      </div>
                    </td>
                    <td>{r.kind === 'reactivate' ? 'Make active again' : creditText(r.proposed)}</td>
                    <td className="small">
                      {r.kind === 'reactivate' ? (
                        <>
                          <Badge kind="off">{r.currentStatus}</Badge> {r.currentStatusReason}
                        </>
                      ) : (
                        creditText({ creditBasis: r.currentBasis ?? 'credit', creditDays: r.currentDays, creditLimit: r.currentLimit, noLimit: Boolean(r.currentNoLimit) })
                      )}
                    </td>
                    <td className="small">
                      {r.requestedBy}
                      <br />
                      {when(r.requestedAt)}
                    </td>
                    <td className="small">{r.reason}</td>
                    <td>
                      {r.requestedById === data.me ? (
                        <span className="small muted">Your own request: someone else approves it.</span>
                      ) : (
                        <span className="row">
                          <ActButton label="Approve" kind="primary" run={() => api('POST', `/change-requests/${r.id}/approve`, { version: r.version }).then(done(`Approved: ${r.legalName}.`))} />
                          <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/change-requests/${r.id}/reject`, { note, version: r.version }).then(done(`Rejected: ${r.legalName}.`))} />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}
      {data.vendorRequests ? (
        <Card title={`Vendors (${data.vendorRequests.length})`} wide>
          {data.vendorRequests.length === 0 ? (
            <p className="muted">Nothing is waiting.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Asked for</th>
                  <th>Now</th>
                  <th>Asked by</th>
                  <th>Reason</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.vendorRequests.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <a href={`/vendors/${r.vendorId}`} onClick={open(`/vendors/${r.vendorId}`)}>
                        {r.legalName}
                      </a>
                      <div className="small muted">{r.code}</div>
                    </td>
                    <td>Make active again</td>
                    <td className="small">
                      <Badge kind="off">{r.currentStatus}</Badge> {r.currentStatusReason}
                    </td>
                    <td className="small">
                      {r.requestedBy}
                      <br />
                      {when(r.requestedAt)}
                    </td>
                    <td className="small">{r.reason}</td>
                    <td>
                      {r.requestedById === data.me ? (
                        <span className="small muted">Your own request: someone else approves it.</span>
                      ) : (
                        <span className="row">
                          <ActButton label="Approve" kind="primary" run={() => api('POST', `/vendor-requests/${r.id}/approve`, { version: r.version }).then(done(`Approved: ${r.legalName} is active again.`))} />
                          <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/vendor-requests/${r.id}/reject`, { note, version: r.version }).then(done(`Rejected: ${r.legalName}.`))} />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}
      {data.bankAccounts ? (
        <Card title={`Vendor bank accounts (${data.bankAccounts.length})`} wide>
          <p className="small muted">Only an Owner approves a bank account; an account an Owner entered is approved by another Owner (V08). Check the account against the vendor’s cancelled cheque or letter before approving (the copy is optional; opening it is recorded in the activity log). A call to the vendor on a number you already have protects against fake “we have changed our bank” requests.</p>
          {data.bankAccounts.length === 0 ? (
            <p className="muted">Nothing is waiting.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>New account</th>
                  <th>Cheque copy</th>
                  <th>Current account</th>
                  <th>Entered by</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.bankAccounts.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <a href={`/vendors/${b.vendorId}`} onClick={open(`/vendors/${b.vendorId}`)}>
                        {b.legalName}
                      </a>
                      <div className="small muted">{b.code}</div>
                    </td>
                    <td>
                      {b.accountName}
                      <div>
                        <code>{b.accountNumber}</code> · <code>{b.ifsc}</code>
                      </div>
                      <div className="small muted">
                        {b.bankName}, {b.branch}
                      </div>
                    </td>
                    <td>
                      <CopyLinks documents={b.documents} />
                    </td>
                    <td>{b.currentAccount ? <code>{b.currentAccount}</code> : <span className="muted">none</span>}</td>
                    <td className="small">
                      {b.requestedBy}
                      <br />
                      {when(b.requestedAt)}
                    </td>
                    <td>
                      {b.requestedById === data.me ? (
                        <span className="small muted">You entered it: another Owner approves it.</span>
                      ) : (
                        <span className="row">
                          <ActButton label="Approve" kind="primary" run={() => api('POST', `/bank-accounts/${b.id}/approve`, { version: b.version }).then(done(`Bank account of ${b.legalName} approved.`))} />
                          <ReasonAction label="Reject" kind="danger" placeholder="Why?" onConfirm={(note) => api('POST', `/bank-accounts/${b.id}/reject`, { note, version: b.version }).then(done(`Bank account of ${b.legalName} rejected.`))} />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}
      {grades ? <EquivalentApprovals /> : null}
    </>
  );
}
