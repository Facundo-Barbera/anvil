// A bot is stored with a handle, such as release-check, and shown with a name made from it, such as Release check.
export const botHandle = (written: string) => written.trim().toLowerCase().replace(/\s+/g, "-");

export function botLabel(handle: string) {
  const words = handle.replace(/[-_]+/g, " ").trim() || handle;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
