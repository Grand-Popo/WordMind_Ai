import { marked, type Tokens } from 'marked'
import { markedHighlight } from 'marked-highlight'
import hljs from 'highlight.js/lib/common'
import DOMPurify from 'dompurify'

/**
 * Markdown 渲染与消毒。
 *
 * 安全约束（docs/技术文档.md 第 10 节）：
 * 模型输出是不可信输入，必须先经 DOMPurify.sanitize() 再交给 v-html，
 * 不设置任何"可信输入"例外。
 */

/** 允许的标签白名单：保留排版与代码块所需标签，剔除 script/iframe 等 */
const ALLOWED_TAGS = [
    'p', 'br', 'hr',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'strong', 'em', 'del', 's', 'mark', 'sub', 'sup',
    'ul', 'ol', 'li',
    'blockquote', 'pre', 'code',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    'a', 'img',
    'span', 'div',
    // 代码块工具条：语法标签 + 复制按钮
    'button',
]

/** 允许的属性白名单：class 用于代码高亮，href/src 用于链接 */
const ALLOWED_ATTR = ['href', 'title', 'src', 'alt', 'class', 'target', 'rel', 'type']

/**
 * 解析代码块语言标签。
 * ts → typescript、html → html，取 highlight.js 的规范名。
 */
function resolveLangLabel(lang: string): string {
    if (!lang) {
        return 'text'
    }
    const info = hljs.getLanguage(lang)
    if (info?.name) {
        // highlight.js 里 xml 的名称是 "HTML, XML"，只取第一段
        return info.name.split(',')[0].trim().toLowerCase()
    }
    return lang.toLowerCase()
}

/** 配置 marked：代码块高亮 + 安全链接 */
marked.use(
    markedHighlight({
        emptyLangClass: 'hljs',
        langPrefix: 'hljs language-',
        highlight(code: string, language: string): string {
            // 未声明的语言不硬猜，按纯文本处理，避免高亮报错
            const valid = language && hljs.getLanguage(language) ? language : 'plaintext'
            return hljs.highlight(code, { language: valid }).value
        },
    }),
    {
        gfm: true,
        breaks: true,
    },
)

/**
 * 自定义代码块渲染。
 *
 * 在 marked-highlight 完成高亮之后，给代码块包一层容器：
 * 顶部展示语法类别（如 typescript / html），右侧放复制按钮。
 * 复制按钮通过 .code-block__copy 类名由组件层事件委托处理。
 */
marked.use({
    renderer: {
        code(token: Tokens.Code): string {
            const lang = (token.lang ?? '').trim()
            const label = resolveLangLabel(lang)
            const className = lang ? `hljs language-${lang}` : 'hljs'

            return [
                '<div class="code-block">',
                '<div class="code-block__bar">',
                `<span class="code-block__lang">${label}</span>`,
                '<button type="button" class="code-block__copy">复制</button>',
                '</div>',
                `<pre><code class="${className}">${token.text}</code></pre>`,
                '</div>',
            ].join('')
        },
    },
})

/** DOMPurify 配置 */
const PURIFY_CONFIG = {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    // 禁止一切未知协议（如 javascript:）
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|data:image\/):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
}

/**
 * 渲染 Markdown 为可安全插入 DOM 的 HTML。
 *
 * 流程：marked 解析 → DOMPurify 消毒。
 * 消毒后的 HTML 才能交给 v-html。
 */
export function renderMarkdown(source: string): string {
    if (!source) {
        return ''
    }

    // marked.parse 同步返回字符串（async: false）
    const rawHtml = marked.parse(source, { async: false }) as string

    // 强制消毒：无论来源如何都不放行
    return DOMPurify.sanitize(rawHtml, PURIFY_CONFIG) as string
}

/** 提取纯文本摘要，用于会话标题与列表预览 */
export function extractPlainText(source: string, maxLength = 40): string {
    const text = source
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[#>*_~|-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()

    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text
}
