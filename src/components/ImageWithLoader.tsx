import React, { useState, useEffect, useRef } from 'react';
import { RefreshCw, ImageOff } from 'lucide-react';

interface ImageWithLoaderProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallbackIcon?: React.ReactNode;
  showSpiralText?: boolean;
  spiralLabel?: string;
}

const globalImageCache = new Set<string>();

export const ImageWithLoader: React.FC<ImageWithLoaderProps> = React.memo(({
  src,
  alt,
  className = '',
  imgClassName = '',
  fallbackIcon,
  showSpiralText = false,
  spiralLabel = 'Chargement...',
  ...imgProps
}) => {
  const isInitiallyCached = Boolean(src && globalImageCache.has(src));
  const [loaded, setLoaded] = useState<boolean>(isInitiallyCached);
  const [error, setError] = useState<boolean>(false);
  const [retryKey, setRetryKey] = useState<number>(0);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!src) {
      setError(true);
      setLoaded(false);
      return;
    }

    if (globalImageCache.has(src)) {
      setLoaded(true);
      setError(false);
      return;
    }

    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      globalImageCache.add(src);
      setLoaded(true);
      setError(false);
    } else {
      setLoaded(false);
      setError(false);
    }
  }, [src, retryKey]);

  const handleLoad = () => {
    if (src) globalImageCache.add(src);
    setLoaded(true);
    setError(false);
  };

  const handleError = () => {
    setLoaded(false);
    setError(true);
  };

  const handleRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    setError(false);
    setLoaded(false);
    setRetryKey(prev => prev + 1);
  };

  return (
    <div className={`relative overflow-hidden ${className}`}>
      {!loaded && !error && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-10 skeleton-shimmer"
          title={showSpiralText ? spiralLabel : undefined}
        />
      )}

      {error && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-[var(--ios-grouped)] text-[var(--ios-fg-secondary)] p-3 text-center">
          {fallbackIcon || <ImageOff className="w-6 h-6 opacity-60 mb-1" />}
          <span className="text-[11px] font-medium">Image indisponible</span>
          <button
            type="button"
            onClick={handleRetry}
            className="mt-1.5 inline-flex items-center space-x-1 px-2.5 py-1 text-[11px] font-semibold bg-[var(--ios-surface)] border border-[var(--ios-border)] rounded-lg text-[var(--ios-fg)] hover:opacity-85"
          >
            <RefreshCw className="w-3 h-3 text-[#d94e0c]" />
            <span>Réessayer</span>
          </button>
        </div>
      )}

      <img
        {...imgProps}
        ref={imgRef}
        key={`${src}-${retryKey}`}
        src={src}
        alt={alt}
        referrerPolicy={imgProps.referrerPolicy || 'no-referrer'}
        decoding="async"
        onLoad={handleLoad}
        onError={handleError}
        className={`w-full h-full object-cover transition-opacity duration-200 ${
          loaded ? 'opacity-100' : 'opacity-0'
        } ${imgClassName}`}
      />
    </div>
  );
});
ImageWithLoader.displayName = 'ImageWithLoader';
