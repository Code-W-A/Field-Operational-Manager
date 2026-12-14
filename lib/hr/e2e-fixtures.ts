import type { Department, Employee, HrRequest } from "@/lib/hr/types"

/**
 * Fixture HR pentru Playwright (NEXT_PUBLIC_E2E_TEST_MODE=true).
 * `user1` este adminul mock din MockDataContext, deci cererile trebuie să aibă
 * `managerUid: "user1"` ca `subscribeHrRequestsForManager` să le livreze inbox-ului.
 */

export const E2E_HR_MANAGER_UID = "user1"
export const E2E_HR_DEPARTMENT_ID = "dept-operational"
export const E2E_HR_EMPLOYEE_MIHAI_ID = "emp-mihai"
export const E2E_HR_EMPLOYEE_DANIEL_ID = "emp-daniel"
export const E2E_HR_EMPLOYEE_MIHAI_NAME = "Mihai Codrut Sima"
export const E2E_HR_EMPLOYEE_DANIEL_NAME = "Daniel Ionut Stratulat"

export const E2E_HR_DEPARTMENTS: Department[] = [
  {
    id: E2E_HR_DEPARTMENT_ID,
    name: "Operational",
    active: true,
    createdAt: 1,
    updatedAt: 1,
  },
]

/**
 * «Cererile mele» în E2E: adminul mock (`user1`) este legat de fișa lui Mihai,
 * ca pagina să-i arate cererile (inclusiv bonul de decontat) și formularul de cerere nouă.
 */
export const E2E_HR_EMPLOYEES: Employee[] = [
  {
    id: E2E_HR_EMPLOYEE_MIHAI_ID,
    nume: "Sima",
    prenume: "Mihai Codrut",
    active: true,
    userUid: E2E_HR_MANAGER_UID,
    sectorIds: [E2E_HR_DEPARTMENT_ID],
    superiorUid: E2E_HR_MANAGER_UID,
  },
]

function request(overrides: Partial<HrRequest> & Pick<HrRequest, "id" | "kind" | "status" | "employeeId" | "employeeName" | "payload" | "createdAt">): HrRequest {
  return {
    requesterUid: "tech-1",
    sectorId: E2E_HR_DEPARTMENT_ID,
    managerUid: E2E_HR_MANAGER_UID,
    updatedAt: overrides.createdAt,
    ...overrides,
  }
}

/** Fotografie de bon 1×1 px, fără rețea în testele E2E. */
export const E2E_HR_RECEIPT_PHOTO =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

/** Inbox dispecer: 7 cereri, 2 angajați, 4 pending (default), dintre care un bon de decontat. */
export const E2E_HR_REQUESTS: HrRequest[] = [
  request({
    id: "hr-e2e-7",
    employeeId: E2E_HR_EMPLOYEE_MIHAI_ID,
    employeeName: E2E_HR_EMPLOYEE_MIHAI_NAME,
    kind: "BON",
    status: "pending",
    documentSerial: 41,
    createdAt: 7,
    payload: {
      kind: "BON",
      date: "2026-08-22",
      receiptNumber: "4567",
      amount: 45.5,
      reason: "Motorină pentru deplasarea la client",
      receiptPhotoUrl: E2E_HR_RECEIPT_PHOTO,
      receiptPhotoName: "bon.png",
    },
  }),
  request({
    id: "hr-e2e-1",
    employeeId: E2E_HR_EMPLOYEE_MIHAI_ID,
    employeeName: E2E_HR_EMPLOYEE_MIHAI_NAME,
    kind: "ADD_OVERTIME",
    status: "pending",
    documentSerial: 40,
    createdAt: 6,
    payload: { kind: "ADD_OVERTIME", date: "2026-08-21", overtimeHours: 2 },
  }),
  request({
    id: "hr-e2e-2",
    employeeId: E2E_HR_EMPLOYEE_DANIEL_ID,
    employeeName: E2E_HR_EMPLOYEE_DANIEL_NAME,
    kind: "ADD_OVERTIME",
    status: "pending",
    documentSerial: 39,
    createdAt: 5,
    payload: { kind: "ADD_OVERTIME", date: "2026-08-20", overtimeHours: 1.5 },
  }),
  request({
    id: "hr-e2e-3",
    employeeId: E2E_HR_EMPLOYEE_MIHAI_ID,
    employeeName: E2E_HR_EMPLOYEE_MIHAI_NAME,
    kind: "IN",
    status: "pending",
    documentSerial: 38,
    createdAt: 4,
    payload: { kind: "IN", date: "2026-08-19", startTime: "09:00", endTime: "11:00" },
  }),
  request({
    id: "hr-e2e-4",
    employeeId: E2E_HR_EMPLOYEE_DANIEL_ID,
    employeeName: E2E_HR_EMPLOYEE_DANIEL_NAME,
    kind: "ADD_OVERTIME",
    status: "approved",
    documentSerial: 37,
    createdAt: 3,
    payload: { kind: "ADD_OVERTIME", date: "2026-08-18", overtimeHours: 3 },
  }),
  request({
    id: "hr-e2e-5",
    employeeId: E2E_HR_EMPLOYEE_MIHAI_ID,
    employeeName: E2E_HR_EMPLOYEE_MIHAI_NAME,
    kind: "CO",
    status: "rejected",
    documentSerial: 36,
    createdAt: 2,
    payload: { kind: "CO", startDate: "2026-08-10", endDate: "2026-08-12" },
  }),
  request({
    id: "hr-e2e-6",
    employeeId: E2E_HR_EMPLOYEE_DANIEL_ID,
    employeeName: E2E_HR_EMPLOYEE_DANIEL_NAME,
    kind: "CFP",
    status: "approved",
    documentSerial: 35,
    createdAt: 1,
    payload: { kind: "CFP", startDate: "2026-08-04", endDate: "2026-08-05" },
  }),
]
