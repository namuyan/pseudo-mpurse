// 転送の操作の状態（06 章 6.2、08 章 2.1「転送の画面」、Q30・Q31）。暗号は `core` の `transfer.ts`。
//
// ブラウザ側（`BrowserTransfer`）: 鍵対を作って要求を出し、**メモリだけ**に置く（IndexedDB に保存しない。Q31）。
//   作成から 15 分で期限切れ。ページが破棄されて戻ったときに鍵が無ければ、要求をもう一度作る（新しい確認コードになる）。
// アプリ側（`AppTransfer`）: 要求を読み、確認コードの 4 択を出す。**正しい選択のときだけ**バンドルを作る。
//   間違えたら、鍵と選択肢を破棄して止まる（同じ要求で何度も試せない）。

import {
  createTransferBundle,
  createTransferRequest,
  importTransferBundle,
  parseTransferRequest,
  transferCodeChoices,
  type NetworkName,
  type TransferBundle,
  type TransferRequest,
} from '@pseudo-mpurse/core';

/** ブラウザの鍵対の有効期限（作成から）。バンドル自体の期限（30 分）とは別。 */
export const REQUEST_KEY_MAX_AGE_MS = 15 * 60 * 1000;

/** 要求を作ってからこれ以内なら、「期限が切れました」と伝える。これを過ぎたら、最初の手順を示す（長く空けて戻った利用者を戸惑わせない）。 */
export const RECENT_REQUEST_MS = 60 * 60 * 1000;

const REQUESTED_AT_KEY = 'pseudo-mpurse/transfer-requested-at';

/** 要求を作った時刻だけを覚える保存先（localStorage など。鍵・要求の中身は入れない）。 */
export interface TimeStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const fail = (reason: string): never => {
  throw new Error(`transfer: ${reason}`);
};

export interface PendingRequest {
  /** アプリへ渡す文字列（コピーする）。 */
  readonly text: string;
  /** 確認コード（`XXXX-XXXX`）。画面に大きく出し、利用者に覚えさせる。 */
  readonly code: string;
}

export class BrowserTransfer {
  private request: TransferRequest | null = null;
  private createdAt = 0;
  private readonly now: () => number;
  private readonly store: TimeStore | null;

  constructor(now: () => number = Date.now, store: TimeStore | null = null) {
    this.now = now;
    this.store = store;
  }

  /** 要求を作ってから 1 時間以内か（ページが破棄されて鍵が無くなったあとも、時刻から分かる）。 */
  recentRequest(): boolean {
    const at = Number(this.store?.get(REQUESTED_AT_KEY));
    const age = this.now() - at;
    return Number.isFinite(at) && at > 0 && age >= 0 && age < RECENT_REQUEST_MS;
  }

  /** 新しい鍵対と要求を作る。前の鍵があれば破棄する（確認コードも変わる）。 */
  async begin(): Promise<PendingRequest> {
    this.dispose();
    const request = await createTransferRequest();
    this.request = request;
    this.createdAt = this.now();
    this.store?.set(REQUESTED_AT_KEY, String(this.createdAt));
    return { text: request.text, code: request.code };
  }

  /** 有効な要求（期限内）。無い・期限切れなら null（画面は「要求をもう一度作る」を出す）。 */
  pending(): PendingRequest | null {
    if (this.expired()) this.dispose();
    return this.request ? { text: this.request.text, code: this.request.code } : null;
  }

  /**
   * アプリから受け取った応答を取り込む。成功したら鍵を破棄する（鍵はメモリにも残さない）。
   * 失敗（貼り付けの誤りなど）では鍵を残す（期限までやり直せる）。鍵が無い・期限切れは `transfer: no request`。
   */
  async import(text: string, network: NetworkName): Promise<TransferBundle> {
    if (this.expired()) this.dispose();
    const request = this.request;
    if (!request) return fail('no request');
    const bundle = await importTransferBundle(text, request, network, this.now());
    this.dispose();
    this.store?.remove(REQUESTED_AT_KEY); // 取り込めたので、次に開いたときは最初の手順から
    return bundle;
  }

  /** 鍵への参照を切る。CryptoKey は取り出し不可で、バイト列を上書きすることはできない。 */
  dispose(): void {
    this.request = null;
    this.createdAt = 0;
  }

  private expired(): boolean {
    return this.request !== null && this.now() - this.createdAt >= REQUEST_KEY_MAX_AGE_MS;
  }
}

/** バンドルに入れるもの（`createdAt` は作成時に付く）。 */
export type BundleInput = Omit<TransferBundle, 'createdAt'>;

export class AppTransfer {
  /** 確認コードの 4 択（本物 1 つ + おとり 3 つ。順序はランダム）。 */
  readonly choices: readonly string[];
  private publicKey: Uint8Array | null;
  private answer: number;
  private closed = false;

  private constructor(publicKey: Uint8Array, choices: string[], answer: number) {
    this.publicKey = publicKey;
    this.choices = choices;
    this.answer = answer;
  }

  /** ブラウザから貼り付けられた要求を読む。形式が不正なら `transfer: invalid format`。 */
  static open(text: string): AppTransfer {
    const { publicKey, code } = parseTransferRequest(text);
    const { choices, index } = transferCodeChoices(code);
    return new AppTransfer(publicKey, choices, index);
  }

  /**
   * 利用者が選んだ位置（0 から）を照合する。**正しいときだけ** `makeBundle`（WIF を含む）を呼んでバンドルを作る。
   * 間違えたら、鍵と選択肢を破棄して止まる（`transfer: code mismatch`。やり直しは、ブラウザで鍵対を作り直す）。
   * 使い終えた後（成功・不一致）の呼び出しは `transfer: closed`。`makeBundle` が失敗したときは閉じない（データを直して再試行できる）。
   */
  async choose(index: number, makeBundle: () => Promise<BundleInput> | BundleInput): Promise<string> {
    if (this.closed || !this.publicKey) return fail('closed');
    if (index !== this.answer) {
      this.close();
      return fail('code mismatch');
    }
    const text = await createTransferBundle(this.publicKey, await makeBundle());
    this.close();
    return text;
  }

  private close(): void {
    this.closed = true;
    this.publicKey = null;
    this.answer = -1;
  }
}
