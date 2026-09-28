import { useId, type ReactNode } from "react";

interface PanelProps {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Bordered section with a compact header — the basic building block of every page. */
export function Panel({ title, description, actions, children, className = "" }: PanelProps) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`rounded-md border border-zinc-200 bg-white ${className}`}>
      <header className="flex items-start justify-between gap-4 border-b border-zinc-200 px-4 py-2.5">
        <div>
          <h2 id={titleId} className="text-[13px] font-semibold text-zinc-900">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-zinc-500">{description}</p>}
        </div>
        {actions}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}
