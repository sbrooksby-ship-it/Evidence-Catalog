/**
 * Install as an on-edit trigger on the review spreadsheet.
 * Set PORTAL_ORIGIN and SHEET_REVIEW_WEBHOOK_SECRET in Script Properties.
 * Restrict script editing to trusted administrators.
 */
function syncClaimItemEdit(e) {
  if (!e || !e.range || e.range.getSheet().getName() !== "Claim Items" || e.range.getRow() === 1) return;
  const range = e.range;
  const sheet = range.getSheet();
  const row = range.getRow();
  const syncStatus = sheet.getRange(row, 15);
  if (range.getNumRows() !== 1 || range.getNumColumns() !== 1) {
    syncStatus.setValue("Not synced: edit one cell at a time; refresh from portal.");
    return;
  }
  const column = range.getColumn();
  if (![7, 11, 12].includes(column)) return;
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
    const email = e.user && e.user.getEmail();
    if (!email) throw new Error("Editor identity unavailable. Use the reviewer link instead.");
    const props = PropertiesService.getScriptProperties();
    const origin = props.getProperty("PORTAL_ORIGIN");
    const secret = props.getProperty("SHEET_REVIEW_WEBHOOK_SECRET");
    if (!origin || !/^https:\/\/[^/]+$/.test(origin) || !secret) throw new Error("Sync settings are missing or invalid.");
    const values = sheet.getRange(row, 1, 1, 15).getValues()[0];
    const status = String(values[6]).trim().toLowerCase();
    const decision = column === 7 ? status : "draft";
    if (!["draft", "approved", "revisions_requested", "rejected"].includes(decision) || (column === 7 && decision === "draft")) {
      throw new Error("Status must be approved, revisions_requested, or rejected.");
    }
    const entered = values[7] instanceof Date ? values[7].toISOString() : String(values[7]);
    const response = UrlFetchApp.fetch(origin + "/api/webhooks/sheet-review", {
      method: "post",
      contentType: "application/json",
      headers: { "x-sheet-secret": secret },
      payload: JSON.stringify({
        item_code: String(values[0]), editor_email: email, expected_stage: entered,
        request_id: Utilities.getUuid(), decision: decision,
        revised_copy: String(values[10] || ""), feedback_notes: String(values[11] || "")
      }),
      muteHttpExceptions: true
    });
    if (response.getResponseCode() !== 200) {
      let detail = "Review was not accepted.";
      try { detail = JSON.parse(response.getContentText()).error || detail; } catch (_) {}
      throw new Error(detail);
    }
    syncStatus.setValue(decision === "draft" ? "Draft saved" : "Decision saved; sync queued");
  } catch (error) {
    if (Object.prototype.hasOwnProperty.call(e, "oldValue")) range.setValue(e.oldValue);
    else range.clearContent();
    syncStatus.setValue("Not synced: " + String(error.message || error).slice(0, 200));
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}
