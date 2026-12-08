/**
 * 工作流模板定义（第四章）。
 *
 * 这里只有数据，不 import LangGraph，也不碰模型：
 * - graph.ts 按 nodes 的顺序建图
 * - 路由按 fields / nodes 做参数校验与事件过滤
 * - 前端通过 /workflow/templates 拿这份数据渲染表单和节点图
 *
 * 三者共用一份定义，就不会出现「后端跑了 5 步、前端画了 4 个圈」的错位。
 */

/** 节点类型：llm = 调模型；review = 暂停等人工确认 */
export type WorkflowNodeKind = 'llm' | 'review'

/** 一个节点 */
export interface WorkflowNodeDef {
    /** 节点 id：既是图里的节点名，也是前端 nodeStates 的 key */
    id: string
    /** 中文标签，前端节点图上显示 */
    label: string
    /** 一句话说明，鼠标悬停或卡片副标题用 */
    hint?: string
    kind: WorkflowNodeKind
    /** llm 节点：system 提示词 */
    system?: string
    /** llm 节点：user 提示词，{{key}} 会被替换成表单值或上一步输出 */
    user?: string
    /** llm 节点：输出写到 state.outputs 的哪个 key */
    outputKey?: string
}

/** 输入区的一个字段 */
export interface WorkflowField {
    /** 占位符 key：prompt 里用 {{key}} 引用 */
    key: string
    label: string
    placeholder: string
    /** 示例内容，前端「填入示例」用 */
    sample: string
    maxLength: number
    required: boolean
    /** 输入框行数：1 = 单行 input，>1 = textarea */
    rows: number
}

/** 一个工作流模板 */
export interface WorkflowDef {
    id: string
    name: string
    /** 卡片上的一句话说明 */
    description: string
    /** 表单字段，顺序即渲染顺序 */
    fields: WorkflowField[]
    /** 节点列表，顺序即执行顺序 */
    nodes: WorkflowNodeDef[]
    /** 最终结果写到 state.outputs 的哪个 key */
    resultKey: string
}

/* ------------------------------------------------------------------ */
/* 模板 1：周报生成                                                     */
/* ------------------------------------------------------------------ */

/** 周报生成：提炼亮点 → 识别风险 → 人工审核 → 生成周报 */
const weeklyReport: WorkflowDef = {
    id: 'weekly_report',
    name: '周报生成',
    description: '把零散的工作要点整理成一份结构清晰的周报，亮点与风险先给你过目。',
    fields: [
        {
            key: 'department',
            label: '部门名称',
            placeholder: '例如：前端开发',
            sample: '前端开发',
            maxLength: 50,
            required: false,
            rows: 1,
        },
        {
            key: 'points',
            label: '本周工作要点',
            placeholder:
                '把这周做了什么、遇到什么问题，随手写下来就行，不用组织语言。\n例如：完成了订单模块重构，接口耗时从 800ms 降到 200ms；周五线上出现一次 500，排查是缓存击穿；下周要接入新的支付渠道。',
            sample:
                '本周完成了订单模块重构，接口平均耗时从 800ms 降到 200ms；修复了两个历史遗留的权限 bug；\n周五线上出现一次 500，排查是缓存击穿导致，已加降级逻辑；\n下周计划接入微信支付；\n团队人手紧张，测试资源不足。',
            maxLength: 4000,
            required: true,
            rows: 8,
        },
    ],
    nodes: [
        {
            id: 'extract_highlights',
            label: '提炼亮点',
            hint: '从要点里挑出 3-5 条成果',
            kind: 'llm',
            outputKey: 'highlights',
            system:
                '你是周报助手。只做一件事：从工作要点里提炼 3-5 条本周亮点。\n' +
                '要求：每条一行，以「• 」开头，不超过 30 字；只提炼原文里有的信息，不要发散、不要编造数字。',
            user: '所属部门：{{department}}\n\n工作要点：\n{{points}}',
        },
        {
            id: 'identify_risks',
            label: '识别风险',
            hint: '找出阻塞项与隐患',
            kind: 'llm',
            outputKey: 'risks',
            system:
                '你是周报助手。只做一件事：从工作内容里识别风险与阻塞项。\n' +
                '要求：每条一行，以「• 」开头；只看负面信息，不要把成果混进来；没有明显风险时输出「本周无明显风险项」。',
            user: '工作内容：\n{{points}}',
        },
        {
            id: 'human_review',
            label: '人工审核',
            hint: '确认亮点和风险，可提修改意见',
            kind: 'review',
        },
        {
            id: 'generate_report',
            label: '生成周报',
            hint: '整合成 Markdown 周报',
            kind: 'llm',
            outputKey: 'report',
            system:
                '你是周报助手。根据亮点、风险和人工反馈，生成一份 Markdown 周报。\n' +
                '结构：一级标题（周报）、本周亮点、风险与阻塞、下周计划。\n' +
                '人工反馈优先级最高，必须体现在结果里；不要新增原文没有的事实。',
            user: '亮点：\n{{highlights}}\n\n风险：\n{{risks}}\n\n人工反馈：\n{{feedback}}',
        },
    ],
    resultKey: 'report',
}

