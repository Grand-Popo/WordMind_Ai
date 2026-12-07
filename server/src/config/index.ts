import 'dotenv/config'

/** 对话模型配置 */
export interface AIConfig {
    /** DeepSeek API Key，必填 */
    deepseekKey: string
    /** OpenAI 兼容接口地址 */
    baseURL: string
    /** 模型名称 */
    primaryModel: string
}

/** Embedding 配置（RAG 用） */
export interface EmbeddingConfig {
    /** 向量化服务的 Key（百炼 / OpenAI 均为此字段） */
    apiKey: string
    /** OpenAI 兼容的向量化接口地址 */
    baseURL: string
    /** Embedding 模型名 */
    model: string
}

/** 向量库配置 */
export interface ChromaConfig {
    /** Chroma 服务地址 */
    url: string
    /** 集合名（相当于一张表） */
    collection: string
}

/** 数据落盘配置 */
export interface StorageConfig {
    /** 元数据文件所在目录（相对进程工作目录） */
    dataDir: string
}

/** 联网搜索配置（Agent 的 web_search 工具用） */
export interface SearchConfig {
    /** Tavily API Key，缺省时 web_search 工具会明确提示不可用 */
    apiKey: string
    /** Tavily 接口地址 */
    baseURL: string
    /** 一次搜索返回的结果条数 */
    maxResults: number
}

/** 应用级配置 */
export interface AppConfig {
    port: number
    env: string
    logLevel: string
    allowedOrigins: string[]
}

/** 缓存配置 */
export interface CacheConfig {
    /** 缓存有效期（毫秒），默认 30 分钟 */
    ttl: number
}

export interface Config {
    app: AppConfig
    ai: AIConfig
    embedding: EmbeddingConfig
    chroma: ChromaConfig
    storage: StorageConfig
    search: SearchConfig
    cache: CacheConfig
}

/** 读取逗号分隔的环境变量为字符串数组 */
function parseOrigins(raw: string | undefined): string[] {
    if (!raw) {
        return ['http://localhost:5173']
    }
    return raw
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
}

export const config: Config = {
    app: {
        port: Number(process.env.PORT) || 3000,
        env: process.env.NODE_ENV ?? 'development',
        logLevel: process.env.LOG_LEVEL ?? 'info',
        allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
    },
    ai: {
        deepseekKey: process.env.DEEPSEEK_API_KEY ?? '',
        baseURL: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com/v1',
        primaryModel: process.env.DEEPSEEK_MODEL ?? 'deepseek-chat',
    },
    embedding: {
        apiKey: process.env.OPENAI_API_KEY ?? '',
        baseURL: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
        model: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
    },
    chroma: {
        url: process.env.CHROMA_URL ?? 'http://localhost:8000',
        collection: process.env.CHROMA_COLLECTION ?? 'workmind_knowledge',
    },
    storage: {
        dataDir: process.env.DATA_DIR ?? 'data',
    },
    search: {
        apiKey: process.env.TAVILY_API_KEY ?? '',
        baseURL: process.env.TAVILY_BASE_URL ?? 'https://api.tavily.com',
        maxResults: Number(process.env.TAVILY_MAX_RESULTS) || 4,
    },
    cache: {
        ttl: Number(process.env.CACHE_TTL) || 1_800_000,
    },
}

/**
 * 启动时校验必填配置。
 * 缺失关键配置直接退出，不带病启动。
 * @throws Error 配置缺失时抛出
 */
export function validateConfig(): void {
    const missing: string[] = []

    if (!config.ai.deepseekKey) {
        missing.push('DEEPSEEK_API_KEY')
    }

    if (missing.length > 0) {
        throw new Error(
            `缺少必需的环境变量: ${missing.join(', ')}。请复制 .env.example 为 .env 并填写。`,
        )
    }
}

/**
 * RAG 功能专用的配置校验。
 *
 * 不放进 validateConfig：Embedding 只有知识库模块用到，
 * 缺 Key 不该把已经能用的对话功能一起拖垮。
 * @throws Error 缺少 Embedding 配置时抛出
 */
export function validateEmbeddingConfig(): void {
    if (!config.embedding.apiKey) {
        throw new Error('缺少 OPENAI_API_KEY，知识库功能不可用。请在 server/.env 中配置。')
    }
}