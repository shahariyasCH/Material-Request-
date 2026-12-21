// lib/receiving.ts: which stores a person receives for, POs still to come, and the goods-received log.
import { freshDb, helpers } from "./_setup";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as mr from "../../lib/mr";
import * as q from "../../lib/queries";
import * as recv from "../../lib/receiving";
import { run, val } from "../../lib/db";
import { daysFromToday } from "../../lib/time";

let H: Awaited<ReturnType<typeof helpers>>;
beforeEach(async () => {
  await freshDb();
  H = await helpers();
});
const alnoor = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Al Noor Building Materials LLC'", H.madar));
const gulf = () => Number(val("SELECT id FROM co_suppliers WHERE company_id=? AND name='Gulf Steel Trading'", H.madar));
const allSites = () => q.sites(H.madar, false).map((s: any) => s.id);
function po(o: Record<string, unknown> = {}, lines: any[] = [{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }], approve = true) {
  const id = mr.createPo(H.coord(), { site_id: H.site("JVC"), supplier_id: alnoor(), ...o }, lines).id!;
  if (approve) mr.decidePo(H.buyer(), id, true, "");
  return id;
}

test("constants: receivable states and reject reasons", () => {
  assert.deepEqual(recv.RECEIVABLE, ["approved", "sent", "confirmed", "partially_delivered"]);
  assert.ok(recv.REJECT_REASONS.includes("Wet bags"));
  assert.equal(new Set(recv.REJECT_REASONS).size, recv.REJECT_REASONS.length);
});

test("receivingSites: managers and all-store keepers get every store (inactive too); others by their store; engineer none", () => {
  const every = allSites();
  run("UPDATE mr_sites SET active=0 WHERE id=?", H.site("PPL"));
  assert.deepEqual(recv.receivingSites(H.madar, H.test().who).map((s: any) => s.id), every, "admin");
  assert.deepEqual(recv.receivingSites(H.madar, H.coord().who).map((s: any) => s.id), every, "coordinator");
  assert.deepEqual(recv.receivingSites(H.madar, H.store().who).map((s: any) => s.id), every, "store keeper of all stores");
  assert.deepEqual(recv.receivingSites(H.madar, H.eng().who), []);
  assert.deepEqual(recv.receivingSites(H.madar, H.buyer().who), [], "purchase approver does not receive");
  run("DELETE FROM mr_roles WHERE company_id=? AND role='store_keeper'", H.madar);
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, H.uid("store@demo.local"), "store_keeper", H.site("AYL"), "2026-01-01");
  run("INSERT INTO mr_roles (company_id, user_id, role, site_id, created_at) VALUES (?,?,?,?,?)", H.madar, H.uid("store@demo.local"), "store_keeper", H.site("AWS"), "2026-01-01");
  assert.deepEqual(recv.receivingSites(H.madar, H.store().who).map((s: any) => s.code), ["AYL", "AWS"]);
});

test("waitingPos: empty store list → []; only receivable POs with lines still to come, at those stores", () => {
  assert.deepEqual(recv.waitingPos(H.madar, []), []);
  const pending = po({}, undefined, false);
  const approved = po();
  const sent = po(); mr.poTransition(H.coord(), sent, "sent");
  const part = po();
  mr.receive(H.store(), part, { location: "Gate" }, [{ po_line_id: q.getPoLines(part)[0].id, qty: 4 }]);
  const full = po();
  mr.receive(H.store(), full, { location: "Gate" }, [{ po_line_id: q.getPoLines(full)[0].id, qty: 10 }]);
  const cancelled = po(); mr.poTransition(H.coord(), cancelled, "cancelled");
  const elsewhere = po({ site_id: H.site("AYL") });
  const ids = recv.waitingPos(H.madar, [H.site("JVC")]).map((p: any) => p.id).sort((a: number, b: number) => a - b);
  assert.deepEqual(ids, [approved, sent, part]);
  assert.ok(!ids.includes(pending) && !ids.includes(full) && !ids.includes(cancelled) && !ids.includes(elsewhere));
  const w = recv.waitingPos(H.madar, [H.site("JVC")]).find((p: any) => p.id === part);
  assert.equal(w.open.length, 1);
  assert.equal(w.open[0].received_qty, 4);
  assert.equal(w.supplier_name, "Al Noor Building Materials LLC");
  assert.equal(w.store_name, "JVC Store");
  assert.deepEqual(recv.waitingPos(H.madar, [H.site("JVC"), H.site("AYL")]).map((p: any) => p.id).includes(elsewhere), true);
  // another company's stores are never listed for this company
  assert.deepEqual(recv.waitingPos(H.company("AL MANKHOOL"), [H.site("JVC")]), []);
});

