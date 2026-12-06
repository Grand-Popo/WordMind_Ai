import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters'

/**
 * 分片参数（课程 2.4）：
 * - chunkSize 500：单片最多 500 字符
 * - chunkOverlap 50：相邻片重叠 50 字，防止语义在边界被切断
 * - separators：优先按段落切，其次按句子，最后才按字符硬切
 */
const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 500,
    chunkOverlap: 50,
    separators: ['\n\n', '\n', '。', '；', '，', ' ', ''],
})

/**
 * 把长文本切成适合向量化的片段。
 * @param text 原始文本
 * @returns 非空片段数组；空文本返回空数组
 */
export async function splitText(text: string): Promise<string[]> {
    const normalized = text.replace(/\r\n/g, '\n').trim()
    if (normalized.length === 0) {
        return []
    }
    const pieces = await splitter.splitText(normalized)
    return pieces.map((piece) => piece.trim()).filter((piece) => piece.length > 0)
}