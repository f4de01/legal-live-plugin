/**
 * 地域：连麦者所在的省和市。核心管线和各个外部接口（法律检索、政府网站搜索）都用它，
 * 所以放在两边之外；识别、筛选和追问的规则在 src/pipeline/region.ts。
 */

/** 如 { province: '江苏省', city: '苏州市' }；直辖市两项同名。只说了一级时另一项为空字符串。 */
export interface Region {
  province: string;
  city: string;
}

/** 副屏地域标签上的写法，如「江苏省苏州市」「上海市」；没识别出时为「全国」。 */
export function regionName(region: Region | null): string {
  return region ? regionPlaces(region).join('') : '全国';
}

/** 地域里的地名，省在前、市在后，去掉空的和重复的（直辖市只留一个）。 */
export function regionPlaces(region: Region): string[] {
  return [...new Set([region.province, region.city].filter(Boolean))];
}
