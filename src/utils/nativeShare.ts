export interface NativeShareInput {
  title: string;
  text: string;
  url?: string;
  files?: File[];
}

export interface NativeShareResult {
  outcome: 'shared' | 'copied' | 'cancelled' | 'failed';
}

export async function shareNativeContent(input: NativeShareInput): Promise<NativeShareResult> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { outcome: 'failed' };
  }

  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };

  if (typeof nav.share === 'function') {
    try {
      if (input.files && input.files.length > 0 && typeof nav.canShare === 'function') {
        const withFiles: ShareData = {
          title: input.title,
          text: input.text,
          ...(input.url ? { url: input.url } : {}),
          files: input.files,
        };
        if (nav.canShare(withFiles)) {
          await nav.share(withFiles);
          return { outcome: 'shared' };
        }
      }

      await nav.share({
        title: input.title,
        text: input.text,
        ...(input.url ? { url: input.url } : {}),
      });
      return { outcome: 'shared' };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { outcome: 'cancelled' };
      }
    }
  }

  const fallbackText = [input.title, input.text, input.url].filter(Boolean).join('\n');
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(fallbackText);
      return { outcome: 'copied' };
    }
  } catch {
    // Fallback below
  }

  return { outcome: 'failed' };
}
