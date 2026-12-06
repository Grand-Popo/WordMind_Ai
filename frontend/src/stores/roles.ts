/**
 * 角色预设的前端副本。
 *
 * 后端有一份权威定义（server/src/services/chat/roles.ts），
 * 这里先放静态副本，后续可改为调用 GET /api/v1/chat/roles 获取。
 */

export interface RoleOption {
    id: string
    name: string
    description: string
}

const ROLES: RoleOption[] = [
    { id: 'general', name: '通用助手', description: '日常办公、写作、总结' },
    { id: 'tech', name: '技术顾问', description: '编程、架构、调试' },
    { id: 'hr', name: 'HR 助理', description: '公司政策、福利、流程' },
    { id: 'finance', name: '财务顾问', description: '成本分析、预算、报销' },
]

export function listRolePresets(): RoleOption[] {
    return ROLES
}
