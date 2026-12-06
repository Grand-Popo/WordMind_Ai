import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

/**
 * Vitest 配置。
 *
 * 只做两件事：
 * 1. 把 tsconfig 里的 '@/*' 别名同步过来（vitest 不认识 tsconfig paths）
 * 2. 指定 setup 文件和测试文件范围
 */
export default defineConfig({
    resolve: {
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
        },
    },
    test: {
        environment: 'node',
        setupFiles: ['./vitest.setup.ts'],
        include: ['src/**/*.test.ts'],
    },
})