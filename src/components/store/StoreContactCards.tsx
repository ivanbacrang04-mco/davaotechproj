import React from 'react';
import {
  ArrowUpRight,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';

interface StoreContactCardsProps {
  variant?: 'footer' | 'support';
}

interface ContactTileDef {
  id: string;
  label: string;
  value: string;
  actionHint: string;
  delayClass: string;
  accentClass: string;
  icon: React.ReactNode;
  href?: string;
  external?: boolean;
  onClick?: () => void;
}

function FacebookGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className="w-3.5 h-3.5"
    >
      <path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 4v2.2H8v3h2.5V21h3z" />
    </svg>
  );
}

const STORE_LOCATION_DISPLAY_LABEL = 'CIRCUIT ENTHUSIAST COMPUTER STORE LOCATION';

export function StoreContactCards({ variant = 'footer' }: StoreContactCardsProps) {
  const { settings, navigate } = useApp();

  const email = settings.store_email?.trim() || '';
  const phone = settings.store_phone?.trim() || '';
  const phoneHref = phone.replace(/[^+\d]/g, '');
  const address = settings.store_address?.trim() || '';
  const isDirectAddressUrl = /^https?:\/\//i.test(address);
  const locationHref = isDirectAddressUrl
    ? address
    : address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
    : undefined;
  const fbUrl = /^https?:\/\//i.test(settings.facebook_url?.trim() || '')
    ? settings.facebook_url!.trim()
    : '';
  const messengerUrl = /^https?:\/\//i.test(settings.messenger_url?.trim() || '')
    ? settings.messenger_url!.trim()
    : '';

  const primaryTiles: ContactTileDef[] = [
    {
      id: 'email',
      label: 'Email',
      value: email || 'Message Store Support',
      actionHint: email ? 'Send Email' : 'Open Form',
      delayClass: '',
      accentClass:
        'bg-gradient-to-br from-[#0088FF]/30 via-[#0066CC]/20 to-[#0B1220] border-[#38A3FF]/45 text-[#7CC4FF]',
      icon: <Mail className="w-3.5 h-3.5" />,
      href: email ? `mailto:${email}` : undefined,
      onClick: email ? undefined : () => navigate('/support'),
    },
    {
      id: 'phone',
      label: 'Phone',
      value: phone || 'Request Phone Callback',
      actionHint: phone ? 'Call Now' : 'Open Form',
      delayClass: 'contact-3d-icon-delay-1',
      accentClass:
        'bg-gradient-to-br from-emerald-500/25 via-emerald-600/15 to-[#0B1220] border-emerald-400/40 text-emerald-300',
      icon: <Phone className="w-3.5 h-3.5" />,
      href: phone && phoneHref ? `tel:${phoneHref}` : undefined,
      onClick: phone && phoneHref ? undefined : () => navigate('/support'),
    },
    {
      id: 'location',
      label: 'Location',
      value: STORE_LOCATION_DISPLAY_LABEL,
      actionHint: address ? 'Open Map' : 'Details',
      delayClass: 'contact-3d-icon-delay-2',
      accentClass:
        'bg-gradient-to-br from-amber-500/25 via-orange-500/15 to-[#0B1220] border-amber-400/40 text-amber-300',
      icon: <MapPin className="w-3.5 h-3.5" />,
      href: locationHref,
      external: Boolean(locationHref),
      onClick: locationHref ? undefined : () => navigate('/support'),
    },
  ];

  const socialTiles: ContactTileDef[] = [
    {
      id: 'facebook',
      label: 'Facebook',
      value: fbUrl
        ? variant === 'support'
          ? 'Official Facebook Page'
          : 'Facebook Page'
        : 'Visit Store Support',
      actionHint: fbUrl ? 'Visit Page' : 'Open Form',
      delayClass: 'contact-3d-icon-delay-3',
      accentClass:
        'bg-gradient-to-br from-[#1877F2]/30 via-[#0C52B5]/20 to-[#0B1220] border-[#4C9AFF]/45 text-[#7BB8FF]',
      icon: <FacebookGlyph />,
      href: fbUrl || undefined,
      external: Boolean(fbUrl),
      onClick: fbUrl ? undefined : () => navigate('/support'),
    },
    {
      id: 'messenger',
      label: 'Messenger',
      value: messengerUrl
        ? variant === 'support'
          ? 'Official Messenger'
          : 'Chat on Messenger'
        : 'Message Store Support',
      actionHint: messengerUrl ? 'Open Chat' : 'Open Form',
      delayClass: 'contact-3d-icon-delay-1',
      accentClass:
        'bg-gradient-to-br from-sky-400/30 via-[#0088FF]/20 to-[#0B1220] border-sky-400/45 text-sky-300',
      icon: <MessageCircle className="w-3.5 h-3.5" />,
      href: messengerUrl || undefined,
      external: Boolean(messengerUrl),
      onClick: messengerUrl ? undefined : () => navigate('/support'),
    },
  ];

  const renderTile = (tile: ContactTileDef, compact = false) => {
    const inner = (
      <>
        <span className="contact-3d-sheen" aria-hidden="true" />
        <span
          className={`contact-3d-icon ${tile.delayClass} shrink-0 rounded-lg border flex items-center justify-center ${
            compact ? 'w-7 h-7' : 'w-8 h-8'
          } ${tile.accentClass}`}
          aria-hidden="true"
        >
          {tile.icon}
        </span>

        <span className="contact-3d-content min-w-0 flex-1 text-left">
          <span className="block text-[10px] font-medium text-slate-400 leading-tight">
            {tile.label}
          </span>
          <span
            className={`block font-medium text-slate-100 group-hover:text-white transition-colors ${
              compact ? 'text-xs truncate' : 'text-xs sm:text-[13px] break-words leading-snug'
            }`}
          >
            {tile.value}
          </span>
        </span>

        <span className="contact-3d-content shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-[#66B8FF] opacity-85 group-hover:opacity-100 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all whitespace-nowrap">
          <span className={compact ? 'hidden sm:inline' : 'inline'}>{tile.actionHint}</span>
          <ArrowUpRight className="w-3 h-3" />
        </span>
      </>
    );

    const cardClasses = `contact-3d-card group w-full min-h-[44px] flex items-center gap-2.5 rounded-xl border border-white/10 hover:border-[#0088FF]/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0088FF]/60 bg-gradient-to-br from-[#121722] via-[#0E131D] to-[#090C12] hover:from-[#151D2C] hover:to-[#0C111B] ${
      compact ? 'px-2.5 py-2' : 'px-3 py-2.5'
    }`;

    if (tile.href) {
      return (
        <div key={tile.id} className="contact-3d-stage">
          <a
            href={tile.href}
            target={tile.external ? '_blank' : undefined}
            rel={tile.external ? 'noopener noreferrer' : undefined}
            aria-label={`${tile.label}: ${tile.value}`}
            title={`${tile.label}: ${tile.value}`}
            className={cardClasses}
          >
            {inner}
          </a>
        </div>
      );
    }

    return (
      <div key={tile.id} className="contact-3d-stage">
        <button
          type="button"
          onClick={tile.onClick}
          aria-label={`${tile.label}: ${tile.value}`}
          title={`${tile.label}: ${tile.value}`}
          className={cardClasses}
        >
          {inner}
        </button>
      </div>
    );
  };

  if (variant === 'support') {
    return (
      <div className="space-y-2.5">
        {primaryTiles.map((tile) => renderTile(tile, false))}
        {socialTiles.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-0.5">
            {socialTiles.map((tile) => renderTile(tile, true))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2.5">
        {primaryTiles.slice(0, 2).map((tile) => renderTile(tile, true))}
      </div>
      {renderTile(primaryTiles[2], false)}
      {socialTiles.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {socialTiles.map((tile) => renderTile(tile, true))}
        </div>
      )}
    </div>
  );
}
