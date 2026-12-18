import Link from "next/link";

export default function EmailShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl p-4 py-10">
      <div className="mb-4 flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-indigo-600 text-sm font-bold text-white">MR</span>
        <span className="font-semibold">Material Requests</span>
      </div>
      <div className="card">
        <h1 className="mb-3 text-lg font-semibold">{title}</h1>
        {children}
      </div>
      <p className="mt-3 text-center text-sm"><Link className="link" href="/requests">Open the app</Link></p>
    </main>
  );
}
