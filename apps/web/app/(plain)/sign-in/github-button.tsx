import { Button } from "@anvil/ui/button";
import { LogIn } from "lucide-react";
import { gitHubClient } from "@/lib/github/sign-in";

// Shows by itself once the client secret of the App is in AWS. The first time it leads to a passkey, for the next ones.
export async function GitHubButton() {
  if (!(await gitHubClient())) return null;
  return (
    <Button asChild>
      {/* Not a Link, which would ask for it before anybody clicks. */}
      <a href="/api/github/sign-in">
        <LogIn aria-hidden />
        Continue with GitHub
      </a>
    </Button>
  );
}
