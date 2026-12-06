import mammoth from 'mammoth'
import { PDFParse } from 'pdf-parse'
import { ValidationError } from '@/utils/errors'

/**
 * 支持的文件类型。
 * 图片、xlsx、pptx 暂不支持：它们不是"加个库"就行，
 * 切片策略要重做（表格要按行切、幻灯片要按页切）。
 */
export const SUPPORTED_EXTENSIONS = ['.txt', '.md', '.markdown', '.docx', '.pdf'] as const

/** 扩展名是否受支持 */
export function isSupportedExtension(ext: string): boolean {
    return (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)
}

/**
 * 清洗提取出来的文本。
 *
 * PDF 提取常带行尾空白、连续空行、不换行空格，
 * 不清掉会让片段里出现大量无意义噪声，拉低检索质量。
 */
function normalize(text: string): string {
    return text
        .replace(/\r\n/g, '\n')
        .replace(/\u00A0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/**
 * 提取 PDF 文字层。
 *
 * pdf-parse 2.x 是重写版：用 PDFParse 类，必须 destroy() 释放 worker，
 * 老教程里 `pdfParse(buffer)` 的写法在新版已经不存在。
 */
async function extractPdf(buffer: Buffer): Promise<string> {
    // 传副本：pdfjs 会把这个数组转移给 worker 线程，避免动到 Buffer 的池化内存
    const parser = new PDFParse({ data: new Uint8Array(buffer), verbosity: 0 })
    try {
        const result = await parser.getText()
        return result.text
    } finally {
        await parser.destroy()
    }
}

/**
 * 从上传的文件里提取纯文本。
 *
 * @param buffer 文件内容
 * @param ext 小写扩展名，如 '.pdf'
 * @returns 清洗后的正文
 * @throws ValidationError 类型不支持，或文件里没有可用文字时
 */
export async function extractText(buffer: Buffer, ext: string): Promise<string> {
    let raw: string

    switch (ext) {
        case '.txt':
        case '.md':
        case '.markdown': {
            // 去掉 UTF-8 BOM，否则第一个片段会带不可见字符
            raw = buffer.toString('utf8').replace(/^\uFEFF/, '')
            break
        }
        case '.docx': {
            const result = await mammoth.extractRawText({ buffer })
            raw = result.value
            break
        }
        case '.pdf': {
            raw = await extractPdf(buffer)
            break
        }
        default: {
            throw new ValidationError(
                `不支持的文件类型：${ext || '未知'}，仅支持 ${SUPPORTED_EXTENSIONS.join(' / ')}`,
            )
        }
    }

    const text = normalize(raw)
    if (text.length === 0) {
        throw new ValidationError(
            '这个文件里没有提取到文字。PDF 如果是扫描件（纯图片），需要 OCR 才能读，目前不支持。',
        )
    }
    return text
}