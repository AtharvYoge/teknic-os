import {
  Archive,
  Building2,
  DatabaseBackup,
  FileClock,
  FileText,
  LayoutDashboard,
  MessageSquareText,
  Package,
  Receipt,
  ScrollText,
  Search,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { TranslationResources } from "@/i18n";

type NavId = Exclude<keyof TranslationResources["nav"], `section${string}` | "mainNavigation">;
export type PlannedModuleId = Exclude<keyof TranslationResources["modules"], "plannedTitle" | "plannedBody">;

export interface NavItem {
  id: NavId;
  path: string;
  icon: LucideIcon;
  /** Areas that exist in navigation but are delivered in a later phase. */
  planned: boolean;
}

export interface NavSection {
  id: "sectionWork" | "sectionRecords" | "sectionSystem";
  items: readonly NavItem[];
}

export const NAVIGATION: readonly NavSection[] = [
  {
    id: "sectionWork",
    items: [
      { id: "dashboard", path: "/", icon: LayoutDashboard, planned: false },
      { id: "copilot", path: "/copilot", icon: MessageSquareText, planned: true },
      { id: "quotations", path: "/quotations", icon: FileText, planned: true },
      { id: "proforma", path: "/proforma", icon: FileClock, planned: true },
      { id: "invoices", path: "/invoices", icon: Receipt, planned: true },
    ],
  },
  {
    id: "sectionRecords",
    items: [
      { id: "customers", path: "/customers", icon: Users, planned: false },
      { id: "products", path: "/products", icon: Package, planned: false },
      { id: "vault", path: "/vault", icon: Archive, planned: true },
      { id: "search", path: "/search", icon: Search, planned: true },
    ],
  },
  {
    id: "sectionSystem",
    items: [
      { id: "company", path: "/company", icon: Building2, planned: false },
      { id: "audit", path: "/audit", icon: ScrollText, planned: true },
      { id: "backup", path: "/backup", icon: DatabaseBackup, planned: true },
      { id: "settings", path: "/settings", icon: Settings, planned: false },
    ],
  },
];

export const PLANNED_ITEMS = NAVIGATION.flatMap((section) => section.items).filter(
  (item): item is NavItem & { id: PlannedModuleId } => item.planned,
);
