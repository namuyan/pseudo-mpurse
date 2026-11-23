// QR コードの表示と読み取り。
// - 表示: `qrcode-generator`（依存なし）で作った行列を SVG の path にする（`innerHTML` を使わない。Trusted Types）。
// - 読み取り: ブラウザの `BarcodeDetector`（標準。Chrome など）を使い、無い環境（iOS の Safari など）だけ `jsQR`（依存なし。
//   読み込みも、そのときだけ）で読む。カメラは `Permissions-Policy: camera=(self)`（vercel.json）で、このオリジンにだけ許す。
// 読み取った文字列は信用しない。使うかどうかは、呼び出し側が検査する（`parsePayment`）。
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useApp } from './app.ts';
import { QrCodeIcon } from './icons.tsx';

/** QR コード（白地に黒。ダークモードでも読み取れるよう、背景は常に白）。入りきらない長さなら何も出さない。 */
export function QrCode(props: { text: string; label: string }) {
  const { text } = props;
  const model = useMemo(() => {
    try {
      const qr = qrcode(0, 'M');
      // バイトモードに UTF-8 のバイト列を渡す（既定の変換は 1 文字 1 バイトなので、日本語などの語のシードフレーズも読めるよう、先に UTF-8 にする）
      qr.addData(String.fromCharCode(...new TextEncoder().encode(text)), 'Byte');
      qr.make();
      const n = qr.getModuleCount();
      let d = '';
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
      return { size: n + 8, d }; // 周りの余白（4 モジュール）を含める
    } catch {
      return null;
    }
  }, [text]);
  if (model === null) return null;
  return (
    <svg class="qr" viewBox={`0 0 ${model.size} ${model.size}`} role="img" aria-label={props.label} shape-rendering="crispEdges">
      <rect width={model.size} height={model.size} fill="#fff" />
      <path d={model.d} fill="#000" />
    </svg>
  );
}

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
type DetectorConstructor = new (options: { formats: string[] }) => Detector;

/** 1 フレームから QR の文字列を読む関数。標準の BarcodeDetector を優先し、無ければ jsQR（読み込みは初回のみ）。 */
async function createReader(): Promise<(video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | null>> {
  const Native = (window as unknown as { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
  if (Native) {
    try {
      const detector = new Native({ formats: ['qr_code'] });
      return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
    } catch {
      // QR に対応しない実装のときは、jsQR にする
    }
  }
  const { default: jsQR } = await import('jsqr');
  return async (video, canvas) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (w === 0 || h === 0) return null;
    const scale = Math.min(1, 640 / Math.max(w, h)); // 大きすぎると遅いので縮める
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
}

/** QR リーダー（画面全体）。読めたら `onResult` に文字列を渡す（カメラは止める）。閉じるときは `onClose`。 */
export function QrScanner(props: { onResult: (text: string) => void; onClose: () => void }) {
  const { t } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (!live) return stop();
        const el = video.current!;
        el.srcObject = stream;
        await el.play();
        const read = await createReader();
        const tick = async (): Promise<void> => {
          if (!live) return;
          let text: string | null = null;
          try {
            text = await read(el, canvas.current!);
          } catch {
            // 読めなかったフレームは捨てる
          }
          if (!live) return;
          if (text !== null && text !== '') {
            stop();
            props.onResult(text);
          } else timer = setTimeout(() => void tick(), 150);
        };
        void tick();
      } catch {
        if (live) setError(true); // 許可されない・カメラが無い・使えない環境
      }
    })();
    return stop;
  }, []);
  return (
    <div class="scanner" role="dialog" aria-label={t('qr.scan')}>
      <video ref={video} muted playsInline />
      <canvas ref={canvas} hidden />
      {error ? <p class="warn scanner-note">{t('qr.cameraError')}</p> : <p class="scanner-note">{t('qr.scanHint')}</p>}
      <button class="secondary" onClick={props.onClose}>{t('common.cancel')}</button>
    </div>
  );
}

/** QR を読み取るボタン（押すとリーダーが開く）。読めた文字列は `onResult` に渡す。`labeled` で、アイコンに文字を添える。 */
export function QrScanButton(props: { onResult: (text: string) => void; labeled?: boolean }) {
  const { t } = useApp();
  const [scanning, setScanning] = useState(false);
  return (
    <>
      {scanning && (
        <QrScanner
          onClose={() => setScanning(false)}
          onResult={(text) => {
            setScanning(false);
            props.onResult(text);
          }}
        />
      )}
      <button class={`secondary${props.labeled ? '' : ' icon-button'}`} type="button" aria-label={t('qr.scan')} title={t('qr.scan')} onClick={() => setScanning(true)}>
        <QrCodeIcon />{props.labeled ? ` ${t('qr.scan')}` : ''}
      </button>
    </>
  );
}
