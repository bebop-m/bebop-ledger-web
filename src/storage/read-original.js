/* 读取本机账本原文。整个 V3 预览里唯一接触真实账本的地方，只调用 getItem。 */
import { STORAGE_KEY } from '../constants.js';

export function readOriginalLedger(storage = window.localStorage) {
  return storage.getItem(STORAGE_KEY);
}
