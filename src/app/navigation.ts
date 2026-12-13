import {
  Archive,
  Building2,
  DatabaseBackup,
  FileText,
  LayoutDashboard,
  MessageSquareText,
  Package,
  Boxes,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Trash2,
  UserRound,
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
      { id: "copilot", path: "/copilot", icon: MessageSquareText, planned: false },
      { id: "documents", path: "/documents", icon: FileText, planned: false },
    ],
  },
  {
    id: "sectionRecords",
    items: [
      { id: "customers", path: "/customers", icon: Users, planned: false },
      { id: "products", path: "/products", icon: Package, planned: false },
      { id: "inventory", path: "/inventory", icon: Boxes, planned: false },
      { id: "vault", path: "/vault", icon: Archive, planned: false },
      { id: "trash", path: "/trash", icon: Trash2, planned: false },
      { id: "search", path: "/search", icon: Search, planned: true },
    ],
  },
  {
    id: "sectionSystem",
    items: [
      { id: "company", path: "/company", icon: Building2, planned: false },
      { id: "audit", path: "/audit", icon: ScrollText, planned: true },
      { id: "backup", path: "/backup", icon: DatabaseBackup, planned: false },
      { id: "sync", path: "/sync", icon: RefreshCw, planned: false },
      { id: "users", path: "/users", icon: UserRound, planned: false },
      { id: "settings", path: "/settings", icon: Settings, planned: false },
    ],
  },
];

export const PLANNED_ITEMS = NAVIGATION.flatMap((section) => section.items).filter(
  (item): item is NavItem & { id: PlannedModuleId } => item.planned,
);
