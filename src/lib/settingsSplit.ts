import { normalizeRetentionDays } from './cleanup';
import {
  DEFAULT_GUEST_WIFI_SETTINGS,
  DEFAULT_OPS_SETTINGS,
  DEFAULT_PUBLIC_SETTINGS,
  type GuestWifiSettings,
  type OpsSettings,
  type PublicSettings,
  type RestaurantSettings,
} from '../types';

export interface SplitSettingsDocuments {
  publicDoc: PublicSettings;
  guestWifiDoc: GuestWifiSettings;
  opsDoc: OpsSettings;
}

/**
 * Splits unified RestaurantSettings into least-privilege Firestore documents:
 * - settings/public (public restaurant info, table count, prepTime, offerText)
 * - settings/guestWifi (WiFi credentials, readable only by owner or active dining guests)
 * - settings/ops (owner-only operational retention policy)
 */
export function splitRestaurantSettings(
  settings: RestaurantSettings
): SplitSettingsDocuments {
  const safeName =
    typeof settings.name === 'string' && settings.name.trim()
      ? settings.name.trim().slice(0, 100)
      : DEFAULT_PUBLIC_SETTINGS.name;
  const safeLogo =
    typeof settings.logoDataUrl === 'string' &&
    settings.logoDataUrl.length <= 150000 &&
    (settings.logoDataUrl === '' ||
      settings.logoDataUrl.startsWith('https://') ||
      /^data:image\/(png|jpeg|jpg|webp);base64,/.test(settings.logoDataUrl))
      ? settings.logoDataUrl
      : '';
  const safeMapsLink =
    typeof settings.mapsLink === 'string' && settings.mapsLink.startsWith('https://')
      ? settings.mapsLink.slice(0, 500)
      : '';
  const safeReviewLink =
    typeof settings.reviewLink === 'string' && settings.reviewLink.startsWith('https://')
      ? settings.reviewLink.slice(0, 500)
      : '';

  return {
    publicDoc: {
      name: safeName,
      tagline: typeof settings.tagline === 'string' ? settings.tagline.slice(0, 160) : '',
      logoDataUrl: safeLogo,
      mapsLink: safeMapsLink,
      reviewLink: safeReviewLink,
      phone: typeof settings.phone === 'string' ? settings.phone.slice(0, 30) : '',
      numberOfTables:
        typeof settings.numberOfTables === 'number' && settings.numberOfTables >= 1
          ? Math.min(50, Math.round(settings.numberOfTables))
          : DEFAULT_PUBLIC_SETTINGS.numberOfTables,
      prepTime:
        typeof settings.prepTime === 'number' && settings.prepTime >= 1
          ? Math.min(180, Math.round(settings.prepTime))
          : DEFAULT_PUBLIC_SETTINGS.prepTime,
      offerText:
        typeof settings.offerText === 'string'
          ? settings.offerText.slice(0, 240)
          : DEFAULT_PUBLIC_SETTINGS.offerText,
    },
    guestWifiDoc: {
      wifiName:
        typeof settings.wifiName === 'string'
          ? settings.wifiName.slice(0, 80)
          : DEFAULT_GUEST_WIFI_SETTINGS.wifiName,
      wifiPass:
        typeof settings.wifiPass === 'string'
          ? settings.wifiPass.slice(0, 80)
          : DEFAULT_GUEST_WIFI_SETTINGS.wifiPass,
    },
    opsDoc: {
      retentionDays: normalizeRetentionDays(
        settings.retentionDays ?? DEFAULT_OPS_SETTINGS.retentionDays
      ),
    },
  };
}

export function mergeSettingsDocuments(
  publicPart: Partial<PublicSettings> | null,
  wifiPart: Partial<GuestWifiSettings> | null,
  opsPart: Partial<OpsSettings> | null
): RestaurantSettings {
  return {
    name:
      typeof publicPart?.name === 'string' && publicPart.name.trim()
        ? publicPart.name
        : DEFAULT_PUBLIC_SETTINGS.name,
    tagline: typeof publicPart?.tagline === 'string' ? publicPart.tagline : DEFAULT_PUBLIC_SETTINGS.tagline,
    logoDataUrl:
      typeof publicPart?.logoDataUrl === 'string'
        ? publicPart.logoDataUrl
        : DEFAULT_PUBLIC_SETTINGS.logoDataUrl,
    mapsLink:
      typeof publicPart?.mapsLink === 'string' ? publicPart.mapsLink : DEFAULT_PUBLIC_SETTINGS.mapsLink,
    reviewLink:
      typeof publicPart?.reviewLink === 'string'
        ? publicPart.reviewLink
        : DEFAULT_PUBLIC_SETTINGS.reviewLink,
    phone: typeof publicPart?.phone === 'string' ? publicPart.phone : DEFAULT_PUBLIC_SETTINGS.phone,
    numberOfTables:
      typeof publicPart?.numberOfTables === 'number' && publicPart.numberOfTables >= 1
        ? Math.max(1, Math.min(50, Math.round(publicPart.numberOfTables)))
        : DEFAULT_PUBLIC_SETTINGS.numberOfTables,
    prepTime:
      typeof publicPart?.prepTime === 'number' && publicPart.prepTime >= 1
        ? publicPart.prepTime
        : DEFAULT_PUBLIC_SETTINGS.prepTime,
    offerText:
      typeof publicPart?.offerText === 'string'
        ? publicPart.offerText
        : DEFAULT_PUBLIC_SETTINGS.offerText,
    wifiName:
      typeof wifiPart?.wifiName === 'string'
        ? wifiPart.wifiName
        : DEFAULT_GUEST_WIFI_SETTINGS.wifiName,
    wifiPass:
      typeof wifiPart?.wifiPass === 'string'
        ? wifiPart.wifiPass
        : DEFAULT_GUEST_WIFI_SETTINGS.wifiPass,
    retentionDays: normalizeRetentionDays(opsPart?.retentionDays),
  };
}
