import { isValidElement, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

type MdNode = { type: string; value?: string; children?: MdNode[] };

/**
 * Models often write <br> inside table cells to start a new line. Raw HTML is not rendered
 * (and must not be), so turn exactly those tags into real Markdown line breaks; anything
 * else stays escaped text.
 */
function remarkBrTags() {
  const visit = (node: MdNode) => {
    if (node.type === "html" && /^<br\s*\/?>$/i.test((node.value ?? "").trim())) {
      node.type = "break";
      delete node.value;
    }
    node.children?.forEach(visit);
  };
  return (tree: MdNode) => visit(tree);
}

function CodeBlock({
  className,
  children,
  block = false,
}: {
  className?: string;
  children?: ReactNode;
  /** True for fenced blocks (inside <pre>), even one-line blocks without a language */
  block?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const code = String(children ?? "").replace(/\n$/, "");

  if (!block) {
    return (
      <code className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[0.85em] text-ink [overflow-wrap:anywhere]">
        {children}
      </code>
    );
  }

  const lang = className?.replace("language-", "") || "code";

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-4 overflow-hidden rounded-2xl bg-code-bg text-code-ink font-sans">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-1.5 text-xs text-white/60">
        <span className="font-mono">{lang}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Code copied" : "Copy code"}
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 pointer-coarse:px-3 pointer-coarse:py-2.5 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function MarkdownRenderer({ content }: { content: string }) {
  return (
    <div className="answer">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBrTags]}
        components={{
          // Fenced blocks arrive as <pre><code>: render them as one block here
          pre: ({ children }) => {
            const props = isValidElement<{ className?: string; children?: ReactNode }>(children)
              ? children.props
              : { children };
            return (
              <CodeBlock className={props.className} block>
                {props.children}
              </CodeBlock>
            );
          },
          // Only inline code reaches this handler (blocks are rendered by `pre` above)
          code: ({ className, children }) => <CodeBlock className={className}>{children}</CodeBlock>,
          // Wide tables scroll sideways on narrow screens instead of squeezing
          table: ({ children }) => (
            <div className="answer-table-wrap">
              <table>{children}</table>
            </div>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
