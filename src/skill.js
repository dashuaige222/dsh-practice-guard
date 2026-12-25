/**
 * Bundled `dsh-best-practices` skill provider.
 *
 * Mirrors the official bundled-skill pattern (`ctx.skills.registerProvider`),
 * but keeps zero imports from `@deepseek-ai/*` so the package stays
 * self-contained when installed into a DSH profile.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const SKILL_PROVIDER_NAME = 'practice-guard'
export const SKILL_NAME = 'dsh-best-practices'
export const SKILL_DESCRIPTION = 'DSH 落地版 AI 编程最佳实践清单（源自 Claude 官方实践指南）：'
  + '写 AGENTS.md 项目规则、给 AI 配检查命令、把零例外规则交给门禁、提示词写法、复杂任务先采访再写 SPEC。'
  + '当用户要配置项目规则、优化提示词、搭自动化/AI 编程工作流，或问「怎么让 AI 少犯错」时使用。'

// Same rank as the official bundled skills (BUNDLED_SKILL_RANK = 600 in dsh-skill).
const BUNDLED_SKILL_RANK = 600

const SKILL_BODY_URL = new URL('../assets/dsh-best-practices.md', import.meta.url)
const RESOURCE_BASE = Object.freeze({
  kind: 'directory',
  path: fileURLToPath(new URL('../assets/', import.meta.url)),
})

const INVOCATION = Object.freeze({ modelInvocable: true, userInvocable: true })

/**
 * Register the bundled best-practices skill on `ctx.skills`.
 * @param {any} ctx - Cordis context exposing the `skills` service.
 */
export function registerBestPracticesSkill(ctx) {
  const candidate = Object.freeze({
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    invocation: INVOCATION,
    provider: SKILL_PROVIDER_NAME,
    source: 'bundled',
    resourceBase: RESOURCE_BASE,
    rank: BUNDLED_SKILL_RANK,
    locator: SKILL_BODY_URL,
  })

  const provider = {
    name: SKILL_PROVIDER_NAME,
    list: () => Promise.resolve([candidate]),
    async get() {
      return {
        name: SKILL_NAME,
        description: SKILL_DESCRIPTION,
        invocation: INVOCATION,
        provider: SKILL_PROVIDER_NAME,
        source: 'bundled',
        resourceBase: RESOURCE_BASE,
        content: await readFile(SKILL_BODY_URL, 'utf8'),
      }
    },
  }

  ctx.skills.registerProvider(() => provider)
}