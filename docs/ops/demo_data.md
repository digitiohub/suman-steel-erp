# Demo data — where it lives and why a real server never has it

**Owner's rules, 13 October 2026.**

**Where it lives.** All demo data is in one file in the repository, `db/tests/fixtures/demo_parties.sql`: 6 customers (one of them overseas: DEMO Gulf Tooling LLC, United Arab Emirates, with a delivery address in Bhiwandi marked "Consignee in India"), 6 vendors (one of them overseas: DEMO Nordic Tool Steel AB, Sweden), 2 freight contracts and 2 vehicles of DEMO Roadways (types from the Vehicle types list). Customers carry a category and contacts a designation from the editable lists. Every name starts with "DEMO ", every GSTIN is invented (with a correct check digit so the screens accept it), and every phone number is 90000 0000x (an overseas contact has the country code in front, e.g. +46 9000000002). The automatic tests and the screenshots use only this data.

**How it gets in.** Only with the command `npm run demo:load`. It refuses to run unless two things are both true: the server is marked as a demo server (`ERP_ENV=demo`), and the database's own name ends in `_demo`. It also refuses to load twice into the same database.

**Why a real server never has it.** The office test server and the live server start empty: our company, the roles and the three Owners. Real customers and vendors are loaded by you, through the *Import customers* and *Import vendors* screens. Demo rows mixed with real ones would end up on invoices, in Tally and in reports, so they must never be there.

**The safety lock.** When the server is marked as a test or live server (`ERP_ENV=test` or `ERP_ENV=live`), it checks at every start whether any customer, plant, vendor or product grade has a name starting with "DEMO ". If it finds one, it **does not start** and puts an alert on the *Alerts* screen for every Owner, naming what it found. Remove that record (or undo the import that brought it), then start the server again.
