import axios, { type AxiosError, type AxiosInstance } from 'axios'

/** 统一错误结构，与后端 ErrorCode 对齐 */
export const ErrorCode = {
    VALIDATION_ERROR: 'VALIDATION_ERROR',
    NOT_FOUND: 'NOT_FOUND',
    CONFLICT: 'CONFLICT',
    RATE_LIMITED: 'RATE_LIMITED',
    UPSTREAM_ERROR: 'UPSTREAM_ERROR',
    INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode]

export interface ApiErrorDetail {
    path?: string
    message?: string
}

export interface ApiErrorBody {
    error: {
        code: ErrorCodeValue
        message: string
        details?: ApiErrorDetail[]
    }
}

/** 从任意异常中提取可读错误信息 */
export function extractErrorMessage(error: unknown): string {
    const axiosError = error as AxiosError<ApiErrorBody>

    if (axiosError?.response?.data?.error?.message) {
        return axiosError.response.data.error.message
    }
    if (axiosError?.code === 'ECONNABORTED') {
        return '请求超时，请检查网络后重试'
    }
    if (axiosError?.message === 'Network Error') {
        return '无法连接服务器，请确认后端已启动'
    }
    return '请求失败，请稍后重试'
}

/** Axios 实例：统一 baseURL 与超时 */
const http: AxiosInstance = axios.create({
    baseURL: '/api/v1',
    timeout: 30_000,
})

/* ============================================================
   带进度的文件上传（原生 XHR）
   ============================================================ */

/** 上传进度回调，参数是 0~100 的浏览器上传进度 */
export type UploadProgressHandler = (percent: number) => void

/** postFormWithProgress 的可选项 */
export interface PostFormOptions {
    /** 整个请求（含服务端处理）的超时，毫秒 */
    timeoutMs?: number
    /** 请求体发送进度 */
    onProgress?: UploadProgressHandler
}

/**
 * 带进度的 multipart 上传。
 *
 * 为什么单独开一个函数而不是用 axios：
 * 1. axios 的 onUploadProgress 底层也是 XHR，但它只在"请求体发完"时给到 100%，
 *    拿不到"服务端还在分片/向量化"的阶段；
 * 2. 我们需要把 0~100% 的上传进度映射成 UI 的 0~80%，
 *    再在发完后切到"处理中"，axios 的错误对象不方便承载这个区分；
 * 3. 直接用 XHR 后，失败原因可以统一成中文 message，调用方直接展示即可。
 *
 * @param path 不带 /api/v1 前缀的接口路径，例如 /knowledge/documents
 * @param form 表单数据
 * @param options 超时与进度回调
 * @returns 解析后的响应体
 * @throws Error 失败时抛出带可读中文消息的错误
 */
export function postFormWithProgress<T>(
    path: string,
    form: FormData,
    options: PostFormOptions = {},
): Promise<T> {
    const { timeoutMs = 120_000, onProgress } = options

    return new Promise<T>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `/api/v1${path}`)
        xhr.timeout = timeoutMs

        xhr.upload.addEventListener('progress', (event) => {
            if (!event.lengthComputable || event.total === 0) {
                return
            }
            onProgress?.((event.loaded / event.total) * 100)
        })

        xhr.addEventListener('load', () => {
            let parsed: unknown = null
            try {
                parsed = JSON.parse(xhr.responseText)
            } catch {
                parsed = null
            }

            if (xhr.status >= 200 && xhr.status < 300) {
                resolve(parsed as T)
                return
            }

            // 后端统一错误结构：{ error: { code, message } }
            const body = parsed as ApiErrorBody | null
            reject(new Error(body?.error?.message ?? `请求失败（HTTP ${xhr.status}）`))
        })

        xhr.addEventListener('error', () => {
            reject(new Error('无法连接服务器，请确认后端已启动'))
        })
        xhr.addEventListener('timeout', () => {
            reject(new Error('上传超时：文件较大或服务端处理较慢，可稍后重试'))
        })
        xhr.addEventListener('abort', () => {
            reject(new Error('上传已取消'))
        })

        xhr.send(form)
    })
}

export default http