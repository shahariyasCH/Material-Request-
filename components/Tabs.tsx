"use client";
import { useEffect, useState } from "react";
import { Tabs as T } from "radix-ui";

/** Radix Tabs with the chosen tab kept for the session, so a save (which reloads the page) lands back on the same tab. */
export default function Tabs({ id, tabs }: { id: string; tabs: { value: string; label: string; content: React.ReactNode }[] }) {
  const [value, setValue] = useState(tabs[0].value);
  useEffect(() => {
    // A link can open a tab: ?tab=agents. Otherwise the last tab used in this browser tab.
    const saved = new URLSearchParams(location.search).get("tab") || sessionStorage.getItem(`tab:${id}`);
    if (saved && tabs.some((t) => t.value === saved)) setValue(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return (
    <T.Root value={value} onValueChange={(v) => { setValue(v); sessionStorage.setItem(`tab:${id}`, v); }}>
      <T.List className="mb-6 flex gap-6 overflow-x-auto max-md:-mx-4 max-md:px-4 border-b border-slate-200" aria-label="Settings sections">
        {tabs.map((t) => (
          <T.Trigger key={t.value} value={t.value}
            className="-mb-px whitespace-nowrap border-b-2 border-transparent pb-3 text-sm font-medium text-slate-500 outline-none max-md:min-h-11 transition hover:text-slate-800 focus-visible:text-indigo-700 data-[state=active]:border-indigo-600 data-[state=active]:text-slate-900">
            {t.label}
          </T.Trigger>
        ))}
      </T.List>
      {tabs.map((t) => <T.Content key={t.value} value={t.value} className="space-y-6 outline-none">{t.content}</T.Content>)}
    </T.Root>
  );
}
