import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Renders assistant answers (Markdown from the AI service) with the design tokens.
 * Raw HTML is not rendered (react-markdown escapes it by default).
 */
export default function Markdown({ children, className = "" }: { children: string; className?: string }) {
    return (
        <div className={`flex flex-col gap-2 ${className}`}>
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    p: ({ children }) => <p>{children}</p>,
                    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                    a: ({ href, children }) => (
                        <a href={href} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">{children}</a>
                    ),
                    ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
                    ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
                    h1: ({ children }) => <p className="font-semibold">{children}</p>,
                    h2: ({ children }) => <p className="font-semibold">{children}</p>,
                    h3: ({ children }) => <p className="font-semibold">{children}</p>,
                    hr: () => null,
                    code: ({ children }) => <code className="rounded bg-control px-1 py-0.5 text-[0.9em]">{children}</code>,
                    table: ({ children }) => (
                        <div className="-mx-1 overflow-x-auto">
                            <table className="w-full border-collapse text-left text-[14px]">{children}</table>
                        </div>
                    ),
                    th: ({ children }) => <th className="border-b border-line px-2 py-1.5 font-semibold">{children}</th>,
                    td: ({ children }) => <td className="border-b border-rule px-2 py-1.5 align-top">{children}</td>,
                }}
            >
                {children}
            </ReactMarkdown>
        </div>
    );
}
