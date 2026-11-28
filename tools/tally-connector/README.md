# Tally connector

A small program for **the office computer that has TallyPrime**. It carries vouchers from the ERP into Tally and Tally's ledgers and balances back. Tally is never exposed to the internet: the connector calls out to the ERP, the ERP never calls in.

## Set up (once)

1. In Tally, open the company you want to feed (**use a TEST copy first**). Make sure Tally's **XML/HTTP port is on** (F1 Help › Settings › Connectivity; usually port 9000).
2. In the ERP, an Owner opens **Finance › Tally connection**, types the exact company name, ticks *Switch the link on*, and issues a key. Copy the key when it is shown: it appears once.
3. Install Node 24 on the office computer, copy this folder, then run:

```
ERP_URL=https://your-erp-address CONNECTOR_KEY=tck_... TALLY_COMPANY="Exact Company Name" node tools/tally-connector/connector.ts
```

Within a minute the ERP's Tally connection page shows **Online**.

## What it does every minute

1. Tells the ERP it is alive and which Tally company it is on. If that is not the company named in the ERP, the ERP hands over nothing.
2. Asks for waiting vouchers and posts each one to Tally.
3. Reports each result. Tally's own error words come back to the ERP so a person can fix the cause.
4. Every 5 minutes sends Tally's ledgers and closing balances for the *ERP against Tally* check.

If Tally is not reachable, the connector reports that and the voucher is not lost. A voucher the connector never answered for shows **Needs a look** in the ERP after 10 minutes.

## Safety

- The key is only a password for this program. Revoke it in the ERP the moment the computer is lost or replaced.
- Nothing is deleted in Tally. A voucher is sent once; Tally's answer decides.
- The request and answer formats are proven on a TEST copy of the real company before the ERP is allowed to go **Live** (blueprint TL03).