/* ------------------------------------------------------------------ */
/* 模板 2：会议纪要                                                     */
/* ------------------------------------------------------------------ */

/** 会议纪要：参会人/议题 → 结论 → 行动项 → 人工审核 → 生成纪要 */
const meetingMinutes: WorkflowDef = {
    id: 'meeting_minutes',
    name: '会议纪要',
    description: '把一段会议记录整理成结构化纪要，结论和行动项先给你核对。',
    fields: [
        {
            key: 'meeting',
            label: '会议名称',
            placeholder: '例如：登录改版需求评审',
            sample: '登录改版需求评审',
            maxLength: 50,
            required: false,
            rows: 1,
        },
        {
            key: 'notes',
            label: '会议记录',
            placeholder:
                '把会议上的讨论、结论、待办尽量原样贴进来，不用整理格式。\n例如：今天下午和产品、测试开了评审会，参会的有张三、李四、王五。讨论登录改版，结论是这期先做手机号登录，第三方登录下期再说。',
            sample:
                '今天下午 3 点和产品、测试开了需求评审会，参会的有产品张三、后端李四、测试王五。\n' +
                '讨论登录改版：结论是这期先做手机号验证码登录，第三方登录放到下期；\n' +
                '登录失败提示文案由张三确认，本周四前给；\n' +
                '李四负责接口改造，下周三前完成；\n' +
                '王五这周开始写登录相关用例；\n' +
                '还有一个待定问题：验证码有效期定 5 分钟还是 10 分钟，需要和运维确认。',
            maxLength: 8000,
            required: true,
            rows: 8,
        },
    ],
    nodes: [
        {
            id: 'extract_attendees',
            label: '参会人与议题',
            hint: '提取谁参加了、讨论了什么',
            kind: 'llm',
            outputKey: 'attendees',
            system:
                '你是会议纪要助手。只做一件事：从会议记录里提取参会人和讨论议题。\n' +
                '输出两行，格式严格如下：\n参会人：…\n议题：…\n' +
                '原文没提到的写「未提及」，不要编造姓名和职位。',
            user: '会议名称：{{meeting}}\n\n会议记录：\n{{notes}}',
        },
        {
            id: 'extract_decisions',
            label: '提取结论',
            hint: '会议形成了哪些明确结论',
            kind: 'llm',
            outputKey: 'decisions',
            system:
                '你是会议纪要助手。只做一件事：提取会议形成的明确结论。\n' +
                '要求：每条一行，以「• 」开头；只写已经定下来的事，不写讨论过程和待办；' +
                '没有结论时输出「本次会议未形成明确结论」。',
            user: '会议名称：{{meeting}}\n\n会议记录：\n{{notes}}',
        },
        {
            id: 'extract_actions',
            label: '整理行动项',
            hint: '谁、做什么、什么时候前完成',
            kind: 'llm',
            outputKey: 'actions',
            system:
                '你是会议纪要助手。只做一件事：整理行动项。\n' +
                '要求：每行一条，格式「• 事项 — 负责人 — 截止时间」；' +
                '原文没写负责人或时间的，对应位置写「待确认」，绝对不要编造人名和日期。',
            user: '会议记录：\n{{notes}}\n\n已提取的结论：\n{{decisions}}',
        },
        {
            id: 'human_review',
            label: '人工审核',
            hint: '核对结论与行动项，可提修改意见',
            kind: 'review',
        },
        {
            id: 'generate_minutes',
            label: '生成纪要',
            hint: '整合成 Markdown 会议纪要',
            kind: 'llm',
            outputKey: 'minutes',
            system:
                '你是会议纪要助手。根据参会信息、结论、行动项和人工反馈，生成一份 Markdown 会议纪要。\n' +
                '结构：一级标题（会议纪要）、会议信息、讨论结论、行动项（用表格：事项/负责人/截止时间）、待确认事项。\n' +
                '人工反馈优先级最高，必须体现；不要新增原文没有的事实。',
            user:
                '参会人与议题：\n{{attendees}}\n\n结论：\n{{decisions}}\n\n行动项：\n{{actions}}\n\n人工反馈：\n{{feedback}}',
        },
    ],
    resultKey: 'minutes',
}

