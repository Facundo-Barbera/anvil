import { Monitor, Smartphone } from "lucide-react";

// The sizes that a mockup is looked at in.
export const views = {
  desktop: { label: "Desktop", icon: Monitor, width: 1440, height: 900 },
  phone: { label: "Phone", icon: Smartphone, width: 390, height: 844 },
};
export type View = keyof typeof views;
