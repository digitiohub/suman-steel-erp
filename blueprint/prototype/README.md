# Frozen prototype — v4_460

This folder holds the prototype the rebuild is based on. It is a **reference for how screens and workflows behave**, not code to reuse.

The folder holds **one file**: `SUMAN_STEELS_PV_v4_460.zip`. The prototype itself, `Dashboard_v4_460.html`, is **inside the zip**. It opens in a browser and runs on demo data. Unzip it to look at it, and do not commit the unzipped files.

| File | What it is |
|---|---|
| `SUMAN_STEELS_PV_v4_460.zip` | Complete prototype: 118 files, including its layers, tests and a checksum list (`SHA256SUMS_v4_460.txt`) |
| `Dashboard_v4_460.html` (inside the zip) | The prototype itself |

## Fingerprint check — done 2026-10-03

The plan (`docs/plan/Production_Rebuild_Plan.md`) records the frozen v4_460 by the MD5 fingerprint of `Dashboard_v4_460.html`: `2617a49f88227b6ed938bf1f6977dd4d`.

| What was checked | Fingerprint | Result |
|---|---|---|
| `Dashboard_v4_460.html` inside the zip (MD5) | `2617a49f88227b6ed938bf1f6977dd4d` | **Matches the plan** |
| `Dashboard_v4_460.html` inside the zip (SHA-256) | `4c460c17198ceaf70a51dd514f2b8328fd2a0dc3c8f0ea2cd648b386298153fe` | Matches the zip's own checksum list |
| All 117 files listed in `SHA256SUMS_v4_460.txt` | — | All match; none missing or changed |
| The zip itself (MD5) | `7416ab05af1cdb87b961e13b45765596` | Recorded here for future checks |
| The zip itself (SHA-256) | `885a5076a23fe3226068208f208149e18641e818656b2d4df5047f36e61775e5` | Recorded here for future checks |

The zip also contains `Dashboard_v4_460_LEGACY.html` (MD5 `dfeaef30df6c4ac9ff55ca2eada87456`). It is a different file from the frozen dashboard. The rebuild follows `Dashboard_v4_460.html`, the one the plan names.

To repeat the check:

```bash
md5sum SUMAN_STEELS_PV_v4_460.zip                              # zip fingerprint
unzip -p SUMAN_STEELS_PV_v4_460.zip Dashboard_v4_460.html | md5sum   # dashboard fingerprint
```

The prototype contains demo data only. Where the prototype and `docs/blueprint/` disagree, **the blueprint wins**: it records the owner's corrections.
