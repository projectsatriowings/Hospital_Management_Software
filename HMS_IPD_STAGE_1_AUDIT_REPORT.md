# HMS IPD Stage 1: Audit Report

Date: 24 December 2026. Audit panna code: `main`, commit `fb5a782`. Audit-ku apparam 4 High problems-um fix aachu; andha maatram innum commit pannala.

## Mudivu: PARTIAL

Audit-la medicine, OT, bill-la **4 High problems** kidaichudhu. **Naalum ippo fix aachu, test pass.** Innum 7 Medium, 6 Low irukku, adhanaala mudivu PARTIAL-aave irukku. Real hospital-la use pannradhukku munnadi M1 (bill total thappu) fix pannradhu nalladhu.

| Area | Verdict | Yen |
|---|---|---|
| A. Pharmacy, MAR | **PARTIAL** | H1, H2, H3 fix aachu. Emergency dose billing (M7) innum irukku. |
| B. Lab, X-ray, OT encounter | **PARTIAL** | Charge ellam sariyaana IPD bill-ku pogudhu. Aana same nerathula orders potta bill total thappaa kaattudhu, double click-la 2 orders varudhu. |
| C. OT billing | **PARTIAL** | Fee, tariff sari. H4 fix aachu. M3, M4 innum irukku. |
| D. Bed charge, transfer | **PASS** | Rate, transfer, cleaning task, duplicate protection ellam sari. Pazhaya beds-ku rate podanum (M5). |

Critical: 0. High: 0 (4 fix aachu). Medium: 7. Low: 6.

**Mukkiyam:** Stage 1 code-um naan dhaan ezhudhinen, indha audit-um naan dhaan pannen. Munnadi kudutha Stage 1 report-la pharmacy, OT "completed and tested"-nu sonnen. Adhu normal flow-ku mattum unmai. Keezha irukka High problems andha tests-la cover aagala. Fix-um naan dhaan pannen, so innoru developer-um oru thadava paakradhu nalladhu.

## High (4-um fix aachu)

**H1. Pharmacy kudutha medicine-ku mela dose kudukka mudinjadhu.** Mudhal naal doses mattum dhaan pharmacy-ku ponadhu. 2nd day-la irundhu nurse "add dose" button-la record pannaa pharmacy check illa, stock kuraiyala, bill aagala.
- Munnadi: 3 tablets dispense, 4 doses kuduthaachu, bill-la 3 mattum.
- Fix: dispense panna doses mudinjaa pudhu dose block aagum. Chart-la **"Request next doses"** button vandhirukku (doctor, nurse rendu perum use pannalaam). Adhu adutha naal doses-ah chart-la podum, pharmacy-ku pudhu request anuppum. Pharmacy dispense pannumbodhu stock kuraiyum, bill aagum.
- Emergency dose (reason + doctor) munna maadhiriye velai seiyum.
- Veliya vaangina medicine-ku limit illa.
- Syrup maadhiri oru bottle-la pala dose: pharmacist bottle dispense panni request-ah close pannaa, andha request-oda ellaa doses-um kudukkalaam.
- OPD-la adhiga tablets vaangi irundhaa, adhu mudhalla use aagum. Pharmacy-ku thevai illaama request pogaadhu.
- Idam: [medicationSupplyService.ts](apps/api/src/services/medicationSupplyService.ts), [pharmacyRequestService.ts](apps/api/src/services/pharmacyRequestService.ts), [ipd.ts](apps/api/src/routes/ipd.ts)

**H2. Same nerathula rendu dispense panna stock-um bill-um double aanadhu.**
- Munnadi: 3 tablets order-ku 6 stock-la kuraindhudhu, ₹30-ku badhil ₹60 bill.
- Fix: oru prescription-ah ore nerathula oruthar mattum dhaan dispense panna mudiyum. Rendaavadhu aal-ku "already dispensed" varum. Double click-ku pazhaya result-e thirumba varum.
- Idam: [pharmacy.ts](apps/api/src/routes/pharmacy.ts)

**H3. OPD-la ezhudhina medicine admission-ku apparam dispense panna OPD bill-ku ponadhu.**
- Munnadi: ₹20 medicine IPD bill-la varala, discharge screen-layum kaattala.
- Fix: patient ward-la irundhaa ella dispense-um IPD bill-ku pogum. Pharmacy slip-layum "Paid (CASH)"-ku badhil "Added to inpatient bill"-nu varum.
- Gavanam: patient ward-la irukkumbodhu veettuku eduthuttu pora medicine dispense pannaalum IPD bill-ku dhaan pogum. Counter sale (POS) maarala.
- Gavanam: rendu active admission irukka patient-oda OPD medicine-ah dispense pannaa error varum. Endha bill-nu system guess pannaadhu.
- Idam: [pharmacy.ts](apps/api/src/routes/pharmacy.ts)

