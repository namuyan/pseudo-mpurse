// `window.mpurse` の取り付け（03 章 1）。
//
// 拡張機能の `inpage.js` は、`DOMContentLoaded` のあとにページのワールドで `window.mpurse = ...` と代入する。
// つまり、シムが読み込まれた時点では、本物がまだ無いことがある。「無いから偽物」と決めずに、アクセサプロパティで
// 後から来た本物を受け止める: 本物があればそれ、無ければ PseudoMpurse を返す。
// `window.mpurse` は常に存在するので、サイトの `if (window.mpurse)` は常に真（従来と同じ）。

export interface WindowLike {
  mpurse?: unknown;
  dispatchEvent(event: Event): boolean;
}

export type ReadyKind = 'pseudo' | 'extension';

const isReal = (v: unknown): boolean => v !== null && typeof v === 'object' && (v as { isPseudo?: unknown }).isPseudo !== true;

/**
 * `window.mpurse` を取り付ける。すでにシムが取り付けてあれば何もしない（二重に読み込まれても壊れない）。
 * 戻り値: 取り付けたか。
 */
export function install(win: WindowLike, makePseudo: (real: () => any) => object, emit: (kind: ReadyKind) => void): boolean {
  const existing = Object.getOwnPropertyDescriptor(win, 'mpurse');
  if (existing && (existing.get !== undefined || (existing.value as { isPseudo?: unknown } | undefined)?.isPseudo === true)) return false;
  if (existing && existing.configurable === false) return false; // 書き換えられない: 触らない

  let real: unknown = isReal(existing?.value) ? existing!.value : undefined; // シムより先に、本物が居たとき
  const pseudo = makePseudo(() => real);
  Object.defineProperty(win, 'mpurse', {
    configurable: true,
    enumerable: true,
    get: () => real ?? pseudo,
    set: (v: unknown) => {
      real = isReal(v) ? v : undefined; // 本物（isPseudo でないオブジェクト）だけ受け付ける
      if (real !== undefined) emit('extension');
    },
  });
  emit(real === undefined ? 'pseudo' : 'extension');
  return true;
}
