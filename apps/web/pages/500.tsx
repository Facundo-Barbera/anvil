import Head from "next/head";
import { BARE_STYLE } from "@/lib/bare-page";

// What Next answers when it cannot even begin a page. It is a file made at build time, and only this folder can replace
// the one of Next. The link opens the same address again, also without scripts.
export default function ServerError() {
  return (
    <main role="alert">
      <Head>
        <title>anvil</title>
        <style>{BARE_STYLE}</style>
      </Head>
      <h1>This page could not be loaded</h1>
      <p>Something went wrong in anvil. Nothing is lost, and your threads keep running.</p>
      <a href="">Try again</a>
    </main>
  );
}
