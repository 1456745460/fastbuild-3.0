/** 生产环境识别：按项目名称判断部署目标是否为生产环境。 */
export const PROD_NAME_KEYWORDS = ['prd', 'prod', '外网', '生产', '线上']

export function isProductionName(projectName) {
  if (!projectName) return false
  const lowered = String(projectName).toLowerCase()
  return PROD_NAME_KEYWORDS.some((keyword) => lowered.includes(keyword))
}
