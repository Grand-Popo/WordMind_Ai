/**
 * 安全数学表达式求值。
 *
 * 课程 3.9 的做法是：正则过滤表达式，再交给 Function(...) 求值。
 * 这在教学里能跑，但工程上不该保留——Function 等价于 eval，
 * 且正则过滤会静默改语义。这里改成手写递归下降解析器：
 * 只认数字和 + - * / % 与括号，不存在「把字符串当代码执行」的路径。
 *
 * 文法（优先级从低到高）：
 *   expression := term (('+' | '-') term)*
 *   term       := unary (('*' | '/' | '%') unary)*
 *   unary      := ('+' | '-') unary | primary
 *   primary    := number | '(' expression ')'
 */

/** 求值失败：语法错误、非法字符、除零等 */
export class MathEvalError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'MathEvalError'
    }
}

/** 表达式长度上限，防止超长输入拖死解析器 */
const MAX_LENGTH = 200

/** 只允许这些字符出现 */
const ALLOWED_CHARS = /^[0-9+\-*/%().\s]+$/

/** 词法单元：数字，或运算符/括号 */
type Token = number | string

/**
 * 词法分析：把字符串切成数字与符号。
 * 遇到白名单外的字符直接报错，不做任何「过滤后继续」。
 */
function tokenize(input: string): Token[] {
    const tokens: Token[] = []
    let index = 0

    while (index < input.length) {
        const char = input.charAt(index)

        if (/\s/.test(char)) {
            index += 1
            continue
        }

        // 数字：允许 1、1.5、.5 三种写法
        if ((char >= '0' && char <= '9') || char === '.') {
            const start = index
            let hasDot = false
            while (index < input.length) {
                const current = input.charAt(index)
                if (current >= '0' && current <= '9') {
                    index += 1
                    continue
                }
                if (current === '.' && !hasDot) {
                    hasDot = true
                    index += 1
                    continue
                }
                break
            }
            const literal = input.slice(start, index)
            const value = Number(literal)
            if (!Number.isFinite(value)) {
                throw new MathEvalError(`无法识别的数字：${literal}`)
            }
            tokens.push(value)
            continue
        }

        if ('+-*/%()'.includes(char)) {
            tokens.push(char)
            index += 1
            continue
        }

        throw new MathEvalError(`表达式里有不支持的字符：${char}`)
    }

    return tokens
}

/** 递归下降解析器：每层文法对应一个方法 */
class Parser {
    private position = 0

    constructor(private readonly tokens: Token[]) { }

    /** 解析整个表达式，必须把 token 消费干净 */
    parse(): number {
        if (this.tokens.length === 0) {
            throw new MathEvalError('表达式为空')
        }
        const value = this.expression()
        if (this.position < this.tokens.length) {
            throw new MathEvalError('表达式不完整，存在多余内容')
        }
        return value
    }

    private peek(): Token | undefined {
        return this.tokens[this.position]
    }

    private expression(): number {
        let value = this.term()
        for (; ;) {
            const token = this.peek()
            if (token !== '+' && token !== '-') {
                return value
            }
            this.position += 1
            const right = this.term()
            value = token === '+' ? value + right : value - right
        }
    }

    private term(): number {
        let value = this.unary()
        for (; ;) {
            const token = this.peek()
            if (token !== '*' && token !== '/' && token !== '%') {
                return value
            }
            this.position += 1
            const right = this.unary()

            if (token === '*') {
                value *= right
                continue
            }
            if (right === 0) {
                throw new MathEvalError('除数不能为 0')
            }
            value = token === '/' ? value / right : value % right
        }
    }

    private unary(): number {
        const token = this.peek()
        if (token === '+' || token === '-') {
            this.position += 1
            const value = this.unary()
            return token === '-' ? -value : value
        }
        return this.primary()
    }

    private primary(): number {
        const token = this.peek()

        if (typeof token === 'number') {
            this.position += 1
            return token
        }

        if (token === '(') {
            this.position += 1
            const value = this.expression()
            if (this.peek() !== ')') {
                throw new MathEvalError('括号没有闭合')
            }
            this.position += 1
            return value
        }

        throw new MathEvalError(`这里需要一个数字，却遇到「${token ?? '结尾'}」`)
    }
}

/**
 * 对数学表达式求值。
 * @param expression 形如 (1500 + 800) * 2 的表达式
 * @returns 计算结果
 * @throws MathEvalError 表达式非法时抛出
 */
export function evaluateExpression(expression: string): number {
    const trimmed = expression.trim()

    if (trimmed.length === 0) {
        throw new MathEvalError('表达式为空')
    }
    if (trimmed.length > MAX_LENGTH) {
        throw new MathEvalError(`表达式过长（最多 ${MAX_LENGTH} 个字符）`)
    }
    if (!ALLOWED_CHARS.test(trimmed)) {
        throw new MathEvalError('表达式只能包含数字和 + - * / % ( )')
    }

    const value = new Parser(tokenize(trimmed)).parse()

    if (!Number.isFinite(value)) {
        throw new MathEvalError('计算结果超出可表示范围')
    }
    return value
}

/**
 * 结果格式化：去掉浮点误差，整数不带小数点。
 * 例如 0.1 + 0.2 输出 0.3，而不是 0.30000000000000004。
 */
export function formatNumber(value: number): string {
    return String(Number(value.toPrecision(12)))
}