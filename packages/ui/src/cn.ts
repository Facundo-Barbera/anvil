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
