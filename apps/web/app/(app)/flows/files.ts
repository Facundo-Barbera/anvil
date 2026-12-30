import type { Picture } from "@/lib/recipes/steps";

// The one with both sides says most, so it comes first.
const ORDER = ["compared", "before", "after"];
const place = ({ name }: Picture) => (ORDER.findIndex((word) => name.includes(`-${word}.`)) + ORDER.length + 1) % (ORDER.length + 1);

// visual-evidence/sign-in-mobile-compared.png reads as "sign in mobile, before and after".
function wordsOf(name: string) {
  const file = name.split("/").at(-1)!.replace(/\.\w+$/, "");
  const [, about, side] = /^(.+)-(compared|before|after)$/.exec(file) ?? [null, file, null];
  return `${about.replaceAll("-", " ")}${side ? `, ${side === "compared" ? "before and after" : side}` : ""}`;
}

export const shownPictures = (pictures: Picture[]) =>
  pictures.toSorted((a, b) => place(a) - place(b)).map(({ id, name }) => ({ key: id, url: `/api/artifacts/${id}`, words: wordsOf(name) }));
