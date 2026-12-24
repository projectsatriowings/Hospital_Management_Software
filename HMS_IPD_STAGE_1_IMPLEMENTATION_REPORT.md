# HMS IPD Stage 1: Implementation Report

Date: 24 December 2026. Base: branch `main`, commit `cc201ef`. Stage 1 was committed as `1c8f560` and merged to `main` as `e9f61cc` on 24 December. The follow-up fixes in section 18 were added to `main` after that, on the same day.

## 1. Findings reviewed

The brief names two audit files, `HMS_IPD_WORKFLOW_AUDIT_REPORT.md` and `HMS_IPD_INSURANCE_WORKFLOW_AUDIT_REPORT.md`. **Neither file exists on this PC, in any branch or in the git history**, so they could not be read. The work follows the findings listed in the brief itself. Each one was checked in the code before anything was changed, and some new ones were found while testing.

## Status of every task

| Task | Classification |
|---|---|
| 1. Admission (OPD, ER, direct, cancel) | COMPLETED AND TESTED |
| 2. Ward, bed and transfer | COMPLETED AND TESTED |
| 3. Doctor rounds and clinical records | COMPLETED AND TESTED |
| 4. Nursing: assessments, vitals to the ward chart | COMPLETED AND TESTED |
| 4. Nursing: closed-stay checks on intake/output and nurse assignment | IMPLEMENTED BUT NOT FULLY TESTED (same shared check as rounds, no test of its own) |
| 4. NEWS2 formulas | ALREADY WORKING – NO CHANGE REQUIRED |
| 5. Pharmacy and MAR | COMPLETED AND TESTED |
| 6. Laboratory and radiology | COMPLETED AND TESTED |
| 7. Operation theatre | COMPLETED AND TESTED |
| 8. Running bill (self-pay) | COMPLETED AND TESTED |
| 8. Message and audit entry when a charge fails | IMPLEMENTED BUT NOT FULLY TESTED (the discharge block is tested; a real database failure was not simulated) |
| 8. Same tariff code in two hospitals | IMPLEMENTED BUT NOT FULLY TESTED (used by the scenarios; the duplicate-code message has no test) |
| 9. Discharge | COMPLETED AND TESTED |
| Tenant isolation, cross-branch block, discharge types, summary PDF | ALREADY WORKING – NO CHANGE REQUIRED |
| Production web build | COMPLETED AND TESTED: the build passes after the follow-up fixes, see section 16 |

## 2. Confirmed and fixed

### Admission
| Finding | Evidence before | Fix |
|---|---|---|
| Admission was not one transaction | The encounter was created first, so a failed admission left an orphan encounter | One transaction creates the encounter, takes the bed, creates the admission and writes the audit entry |
| Two requests at once could admit a patient twice | The duplicate check ran outside the transaction. The database holds 4 patients with more than one active admission | Per-patient database lock with the check inside the transaction |
| Admission number collision failed the request | Random 4 digits, no retry | The whole transaction is retried with a new number, up to 5 times |
| Source visit was not checked against the patient | Any encounter id in the tenant was accepted | `ENCOUNTER_PATIENT_MISMATCH`, `ENCOUNTER_CLOSED` |
| OPD admission advice reused the OPD encounter for the stay | Ward charges landed on the outpatient visit | A separate IPD encounter, linked through `sourceEncounterId` |
| Cancel left things open | The IPD encounter stayed open and the ER visit stayed closed | Cancel closes the stay's encounter and reopens the ER visit. The patient can be admitted again from the same visit |

### Beds and transfer
| Finding | Evidence before | Fix |
|---|---|---|
| `Bed.dailyRate` was ignored | The Add Bed form sends it, but **the column does not exist** in the schema or the database, so the value was dropped | Stored per bed in the existing `SystemSetting` table, returned by `GET /ipd/beds` and used for billing. No migration |
| Hardcoded 1200 / 2500 / 4500 | Tariff lookups never matched the prefixed, upper-case codes that are stored | Price order: the bed's own rate, then the hospital tariff, then the old amounts as a last resort |
| A transfer day could be billed twice | Each allocation was billed on its own | One charge per 24-hour stay day, at the costliest bed used that day. A move to a costlier bed adds only the difference |
| A bed could be freed before terminal cleaning finished | Any completed housekeeping task freed the bed | The bed is freed only when no other cleaning task is open |

### Nursing and clinical records
| Finding | Fix |
|---|---|
| Notes, rounds, assessments, intake/output and nurse assignment were accepted on closed admissions | Active-admission check on all of them |
| Vitals taken in the OPD form for an admitted patient never reached the ward chart (the write used a field that does not exist, and the error was hidden) | The field is removed and the vitals and NEWS2 now reach the chart |

