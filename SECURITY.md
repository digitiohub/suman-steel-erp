# Security policy

## Never in this repository

- Passwords, API keys, tokens, certificates or private keys
- `.env` files (only `.env.example`, holding placeholder values, is allowed)
- Real customer, vendor, employee or financial data
- Database dumps or backups

Secrets live in the hosting provider's secret store. Real data is loaded by the owner, through the import screen, straight into the company's own database.

**If a secret is committed by mistake,** tell the owner immediately and **change that password or key**. Deleting it from the code is not enough, because it stays in the history.

## Accounts

Every account belongs to Suman Steels India LLP and is created by the owner: GitHub, hosting, domain, email. Two-step verification is on for all of them. Nobody shares a login. A person who leaves is removed the same day.

## Reporting a problem

If you find a security weakness, tell the owner directly (naitulshah@gmail.com). Do not open a public issue.

## How the system protects data

The full list of controls is in [docs/plan/Production_Rebuild_Plan.md](docs/plan/Production_Rebuild_Plan.md#security). It includes server-side permissions, a tamper-proof audit trail, encryption, separate locked backups, a penetration test before go-live, and logs kept for 180 days.
