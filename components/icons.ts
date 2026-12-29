// One icon per place in the app (lib/nav.ts), for the Home cards and the side menu.
import { BarChart3, Boxes, ClipboardCheck, FileText, House, Inbox, PackageCheck, PackageOpen, Settings, ShoppingCart, Sparkles, Truck, Users, Wallet, Wrench } from "lucide-react";
import type { NavIcon } from "@/lib/nav";

export const ICONS: Record<NavIcon, typeof FileText> = {
  home: House, requests: FileText, approvals: ClipboardCheck, pos: ShoppingCart, accounts: Wallet, receiving: PackageCheck, issue: PackageOpen, tools: Wrench,
  suppliers: Truck, stock: Boxes, reports: BarChart3, settings: Settings, users: Users, outbox: Inbox, ai: Sparkles,
};
