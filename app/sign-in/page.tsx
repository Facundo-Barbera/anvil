import { PasskeyButton } from "../passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <h1>anvil</h1>
      <div className="stack">
        <PasskeyButton />
      </div>
      <RecoveryForm />
    </>
  );
}