/* ------------------------------------------------------------------ */
/* 模板 3：邮件润色                                                     */
/* ------------------------------------------------------------------ */

/** 邮件润色：分析意图 → 检查问题 → 人工审核 → 生成润色稿 */
const emailPolish: WorkflowDef = {
    id: 'email_polish',
    name: '邮件润色',
    description: '先分析这封邮件想达到什么效果，再逐条改掉措辞问题。',
    fields: [
        {
            key: 'recipient',
            label: '收件人',
            placeholder: '例如：直属领导 / 客户王总',
            sample: '直属领导',
            maxLength: 50,
            required: false,
            rows: 1,
        },
        {
            key: 'draft',
            label: '邮件草稿',
            placeholder: '把要发的邮件原样贴进来，越原始越好。',
            sample: '老板，我明天想请假一天家里有点事工作都安排好了',
            maxLength: 3000,
            required: true,
            rows: 6,
        },
    ],
    nodes: [
        {
            id: 'analyze_intent',
            label: '分析意图',
            hint: '这封邮件想让对方做什么',
            kind: 'llm',
            outputKey: 'intent',
            system:
                '你是邮件写作助手。只做一件事：分析这封邮件的目的、收件人身份、期望语气（正式/亲和/坚定）。\n' +
                '输出 3 行以内，不要重写邮件，也不要评价写得好不好。',
            user: '收件人：{{recipient}}\n\n邮件草稿：\n{{draft}}',
        },
        {
            id: 'check_issues',
            label: '检查问题',
            hint: '称呼、语气、信息缺失',
            kind: 'llm',
            outputKey: 'issues',
            system:
                '你是邮件写作助手。只做一件事：找出这封邮件的具体问题。\n' +
                '关注：称呼是否得体、语气是否合适、关键信息是否缺失、是否有容易误解的表述。\n' +
                '每条一行，以「• 」开头；只指出问题，不要给改写版本。',
            user: '邮件草稿：\n{{draft}}\n\n已知意图：\n{{intent}}',
        },
        {
            id: 'human_review',
            label: '人工审核',
            hint: '确认问题清单是否准确',
            kind: 'review',
        },
        {
            id: 'generate_polished',
            label: '生成润色稿',
            hint: '输出完整邮件',
            kind: 'llm',
            outputKey: 'polished',
            system:
                '你是邮件写作助手。根据意图分析、问题清单和人工反馈，输出润色后的完整邮件。\n' +
                '要求：包含主题、称呼、正文、结尾；保持原意与原信息量，不新增事实、不改变承诺；' +
                '问题清单里的每一条都要修掉。',
            user:
                '邮件草稿：\n{{draft}}\n\n意图：\n{{intent}}\n\n问题清单：\n{{issues}}\n\n人工反馈：\n{{feedback}}',
        },
    ],
    resultKey: 'polished',
}

