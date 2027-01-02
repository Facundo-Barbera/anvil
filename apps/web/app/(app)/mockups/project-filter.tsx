"use client";

import { useRouter } from "next/navigation";
import { Pick } from "../pick";

export function ProjectFilter({ projects, chosen }: { projects: { id: string; name: string }[]; chosen: string }) {
  const router = useRouter();
  return (
    <Pick
      label="Project"
      options={[{ value: "all", label: "All" }, ...projects.map(({ id, name }) => ({ value: id, label: name }))]}
      value={chosen}
      onChange={(project) => router.replace(project === "all" ? "/mockups" : `/mockups?project=${project}`)}
    />
  );
}