NEWS2 formulas were not touched.

### Pharmacy and MAR
| Finding | Fix |
|---|---|
| A ward medicine order did not reach the pharmacy as a usable prescription | The order creates the pharmacy request in the same transaction |
| MAR did not know what was dispensed | Each order shows Waiting / Partly dispensed / Dispensed / Returned / Cancelled |
| A dose could be given before dispensing | Blocked. An emergency dose needs a reason and an authorising doctor, who is notified. It is audited |
| Rs. 150 was billed for every dose on top of the medicine | The medicine is billed once, when dispensed. A nursing fee applies only if the hospital sets tariff code `IPD-MAR-DOSE` |
| A doctor could not stop a medicine | New stop action: cancels the open doses and the pharmacy request |
| Returned quantities still counted as dispensed; the return credit left out tax | Net quantities everywhere; the credit equals what was billed |
| `POST /pharmacy/prescriptions/:id/complete` crashed | Fixed and audited |
| The pharmacy print said "Paid (CASH)" for a ward patient who had paid nothing | It now shows Paid 0.00, the balance and "Added to inpatient bill" |

### Laboratory, radiology and OT
| Finding | Fix |
|---|---|
| Orders for an inpatient could be billed on an old OPD visit sent by the screen | The server finds the active stay itself. With two active stays it refuses (`AMBIGUOUS_ACTIVE_ADMISSION`) unless the order names one of them |
| Radiology charged Rs. 120 when no price was sent | The diagnostic catalog price is used first |
| Surgery always billed Rs. 5000 | Price order: fee entered at scheduling, then the procedure's tariff, then tariff `OT-PROCEDURE`. With none, nothing is billed and a warning is shown |
| Implants could be billed at purchase cost | Billed at the tariff or the product's selling price, through central charge capture. Purchase cost is kept only in the audit log |

### Billing and discharge
| Finding | Fix |
|---|---|
| **The first bill of a hospital with no chart of accounts could never be finalized** (403 `TENANT_VIOLATION`) | The default accounts are now committed before the journal is written |
| A second hospital could not use a tariff code another hospital already had | Its code is stored with the hospital's prefix |
| Charge failures were silent | They are returned as `billingSync` / `billingWarning`, audited as `BILLING_SYNC_FAILED`, and block the discharge |
| Two discharge routes had different rules | One shared path checks bills, bed charges, pending doses, critical results and the summary |
| The billing desk's clearance left out bed days, so it could say "cleared" while the ward chart said money was due | Both now add the bed days first and show the same amount |
| A transfer or cancellation at the same moment as a discharge could leave a bed occupied | The three actions take turns on one admission |
| The legacy summary endpoint could overwrite an approved summary | 409 `DISCHARGE_SUMMARY_LOCKED` |
| Any user with the edit permission could approve a summary | Only a doctor (or full administrator) can approve or amend |

## 3. Already working or not reproducible

- **Cross-tenant wards and beds:** the shared database layer already blocked these. Tests now prove it, and clearer checks were added.
- **Double allocation of a bed:** the claim was already conditional. 0 beds in the database have two active allocations.
- **Discharge types, summary PDF, OT status steps, 5-Rights checks, NEWS2:** working, left as they were.

## 4. Files

**New (API services):** `admissionService.ts`, `ipdBedService.ts`, `medicationSupplyService.ts`, `dispensedQuantityService.ts`, `tariffPriceService.ts`

**Changed (API):** routes `ipd.ts`, `dischargeSummary.ts`, `housekeeping.ts`, `opd.ts`, `pharmacy.ts`, `laboratory.ts`, `radiology.ts`, `ot.ts`, `billing.ts`; services `billingClearanceService.ts`, `dischargeFinalizeService.ts`, `glPostingService.ts`

**Changed (web):** `ipd/chart/[id]/page.tsx` (pharmacy status, emergency dose fields, Stop medicine, discharge blocker text), `operations/ot/page.tsx` (optional procedure fee, billing warnings), `pharmacy/prescriptions/page.tsx` (ward orders no longer print as paid in cash), `lib/api.ts` (one call)

**Tests:** new `ipd-stage1-*.test.ts` and `helpers/ipdHospital.ts`. Five older tests were updated: `e2e-9of10-checklist`, `final-handover-fixes` (a dose the pharmacy has not dispensed now needs the emergency authorisation), `ipd-discharge-clearance` (the bed charge is part of the amount due, and a summary is required), `qa-pending-fixes` and `handover-dec18-fixes` (the last two and the first look for text in files that moved).

`apps/web/src/lib/tour/hospitalGuides.ts` was changed at the same time. It belongs to the earlier tour work, not to Stage 1.

## 5. API endpoints

**New:** `POST /ipd/medication-orders/:orderId/discontinue`

