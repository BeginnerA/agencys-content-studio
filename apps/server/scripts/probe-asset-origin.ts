/**
 * 资产来源筛选探针（模板内置/自定义/对话内部分类 + 提示词角色/内置/自定义分类 + 两个列表的 ?origin= 过滤 + 内置只读保护）——手动执行：
 *   cd apps/server && npx tsx scripts/probe-asset-origin.ts [--section=classify|api|prompt]
 *
 * 各节钉住的契约：
 *   classify：模板来源归类只有一个判据。对话内部优先于内置，其余按出厂 builtin 标记二分；文件缺失/解析失败保守归自定义。
 *   api     ：模板列表按 origin 过滤且 total 恒为过滤前条数；非法 origin 回落全量（不 400、不空列表）；
 *             内置模板 PUT/DELETE 仍被 409 拒绝，保护不因新增筛选而放松。
 *   prompt  ：提示词按 roles/ 目录归「角色」、其余按出厂名单二分「内置/自定义」；只读守卫仍只看出厂名单（与分类正交）；
 *             列表按 origin 过滤且 total 恒为过滤前条数、三档合计等于全量；非法 origin 回落全量；
 *             内置与出厂角色提示词 PUT/DELETE 仍被 409 拒绝，未登记清单的自建角色则放行改删；
 *             POST 只创建不覆盖——同名 409、内置 409、越界 400、子目录自动建。
 *
 * 隔离：CSTUDIO_* 指向一次性临时目录，模板与提示词目录由本探针自写夹具覆盖来源矩阵——
 * 不桥接真实 workspace，零写入出厂文件。自定义档的保存验证只改临时目录里的夹具。
 *
 * 退出码：0 = 全部断言通过；1 = 有 FAIL。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, makeChecker, runSections } from './probe-lib'

const { tmp, cleanup } = isolatedEnv('template-origin')

const SECTIONS = ['classify', 'api', 'prompt'] as const

const { createLogger } = await import('../src/logger')
const log = createLogger('probe-asset-origin')
const checker = makeChecker(log)
const check = checker.check

/** 最小合法模板体：steps 非空、动作在已知集合内，来源标记由夹具逐份追加 */
function fixtureYaml(name: string, originFlags: string): string {
  return `version: 1\nname: ${name}\ngenre: other\n${originFlags}steps:\n  - key: only\n    action: literal\n    inputs: {}\n`
}

/** 四份夹具同时覆盖「双标记以对话内部优先」与「无 builtin 键即自定义」两种缺省形态 */
const fixtures: Record<string, string> = {
  'fix-builtin': 'builtin: true\n',
  'fix-custom': '',
  'fix-conv-builtin': 'builtin: true\nvisibility: conversation\n',
  'fix-conv-custom': 'visibility: conversation\n',
}
const tplDir = join(tmp, 'workspace', 'templates')
mkdirSync(tplDir, { recursive: true })
for (const [key, flags] of Object.entries(fixtures)) {
  writeFileSync(join(tplDir, `${key}.yaml`), fixtureYaml(`探针夹具 ${key}`, flags), 'utf8')
}

/** 提示词夹具：内置身份按出厂名单判定，所以「内置」夹具必须借用名单内的真实文件名 */
const promptsDir = join(tmp, 'workspace', 'prompts')
mkdirSync(promptsDir, { recursive: true })
writeFileSync(join(promptsDir, 'cover-talking.md'), '提示词模板：探针夹具（名单内文件名）\n', 'utf8')
writeFileSync(join(promptsDir, 'fix-custom-prompt.md'), '提示词模板：探针夹具（自定义）\n', 'utf8')
// 角色档按 roles/ 目录前缀归类，与是否登记出厂清单无关：两份夹具分别钉住「出厂角色（只读）」与「自建角色（可改删）」
mkdirSync(join(promptsDir, 'roles'), { recursive: true })
writeFileSync(join(promptsDir, 'roles', 'planner.md'), '提示词模板：探针夹具（名单内角色人设）\n', 'utf8')
writeFileSync(join(promptsDir, 'roles', 'probe-role.md'), '提示词模板：探针夹具（自建角色人设）\n', 'utf8')

