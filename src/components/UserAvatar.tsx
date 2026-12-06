import React, { useEffect, useState } from 'react';
import { User } from 'lucide-react';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  size?: AvatarSize;
  className?: string;
  onClick?: () => void;
  title?: string;
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: 'w-6 h-6 text-[10px]',
  sm: 'w-8 h-8 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-lg',
  xl: 'w-20 h-20 text-2xl',
};

const ICON_SIZES: Record<AvatarSize, string> = {
  xs: 'w-3 h-3',
  sm: 'w-3.5 h-3.5',
  md: 'w-5 h-5',
  lg: 'w-6 h-6',
  xl: 'w-8 h-8',
};

function isSafeAvatarSrc(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return true;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(trimmed)) return true;
  return false;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({
  src,
  name,
  size = 'md',
  className = '',
  onClick,
  title,
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  const validSrc = !imgError && isSafeAvatarSrc(src) ? src.trim() : null;
  const initial = (name || '').trim().charAt(0).toUpperCase();
  const sizeClass = SIZE_CLASSES[size];

  const baseClass = `${sizeClass} rounded-full shrink-0 overflow-hidden flex items-center justify-center font-black select-none transition-transform ${
    onClick ? 'cursor-pointer hover:scale-105 active:scale-95' : ''
  } ${
    validSrc
      ? 'bg-slate-200 border border-[var(--ios-border)]'
      : 'bg-[#ea580c] text-white shadow-sm'
  } ${className}`;

  const content = validSrc ? (
    <img
      src={validSrc}
      alt={name ? `Photo de ${name}` : 'Photo de profil'}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setImgError(true)}
      className="w-full h-full object-cover object-center"
    />
  ) : initial ? (
    <span aria-hidden="true">{initial}</span>
  ) : (
    <User className={ICON_SIZES[size]} aria-hidden="true" />
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title || (name ? `Voir la photo de ${name}` : 'Voir la photo')}
        aria-label={title || (name ? `Voir la photo de ${name}` : 'Voir la photo')}
        className={baseClass}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={baseClass} title={title}>
      {content}
    </div>
  );
};
