// インストール案内の部品（08 章 2.1「インストール案内」）。`beforeinstallprompt` は `/app/` でだけ発火する（manifest があるため）。

interface InstallEvent extends Event {
  prompt(): Promise<void>;
}

let deferred: InstallEvent | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallEvent;
  });
}

export const canInstall = (): boolean => deferred !== null;

export async function promptInstall(): Promise<void> {
  const e = deferred;
  deferred = null;
  await e?.prompt();
}

/** iOS（iPadOS が Mac を名乗る場合を含む）。案内の文言を選ぶためだけに使う。 */
export const isIos = (): boolean =>
  /iPhone|iPad|iPod/u.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