interface ListItem {
  key: string
  origin: string
  builtin: boolean
  conversationOnly: boolean
}
interface ListBody {
  items: ListItem[]
  total: number
}
interface ErrBody {
  error?: { code?: string }
}
interface PromptItemView {
  name: string
  builtin: boolean
  origin: string
}
interface PromptListBody {
  items: PromptItemView[]
  total: number
}

await runSections({
  log,
  title: 'ASSET-ORIGIN',
  checker,
  cleanup,
  sections: SECTIONS,
  runners: {
    classify: async () => {
      const { templateOrigin } = await import('../src/pipeline/builtin-assets')
      const { templateFlags } = await import('../src/pipeline/loader')

      check(
        templateOrigin('fix-builtin') === 'builtin' && templateFlags('fix-builtin').builtin,
        '出厂 builtin 标记 → 归为内置',
      )
      check(templateOrigin('fix-custom') === 'custom', '无 builtin 标记（缺省写法）→ 归为自定义')
      check(
        templateOrigin('fix-conv-builtin') === 'conversation' && templateFlags('fix-conv-builtin').builtin,
        '对话内部优先于内置：双标记模板归对话内部',
      )
      check(templateOrigin('fix-conv-custom') === 'conversation', '仅 visibility: conversation（智能合成形态）→ 归对话内部')
      check(templateOrigin('fix-not-exist') === 'custom', '文件不存在 → 保守归自定义（不抛错）')
    },

    api: async () => {
      const { app } = await import('../src/app')
      const get = async (path: string): Promise<ListBody> => (await app.request(path)).json() as Promise<ListBody>

      const all = await get('/api/v1/templates')
      check(all.total === all.items.length && fixturesCount(all.items) >= 4, '全量列表 total 等于条目数且包含四份夹具')
      check(all.items.every((t) => ['builtin', 'custom', 'conversation'].includes(t.origin)), '每项的 origin 都是三值之一')
      check(
        all.items.every((t) => (t.origin === 'conversation') === t.conversationOnly),
        'origin=conversation 与 conversationOnly 同真同假（两个字段描述同一事实）',
      )
      check(
        all.items.every((t) => t.origin === 'conversation' || t.builtin === (t.origin === 'builtin')),
        '非对话项：origin=builtin 当且仅当 builtin 为真',
      )

      const custom = await get('/api/v1/templates?origin=custom')
      check(custom.items.every((t) => t.origin === 'custom') && custom.total === all.total, '?origin=custom 只返回自定义项，total 仍是过滤前条数')
      check(
        custom.items.some((t) => t.key === 'fix-custom') && !custom.items.some((t) => t.key === 'fix-builtin'),
        '自定义档含无标记模板、不含出厂内置模板',
      )

      const conv = await get('/api/v1/templates?origin=conversation')
      check(
        conv.items.map((t) => t.key).sort().join(',') === 'fix-conv-builtin,fix-conv-custom',
        '对话内部档只含两份对话夹具（原键集不变）',
      )

      const builtin = await get('/api/v1/templates?origin=builtin')
      check(
        builtin.items.some((t) => t.key === 'fix-builtin') && !builtin.items.some((t) => t.key === 'fix-conv-builtin'),
        '内置档含出厂模板、不含双标记的对话模板',
      )

      const bogus = await get('/api/v1/templates?origin=garbage')
      check(bogus.items.length === all.total && bogus.total === all.total, '非法 origin 回落全量（不 400、不空列表）')

      const put = await app.request('/api/v1/templates/fix-builtin', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ yaml: fixtureYaml('被拒绝的覆盖', '') }),
      })
      const putBody = (await put.json()) as ErrBody
      check(put.status === 409 && putBody.error?.code === 'template_builtin', '内置模板 PUT 被 409 template_builtin 拒绝')

      const del = await app.request('/api/v1/templates/fix-builtin', { method: 'DELETE' })
      const delBody = (await del.json()) as ErrBody
      check(
        del.status === 409 && delBody.error?.code === 'template_builtin' && existsSync(join(tplDir, 'fix-builtin.yaml')),
        '内置模板 DELETE 被 409 拒绝且文件仍在',
      )

      const putCustom = await app.request('/api/v1/templates/fix-custom', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ yaml: fixtureYaml('探针夹具·自定义（已更新）', '') }),
      })
      check(putCustom.status === 200, '自定义模板仍可保存（内置保护未波及普通模板）')
    },

    prompt: async () => {
      const { app } = await import('../src/app')
      const get = async (path: string): Promise<PromptListBody> =>
        (await app.request(path)).json() as Promise<PromptListBody>

      const all = await get('/api/v1/prompts')
      check(all.total === all.items.length && all.items.length >= 2, '提示词全量 total 等于条目数且包含两份夹具')
      const builtinItem = all.items.find((x) => x.name === 'cover-talking.md')
      const customItem = all.items.find((x) => x.name === 'fix-custom-prompt.md')
      check(builtinItem?.builtin === true && customItem?.builtin === false, '内置名单内文件名归内置、名单外归自定义')

      const builtin = await get('/api/v1/prompts?origin=builtin')
      check(
        builtin.items.every((x) => x.builtin) &&
          builtin.items.some((x) => x.name === 'cover-talking.md') &&
          !builtin.items.some((x) => x.name === 'fix-custom-prompt.md') &&
          builtin.total === all.total,
        '?origin=builtin 只返回内置项，total 仍是过滤前条数',
      )

      const custom = await get('/api/v1/prompts?origin=custom')
      check(
        custom.items.every((x) => !x.builtin) &&
          custom.items.some((x) => x.name === 'fix-custom-prompt.md') &&
          !custom.items.some((x) => x.name === 'cover-talking.md') &&
          !custom.items.some((x) => x.name === 'roles/planner.md'),
        '?origin=custom 只返回自定义项（角色人设不漂进本档）',
      )

      const role = await get('/api/v1/prompts?origin=role')
      check(
        role.items.every((x) => x.name.startsWith('roles/')) &&
          role.items.some((x) => x.name === 'roles/planner.md') &&
          role.items.some((x) => x.name === 'roles/probe-role.md') &&
          !role.items.some((x) => x.name === 'cover-talking.md') &&
          role.total === all.total,
        '?origin=role 只返回 roles/ 目录项，total 仍是过滤前条数',
      )

      // 分类与只读是两条正交判据：出厂角色归「角色」档但仍受只读保护，用户在 roles/ 下自建的角色可改删
      const roleFactory = role.items.find((x) => x.name === 'roles/planner.md')
      const roleUserMade = role.items.find((x) => x.name === 'roles/probe-role.md')
      check(
        roleFactory?.builtin === true && roleUserMade?.builtin === false,
        '角色档内 builtin 仍按出厂清单判定（拆分分类未放松只读守卫）',
      )

      // 三档互斥且合计等于全量：归类漏一档会让文件在筛选面上静默消失
      const threeSum = builtin.items.length + custom.items.length + role.items.length
      check(threeSum === all.total, `三档条数合计等于全量（${threeSum} vs ${all.total}）`)

      const bogus = await get('/api/v1/prompts?origin=garbage')
      check(bogus.items.length === all.total && bogus.total === all.total, '提示词非法 origin 回落全量（不 400、不空列表）')

      const singleBuiltin = await app.request('/api/v1/prompts/cover-talking.md')
      const singleBuiltinBody = (await singleBuiltin.json()) as {
        name: string
        content: string
        builtin: boolean
      }
      check(
        singleBuiltin.status === 200 &&
          singleBuiltinBody.builtin === true &&
          singleBuiltinBody.content.includes('名单内文件名'),
        '单项读取内置提示词：builtin=true 且返回文件内容',
      )

      const singleRole = await app.request('/api/v1/prompts/roles/planner.md')
      const singleRoleBody = (await singleRole.json()) as {
        name: string
        builtin: boolean
        origin: string
      }
      check(
        singleRoleBody.origin === 'role' && singleRoleBody.builtin === true,
        '单项读取角色人设：origin=role 与 builtin=true 同时回传（弹窗据此写「角色·只读」）',
      )

      const singleCustom = await app.request('/api/v1/prompts/fix-custom-prompt.md')
      const singleCustomBody = (await singleCustom.json()) as {
        name: string
        content: string
        builtin: boolean
      }
      check(
        singleCustom.status === 200 &&
          singleCustomBody.builtin === false &&
          singleCustomBody.content.includes('自定义'),
        '单项读取自定义提示词：builtin=false 且返回文件内容',
      )

      const put = await app.request('/api/v1/prompts/cover-talking.md', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '被拒绝的覆盖' }),
      })
      const putBody = (await put.json()) as ErrBody
      check(put.status === 409 && putBody.error?.code === 'prompt_builtin', '内置提示词 PUT 被 409 prompt_builtin 拒绝')

      const del = await app.request('/api/v1/prompts/cover-talking.md', { method: 'DELETE' })
      const delBody = (await del.json()) as ErrBody
      check(
        del.status === 409 && delBody.error?.code === 'prompt_builtin' && existsSync(join(promptsDir, 'cover-talking.md')),
        '内置提示词 DELETE 被 409 拒绝且文件仍在',
      )

      // 出厂清单没登记的 roles/ 文件是用户自建人设，必须可改可删：否则「新建角色」这条链会被只读闸在自己的目录里挡死
      const putRole = await app.request('/api/v1/prompts/roles/probe-role.md', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '你是「自建角色」，负责验证可写性' }),
      })
      check(
        putRole.status === 200 &&
          readFileSync(join(promptsDir, 'roles', 'probe-role.md'), 'utf8').includes('验证可写性'),
        '自建角色人设 PUT 放行且真的落盘（只读闸未把整个 roles/ 目录一并锁死）',
      )

      const delRole = await app.request('/api/v1/prompts/roles/probe-role.md', { method: 'DELETE' })
      check(
        delRole.status === 200 && !existsSync(join(promptsDir, 'roles', 'probe-role.md')),
        '自建角色人设 DELETE 放行且文件已消失（新建的角色能自己收掉）',
      )

      const postCreate = (body: unknown) =>
        app.request('/api/v1/prompts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })

      const created = await postCreate({ path: 'probe-created.md' })
      check(
        created.status === 201 &&
          existsSync(join(promptsDir, 'probe-created.md')) &&
          readFileSync(join(promptsDir, 'probe-created.md'), 'utf8') === '',
        'POST 新建不存在的提示词返回 201 且落盘为空文件',
      )

      const dup = await postCreate({ path: 'fix-custom-prompt.md' })
      const dupBody = (await dup.json()) as ErrBody
      check(
        dup.status === 409 &&
          dupBody.error?.code === 'prompt_exists' &&
          readFileSync(join(promptsDir, 'fix-custom-prompt.md'), 'utf8').includes('探针夹具（自定义）'),
        'POST 同名已存在被 409 prompt_exists 拒绝且原内容未被清空',
      )

      const dupBuiltin = await postCreate({ path: 'cover-talking.md' })
      const dupBuiltinBody = (await dupBuiltin.json()) as ErrBody
      check(
        dupBuiltin.status === 409 && dupBuiltinBody.error?.code === 'prompt_builtin',
        'POST 内置名被 409 prompt_builtin 拒绝（新建端点不绕开内置保护）',
      )

      const escape = await postCreate({ path: '../evil.md' })
      const escapeBody = (await escape.json()) as ErrBody
      check(
        escape.status === 400 && escapeBody.error?.code === 'bad_path' && !existsSync(join(tmp, 'workspace', 'evil.md')),
        'POST 越界路径被 400 bad_path 拒绝且 prompts 目录外没有写出文件',
      )

      const nested = await postCreate({ path: 'probe-sub/probe-nested.md' })
      check(
        nested.status === 201 && existsSync(join(promptsDir, 'probe-sub', 'probe-nested.md')),
        'POST 带子目录新建时父目录自动创建',
      )
    },
  },
})

function fixturesCount(items: ListItem[]): number {
  return items.filter((t) => t.key.startsWith('fix-')).length
}