/* ------------------------------------------------------------------ */
/* 模板 4：PRD 骨架                                                     */
/* ------------------------------------------------------------------ */

/** PRD 骨架：背景与目标 → 拆解范围 → 人工审核 → 生成 PRD */
const prdSkeleton: WorkflowDef = {
    id: 'prd_skeleton',
    name: 'PRD 骨架',
    description: '把一句话需求扩成 PRD 骨架：背景、范围、优先级、验收标准。',
    fields: [
        {
            key: 'feature',
            label: '功能描述',
            placeholder: '一句话说清要做什么功能，越具体越好。',
            sample: '做一个用户评论功能，支持点赞和回复',
            maxLength: 2000,
            required: true,
            rows: 4,
        },
    ],
    nodes: [
        {
            id: 'analyze_background',
            label: '背景与目标',
            hint: '为什么做、给谁做',
            kind: 'llm',
            outputKey: 'background',
            system:
                '你是产品经理。只做一件事：从功能描述里提炼背景、目标用户、要解决的问题。\n' +
                '输出不超过 4 条，每条一行以「• 」开头；不确定的地方写「待补充」，不要编造业务数据。',
            user: '功能描述：\n{{feature}}',
        },
        {
            id: 'design_scope',
            label: '拆解功能范围',
            hint: '核心流程、边界、优先级',
            kind: 'llm',
            outputKey: 'scope',
            system:
                '你是产品经理。只做一件事：拆解这个功能的范围。\n' +
                '输出 Markdown 列表，分三档：P0 必须做、P1 应该做、P2 可以后做；' +
                '还要指出边界情况（空数据、超长文本、权限不足等）；信息不足处标注「待补充」。',
            user: '功能描述：\n{{feature}}\n\n背景与目标：\n{{background}}',
        },
        {
            id: 'human_review',
            label: '人工审核',
            hint: '确认目标与范围是否符合预期',
            kind: 'review',
        },
        {
            id: 'generate_prd',
            label: '生成 PRD',
            hint: '输出 Markdown PRD 骨架',
            kind: 'llm',
            outputKey: 'prd',
            system:
                '你是产品经理。根据背景、功能范围和人工反馈，生成 Markdown PRD 骨架。\n' +
                '包含：背景与目标、用户与场景、功能范围（含优先级）、交互要点、验收标准、风险与依赖。\n' +
                '所有未确定的信息标注「待补充」，不要编造业务规则；人工反馈优先级最高。',
            user:
                '功能描述：\n{{feature}}\n\n背景与目标：\n{{background}}\n\n功能范围：\n{{scope}}\n\n人工反馈：\n{{feedback}}',
        },
    ],
    resultKey: 'prd',
}

/* ------------------------------------------------------------------ */
/* 模板注册表                                                           */
/* ------------------------------------------------------------------ */

/** 全部模板（顺序即前端卡片顺序） */
export const WORKFLOWS: WorkflowDef[] = [
    weeklyReport,
    meetingMinutes,
    emailPolish,
    prdSkeleton,
]

/**
 * 按 id 取模板。
 * @param id 模板 id
 * @returns 模板定义；不存在返回 undefined
 */
export function getWorkflow(id: string): WorkflowDef | undefined {
    return WORKFLOWS.find((item) => item.id === id)
}

/**
 * 取模板里所有 llm 节点（拼中间产物、做定义校验用）。
 * @param workflow 模板
 */
export function llmNodesOf(workflow: WorkflowDef): WorkflowNodeDef[] {
    return workflow.nodes.filter((node) => node.kind === 'llm')
}