**Changed, same address and compatible response:**
- `/ipd`: `POST /wards`, `GET|POST /beds`, `PATCH /beds/:id/status`, `POST /admissions`, `POST /admissions/:id/allocate-bed`, `/transfer`, `/cancel`, `/discharge`, `/discharge-summary`, `GET /admissions/:id/billing-clearance`, `POST /admissions/:id/medication-orders`, `POST /mar/:id/administer`, and the nursing, rounds and nurse-assignment endpoints
- `/discharge-summaries`: save, approve, amend, finalize-discharge
- `/pharmacy`: queue, prescription detail, complete, dispense, returns
- `POST /laboratory/orders`, `POST /radiology/orders`, `POST /opd/encounters/:id/admission-advice`, `POST /opd/encounters/:id/vitals`
- `/ot`: requests, schedules, schedule status, implants
- `/housekeeping/tasks/:id/complete`, `/verify`
- `POST /billing/tariffs`, `GET /billing/clearance/admission/:id`

## 6. Database

**No schema change and no migration.** Two values use the existing `SystemSetting` table: `bed_daily_rate_<bedId>` and `ot_procedure_fee_<scheduleId>`. No historical row was changed or deleted. The tests ran on the shared Neon database and only created their own test hospitals (codes starting `IPDS1-`, plus those of the older tests), which remain there.

## 7. Admission workflow

Verified in `ipd-stage1-admission-beds` (12 of 12 passed): OPD advice opens a separate stay and the bed admits the patient; ER triage leads to an emergency admission; two requests at the same moment give one admission and no spare encounter; a taken bed rolls everything back; another patient's visit is refused; cancelling an ER admission reopens the ER visit and allows a new admission.

## 8. Bed allocation and transfer

Same file: General to ICU to General keeps the history, charges each day once and sends each bed to cleaning; the bed's own rate and the hospital tariff are both used; two patients never get one bed; one patient asked into two beds ends in one.

## 9. Doctor and nursing workflow

Rounds, assessments and care plans are written during a full stay, and a round is refused after discharge. Vitals from the OPD form reach the ward chart. Checked on screen: the nurse sees "Waiting for pharmacy"; the doctor sees "Stop medicine", the nurse does not.

## 10. Pharmacy and MAR

`ipd-stage1-medication` (7 of 7 passed): partial dispensing, stock and bill move once, a repeated request changes nothing, two nurses cannot use the same tablet, emergency dose with reason and doctor, stopping, returning, missed and delayed doses, optional nursing fee. Checked on screen: the dose window asks for the emergency reason and doctor, and keeps the sign button off until they are filled.

## 11. Laboratory and radiology

`ipd-stage1-orders-ot` (6 of 6 passed, with OT): orders land on the stay even when the screen sends an old visit; the same request twice is one order; an unacknowledged critical value blocks the discharge; OPD orders stay on the OPD visit; two active stays are never guessed between.

## 12. Operation theatre

Same file: the booked fee is billed once; implants use the tariff; with no price a warning is shown and nothing is invented. Checked on screen: the booking form shows the optional fee.

## 13. Billing

Scenario G: bed, medicine, laboratory and other services make one correct bill, paid by advance and then cash, without insurance. The billing desk and the ward chart now show the same amount.

## 14. Discharge verification

`ipd-stage1-discharge` (9 of 9 passed): plan, summary, approval, settlement, discharge and bed cleaning; a signed summary cannot be overwritten; office staff can neither approve nor discharge; pending doses block; two clicks discharge once; a transfer at the same moment leaves no bed occupied; discharge types are kept.

## 15. Automated test results

| Tests | Result |
|---|---|
| Stage 1 calculation rules | 8 of 8 passed |
| Scenarios A, B, F, I | 12 of 12 passed |
| Scenario C | 7 of 7 passed |
| Scenarios D, E | 6 of 6 passed |
| Scenarios A, G, H, I | 9 of 9 passed |
| **Stage 1 total** | **42 of 42 passed** |

These use a real database and real role permissions. Two mistakes in the software were found only by running them: the first-bill failure and the shared tariff code.

**On-screen check in a local test hospital:** one patient was taken through admission, medicine, part dispensing, a dose, a second dispensing, transfer, bill, two payments, discharge and bed cleaning. The bill was Rs. 4175 as calculated. A second patient went through a lab test with a report upload and a surgery; the bill was Rs. 9300 as calculated. The emergency admission, nursing notes, scan image and verification, advance payment, summary PDF and next-day bed charge were not walked through on screen.

## 16. Build results

