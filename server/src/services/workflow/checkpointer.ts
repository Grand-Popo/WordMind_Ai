import { MemorySaver } from '@langchain/langgraph'

/**
 * 工作流的存档点（checkpointer）。
 *
 * 作用：interrupt() 暂停时，把整张图的状态存下来，恢复时靠 thread_id 找回。
 *
 * 当前用 MemorySaver：状态在进程内存里，服务重启（含 tsx watch 重载）就丢。
 * 这是刻意选择——第四章是演示级需求，第五章 ERP 一定会引入数据库，
 * 届时换成 PostgresSaver 只改这一个文件：
 *
 *   import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres'
 *   const checkpointer = PostgresSaver.fromConnString(process.env.DATABASE_URL!)
 *   await checkpointer.setup()
 *
 * 注意换成 Postgres 后，本文件要从「导出一个常量」改成「导出一个异步工厂」，
 * 路由层需要 await 一次。
 */
export const checkpointer = new MemorySaver()