import { memo, type ComponentProps, type ReactElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyButton } from "./copy-text";
import { Diagram } from "./diagram";
import { highlight } from "./highlight";
import { SideScroll } from "./side-scroll";

const plugins = [remarkGfm];

function CodeBlock({ children }: ComponentProps<"pre">) {
  const { className = "", children: content = "" } = (children as ReactElement<ComponentProps<"code">>).props;
  const code = String(content).replace(/\n$/, "");
  const language = /language-(\S+)/.exec(className)?.[1] ?? "text";
  return (
    <figure className="rounded-lg bg-tint">
      <figcaption className="flex items-center justify-between pt-2 pr-2 pl-4 text-xs text-muted-foreground">
        {language}
        <CopyButton label="code" value={code} />
      </figcaption>
      <SideScroll label="Code" cueClassName="px-4">
        <pre className="w-max min-w-full px-4 pt-1 pb-1 text-sm/5">
          <code>{highlight(code, language)}</code>
        </pre>
      </SideScroll>
    </figure>
  );
}

const components: ComponentProps<typeof ReactMarkdown>["components"] = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ),
  pre: CodeBlock,
  table: ({ children }) => (
    <SideScroll label="Table">
      <table className="w-full border-collapse text-left text-sm phone:w-max phone:min-w-full phone:[&_:is(td,th)]:max-w-[24ch]">{children}</table>
    </SideScroll>
  ),
};

// A document that somebody approves shows its Mermaid as drawings, and no picture that can change after that.
const documentComponents: typeof components = {
  ...components,
  pre: (props) => {
    const { className, children } = (props.children as ReactElement<ComponentProps<"code">>).props;
    return className === "language-mermaid" ? <Diagram source={String(children)} /> : <CodeBlock {...props} />;
  },
};
const PICTURES = ["img"];

const styles = [
  "text-prose wrap-anywhere *:min-w-0 [&>*+*]:mt-3",
  "[&_:is(h1,h2,h3,h4)]:mt-6 [&_:is(h1,h2,h3,h4)]:mb-2 [&>:first-child]:mt-0 [&_:is(h1,h2)]:text-heading [&_:is(h3,h4)]:text-prose",
  "[&_li]:my-1 [&_li>:is(ul,ol)]:my-1 [&_li::marker]:text-muted-foreground [&_ol]:list-decimal [&_ol]:pl-7 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_blockquote]:border-l-2 [&_blockquote]:border-tint-strong [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground",
  "[&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:bg-tint [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:text-[0.93em]",
  "[&_hr]:my-6 [&_:is(td,th)]:border-b [&_:is(td,th)]:py-2 [&_:is(td,th)]:pr-6 [&_:is(td,th)]:align-top [&_:is(td,th)]:wrap-normal [&_th]:whitespace-nowrap [&_th]:text-muted-foreground [&_td:first-child]:font-medium",
].join(" ");

export const Markdown = memo(function Markdown({ children, document }: { children: string; document?: boolean }) {
  return (
    <div className={styles}>
      <ReactMarkdown remarkPlugins={plugins} components={document ? documentComponents : components} disallowedElements={document ? PICTURES : undefined}>
        {children}
      </ReactMarkdown>
    </div>
  );
});
