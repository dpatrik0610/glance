import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function Preview({ text }: { text: string }) {
  return <article className="note-preview">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      img: ({ alt }) => <em>{alt}</em>,
      a: ({ children, href }) => <span className="note-link" title={href}>{children}</span>,
    }}>{text}</Markdown>
  </article>;
}
