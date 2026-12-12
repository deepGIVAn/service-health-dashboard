import { Suspense } from "react";
import Dashboard from "@/components/Dashboard";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-8">
      <Suspense fallback={<p className="text-ink-3 text-sm">Loading…</p>}>
        <Dashboard />
      </Suspense>
    </main>
  );
}
