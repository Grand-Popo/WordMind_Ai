/**
 * 测试环境的最小配置。
 *
 * 目的：让测试不依赖本机 .env 里的真实密钥 —— 没有 Key 的机器（比如 CI）也能跑。
 * dotenv 不会覆盖已存在的环境变量，所以在 config 被 import 之前先占位即可。
 */
process.env.NODE_ENV = 'test'
process.env.DEEPSEEK_API_KEY ??= 'test-deepseek-key'
process.env.OPENAI_API_KEY ??= 'test-embedding-key'
// 请求日志压到 error 级，测试输出不被 200 日志刷屏
process.env.LOG_LEVEL = 'error'