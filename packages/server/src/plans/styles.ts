import tokens from "@anvil/ui/brand/tokens.json";

type Palette = typeof tokens.color.light;

const colors = (palette: Palette) =>
  Object.entries(palette)
    .map(([name, { value }]) => `--color-${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${value}`)
    .join(";");

const light = `color-scheme:light;${colors(tokens.color.light)}`;
const dark = `color-scheme:dark;${colors(tokens.color.dark)}`;

const { font, radius, border, space } = tokens;

const scale = [
  `--font-mono:${font.family}`,
  `--font-weight-regular:${font.weight.regular}`,
  `--font-weight-medium:${font.weight.medium}`,
  ...Object.entries(font.size).map(([name, value]) => `--font-size-${name}:${value}px`),
  ...Object.entries(font.lineHeight).map(([name, value]) => `--line-height-${name}:${value}px`),
  `--radius-control:${radius.control}px`,
  `--radius-surface:${radius.surface}px`,
  `--border-width:${border.width}px`,
  `--border-focus:${border.focus}px`,
  ...Object.entries(space)
    .filter(([name]) => name !== "unit")
    .map(([name, value]) => `--space-${name.replace(".", "_")}:${value}px`),
].join(";");

export const diagramStyles = [
  "figcaption{margin-top:var(--space-1_5);color:var(--color-muted);font-size:var(--font-size-sm);line-height:var(--line-height-sm)}",
  "figcaption b{color:var(--color-text)}",
  "details{margin-top:var(--space-1);font-size:var(--font-size-sm);line-height:var(--line-height-sm)}",
  "summary{padding:var(--space-1) 0;cursor:pointer;color:var(--color-accent-text);text-decoration:underline;text-underline-offset:var(--space-0_5)}",
  ".scroll{overflow-x:auto}",
  ".scroll::-webkit-scrollbar{height:var(--space-1)}",
  ".scroll::-webkit-scrollbar-track{background:var(--color-border)}",
  ".scroll::-webkit-scrollbar-thumb{background:var(--color-muted);border-radius:var(--radius-control)}",
  ".defs{position:absolute}",
  "svg{display:block;font-family:inherit}",
  ".fit{max-width:100%;min-width:640px;height:auto}",
  "text{fill:var(--color-text);font-size:var(--font-size-sm)}",
  ".small{fill:var(--color-muted);font-size:var(--font-size-xs)}",
  ".strong{font-weight:var(--font-weight-medium)}",
  ".halo{paint-order:stroke;stroke:var(--color-surface);stroke-width:5px;stroke-linejoin:round}",
  ".box{fill:var(--color-surface);stroke:var(--color-text);stroke-width:1}",
  ".box-new{fill:var(--color-page);stroke:var(--color-text);stroke-width:3}",
  ".box-change{fill:var(--color-surface);stroke:var(--color-text);stroke-width:2;stroke-dasharray:6 4}",
  ".chip{fill:var(--color-surface)}",
  ".fill-hatch{fill:url(#hatch)}",
  ".fill-dots{fill:url(#dots)}",
  ".group{fill:none;stroke:var(--color-muted);stroke-width:1;stroke-dasharray:2 4}",
  ".grid{fill:none;stroke:var(--color-border)}",
  ".gate{fill:none;stroke:var(--color-text);stroke-width:2;stroke-dasharray:9 4}",
  ".mark{fill:var(--color-text)}",
  ".line{fill:none;stroke:var(--color-text);stroke-width:1}",
  ".line-new{stroke-width:3}",
  // On the use and not on its symbol, which rules below the id of a figure do not reach.
  ".icon{color:var(--color-accent);fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}",
  ".stripe{stroke:var(--color-muted);stroke-width:1.6}",
  ".speck{fill:var(--color-muted)}",
  // As wide as a phone, and not so much wider that its text would be larger than the rest.
  ".narrow{display:none;width:100%;max-width:400px;height:auto;margin:0 auto}",
  ".narrow text{font-size:var(--font-size-md)}",
  "@media (max-width:639px){.wide{display:none}.narrow{display:block}}",
].join("");

export const styles = [
  `:root{${dark};${scale}}`,
  `@media (prefers-color-scheme:light){:root{${light}}}`,
  "*{box-sizing:border-box}",
  "body{margin:0;background:var(--color-page);color:var(--color-text);font:var(--font-weight-regular) var(--font-size-md)/var(--line-height-md) var(--font-mono);overflow-wrap:anywhere}",
  "main{max-width:calc(var(--space-8)*19);margin:0 auto;padding:var(--space-4) var(--space-2) var(--space-8)}",
  "h1,h2,h3{font-weight:var(--font-weight-medium)}",
  "h1,h2{font-size:var(--font-size-lg);line-height:var(--line-height-lg);text-wrap:balance}",
  "h1{margin:0 0 var(--space-2)}",
  "h2{margin:0 0 var(--space-1_5)}",
  "h3{font-size:var(--font-size-md);line-height:var(--line-height-md);margin:0 0 var(--space-0_5)}",
  "b{font-weight:var(--font-weight-medium)}",
  "header{border-bottom:var(--border-focus) solid var(--color-text);padding-bottom:var(--space-2)}",
  "main>section{padding:var(--space-3) 0;border-bottom:var(--border-width) solid var(--color-border)}",
  "main>section:last-child{border:0}",
  "p,dd,li{max-width:74ch}",
  "p{margin:0 0 var(--space-1)}",
  "dl{margin:0}",
  "dl div{display:grid;grid-template-columns:calc(var(--space-8)*2.5) minmax(0,1fr);gap:var(--space-1_5);padding:var(--space-0_5) 0}",
  "dt{font-weight:var(--font-weight-medium)}",
  "dd{margin:0}",
  "ol,ul{margin:0;padding-left:var(--space-4)}",
  "ol>li{padding:var(--space-1) 0 var(--space-1) var(--space-0_5)}",
  "ol>li::marker{font-weight:var(--font-weight-medium)}",
  "code{font:inherit}",
  "pre{margin:0 0 var(--space-2);font:inherit;white-space:pre-wrap}",
  "figure{margin:0;background:var(--color-surface);border:var(--border-width) solid var(--color-border);border-radius:var(--radius-surface);padding:var(--space-2)}",
  ":focus-visible{outline:var(--border-focus) solid var(--color-accent);outline-offset:var(--border-focus)}",
  diagramStyles,
  "@media (max-width:600px){dl div{grid-template-columns:minmax(0,1fr);gap:0}figure{padding:var(--space-1_5)}}",
  `@media print{:root{${light}}body{background:none}main{max-width:none;padding:0}}`,
].join("");