**H4. Same implant-ah rendu thadava save panna rendu thadava bill aanadhu.**
- Munnadi: ₹6,000 implant, bill ₹12,000.
- Fix: same surgery-la same serial / lot number thirumba vandhaa save aagaadhu, bill aagaadhu. Adhe lot-la innoru piece-naa `LOT-2` maadhiri number podanum.
- Innum irukku: serial number podaama rendu thadava save pannaa block aagaadhu. So serial number podradhu nalladhu.
- Idam: [ot.ts](apps/api/src/routes/ot.ts)

## Medium

| No | Problem | Epadi confirm pannen |
|---|---|---|
| M1 | Same nerathula 3 orders potta bill lines ₹2,900, aana bill total ₹1,300 kaattudhu. Bill finalize pannumbodhu sari aagidudhu. ([chargeCaptureService.ts:336](apps/api/src/services/chargeCaptureService.ts:336)) | Test |
| M2 | Lab / scan order same request rendu thadava same nerathula vandha 2 orders, 2 charges. ([orderDeduplication.ts:18](apps/api/src/utils/orderDeduplication.ts:18)) | Test |
| M3 | Ore surgery request-ah rendu per same nerathula book panna rendum book aagudhu. Rendaiyum complete panna fee rendu thadava varum. ([ot.ts:667](apps/api/src/routes/ot.ts:667)) | Booking: test. Double fee: code |
| M4 | Discharge aana patient-ku apparam implant pota, pay pannaadha pudhu charge varudhu, aana warning illa. | Test |
| M5 | Bed rate, bed create pannumbodhu mattum dhaan poda mudiyum. Pazhaya 178 beds-layum rate illa. Tariff-um illana ₹1,200 / ₹2,500 (private) / ₹4,500 (ICU) default dhaan bill aagum. ([ipdBedService.ts:39](apps/api/src/services/ipdBedService.ts:39)) | Code, database count |
| M6 | Radiology worklist-la pudhu order form-la ₹120 already fill aagi irukku. Staff maathalana, hospital price list-la vera price irundhaalum ₹120 dhaan bill aagum. ([radiology.ts:514](apps/api/src/routes/radiology.ts:514)) | Code |
| M7 | Emergency-la pharmacy-ku munnadi kudutha dose, pharmacy apparam dispense pannalana bill aagaadhu. Audit log-la mattum irukkum. | Code |

## Low

| No | Problem |
|---|---|
| L1 | Price set pannalana lab ₹50, scan ₹120, nursing ₹350-nu code-la irukka default bill aagudhu, warning illa. |
| L2 | Web lint-la 14 errors, 18 warnings. Error lines edhuvum Stage 1-la maathinadhu illa. API-ku lint setup-e illa. |
| L3 | Pazhaya tests-la 21 fail. Ellame Stage 1-ku munnadiye fail (keezha paarunga). |
| L4 | Pazhaya data: 4 patients-ku rendu active admission. 29 ward patients-oda IPD bill OPD/ER visit-odaye serndhu irukku (Stage 1-ku munnadi admission). |
| L5 | Rendu payment ore nerathula vandhaa, romba rare-aa account number (journal number) onnaagi oru payment fail aagum. Thirumba pay pannaa sari aagum. Fix test odumbodhu oru thadava vandhudhu. ([glPostingService.ts:187](apps/api/src/services/glPostingService.ts:187)) |
| L6 | Admission-la default diet order automatic-aa podanum, aana code thappaala adhu eppavume podala. ([ipd.ts:842](apps/api/src/routes/ipd.ts:842)) |

## Sariyaa irukkaradhu

**A. Pharmacy, MAR**
- Medicine dispense pannumbodhu mattum bill aagudhu. Dose kudukkumbodhu medicine charge varaadhu.
- 5 Rights-la onnu tick pannalana kooda save aagaadhu. Nurse, time, 5 tick ellam audit log-la irukku.
- Konjam konjamaa dispense, return, stop, bill credit sari. Rendu nurse ore tablet-ah kudukka mudiyaadhu.

**B. Lab, X-ray, OT**
- Screen pazhaya OPD visit anuppinaalum charge current IPD bill-ku dhaan pogudhu.
- Rendu active admission irundha system guess pannaadhu, error kaattum.
- Vera patient visit, vera hospital data block aagudhu.

**C. OT**
- Booking fee, illana tariff. Rendum illana bill aagaadhu, warning varum. Pazhaya ₹5,000 guess eduthaachu.
- Rendu per same nerathula "Complete" panna fee oru thadava dhaan.

**D. Bed**
- Transfer naal-la costly bed rate mattum, rendu full day illa.
- 4 screens same nerathula bill update pannaalum oru naal-ku oru charge.
- Kaali aana ovvoru bed-kum cleaning task varudhu. Cleaning mudiyaama yaarukum tharaadhu.
- Transfer fail aana edhuvum maaraadhu.
- Brief-la `Bed.dailyRate`-nu irukku, aana beds table-la andha column illa. Rate `SystemSetting`-la save aagudhu, bill-la sariyaa use aagudhu.

