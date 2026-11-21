import { createHash } from 'node:crypto'

/** 结构化内容的稳定指纹：JSON 序列化后取 sha256。用于批准冻结、幂等去重与篡改核验。 */
export function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
