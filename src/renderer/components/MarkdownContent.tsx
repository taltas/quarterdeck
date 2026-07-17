import ReactMarkdown from 'react-markdown';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';

const sanitizeSchema = {
  ...defaultSchema,
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'artifact'],
  },
};

export function MarkdownContent({
  markdown,
  onOpenHttps,
  onOpenArtifact,
  demoteHeadings = false,
}: {
  markdown: string;
  onOpenHttps: (url: string) => void;
  onOpenArtifact?: (artifactId: string) => void;
  demoteHeadings?: boolean;
}) {
  const headingComponents = demoteHeadings ? {
    h1: ({ children }: { children?: React.ReactNode }) => <h2>{children}</h2>,
    h2: ({ children }: { children?: React.ReactNode }) => <h3>{children}</h3>,
    h3: ({ children }: { children?: React.ReactNode }) => <h4>{children}</h4>,
  } : {};

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[[rehypeSanitize, sanitizeSchema]]}
      skipHtml
      urlTransform={(url) => (/^https:\/\//i.test(url) || /^artifact:[a-z0-9._-]+$/i.test(url) ? url : '')}
      components={{
        a: ({ href, children }) => {
          if (href && /^https:\/\//i.test(href)) {
            return (
            <button className="inline-link" type="button" onClick={() => onOpenHttps(href)}>
              {children}
            </button>
            );
          }
          if (href?.startsWith('artifact:') && onOpenArtifact) {
            return (
              <button className="inline-link" type="button" onClick={() => onOpenArtifact(href.slice('artifact:'.length))}>
                {children}
              </button>
            );
          }
          return <span>{children}</span>;
        },
        img: ({ alt }) => <span className="image-placeholder">Image omitted: {alt || 'untitled'}</span>,
        ...headingComponents,
      }}
    >
      {markdown}
    </ReactMarkdown>
  );
}