test("waitingPos: open lines only list what is still to come", () => {
  const id = po({}, [{ description: "Gloves", unit: "pair", qty: 2, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 3, unit_price: 5 }]);
  mr.receive(H.store(), id, { location: "Gate" }, [{ po_line_id: q.getPoLines(id)[0].id, qty: 2 }]);
  const w = recv.waitingPos(H.madar, [H.site("JVC")])[0];
  assert.deepEqual(w.open.map((l: any) => l.description), ["Helmets"]);
});

test("waitingPos: soonest expected delivery first, no date last; overdue when the date has passed", () => {
  const none = po({ delivery_date: "" });
  const late = po({ delivery_date: daysFromToday(-2) });
  const soon = po({ delivery_date: daysFromToday(1) });
  const todayPo = po({ delivery_date: daysFromToday(0) });
  const w = recv.waitingPos(H.madar, [H.site("JVC")]);
  assert.deepEqual(w.map((p: any) => p.id), [late, todayPo, soon, none]);
  assert.deepEqual(w.map((p: any) => p.overdue), [true, false, false, false]);
});

test("grnLog: one row per GRN line, newest first; rejected-only filter; store filter; day window", () => {
  assert.deepEqual(recv.grnLog(H.madar, []), []);
  const a = po({}, [{ description: "Gloves", unit: "pair", qty: 10, unit_price: 5 }, { description: "Helmets", unit: "pcs", qty: 5, unit_price: 5 }]);
  const [g, h] = q.getPoLines(a);
  mr.receive(H.store(), a, { location: "Gate", dn_ref: "DN-1" }, [{ po_line_id: g.id, qty: 4 }, { po_line_id: h.id, qty: 3, rejected: 2, reject_reason: "Broken / cracked" }]);
  const b = po({ site_id: H.site("AYL"), supplier_id: gulf() });
  mr.receive(H.store(), b, { location: "Ayla basement" }, [{ po_line_id: q.getPoLines(b)[0].id, qty: 1 }]);
  const all_ = recv.grnLog(H.madar, allSites());
  assert.equal(all_.length, 3);
  assert.equal(all_[0].po_id, b, "newest GRN first");
  assert.equal(all_[0].store_name, "Ayla Store");
  assert.equal(all_[0].supplier_name, "Gulf Steel Trading");
  assert.equal(all_[0].received_by_name, "Store Keeper (demo)");
  assert.deepEqual(all_.slice(1).map((r: any) => r.description), ["Gloves", "Helmets"], "lines of one GRN in order");
  assert.equal(all_[1].dn_ref, "DN-1");
  const rej = recv.grnLog(H.madar, allSites(), { rejectedOnly: true });
  assert.equal(rej.length, 1);
  assert.equal(rej[0].qty_rejected, 2);
  assert.equal(rej[0].reject_reason, "Broken / cracked");
  assert.equal(recv.grnLog(H.madar, [H.site("JVC")]).length, 2);
  // older than the window
  run("UPDATE mr_grns SET created_at='2020-01-01 10:00:00' WHERE po_id=?", a);
  assert.equal(recv.grnLog(H.madar, allSites()).length, 1);
  assert.equal(recv.grnLog(H.madar, allSites(), { days: 100000 }).length, 3);
  assert.deepEqual(recv.grnLog(H.company("AL MANKHOOL"), allSites()), []);
});
