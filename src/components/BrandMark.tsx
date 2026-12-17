import { useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';

export function BrandLogoMark({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="32" height="32" rx="6" fill="#0D121B" stroke="#0088FF" strokeWidth="1.75" />
      <path
        d="M11 11H19M11 11V25M11 25H19M19 11L25 17M19 25L25 19M16 18H26"
        stroke="#F4F6FA"
        strokeWidth="2"
        strokeLinecap="square"
      />
      <circle cx="26" cy="18" r="2" fill="#0088FF" />
    </svg>
  );
}

export function ProductImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
}: {
  src?: string;
  alt: string;
  className?: string;
}) {
  const cleanSrc = typeof src === 'string' ? src.trim() : '';
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [cleanSrc]);

  const failed = Boolean(cleanSrc && failedSrc === cleanSrc);

  if (!cleanSrc || failed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#12161E] to-[#0B0E14] text-slate-400 p-4 text-center">
        <Cpu className="w-3.5 h-3.5 text-[#0088FF]/70 mb-1" />
        <span className="text-xs font-medium text-slate-300 line-clamp-2">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={cleanSrc}
      alt={alt}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(cleanSrc)}
      className={className}
    />
  );
}
