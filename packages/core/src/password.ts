// パスワードの最低条件（06 章 6.0）。Vault のパスワードとブラウザ側のロック解除パスワードの両方に使う。
// 8 文字以上、かつ英大文字・英小文字・数字をそれぞれ 1 文字以上含む。日本語などの文字は、長さには数え、
// 3 種類の条件には数えない。

export const PASSWORD_MIN_LENGTH = 8;

export type PasswordProblem = 'too-short' | 'no-upper' | 'no-lower' | 'no-digit';

export interface PasswordCheck {
  readonly ok: boolean;
  /** 満たしていない条件（入力欄の下に具体的に示す）。 */
  readonly problems: readonly PasswordProblem[];
  /** 文字数（コードポイント）。強度メーターの入力に使う。 */
  readonly length: number;
}

export function checkPassword(password: string): PasswordCheck {
  const length = Array.from(password).length;
  const problems: PasswordProblem[] = [];
  if (length < PASSWORD_MIN_LENGTH) problems.push('too-short');
  if (!/[A-Z]/.test(password)) problems.push('no-upper');
  if (!/[a-z]/.test(password)) problems.push('no-lower');
  if (!/[0-9]/.test(password)) problems.push('no-digit');
  return { ok: problems.length === 0, problems, length };
}
