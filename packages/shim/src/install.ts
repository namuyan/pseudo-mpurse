// `window.mpurse` の取り付け（03 章 1）。
//
// 拡張機能の `inpage.js` は、`DOMContentLoaded` のあとにページのワールドで `window.mpurse = ...` と代入する。
// つまり、シムが読み込まれた時点では、本物がまだ無いことがある。「無いから偽物」と決めずに、アクセサプロパティで
// 後から来た本物を受け止める: 本物があればそれ、無ければ PseudoMpurse を返す。
// `window.mpurse` は常に存在するので、サイトの `if (window.mpurse)` は常に真（従来と同じ）。
// 強制（`forced()` が真）のときは、本物があっても PseudoMpurse を返す（開発者がコンソールで切り替える。debug.ts）。
// PseudoMpurse 自身は、本物の有無にかかわらず `window.pseudoMpurse` からも触れる（拡張機能が居ると `window.mpurse` は本物なので）。

export interface WindowLike {
  mpurse?: unknown;
  pseudoMpurse?: unknown;
  dispatchEvent(event: Event): boolean;
}

export type ReadyKind = 'pseudo' | 'extension';

const isReal = (v: unknown): boolean => v !== null && typeof v === 'object' && (v as { isPseudo?: unknown }).isPseudo !== true;

/**
 * `window.mpurse` を取り付ける。すでにシムが取り付けてあれば何もしない（二重に読み込まれても壊れない）。
 * `makePseudo` の `real()` は、使うべき本物（強制中は undefined）、`detected()` は本物が居るか（強制と無関係）。
 * 戻り値: 取り付けたか。
 */
export function install(
  win: WindowLike,
  makePseudo: (real: () => any, detected: () => boolean) => object,
  emit: (kind: ReadyKind) => void,
  forced: () => boolean = () => false,
): boolean {
  const existing = Object.getOwnPropertyDescriptor(win, 'mpurse');
  if (existing && (existing.get !== undefined || (existing.value as { isPseudo?: unknown } | undefined)?.isPseudo === true)) return false;
  if (existing && existing.configurable === false) return false; // 書き換えられない: 触らない

  let real: unknown = isReal(existing?.value) ? existing!.value : undefined; // シムより先に、本物が居たとき
  const active = (): unknown => (forced() ? undefined : real);
  const pseudo = makePseudo(active, () => real !== undefined);
  Object.defineProperty(win, 'mpurse', {
    configurable: true,
    enumerable: true,
    get: () => active() ?? pseudo,
    set: (v: unknown) => {
      real = isReal(v) ? v : undefined; // 本物（isPseudo でないオブジェクト）だけ受け付ける
      if (real !== undefined) emit(active() === undefined ? 'pseudo' : 'extension');
    },
  });
  Object.defineProperty(win, 'pseudoMpurse', { configurable: true, enumerable: false, writable: false, value: pseudo });
  emit(active() === undefined ? 'pseudo' : 'extension');
  return true;
}