**Code quality**
- Stage 1-la database schema, migration maathala. Admission, dispense, MAR, transfer, discharge ovvonnum ore transaction.
- Bed charge mattum transfer mudinja apparam thaniyaa post aagudhu. Fail aana message varum, audit log-la irukkum, bill check pannumbodhu thirumba post aagum.
- Permission, hospital-wise data separation, audit log tests pass.
- Existing data-la (test hospitals thavira) duplicate charge 0, thappaana open bill total 0. So indha problems ippo varaikkum real data-va kedukkala.

## Odina tests

| Check | Result |
|---|---|
| Stage 1 tests (5 files, 4 pudhu tests serthu) | **46 / 46 pass** |
| Audit tests (1 file) | **13-la 9 pass, 4 fail** (M1 to M4 mattum). Fix-ku munnadi 4 pass, 9 fail |
| Related pazhaya tests (12 files) | 170-la 149 pass, 21 fail. Fix-ku munnadiyum adhe 21 |
| Prisma validate, migration status | Audit-la pass. Fix-la schema maarala, so thirumba odala |
| TypeScript (web, API) | Pass |
| Web production build | Pass |
| Web lint | Audit-la 14 pazhaya errors. Maathina screens-la pudhu error illa |
| Browser | Test hospital-la: dose block, "Request next doses", pharmacy queue, dispense, slip ellam sari |

Fix pannumbodhu tests en oru thappaiyum pudichudhu: medicine illaadha patient-ah discharge pannaa matha patients-oda prescriptions cancel aagura maadhiri irundhudhu. Adhai udane sari panni, adhukku thani test-um pottuten. Real data-la adhu edhaiyum maathala.

Oru discharge test, rendu test ore nerathula odumbodhu L5-naala fail aachu; thaniyaa odumbodhu pass. Oru pazhaya test (`qa-pending-fixes`) code irukka file per-ah paakudhu, code vera file-ku ponadhaala andha per-ah test-la maathinen.

21 pazhaya failures: adhula 7-ah innaiku Stage 1-ku munnadi irundha code-la odi paathen, adhe 7 fail. Baaki 14 munnadi edutha baseline list-la irukku.

Muzhu test suite indha audit-la odala.

### Workflow tests

| Workflow | Result |
|---|---|
| 1. OPD to IPD | Pass (H3 fix aachu) |
| 2. ER to IPD | Pass |
| 3. Order, dispense, MAR | Pass (H1, H2 fix aachu) |
| 4. Lab, X-ray | Pass, aana M1, M2 |
| 5. OT, implant | Pass (H4 fix aachu), aana M3, M4 |
| 6. Transfer, cleaning | Pass |
| 7. Discharge, final bill | Pass (H3 fix aachu) |

Tests team-oda shared Neon database-la, pudhusaa create panna test hospitals-la odichu. Existing hospital data maathala, delete pannala.

## Files

**Fix-la maathinadhu** (innum commit pannala):
- API: `routes/ipd.ts`, `routes/pharmacy.ts`, `routes/ot.ts`, `services/medicationSupplyService.ts`, `services/dischargeFinalizeService.ts`, pudhusu `services/pharmacyRequestService.ts`
- Web: IPD chart, pharmacy prescriptions screen, `lib/api.ts`
- Tests: Stage 1 medication, discharge, rules; `qa-pending-fixes`
- Audit-la pudhusaa vandhadhu: `tests/ipd-stage1-audit.test.ts` (M1 to M4 fix aagura varaikkum 4 tests red-aa irukkum), indha report

Database schema, migration maarala.

**Padichadhu:**
- Routes: `ipd`, `pharmacy`, `ot`, `laboratory`, `radiology`, `housekeeping`, `opd`, `billing`, `dischargeSummary` (IPD sambandhapatta parts)
- Services: `chargeCapture`, `medicationSupply`, `dispensedQuantity`, `tariffPrice`, `ipdBed`, `admission`, `billingClearance`, `dischargeFinalize`, `glPosting` (Stage 1 changes)
- `orderDeduplication.ts`, Prisma schema, migrations
- Screens: IPD chart, OT, bed board, radiology worklist, pharmacy prescriptions, order panel (sambandhapatta parts)
- Stage 1 tests, test helper

## Regression risk

- **Bill posting (M1):** ellaa department-um ore code use pannudhu. Fix pannumbodhu OPD, lab, pharmacy, billing tests thirumba odanum.
- **Dose limit (H1):** oru dose-ku 2 tablets-naalum pharmacy request-la 1 dose = 1 unit-nu dhaan pogudhu (Stage 1-la irundhe appadi dhaan). Real staff kooda oru thadava paakanum.

## Manual-aa innum test pannanum

Browser-la mela sonna medicine flow mattum paathen. Idhellam staff kooda paakanum:

1. 2 naal irukka patient: "Request next doses", dispense, dose, bill.
2. Rendu computer-la same prescription ore nerathula dispense.
3. Syrup, injection, SOS medicine doses.
4. OPD prescription irukka patient-ah admit panni discharge varaikkum bill.
5. Implant save panni thirumba same serial number save.
6. Discharge print, final bill PDF.
7. Real staff logins-la (doctor, nurse, pharmacist, billing) muzhu flow.