| Check | Result |
|---|---|
| API type check and build | Passed |
| Prisma schema validation | Passed |
| Web compile | Passed |
| Web type check, and so the production web build | Passed after the follow-up fixes (section 18). **Correction:** an earlier version of this report said 3 errors in the code blocked the build. Only the one in `inventory/page.tsx` was real. The two "3xl" errors came from an old local build of the shared UI package on this PC |

## 17. Regression check of existing modules

The older tests were run on the code before Stage 1 and again after it. Many already failed before, so the two runs were compared failure by failure, with the reason.

**Result: no failure was traced to Stage 1.** All 92 test files were run (761 tests including the 42 new ones). 76 older tests in 36 files fail. 75 of them fail on the earlier code too. The other one, in `role-matrix-e2e`, could not start in the earlier run; it checks a role list that Stage 1 did not change (a Hospital Admin may register patients).

| Module | Evidence |
|---|---|
| OPD | `opd-ui-workflows` and `prescription-pad-api` pass. `opd` has the same 3 failures as before |
| Emergency | `pharmacy-er` (18) and `er-escalation-and-counts` pass |
| ICU, blood bank, sterilization, ambulance | These groups in `inpatient-operations` pass. That file has the same 7 failures as before, 2 of them because the test expects a discharge with an unpaid bed charge |
| Outpatient billing | Finalizing, paying and printing a receipt failed before for a new hospital and now pass |
| Security | `security-isolation` (16), `tenancy` and `critical-security-fixes` pass |
| Beds | The test that two people cannot book one bed passes |

Five long tests stopped at the 30-second limit because the shared database is far away. They were repeated with a longer limit: four pass. The fifth fails at the same line on the earlier code, because it expects an unpaid patient to be discharged.

## 18. Remaining issues

**Please decide or check**
1. **4 patients already have more than one active admission.** Not changed. Staff should close the wrong one; until then new orders for them ask which stay is meant.
2. **Bed price changes.** Tariffs are now really read. Hospitals whose bed tariff is Rs. 1500 will be charged 1500 instead of 1200 for new days.
3. **Surgeries without a fee or tariff are no longer billed Rs. 5000.** A warning appears instead, so procedure tariffs should be entered.
4. **There is no screen to enter tariffs.** The server can store them, but no page uses it, and the CSV import for tariffs writes to a table that does not exist, so it fails. New hospitals get one IPD price automatically: general ward bed, Rs. 1500 a day. Until a screen exists, use the bed's Daily Rate and the surgery's Procedure Fee, which do have fields. ICU and private beds without a rate use 4500 and 2500. Implants without a price show a warning.
5. **Doctors cannot acknowledge a critical lab result.** Only roles with lab result entry or validation can, and an open one blocks the discharge. The lab team has to record that the doctor was told. This is the existing permission, so it was not widened without your decision.
6. **Lab values cannot be typed on screen.** The worklist only accepts a report file (since commit `ad145ad`). So the critical value alert, which blocks a discharge, can only be raised through the server.

**Known limits**
- MAR schedules only the first day of doses, as before. Later doses are added on demand.
- Once an order is fully dispensed, the system does not count tablets against further doses (bottles and vials hold many doses).
- Investigations ordered inside the OPD consultation still have no automatic charge.
- The automatic default diet order on admission has never worked (hidden error). Diet is outside Stage 1, so it was left alone.
- Two server actions have no button yet: returning a dispensed medicine, and the OPD admission advice (the ward uses New Admission with source "OPD Clinic").
- The OT clash check runs just before the booking transaction, not inside it.

**Already on `main`, not part of Stage 1**
- **Fixed after Stage 1, on request (24 December):**
  - **Stock & Stores > New Item** now also saves the opening stock. If the stock is refused, the message says the item was saved and gives the reason.
  - The lab worklist no longer stays on "Loading" when it refreshes itself or when the open tab is clicked again.
  - A scan report without an image now shows the reason in the report window.
  - Two type errors that came with the 24 December merge: a label style in `platform/onboarding/page.tsx`, and a wrong variable in `licenseQuota.ts` that would have stopped adding a branch for hospitals with licence limits.
- `Doctor.consultationFee` is in the schema without a migration. On this PC the generated database client is older than the schema, so adding a doctor fails (4 tests in `doctor-access`).
- The pharmacy print for OPD prescriptions still says "Paid (CASH)" although dispensing records no payment.

## 19. Deployment and rollback

**Deploy (only after approval):** include the follow-up fixes above, deploy the API and web together, and run no migration. Before that, set the Daily Rate of each bed. Tariffs for implants, procedures and the nursing fee (`IPD-MAR-DOSE`) must be entered through the server for now, see section 18.

**Rollback:** redeploy the previous version. There is no database step. The two kinds of `SystemSetting` rows are ignored by the old code. Bills made meanwhile stay valid.

Implementation has stopped here. No Stage 2, insurance, TPA or cashless work was started.
