"use client";

import { Notice } from "@anvil/ui/notice";
import { Switch } from "@anvil/ui/switch";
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
      <Switch checked={on} onChange={(next) => void turnNews(next).then((done) => setRefused(!done))}>
        {`Notifications: ${on ? "On" : "Off"}`}
      </Switch>
      {refused && !on && (
        <Notice kind="warning" title="The browser does not allow notifications from anvil">
          Allow them in the settings of this site, and turn them on here again.
        </Notice>
      )}
    </div>
  );
}
