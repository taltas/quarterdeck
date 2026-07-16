import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

export function MarkdownContent({
  markdown,
  onOpenHttps,
}: {
  markdown: string;
  onOpenHttps: (url: string) => void;
}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeSanitize]}
      skipHtml
      components={{
        a: ({ href, children }) =>
          href?.startsWith('https://') ? (
            <button className="inline-link" type="button" onClick={() => onOpenHttps(href)}>
              {children}
            </button>
          ) : (
            <span>{children}</span>
          ),
        img: ({ alt }) => <span className="image-placeholder">Image omitted: {alt || 'untitled'}</span>,
      }}
    >
      {markdown}
    </ReactMarkdown>
  );
}
