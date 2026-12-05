import { useEffect } from 'react';
import { useTheme } from '../context/ThemeContext';
import { isStaffOrKitchenPath } from '../lib/router';
import type { RestaurantSettings } from '../types';

/**
 * Syncs browser document title, favicon, Apple touch icon, and web app manifest
 * with the owner-configured restaurant name, logo, and active theme color.
 */
export function useDynamicBranding(settings: RestaurantSettings) {
  const { theme } = useTheme();

  useEffect(() => {
    const title = settings.name?.trim() || 'TableOrder';
    document.title = title;

    const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (appleTitle) {
      appleTitle.setAttribute('content', title.slice(0, 12));
    }

    const iconHref = settings.logoDataUrl?.trim() || '/icon.svg';
    const iconLink = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
    if (iconLink) {
      iconLink.href = iconHref;
      if (settings.logoDataUrl) {
        iconLink.removeAttribute('type');
      } else {
        iconLink.type = 'image/svg+xml';
      }
    }

    const appleIcon = document.querySelector('link[rel="apple-touch-icon"]') as HTMLLinkElement | null;
    if (appleIcon) {
      appleIcon.href = settings.logoDataUrl?.trim() || '/apple-touch-icon.png';
    }

    const icons = settings.logoDataUrl?.trim()
      ? [
          { src: settings.logoDataUrl, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: settings.logoDataUrl, sizes: '512x512', type: 'image/png', purpose: 'any' },
        ]
      : [
          { src: `${window.location.origin}/pwa-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: `${window.location.origin}/pwa-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: `${window.location.origin}/pwa-maskable-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ];

    const startUrl = isStaffOrKitchenPath(window.location.pathname)
      ? window.location.pathname + window.location.search
      : '/' + window.location.search;

    const themeColor = theme === 'dark' ? '#000000' : '#ffffff';

    const manifestPayload = {
      id: '/',
      name: title,
      short_name: title.slice(0, 12),
      description: settings.tagline || 'QR table menu and ordering.',
      start_url: startUrl,
      scope: '/',
      display: 'standalone',
      theme_color: themeColor,
      background_color: themeColor,
      icons,
    };

    const blob = new Blob([JSON.stringify(manifestPayload)], { type: 'application/manifest+json' });
    const blobUrl = URL.createObjectURL(blob);

    let manifestLink = document.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    if (!manifestLink) {
      manifestLink = document.createElement('link');
      manifestLink.rel = 'manifest';
      document.head.appendChild(manifestLink);
    }
    manifestLink.href = blobUrl;

    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [settings.name, settings.tagline, settings.logoDataUrl, theme]);
}
