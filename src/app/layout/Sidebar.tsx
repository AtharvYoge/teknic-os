import { useEffect, useState } from "react";
import { NavLink } from "react-router";
import { useTranslation } from "react-i18next";
import { useServices } from "@/app/app-context";
import { NAVIGATION } from "@/app/navigation";

function InventoryAlertCount() {
  const { inventory } = useServices();
  const [count, setCount] = useState(0);
  useEffect(() => {
    let live = true;
    void inventory.overview().then(
      (overview) => {
        if (live) setCount(overview.alertCount);
      },
      () => {
        if (live) setCount(0);
      },
    );
    return () => {
      live = false;
    };
  }, [inventory]);
  if (count <= 0) return null;
  return (
    <span className="ml-auto min-w-5 rounded bg-white/15 px-1 text-center text-[10px] text-white" aria-label={`${count}`}>
      {count}
    </span>
  );
}

export function Sidebar() {
  const { t } = useTranslation();

  return (
    <aside className="flex w-56 shrink-0 flex-col bg-zinc-950 text-zinc-400">
      <div className="flex h-12 items-center gap-2.5 border-b border-white/10 px-4">
        <div className="grid size-6 place-items-center rounded-sm bg-brand-600 text-[11px] font-bold text-white">T</div>
        <div className="leading-tight">
          <div className="text-[13px] font-semibold tracking-wide text-white">{t("app.name")}</div>
          <div className="text-[10px] text-zinc-500">{t("app.tagline")}</div>
        </div>
      </div>

      <nav aria-label={t("nav.mainNavigation")} className="flex-1 overflow-y-auto px-2 py-3">
        {NAVIGATION.map((section) => (
          <div key={section.id} className="mb-4">
            <div className="px-2 pb-1 text-[10px] font-semibold tracking-wider text-zinc-600 uppercase">
              {t(`nav.${section.id}`)}
            </div>
            <ul>
              {section.items.map(({ id, path, icon: Icon, planned }) => (
                <li key={id}>
                  <NavLink
                    to={path}
                    end={path === "/"}
                    className={({ isActive }) =>
                      `flex h-8 items-center gap-2.5 rounded px-2 transition-colors ${
                        isActive ? "bg-white/10 text-white" : "hover:bg-white/5 hover:text-zinc-200"
                      }`
                    }
                  >
                    <Icon className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{t(`nav.${id}`)}</span>
                    {id === "inventory" && <InventoryAlertCount />}
                    {planned && <span className="ml-auto size-1.5 rounded-full bg-zinc-700" aria-hidden />}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
