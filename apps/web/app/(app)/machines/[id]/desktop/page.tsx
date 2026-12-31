import { PageHeader } from "@anvil/ui/page-header";
import { notFound } from "next/navigation";
import { findDesktop } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { DesktopViewer } from "./desktop-viewer";

export const metadata = { title: "Desktop" };

export default async function DesktopPage({ params }: PageProps<"/machines/[id]/desktop">) {
  const owner = await requireAccess("passkey");
  const { id } = await params;
  const machine = await findDesktop(owner.id, id);
  if (!machine) notFound();

  return (
    <>
      <PageHeader title={`Desktop: ${machine.thread.title}`} />
      <DesktopViewer threadId={machine.thread_id} />
    </>
  );
}
