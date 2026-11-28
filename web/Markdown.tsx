import Markdown from 'react-markdown'
import remarkMath from 'remark-math'
import remarkGfm from 'remark-gfm'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'

export default function NoteMarkdown({ text }: { text: string }) {
  return (
    <div className="note-markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkMath, remarkGfm]}
        rehypePlugins={[
          [rehypeKatex, { output: 'mathml', trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 20 }],
        ]}
        components={{
          img: ({ alt }) => <span className="muted">[图片：{alt || '请作为附件另行导入'}]</span>,
          a: ({ children, href }) => (
            <a
              href={href?.startsWith('https://') || href?.startsWith('http://') ? href : undefined}
              target="_blank"
              rel="noopener noreferrer"
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
