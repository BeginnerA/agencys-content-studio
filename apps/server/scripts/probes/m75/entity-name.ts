/**
 * 实体名归一节：裸名/限定名/别名/状态变体的等价判定与库内解析。
 *
 * 真实缺陷现场：分镜镜头 id 与 characters 写「小小杨」，角色库实体名是「小小杨（6个月）」；
 * 旧的精确/小写查表查不到 → 已有定妆照不复用、锚定注入落空。本节只锁纯函数与 findEntity 的语义，
 * 出图入队的端到端行为由 ref-reuse 节覆盖。
 */
import assert from 'node:assert/strict'
import type { Checker } from '../../probe-lib'
import { initDatabase, newImageAsset } from './bootstrap'
import { call, test } from './helpers'

export async function runEntityName(checker: Checker): Promise<void> {
  await initDatabase()
  const t = (name: string, body: () => void | Promise<void>) => test(checker, name, body)
  // 延迟到断言体里加载：模块尚不存在时逐条记 FAIL，而不是让整节在 import 阶段中断
  const names = () => import('../../../src/services/entity-name')
  const character = () => import('../../../src/services/character')

  const created = await call('POST', '/projects', { name: `参考名归一-${Date.now()}` })
  assert.equal(created.status, 201, `建项目应 201，实得 ${created.status}：${created.body}`)
  const projectId = Number(created.data.project.id)

  const assetGlobal = await newImageAsset(projectId, '六个月定妆')
  const assetProject = await newImageAsset(projectId, '一岁定妆')

  const { upsertEntity } = await character()
  const globalRow = await upsertEntity({
    projectId: null,
    kind: 'character',
    name: '小小杨（6个月）',
    aliases: ['墩墩'],
    appearance: '圆脸短发',
    refAssetIds: [assetGlobal],
  })
  const projectRow = await upsertEntity({
    projectId,
    kind: 'character',
    name: '小小杨（1岁）',
    appearance: '圆脸短发，门牙两颗',
    refAssetIds: [assetProject],
  })
  const bedroom = await upsertEntity({ projectId, kind: 'scene', name: '卧室（夜晚）' })

  await t('全角括号/冒号与空白归一（只用于匹配，不改显示名）', async () => {
    const { foldEntityName } = await names()
    assert.equal(foldEntityName('小小杨（6个月）'), '小小杨(6个月)')
    assert.equal(foldEntityName('  小小   杨  '), '小小 杨')
    assert.equal(foldEntityName('Time：清晨'), 'time:清晨')
    assert.equal(foldEntityName('客厅【夜晚】'), '客厅[夜晚]')
  })

  await t('基名剥离限定：括号限定与 · / : 状态后缀都归到主体名', async () => {
    const { baseEntityName } = await names()
    assert.equal(baseEntityName('小小杨（6个月）'), '小小杨')
    assert.equal(baseEntityName('小小杨·梦境'), '小小杨')
    assert.equal(baseEntityName('小小杨：梦境'), '小小杨')
    assert.equal(baseEntityName('客厅（夜晚）'), '客厅')
  })

  await t('等价判定：裸名等价限定名，不同限定之间不等价', async () => {
    const { entityNamesEquivalent } = await names()
    assert.equal(entityNamesEquivalent('小小杨（6个月）', '小小杨'), true)
    assert.equal(entityNamesEquivalent('客厅', '客厅（夜晚）'), true)
    assert.equal(entityNamesEquivalent('小小杨（6个月）', '小小杨·梦境'), false)
    assert.equal(entityNamesEquivalent('客厅（夜晚）', '客厅（白天）'), false)
  })

  await t('库内解析：裸名命中限定实体，项目行优先于全局行，别名与场景同语义', async () => {
    const { findEntity } = await character()
    const byBare = await findEntity(projectId, '小小杨')
    assert.equal(byBare?.id, projectRow.id, `项目内裸名应命中项目行 #${projectRow.id}，实得 #${byBare?.id ?? 'null'}`)
    const byGlobalBare = await findEntity(null, '小小杨')
    assert.equal(byGlobalBare?.id, globalRow.id, `全局裸名应命中全局行 #${globalRow.id}，实得 #${byGlobalBare?.id ?? 'null'}`)
    const byExact = await findEntity(projectId, '小小杨（6个月）')
    assert.equal(byExact?.id, globalRow.id, '精确全名仍命中全局行（不被裸名规则改写）')
    const byAlias = await findEntity(projectId, '墩墩')
    assert.equal(byAlias?.id, globalRow.id, '别名仍可解析到实体')
    const byScene = await findEntity(projectId, '卧室', 'scene')
    assert.equal(byScene?.id, bedroom.id, '场景裸名命中「卧室（夜晚）」')
  })

  await t('基准身份镜头判定：只有 id 本身是角色名/实体名才算基准，状态变体不算', async () => {
    const { isBaselineIdentityShot } = await names()
    assert.equal(isBaselineIdentityShot('小小杨', ['小小杨'], '小小杨（6个月）'), true)
    assert.equal(isBaselineIdentityShot('小小杨·梦境', ['小小杨'], '小小杨（6个月）'), false)
    assert.equal(isBaselineIdentityShot('s1', ['小小杨'], '小小杨（6个月）'), false)
  })
}
