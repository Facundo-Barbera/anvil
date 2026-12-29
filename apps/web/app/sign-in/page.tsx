import { PasskeyButton } from "../passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <h1>Sign in to anvil</h1>
      <div className="stack panel">
        <PasskeyButton />
      </div>
      <RecoveryForm />
    </>
  );
}
