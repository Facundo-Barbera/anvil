# anvil as an app in Omarchy

anvil is a web app that Chromium opens in a window of its own. The passkey works as in a tab, and every start loads the latest version. There is nothing to update.

## Install

1. Open the Omarchy menu, with `Super + Alt + Space` in Omarchy 3 and `Super + Space` in Omarchy 4. Choose Install, then Web App.
2. Name: `anvil`. URL: `https://anvil.bixku.dev`. If it asks for an icon: `https://anvil.bixku.dev/icon-512.png`.

This does the same in a terminal, and always takes the icon of anvil:

```sh
omarchy-webapp-install anvil https://anvil.bixku.dev https://anvil.bixku.dev/icon-512.png
```

Open it from the app launcher, which is `Super + Space` in Omarchy 3 and `Super + Alt + Space` in Omarchy 4, and sign in with your passkey. To remove it, choose Remove, then Web App in the same menu.

## Super + Shift + A

Omarchy uses this key for ChatGPT, so it has to be released first. `omarchy-version` says which Omarchy it is. The key goes to the window of anvil if there is one, and opens it if not.

Omarchy 3, at the end of `~/.config/hypr/bindings.conf`:

```
unbind = SUPER SHIFT, A
bindd = SUPER SHIFT, A, anvil, exec, omarchy-launch-or-focus-webapp chrome-anvil.bixku.dev__ https://anvil.bixku.dev
```

Omarchy 4, at the end of `~/.config/hypr/bindings.lua`:

```lua
o.rebind("SUPER + SHIFT + A", "anvil", "omarchy-launch-or-focus-webapp chrome-anvil.bixku.dev__ https://anvil.bixku.dev")
```

`chrome-anvil.bixku.dev__` is how Chromium names that window. The name `anvil` alone would also find a terminal or an editor with that word in its title.

Hyprland reads the file again when it is saved. `hyprctl configerrors` says if something is wrong in it.

## Notifications

They are off until you turn them on: Settings, General, the switch under Notifications, and then Allow in Chromium. The switch is for this browser only, and signing out turns it off.

- They say when a thread or a flow finishes, fails or needs you. Each thing once, also with several windows open.
- Nothing is said about what the window you are in shows.
- More than 5 at once, such as after the computer slept, come as one.
- anvil has to be open. It can be on another workspace. A notice can be a minute late, because Chromium slows windows in the background.
- A click opens the thread, the flow or the plan. The key for the last one is `Super + Alt + Comma` in Omarchy 3 and `Super + Comma` in Omarchy 4.

## Check it on the computer

These depend on Omarchy and on your passkey, and nothing else checks them:

1. `Super + Shift + A` opens anvil without tabs or an address bar. Pressed again from another workspace, it goes to the same window.
2. The passkey signs in.
3. Turn on notifications. Start a thread that answers with one word and go to another workspace. A notification comes within about a minute after it ends.
4. Click it. The window of anvil comes to the front with that thread.
5. Sign out, sign in again, and look at Settings: notifications are off.

If the key opens a second window, `hyprctl clients | grep class` shows the real name of the window. Put that in place of `chrome-anvil.bixku.dev__`.

## Remove the service worker

If `apps/web/public/sw.js` ever does harm, deploy this in its place. Each browser takes it the next time it opens anvil, and it deletes the files and itself. Notifications then stop, and the rest of anvil works without it.

```js
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) await caches.delete(key);
      await self.registration.unregister();
    })(),
  ),
);
```
