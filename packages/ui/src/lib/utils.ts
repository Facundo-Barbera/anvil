import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// The steps that styles.css adds, so that a size is not taken for a color.
const merge = extendTailwindMerge({
  extend: {
    theme: { text: ["prose", "heading", "title"], "font-weight": ["strong"], shadow: ["raised", "floating"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}

// Where what opens over the page belongs: outside of the form, the label or the link that opens it.
export const pageBody = () => (typeof document === "undefined" ? null : document.body);
