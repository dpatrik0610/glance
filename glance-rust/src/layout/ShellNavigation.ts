import { createContext } from "react";

export const ShellNavigation = createContext<{
  collapsed: boolean;
  toggleSidebar: () => void;
  openNavigation: () => void;
} | null>(null);
