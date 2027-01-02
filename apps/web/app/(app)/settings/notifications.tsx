"use client";

import { Notice } from "@anvil/ui/notice";
import { SwitchField } from "@anvil/ui/switch-field";
import { useState, useSyncExternalStore } from "react";
import { canNotify, turnNews, useNewsOn } from "../news";

const never = () => () => {};

export function Notifications() {
  const on = useNewsOn();
  const can = useSyncExternalStore(never, canNotify, () => true);
  const [refused, setRefused] = useState(false);
  if (!can) return <Notice kind="info" title="This browser cannot show notifications" />;
  return (
    <div className="grid justify-items-start gap-2">
      <SwitchField checked={on} onCheckedChange={(next) => void turnNews(next).then((done) => setRefused(!done))}>
        {`Notifications: ${on ? "On" : "Off"}`}
      </SwitchField>
      {refused && !on && (
        <Notice kind="warning" title="The browser does not allow notifications from anvil">
          Allow them in the settings of this site, and turn them on here again.
        </Notice>
      )}
    </div>
  );
}
