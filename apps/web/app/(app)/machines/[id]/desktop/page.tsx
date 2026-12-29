import { PageHeader } from "@anvil/ui/page-header";
import { notFound } from "next/navigation";
import { listMachines } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { DesktopViewer } from "./desktop-viewer";

export const metadata = { title: "Desktop" };

export default async function DesktopPage({ params }: PageProps<"/machines/[id]/desktop">) {
  const owner = await requireAccess("passkey");
  const { id } = await params;
  const { machines } = await listMachines(owner.id);
  const machine = machines.find((item) => item.id === id);
  if (!machine?.desktop) notFound();

  return (
    <>
      <PageHeader title={`Desktop: ${machine.title}`} />
      <DesktopViewer threadId={machine.thread_id} />
    </>
  );
}
