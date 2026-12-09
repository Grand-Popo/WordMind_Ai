import { ChatOpenAI } from '@langchain/openai'
import { config } from '@/config'

/**
 * 模型工厂：所有对话模型实例必须从这里创建。
 *
 * 原因（技术文档 6.2）：
 * - 会话、知识库、Agent、工作流、ERP 不重复实现模型客户端
 * - 模型调用统一经过此层，方便统一改模型、统一统计用量
 */

/** 对话模型实例类型 */
export type ChatModel = ChatOpenAI

/** 创建对话模型 */
export function createChatModel(
    options: { temperature?: number; maxTokens?: number } = {},
): ChatModel {
    const { temperature = 0.7, maxTokens } = options

    return new ChatOpenAI({
        model: config.ai.primaryModel,
        apiKey: config.ai.deepseekKey,
        // DeepSeek 兼容 OpenAI 协议，只改 baseURL 即可接入
        configuration: {
            baseURL: config.ai.baseURL,
        },
        temperature,
        // maxTokens 只在 Prompt 调试里由用户指定，其它模块不传
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        maxRetries: 2,
        timeout: 60_000,
    })
}

/**
 * 全局单例。
 * 复用同一个实例可以复用底层 HTTP 连接池，避免每次请求重建。
 */
export const chatModel: ChatModel = createChatModel({ temperature: 0.7 })

/**
 * 把模型消息的 content 统一成字符串。
 *
 * 原因：OpenAI 兼容接口有时返回内容片段数组（[{ type: 'text', text: '...' }]），
 * 直接当字符串用会拿到 "[object Object]"。ERP 的解析与审批流都要做这一步。
 * @param content 消息内容，字符串或内容片段数组
 */
export function contentToText(content: unknown): string {
    if (typeof content === 'string') {
        return content
    }
    if (!Array.isArray(content)) {
        return ''
    }
    return content
        .map((part) => {
            if (typeof part === 'string') {
                return part
            }
            if (typeof part === 'object' && part !== null && 'text' in part) {
                const value = (part as { text?: unknown }).text
                return typeof value === 'string' ? value : ''
            }
            return ''
        })
        .join('')
}
