// The MySQL / MariaDB tables. Safe to run again: every statement is IF NOT EXISTS.
// Text is utf8mb4 with binary comparison (as SQLite compared text), except e-mail addresses, which ignore case.
// Dates and times are ISO text ("2026-12-22T10:15:00.000Z" / "2026-12-22"), as before, so they sort and compare as text.
// Free text is TEXT; columns that are keys or have a default are VARCHAR. Settings, sequences and jobs use `name`
// (KEY is a reserved word in MySQL).

const T = "TEXT";
const TABLE = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin";
const ID = "id INT NOT NULL AUTO_INCREMENT PRIMARY KEY";

export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    ${ID}, name ${T} NOT NULL, email VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
    password_hash ${T} NOT NULL, is_admin INT NOT NULL DEFAULT 0, has_construction INT NOT NULL DEFAULT 1,
    active INT NOT NULL DEFAULT 1, created_at ${T} NOT NULL, deleted_at ${T}, job_title ${T},
    UNIQUE KEY ux_users_email (email)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash VARCHAR(128) NOT NULL PRIMARY KEY, user_id INT NOT NULL, expires_at ${T} NOT NULL, created_at ${T} NOT NULL,
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS companies (
    ${ID}, name ${T} NOT NULL, is_construction INT NOT NULL DEFAULT 1, active INT NOT NULL DEFAULT 1
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS co_suppliers (
    ${ID}, company_id INT NOT NULL, name ${T} NOT NULL, phone ${T}, email ${T}, address ${T}, trn ${T}, contact_person ${T},
    active INT NOT NULL DEFAULT 1, created_at ${T} NOT NULL, trade_licence ${T}, categories ${T}, bank_account ${T},
    CONSTRAINT fk_sup_company FOREIGN KEY (company_id) REFERENCES companies(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_sites (
    ${ID}, company_id INT NOT NULL, code ${T} NOT NULL, name ${T} NOT NULL, kind VARCHAR(40) NOT NULL DEFAULT 'project',
    store_name ${T} NOT NULL, project_ref ${T}, active INT NOT NULL DEFAULT 1, lat DOUBLE, lng DOUBLE, radius_m INT NOT NULL DEFAULT 300,
    CONSTRAINT fk_sites_company FOREIGN KEY (company_id) REFERENCES companies(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_zones (
    ${ID}, site_id INT NOT NULL, name ${T} NOT NULL,
    CONSTRAINT fk_zones_site FOREIGN KEY (site_id) REFERENCES mr_sites(id) ON DELETE CASCADE
  ) ${TABLE}`,
  // Stock → Floors: the floors of a site, lowest first. One that was used is switched off, never deleted.
  `CREATE TABLE IF NOT EXISTS mr_floors (
    ${ID}, site_id INT NOT NULL, name VARCHAR(80) NOT NULL, pos INT NOT NULL DEFAULT 0, active INT NOT NULL DEFAULT 1,
    CONSTRAINT fk_floors_site FOREIGN KEY (site_id) REFERENCES mr_sites(id) ON DELETE CASCADE
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_roles (
    ${ID}, company_id INT NOT NULL, user_id INT NOT NULL, role VARCHAR(40) NOT NULL, site_id INT, created_at ${T} NOT NULL,
    KEY ix_roles (company_id, user_id),
    CONSTRAINT fk_roles_company FOREIGN KEY (company_id) REFERENCES companies(id),
    CONSTRAINT fk_roles_user FOREIGN KEY (user_id) REFERENCES users(id),
    CONSTRAINT fk_roles_site FOREIGN KEY (site_id) REFERENCES mr_sites(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_settings (
    company_id INT NOT NULL, name VARCHAR(100) NOT NULL, value ${T}, PRIMARY KEY (company_id, name)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_sequences (name VARCHAR(191) NOT NULL PRIMARY KEY, value INT NOT NULL) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_items (
    ${ID}, company_id INT NOT NULL, name ${T} NOT NULL, unit ${T} NOT NULL, category ${T}, reorder_level DOUBLE NOT NULL DEFAULT 0,
    hidden INT NOT NULL DEFAULT 0, created_at ${T} NOT NULL, is_tool INT NOT NULL DEFAULT 0, low_alert_at ${T},
    alt_unit VARCHAR(40), alt_per DOUBLE,
    CONSTRAINT fk_items_company FOREIGN KEY (company_id) REFERENCES companies(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_requests (
    ${ID}, company_id INT NOT NULL, number VARCHAR(64), site_id INT NOT NULL, type VARCHAR(40) NOT NULL DEFAULT 'material',
    required_by ${T} NOT NULL, delivery_location ${T}, notes ${T}, requester_role ${T},
    vehicle_type ${T}, offloading_method ${T}, offloading_crew ${T}, access_checked ${T}, storage_location ${T},
    is_draft INT NOT NULL DEFAULT 1, requested_by INT NOT NULL, created_at ${T} NOT NULL, submitted_at ${T}, cancelled_at ${T},
    cancel_reason ${T}, closed_at ${T}, closed_by INT,
    approval_sent_at ${T}, approval_reminded_at ${T}, approval_escalated_at ${T}, ready_since ${T}, ready_reminded_at ${T},
    UNIQUE KEY ux_requests_number (number),
    CONSTRAINT fk_req_company FOREIGN KEY (company_id) REFERENCES companies(id),
    CONSTRAINT fk_req_site FOREIGN KEY (site_id) REFERENCES mr_sites(id),
    CONSTRAINT fk_req_user FOREIGN KEY (requested_by) REFERENCES users(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_request_lines (
    ${ID}, request_id INT NOT NULL, line_no INT NOT NULL, description ${T} NOT NULL, unit ${T} NOT NULL, qty DOUBLE NOT NULL,
    est_price DOUBLE NOT NULL, location_of_use ${T}, purpose ${T}, has_expiry INT NOT NULL DEFAULT 0, shelf_life ${T},
    storage_condition ${T}, expiry_risk ${T}, item_id INT, status VARCHAR(40) NOT NULL DEFAULT 'draft',
    approved_qty DOUBLE, approved_by INT, approved_at ${T}, reject_reason ${T},
    stock_qty DOUBLE, stock_checked_by INT, stock_checked_at ${T}, parent_line_id INT,
    received_qty DOUBLE NOT NULL DEFAULT 0, issued_qty DOUBLE, issue_location ${T}, issued_at ${T}, issued_by INT,
    expected_return ${T}, returned_at ${T}, return_condition ${T}, return_late INT, overdue_alert_sent ${T},
    to_buy_at ${T}, to_buy_reminded_at ${T}, overdue_stage INT NOT NULL DEFAULT 0, is_tool INT NOT NULL DEFAULT 0, back_qty DOUBLE NOT NULL DEFAULT 0,
    KEY ix_lines_req (request_id), KEY ix_lines_status (status),
    CONSTRAINT fk_lines_req FOREIGN KEY (request_id) REFERENCES mr_requests(id) ON DELETE CASCADE,
    CONSTRAINT fk_lines_item FOREIGN KEY (item_id) REFERENCES mr_items(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_pos (
    ${ID}, company_id INT NOT NULL, number VARCHAR(64) NOT NULL, site_id INT NOT NULL, supplier_id INT NOT NULL,
    status VARCHAR(40) NOT NULL, payment_terms ${T}, delivery_date ${T}, contact_person ${T}, quotation_ref ${T}, quotation_date ${T},
    notes ${T}, vat_rate DOUBLE NOT NULL DEFAULT 5, created_by INT NOT NULL, created_at ${T} NOT NULL,
    decided_by INT, decided_at ${T}, reject_reason ${T}, sent_at ${T}, confirmed_at ${T}, closed_at ${T}, cancelled_at ${T},
    payment_ref ${T}, paid_at ${T}, paid_by INT, proforma_at ${T}, cc_emails ${T},
    UNIQUE KEY ux_pos_number (number), KEY ix_pos_status (company_id, status),
    CONSTRAINT fk_pos_company FOREIGN KEY (company_id) REFERENCES companies(id),
    CONSTRAINT fk_pos_site FOREIGN KEY (site_id) REFERENCES mr_sites(id),
    CONSTRAINT fk_pos_supplier FOREIGN KEY (supplier_id) REFERENCES co_suppliers(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_po_lines (
    ${ID}, po_id INT NOT NULL, request_line_id INT, item_id INT, has_expiry INT NOT NULL DEFAULT 0,
    description ${T} NOT NULL, unit ${T} NOT NULL, qty DOUBLE NOT NULL, unit_price DOUBLE NOT NULL, received_qty DOUBLE NOT NULL DEFAULT 0,
    CONSTRAINT fk_pol_po FOREIGN KEY (po_id) REFERENCES mr_pos(id) ON DELETE CASCADE,
    CONSTRAINT fk_pol_line FOREIGN KEY (request_line_id) REFERENCES mr_request_lines(id),
    CONSTRAINT fk_pol_item FOREIGN KEY (item_id) REFERENCES mr_items(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_grns (
    ${ID}, company_id INT NOT NULL, number VARCHAR(64) NOT NULL, po_id INT NOT NULL, site_id INT NOT NULL, location ${T} NOT NULL,
    dn_ref ${T}, photo ${T}, received_by INT NOT NULL, created_at ${T} NOT NULL,
    gps_lat DOUBLE, gps_lng DOUBLE, gps_accuracy DOUBLE, gps_at ${T}, gps_distance_m DOUBLE, gps_check ${T}, gps_reason ${T},
    UNIQUE KEY ux_grns_number (number),
    CONSTRAINT fk_grns_po FOREIGN KEY (po_id) REFERENCES mr_pos(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_grn_lines (
    ${ID}, grn_id INT NOT NULL, po_line_id INT NOT NULL, qty_received DOUBLE NOT NULL, qty_rejected DOUBLE NOT NULL DEFAULT 0,
    reject_reason ${T}, batch_date ${T}, expiry_date ${T}, expiry_alert_sent ${T},
    CONSTRAINT fk_grnl_grn FOREIGN KEY (grn_id) REFERENCES mr_grns(id) ON DELETE CASCADE,
    CONSTRAINT fk_grnl_pol FOREIGN KEY (po_line_id) REFERENCES mr_po_lines(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_stock_ledger (
    ${ID}, company_id INT NOT NULL, item_id INT NOT NULL, site_id INT NOT NULL, movement VARCHAR(40) NOT NULL, qty DOUBLE NOT NULL,
    reason ${T}, ref_type VARCHAR(40), ref_id INT, request_line_id INT, user_id INT, created_at ${T} NOT NULL,
    KEY ix_ledger_item (item_id, site_id), KEY ix_ledger_co (company_id, id),
    CONSTRAINT fk_ledger_item FOREIGN KEY (item_id) REFERENCES mr_items(id),
    CONSTRAINT fk_ledger_site FOREIGN KEY (site_id) REFERENCES mr_sites(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_history (
    ${ID}, company_id INT NOT NULL, entity VARCHAR(40) NOT NULL, entity_id INT, ref ${T}, action ${T} NOT NULL, field ${T},
    old_value ${T}, new_value ${T}, note ${T}, user_id INT, created_at ${T} NOT NULL,
    KEY ix_hist (entity, entity_id), KEY ix_hist_co (company_id, id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_email_actions (
    ${ID}, token_hash VARCHAR(128) NOT NULL, kind VARCHAR(40) NOT NULL, entity_id INT NOT NULL, user_id INT NOT NULL,
    created_at ${T} NOT NULL, expires_at ${T} NOT NULL, used_at ${T}, used_action ${T}, replaced_at ${T},
    UNIQUE KEY ux_email_actions_token (token_hash)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_mail_log (
    ${ID}, company_id INT, to_addr ${T} NOT NULL, intended_to ${T}, subject ${T} NOT NULL, html MEDIUMTEXT NOT NULL,
    status VARCHAR(40) NOT NULL, error ${T}, created_at ${T} NOT NULL, from_name ${T}, reply_to ${T}, attachments LONGTEXT
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS user_pages (
    user_id INT NOT NULL, page VARCHAR(40) NOT NULL, PRIMARY KEY (user_id, page),
    CONSTRAINT fk_pages_user FOREIGN KEY (user_id) REFERENCES users(id)
  ) ${TABLE}`,
  // System email settings (one row): the master switch and the sender name shown as "<person> via <sender name>".
  `CREATE TABLE IF NOT EXISTS app_email_settings (
    id INT NOT NULL PRIMARY KEY, enabled INT NOT NULL DEFAULT 1, from_name VARCHAR(191) NOT NULL DEFAULT 'Procurement',
    updated_by INT, updated_at ${T}, CONSTRAINT ck_email_one CHECK (id = 1)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_jobs (name VARCHAR(191) NOT NULL PRIMARY KEY, ran_at ${T} NOT NULL) ${TABLE}`,
  // One row per save sent from a form or chat (lib/once.ts): the same save arriving twice is done once.
  `CREATE TABLE IF NOT EXISTS mr_once (k VARCHAR(120) NOT NULL PRIMARY KEY, result ${T}, created_at VARCHAR(32) NOT NULL, KEY ix_once (created_at)) ${TABLE}`,
  // Goods Issue Note: one per issue, for one request.
  `CREATE TABLE IF NOT EXISTS mr_gins (
    ${ID}, company_id INT NOT NULL, number VARCHAR(64) NOT NULL, request_id INT NOT NULL, site_id INT NOT NULL, source_site_id INT,
    transfer_note ${T}, location ${T} NOT NULL, cost_code ${T}, department ${T}, issue_status VARCHAR(40) NOT NULL,
    received_by_name ${T}, signature MEDIUMTEXT, notes ${T}, issued_by INT NOT NULL, created_at ${T} NOT NULL,
    verified_by INT, verified_at ${T}, authorised_by INT, authorised_at ${T},
    gps_lat DOUBLE, gps_lng DOUBLE, gps_accuracy DOUBLE, gps_at ${T}, gps_distance_m DOUBLE, gps_check ${T}, gps_reason ${T}, floor_id INT,
    UNIQUE KEY ux_gins_number (number),
    CONSTRAINT fk_gins_req FOREIGN KEY (request_id) REFERENCES mr_requests(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_gin_lines (
    ${ID}, gin_id INT NOT NULL, request_line_id INT NOT NULL, item_id INT, description ${T} NOT NULL, spec ${T}, unit ${T} NOT NULL,
    qty_requested DOUBLE NOT NULL, qty_issued DOUBLE NOT NULL, balance DOUBLE NOT NULL DEFAULT 0, expected_return ${T}, remarks ${T}, alt_unit VARCHAR(40), alt_per DOUBLE,
    CONSTRAINT fk_ginl_gin FOREIGN KEY (gin_id) REFERENCES mr_gins(id) ON DELETE CASCADE,
    CONSTRAINT fk_ginl_line FOREIGN KEY (request_line_id) REFERENCES mr_request_lines(id)
  ) ${TABLE}`,
  // Proforma invoices the supplier sends against an LPO (uploaded on the PO, emailed to Accounts). kind leaves room for other papers.
  `CREATE TABLE IF NOT EXISTS mr_po_docs (
    ${ID}, company_id INT NOT NULL, po_id INT NOT NULL, kind VARCHAR(40) NOT NULL DEFAULT 'proforma', file ${T} NOT NULL,
    original_name ${T}, doc_ref ${T}, amount DOUBLE, notes ${T}, uploaded_by INT, uploaded_at ${T} NOT NULL,
    KEY ix_po_docs (po_id),
    CONSTRAINT fk_docs_po FOREIGN KEY (po_id) REFERENCES mr_pos(id) ON DELETE CASCADE
  ) ${TABLE}`,
  // WhatsApp beside the emails (lib/whatsapp.ts): one settings row for the whole system, and a log of every message.
  `CREATE TABLE IF NOT EXISTS app_wa_settings (
    id INT NOT NULL PRIMARY KEY, enabled INT NOT NULL DEFAULT 1, tpl_update VARCHAR(191) NOT NULL DEFAULT '', tpl_approval VARCHAR(191) NOT NULL DEFAULT '',
    lang VARCHAR(20) NOT NULL DEFAULT 'en', updated_by INT, updated_at ${T}
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_wa_log (
    ${ID}, company_id INT, user_id INT, to_phone VARCHAR(32) NOT NULL, subject ${T} NOT NULL, kind VARCHAR(20) NOT NULL DEFAULT 'text',
    status VARCHAR(40) NOT NULL, wa_id VARCHAR(191), error ${T}, created_at ${T} NOT NULL, KEY ix_wa_created (created_at(19)), KEY ix_wa_id (wa_id)
  ) ${TABLE}`,
  // Who wrote to the WhatsApp number and when (free messages may go to them for 24 hours), and a Reject waiting for its reason.
  `CREATE TABLE IF NOT EXISTS mr_wa_contacts (
    phone VARCHAR(32) NOT NULL PRIMARY KEY, user_id INT, last_in_ms BIGINT NOT NULL, pending ${T}, pending_at ${T}
  ) ${TABLE}`,
  // Phone notifications (lib/push.ts): the app's own signing keys, made once, and each phone that turned notifications on.
  `CREATE TABLE IF NOT EXISTS app_push_keys (
    id INT NOT NULL PRIMARY KEY, public_key VARCHAR(191) NOT NULL, private_key VARCHAR(191) NOT NULL, created_at ${T} NOT NULL
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_push_subs (
    ${ID}, user_id INT NOT NULL, endpoint TEXT NOT NULL, ep_hash CHAR(64) NOT NULL, p256dh VARCHAR(191) NOT NULL, auth VARCHAR(191) NOT NULL,
    device VARCHAR(191), created_at ${T} NOT NULL, last_ok_at ${T}, fails INT NOT NULL DEFAULT 0,
    UNIQUE KEY ux_push_ep (ep_hash), KEY ix_push_user (user_id)
  ) ${TABLE}`,
  // Direct issue (Issue to Site, no request): items out of a store to a site area, an employee or an outside person.
  // People who take things are kept, so they are picked next time; an outside person needs their Emirates ID on file.
  `CREATE TABLE IF NOT EXISTS mr_borrowers (
    ${ID}, company_id INT NOT NULL, kind VARCHAR(20) NOT NULL, name VARCHAR(191) NOT NULL, emp_no VARCHAR(60), eid_no VARCHAR(40),
    eid_file VARCHAR(191), phone VARCHAR(40), company_name VARCHAR(191), created_by INT, created_at ${T} NOT NULL, updated_at ${T},
    KEY ix_borrower_co (company_id, kind)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_issues (
    ${ID}, company_id INT NOT NULL, number VARCHAR(60) NOT NULL, site_id INT NOT NULL, to_kind VARCHAR(20) NOT NULL, borrower_id INT,
    location ${T}, purpose ${T}, expected_return ${T}, notes ${T}, issued_by INT NOT NULL, issued_at ${T} NOT NULL, closed_at ${T}, overdue_stage INT NOT NULL DEFAULT 0, floor_id INT,
    KEY ix_issue_co (company_id, id), KEY ix_issue_borrower (borrower_id),
    CONSTRAINT fk_issue_site FOREIGN KEY (site_id) REFERENCES mr_sites(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_issue_lines (
    ${ID}, issue_id INT NOT NULL, item_id INT NOT NULL, qty DOUBLE NOT NULL, is_tool INT NOT NULL DEFAULT 0,
    returned_qty DOUBLE NOT NULL DEFAULT 0, lost_qty DOUBLE NOT NULL DEFAULT 0, made_tool INT NOT NULL DEFAULT 0, alt_unit VARCHAR(40), alt_per DOUBLE,
    KEY ix_issue_lines (issue_id),
    CONSTRAINT fk_issue_line FOREIGN KEY (issue_id) REFERENCES mr_issues(id) ON DELETE CASCADE,
    CONSTRAINT fk_issue_item FOREIGN KEY (item_id) REFERENCES mr_items(id)
  ) ${TABLE}`,
  `CREATE TABLE IF NOT EXISTS mr_issue_returns (
    ${ID}, line_id INT NOT NULL, qty DOUBLE NOT NULL, cond VARCHAR(20) NOT NULL, restocked INT NOT NULL DEFAULT 1, note ${T}, photo ${T},
    returned_by INT NOT NULL, returned_at ${T} NOT NULL,
    KEY ix_issue_returns (line_id),
    CONSTRAINT fk_return_line FOREIGN KEY (line_id) REFERENCES mr_issue_lines(id) ON DELETE CASCADE
  ) ${TABLE}`,
  // Tools issued on a material request, as they come back (mr_issue_returns is the same for tools given out without one).
  `CREATE TABLE IF NOT EXISTS mr_line_returns (
    ${ID}, line_id INT NOT NULL, qty DOUBLE NOT NULL, cond VARCHAR(20) NOT NULL, note ${T}, photo ${T},
    returned_by INT NOT NULL, returned_at ${T} NOT NULL,
    KEY ix_line_returns (line_id),
    CONSTRAINT fk_line_return FOREIGN KEY (line_id) REFERENCES mr_request_lines(id) ON DELETE CASCADE
  ) ${TABLE}`,
  // Tool complaints: a damaged tool is out of stock until it is fixed (back in stock) or cannot be fixed (written off).
  `CREATE TABLE IF NOT EXISTS mr_tool_complaints (
    ${ID}, company_id INT NOT NULL, number VARCHAR(60) NOT NULL, item_id INT NOT NULL, site_id INT NOT NULL, qty DOUBLE NOT NULL,
    problem ${T} NOT NULL, photo ${T}, source VARCHAR(20) NOT NULL, ref_id INT, ref_number VARCHAR(64), person ${T},
    status VARCHAR(20) NOT NULL DEFAULT 'reported', reported_by INT NOT NULL, reported_at ${T} NOT NULL,
    repair_at ${T}, repair_by INT, repair_place ${T}, fixed_qty DOUBLE NOT NULL DEFAULT 0, scrap_qty DOUBLE NOT NULL DEFAULT 0,
    result_note ${T}, closed_by INT, closed_at ${T},
    KEY ix_complaint_co (company_id, status), KEY ix_complaint_item (item_id),
    CONSTRAINT fk_complaint_item FOREIGN KEY (item_id) REFERENCES mr_items(id),
    CONSTRAINT fk_complaint_site FOREIGN KEY (site_id) REFERENCES mr_sites(id)
  ) ${TABLE}`,
];

/** Every table, parents before children (the order to copy data in, and the reverse to empty them). */
export const TABLES = [
  "users", "sessions", "companies", "co_suppliers", "mr_sites", "mr_zones", "mr_floors", "mr_roles", "mr_settings", "mr_sequences", "mr_items",
  "mr_requests", "mr_request_lines", "mr_pos", "mr_po_lines", "mr_grns", "mr_grn_lines", "mr_stock_ledger", "mr_history",
  "mr_email_actions", "mr_mail_log", "user_pages", "app_email_settings", "mr_jobs", "mr_gins", "mr_gin_lines", "mr_po_docs",
  "app_wa_settings", "mr_wa_log", "mr_wa_contacts", "app_push_keys", "mr_push_subs",
  "mr_borrowers", "mr_issues", "mr_issue_lines", "mr_issue_returns", "mr_line_returns", "mr_tool_complaints",
];
