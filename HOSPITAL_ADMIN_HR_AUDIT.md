# Hospital Administration & HR Management Audit

**Repository:** `https://github.com/projectsatriowings/Hospital_Management_Software.git`  
**Branch:** `padhma-priya`  
**Starting Commit:** `c1789f051641b6a81774ab8b59d51ab0b5419cc6`

---

## 1. Capability Classification Matrix

| Workstream | Existing Implementation | Classification | Identified Gaps |
|---|---|---|---|
| **A. Employee Master** | `Employee`, `Staff`, `Doctor` models; `GET/POST /hr/employees`, `GET /hr/employees/:id`, `staff.ts` CRUD | **Partially implemented** | Missing `PUT /hr/employees/:id` (department/manager/designation transfer) and `PATCH /hr/employees/:id/status` (deactivation/separation/rejoin syncing `User.isActive` so deactivated staff lose login access). |
| **B. Recruitment & Onboarding** | Out of core schema; `hr/employees` onboarding creates `User` + `Employee` + `Staff` | **Optional / Deferred** | Keep separated; core HR onboarding already provisions `User` + `Employee`. |
| **C. Department & Designation** | `Department` model (`departments.ts` CRUD), `Employee.designation`, `Staff.departmentId` | **Complete and tested** | Reused directly; employee transfers update `Employee.departmentId` and `Staff.departmentId` together. |
| **D. Staff Accounts, Roles & Permissions** | `User`, `Role`, `UserRole`, `RolePermission` (`roles.ts` assign/unassign) | **Complete and tested** | Ensure `PATCH /hr/employees/:id/status` deactivates/reactivates `User.isActive` atomically. |
| **E. Shift & Duty Roster** | `DoctorSchedule` only | **Missing** | Implement `GET/POST /hr/shifts` (including overnight shifts) and `GET/POST /hr/rosters` with overlapping-shift conflict detection and `PATCH /hr/rosters/:id/status` swap/change approval. |
| **F. Attendance Management** | `Attendance` model; `GET /hr/attendance`, `POST /hr/attendance` | **Partially implemented** | Missing `POST /hr/attendance/check-in` (duplicate check-in prevention), `POST /hr/attendance/check-out` (rejects check-out without check-in, supports overnight shifts), and `PATCH /hr/attendance/:id/correct` with audit log. |
| **G. Leave Management** | `LeaveRequest` model; `GET/POST /hr/leaves`, `PATCH /hr/leaves/:id/approve` | **Partially implemented** | Missing overlapping-leave validation (`409 LEAVE_OVERLAP`), `POST /hr/leaves/:id/cancel`, and leave balance summary (`GET /hr/leaves/balances`). |
| **H. Payroll & Compensation** | `SalaryStructure`, `PayrollPeriod`, `Payslip` models; `POST /hr/payroll/run`, `GET /hr/payroll/payslips`, `GET /hr/payroll/periods` | **Defective / Partial** | `POST /hr/payroll/run` hardcoded `4500/750/350` instead of reading `SalaryStructure`! Missing `GET/PUT /hr/employees/:id/salary-structure`, `POST /hr/payroll/periods/:id/approve`, `POST /hr/payroll/periods/:id/pay` (preventing silent edits after approval and integrating with accounting `Journal`), and duplicate-run locking. |
| **I. Advances & Reimbursements** | None | **Missing** | Implement `GET/POST /hr/advances-reimbursements` and `PATCH /hr/advances-reimbursements/:id/approve` (status workflow + audit log). |
| **J. Performance, Training & Credentials** | `EmployeeCredential` model; `POST /hr/employees/:id/credentials`, `GET /hr/credentials` | **Partially implemented** | Add `GET/POST /hr/employees/:id/performance-training` for performance reviews and training records (permission-gated). |
| **K. Clinical Duty Allocation** | `ipd.ts` (`nurse-assignments`), `ot.ts` (`team` assignments) | **Complete and tested** | Reused directly (`NurseAssignment`, `SurgicalTeam`). |
| **L. Hospital Assets & Facilities** | `Asset`, `MaintenanceTask` models; `assets.ts` CRUD + breakdown + complete | **Partially implemented** | Missing `POST /assets/:id/transfer` (location/employee transfer) and `POST /assets/:id/dispose` (status `DISPOSED` with reason & audit log). |
| **M & N. Admin Approvals & HR Dashboard** | None | **Missing** | Add `GET /hr/dashboard` aggregating active/inactive headcount, department breakdown, expiring credentials, today's attendance, pending leaves, and payroll period totals. |
| **O. Frontend & UX** | `hr/employees/page.tsx`, `users/page.tsx`, `finance/assets/page.tsx` | **Partially implemented** | Wire Salary Structure, Payroll Approve/Pay, and HR Dashboard summary into `hr/employees/page.tsx`, and Asset Transfer/Dispose into `finance/assets/page.tsx`. |
| **P & Q. Security, Tenancy & Integrity** | `tenancy.ts` isolation, `requirePermission`, `AuditLog` | **Complete and tested** | Maintain strict tenant/employee ownership checks, salary confidentiality (`hr.employees.manage`), and atomic transactions. |
