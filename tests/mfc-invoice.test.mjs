import assert from "node:assert/strict";
import { updateMfcBilling, updateMfcPaymentStatus, validateBillingId, validateBillingUpdate, validatePaymentStatus } from "../cloudflare/src/mfc-invoice.js";

assert.equal(validateBillingId("bill_123"), "bill_123");
assert.throws(() => validateBillingId("../secrets"), /INVALID_BILLING_ID/);
assert.deepEqual(validateBillingUpdate({ dueDate: "2026-12-11", transferInfo: "名古屋銀行 春日井支店" }), {
  due_date: "2026-12-11", payment_condition: "名古屋銀行 春日井支店",
});
assert.throws(() => validateBillingUpdate({ dueDate: "2026-02-30" }), /INVALID_DUE_DATE/);
assert.throws(() => validateBillingUpdate({ dueDate: "2026-12-11", billingNumber: "other" }), /INVALID_BILLING_UPDATE_FIELDS/);
assert.throws(() => validateBillingUpdate({ transferInfo: "x".repeat(251) }), /TRANSFER_INFO_TOO_LONG/);
assert.deepEqual(validatePaymentStatus({ paymentStatus: 0 }), { payment_status: "0" });
assert.deepEqual(validatePaymentStatus({ paymentStatus: 2 }), { payment_status: "2" });
assert.throws(() => validatePaymentStatus({ paymentStatus: 3 }), /INVALID_PAYMENT_STATUS/);
const readOnlyEnv = { DB: { prepare() { return { bind() { return this; }, async first() { return { scope: "mfc/invoice/data.read", ciphertext: "unused" }; } }; } } };
await assert.rejects(updateMfcBilling(readOnlyEnv, "test-id", { dueDate: "2026-12-12" }), /MFC_WRITE_SCOPE_REQUIRED/);
await assert.rejects(updateMfcPaymentStatus(readOnlyEnv, "test-id", { paymentStatus: "2" }), /MFC_WRITE_SCOPE_REQUIRED/);
console.log("MF invoice validation checks passed.");
