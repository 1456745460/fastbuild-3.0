/** 生产环境识别：按项目名称判断部署目标是否为生产环境。 */
export const PROD_NAME_KEYWORDS = ['外网', '生产', '线上']
const PROD_NAME_PATTERN = /(^|[^a-z])(prd|prod)([^a-z]|$)/

export function isProductionName(projectName) {
  if (!projectName) return false
  const lowered = String(projectName).toLowerCase()
  // 中文关键字按子串匹配；英文按词边界匹配，避免 prdxyz 这类误报。
  if (PROD_NAME_KEYWORDS.some((keyword) => lowered.includes(keyword))) return true
  return PROD_NAME_PATTERN.test(lowered)
}
