import type { LucideIcon } from "lucide-react";

export function EmptyState({ icon: Icon, message }: { icon: LucideIcon; message: string }) {
  return (
    <div className="flex items-center gap-3 rounded border border-dashed border-zinc-200 px-3 py-4 text-zinc-500">
      <Icon className="size-4 shrink-0 text-zinc-400" aria-hidden />
      <span>{message}</span>
    </div>
  );
}
