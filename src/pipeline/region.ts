/**
 * 地域：连麦者所在的省和市，完全由系统从对话里识别，没有手动设置入口。
 * 没识别出时为 null，只查全国性规定，并把问所在地排为追问第一条。
 */

import { isRecord } from '../json.ts';
import type { Statute } from '../law/search.ts';
import { withoutAsked } from './trigger.ts';
import type { Region } from './types.ts';

/** 没识别出地域时，排在追问第一条的问题。 */
export const ASK_REGION = '您在哪个城市？';

/** 副屏地域标签上的写法，如「江苏省苏州市」「上海市」；没识别出时为「全国」。 */
export function regionName(region: Region | null): string {
  return region ? regionPlaces(region).join('') : '全国';
}

/** 地域里的地名，省在前、市在后，去掉空的和重复的（直辖市只留一个）。 */
export function regionPlaces(region: Region): string[] {
  return [...new Set([region.province, region.city].filter(Boolean))];
}

/** 认得出的地域：{province, city} 对象，或只写了一个地名的字符串；都没有算没识别出。 */
export function readRegion(value: unknown): Region | null {
  if (typeof value === 'string') return value.trim() ? { province: '', city: value.trim() } : null;
  if (!isRecord(value)) return null;
  const province = typeof value.province === 'string' ? value.province.trim() : '';
  const city = typeof value.city === 'string' ? value.city.trim() : '';
  return province || city ? { province, city } : null;
}

/** 行政区划名称的后缀，长的在前；去掉后用来在法规名称里找地名，如「江苏省」找「江苏」。 */
const DIVISION_SUFFIXES = ['维吾尔自治区', '壮族自治区', '回族自治区', '特别行政区', '自治区', '自治州', '地区', '省', '市', '盟'];

function placeCore(name: string): string {
  const suffix = DIVISION_SUFFIXES.find((s) => name.endsWith(s) && name.length > s.length);
  return suffix ? name.slice(0, -suffix.length) : name;
}

/** 效力级别以「地方」开头的（地方性法规、地方政府规章等）是地方规定，只在当地适用。 */
function isLocal(statute: Statute): boolean {
  return statute.level.startsWith('地方');
}

/**
 * 这条法规能不能用在该地域：全国性规定处处能用；地方规定要名称里带着所在省或所在市。
 * 没识别出地域时，地方规定一律不用。
 */
export function appliesIn(statute: Statute, region: Region | null): boolean {
  if (!isLocal(statute)) return true;
  if (!region) return false;
  return regionPlaces(region).some((place) => statute.lawName.includes(placeCore(place)));
}

/**
 * 没识别出地域时把问所在地排到第一条，模型自己写的同类问题不重复出现。
 * 律师问过也照样排上：律师一问就先从副屏撤下，但连麦者没答出所在地的话，下一次总结时它又回来。
 */
export function withRegionQuestion(followUps: readonly string[], region: Region | null): string[] {
  return region ? [...followUps] : [ASK_REGION, ...withoutAsked(followUps, [ASK_REGION])];
}
