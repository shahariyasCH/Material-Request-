/** The supplier master record fields, shared by "Add supplier" and the supplier page. */
export default function SupplierFields({ s = {}, bank = false }: { s?: Record<string, any>; bank?: boolean }) {
  const f = (name: string, label: string, o: { type?: string; span?: boolean; required?: boolean; placeholder?: string } = {}) => (
    <div className={o.span ? "sm:col-span-2" : ""}>
      <label className="label" htmlFor={`sup_${name}`}>{label}{o.required ? " *" : ""}</label>
      <input id={`sup_${name}`} name={name} type={o.type || "text"} required={o.required} defaultValue={s[name] || ""} placeholder={o.placeholder} className="input" />
    </div>
  );
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {f("name", "Name", { required: true, span: true })}
      {f("contact_person", "Contact person")}
      {f("phone", "Phone", { type: "tel" })}
      {f("email", "Email", { type: "email" })}
      {f("trn", "TRN (VAT no.)")}
      {f("trade_licence", "Trade licence no.", { placeholder: "Optional" })}
      {f("address", "Address")}
      {f("categories", "Items / categories supplied", { span: true, placeholder: "e.g. Cement, blocks, waterproofing" })}
      {bank && (
        <div className="sm:col-span-2">
          <label className="label" htmlFor="sup_bank_account">Bank account</label>
          <textarea id="sup_bank_account" name="bank_account" rows={4} defaultValue={s.bank_account || ""} className="input" placeholder="Bank, account no., IBAN, SWIFT" />
          <p className="mt-1 text-xs text-slate-500">Seen only by purchasing, Accounts and admins.</p>
        </div>
      )}
    </div>
  );
}
