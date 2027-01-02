// NIP-82 Software Applications.
//
// Kinds: 32267 application, 30063 release, 3063 asset, 30267 curation set,
// 30509 identity proof, 10067 app catalog relays.

export const SOFTWARE_APPLICATION_KIND = 32267;
export const SOFTWARE_RELEASE_KIND = 30063;
export const SOFTWARE_ASSET_KIND = 3063;
export const SOFTWARE_CURATION_KIND = 30267;
export const SOFTWARE_CERT_PROOF_KIND = 30509;
export const SOFTWARE_RELAY_LIST_KIND = 10067;

export const SOFTWARE_PLATFORMS = [
  'android-arm64-v8a', 'android-armeabi-v7a', 'android-x86', 'android-x86_64',
  'darwin-arm64', 'darwin-x86_64', 'linux-aarch64', 'linux-x86_64', 'linux-armv7l',
  'linux-riscv64', 'windows-aarch64', 'windows-x86_64', 'ios-arm64',
  'freebsd-x86_64', 'freebsd-aarch64', 'wasm32', 'wasm64', 'wasi-wasm32', 'wasi-wasm64',
] as const;

export const SOFTWARE_CHANNELS = ['main', 'beta', 'nightly', 'dev'] as const;

export interface SoftwareApplicationInput {
  appId: string;
  name: string;
  platforms: string[];
  description: string;
  summary?: string;
  icon?: string;
  images?: string[];
  tags?: string[];
  url?: string;
  repository?: string;
  repositoryAddress?: string;
  license?: string;
  createdAt?: number;
}

export interface SoftwareReleaseInput {
  appId: string;
  version: string;
  channel?: string;
  platforms: string[];
  assetEventIds: string[];
  notes: string;
  createdAt?: number;
}

export interface SoftwareAssetInput {
  appId: string;
  sha256: string;
  version: string;
  mimeType: string;
  platforms: string[];
  urls?: string[];
  size?: number;
  minPlatformVersion?: string;
  targetPlatformVersion?: string;
  supportedNips?: string[];
  variant?: string;
  filename?: string;
  commit?: string;
  minAllowedVersion?: string;
  versionCode?: number;
  minAllowedVersionCode?: number;
  apkCertificateHashes?: string[];
  createdAt?: number;
}

export interface SoftwareRelayListInput {
  relays: Array<{ url: string; read?: boolean; write?: boolean }>;
  createdAt?: number;
}

export interface Nip82Template {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanPlatforms(platforms: string[], required = true): string[] {
  const clean = [...new Set(platforms.map((p) => p.trim()).filter(Boolean))];
  if (required && clean.length === 0) throw new Error('At least one platform identifier is required');
  for (const platform of clean) {
    if (!/^[a-z0-9_-]+$/.test(platform)) throw new Error(`Invalid platform identifier: ${platform}`);
  }
  return clean;
}

export function buildSoftwareApplicationTemplate(app: SoftwareApplicationInput): Nip82Template {
  if (!app.appId.trim()) throw new Error('Application id is required');
  if (!app.name.trim()) throw new Error('Application name is required');
  const platforms = cleanPlatforms(app.platforms);
  const tags: string[][] = [
    ['d', app.appId.trim()],
    ['name', app.name.trim().slice(0, 200)],
    ...platforms.map((p) => ['f', p]),
  ];
  if (app.summary?.trim()) tags.push(['summary', app.summary.trim().slice(0, 500)]);
  if (app.icon && isHttpUrl(app.icon)) tags.push(['icon', app.icon]);
  for (const image of app.images || []) if (isHttpUrl(image)) tags.push(['image', image]);
  for (const tag of app.tags || []) {
    const clean = tag.replace(/^#/, '').trim().toLowerCase();
    if (clean) tags.push(['t', clean]);
  }
  if (app.url && isHttpUrl(app.url)) tags.push(['url', app.url]);
  if (app.repository && isHttpUrl(app.repository)) tags.push(['repository', app.repository]);
  if (app.repositoryAddress && /^30617:[0-9a-f]{64}:[^\s]+$/i.test(app.repositoryAddress)) {
    tags.push(['a', app.repositoryAddress]);
  }
  if (app.license?.trim()) tags.push(['license', app.license.trim()]);
  return {
    kind: SOFTWARE_APPLICATION_KIND,
    content: app.description || '',
    tags,
    created_at: app.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildSoftwareReleaseTemplate(release: SoftwareReleaseInput): Nip82Template {
  if (!release.appId.trim() || !release.version.trim()) throw new Error('Release app id and version are required');
  const platforms = cleanPlatforms(release.platforms);
  const version = release.version.trim();
  const d = `${release.appId.trim()}@${version}`;
  const tags: string[][] = [
    ['i', release.appId.trim()],
    ['version', version],
    ['d', d],
    ['c', release.channel || 'main'],
    ...platforms.map((p) => ['f', p]),
  ];
  const assetIds = [...new Set(release.assetEventIds.map((id) => id.trim()).filter(Boolean))];
  if (assetIds.length === 0) throw new Error('At least one asset event id is required');
  for (const id of assetIds) {
    if (!/^[0-9a-f]{64}$/i.test(id)) throw new Error('Asset event id must be 32-byte hex');
    tags.push(['e', id.toLowerCase()]);
  }
  return {
    kind: SOFTWARE_RELEASE_KIND,
    content: release.notes || '',
    tags,
    created_at: release.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildSoftwareAssetTemplate(asset: SoftwareAssetInput): Nip82Template {
  if (!asset.appId.trim() || !asset.version.trim()) throw new Error('Asset app id and version are required');
  if (!/^[0-9a-f]{64}$/i.test(asset.sha256)) throw new Error('Asset SHA-256 must be 64 hex characters');
  if (!asset.mimeType.trim()) throw new Error('Asset MIME type is required');
  const platforms = cleanPlatforms(asset.platforms);
  const mimeType = asset.mimeType.trim();
  const androidPlatform = platforms.some((p) => p.startsWith('android-'));
  const androidApk = mimeType === 'application/vnd.android.package-archive';
  if ((androidPlatform || androidApk) && !Number.isInteger(asset.versionCode)) {
    throw new Error('Android assets require an integer version_code');
  }
  if (asset.versionCode !== undefined && (!Number.isInteger(asset.versionCode) || asset.versionCode < 0)) {
    throw new Error('version_code must be a non-negative integer');
  }
  if (asset.minAllowedVersionCode !== undefined && (!Number.isInteger(asset.minAllowedVersionCode) || asset.minAllowedVersionCode < 0)) {
    throw new Error('min_allowed_version_code must be a non-negative integer');
  }
  if (androidApk && (!asset.apkCertificateHashes || asset.apkCertificateHashes.length === 0)) {
    throw new Error('Android APK assets require at least one apk_certificate_hash');
  }
  const tags: string[][] = [
    ['i', asset.appId.trim()],
    ['x', asset.sha256.toLowerCase()],
    ['version', asset.version.trim()],
    ['m', mimeType],
    ...platforms.map((p) => ['f', p]),
  ];
  for (const url of asset.urls || []) if (isHttpUrl(url)) tags.push(['url', url]);
  if (asset.size !== undefined) {
    if (!Number.isInteger(asset.size) || asset.size < 0) throw new Error('Asset size must be a non-negative integer');
    tags.push(['size', String(asset.size)]);
  }
  if (asset.minPlatformVersion) tags.push(['min_platform_version', asset.minPlatformVersion]);
  if (asset.targetPlatformVersion) tags.push(['target_platform_version', asset.targetPlatformVersion]);
  for (const nip of asset.supportedNips || []) tags.push(['supported_nip', nip]);
  if (asset.variant?.trim()) tags.push(['variant', asset.variant.trim()]);
  if (asset.filename?.trim()) tags.push(['filename', asset.filename.trim()]);
  if (asset.commit?.trim()) tags.push(['commit', asset.commit.trim()]);
  if (asset.minAllowedVersion?.trim()) tags.push(['min_allowed_version', asset.minAllowedVersion.trim()]);
  if (asset.versionCode !== undefined) tags.push(['version_code', String(asset.versionCode)]);
  if (asset.minAllowedVersionCode !== undefined) tags.push(['min_allowed_version_code', String(asset.minAllowedVersionCode)]);
  for (const hash of asset.apkCertificateHashes || []) {
    if (!/^[0-9a-f]{64}$/i.test(hash)) throw new Error('APK certificate hash must be 64 hex characters');
    tags.push(['apk_certificate_hash', hash.toLowerCase()]);
  }
  return {
    kind: SOFTWARE_ASSET_KIND,
    content: '',
    tags,
    created_at: asset.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function buildAppCurationSetTemplate(input: {
  identifier: string;
  title: string;
  platform: string;
  appAddresses: string[];
  description?: string;
  image?: string;
  encryptedPrivateItems?: string;
  createdAt?: number;
}): Nip82Template {
  if (!input.identifier.trim() || !input.title.trim()) throw new Error('Curation set identifier and title are required');
  const platform = input.platform.trim();
  if (!/^[a-z0-9_-]+$/.test(platform)) throw new Error('Invalid platform identifier');
  const tags: string[][] = [
    ['d', input.identifier.trim()],
    ['title', input.title.trim()],
    ['f', platform],
  ];
  if (input.description) tags.push(['description', input.description]);
  if (input.image && isHttpUrl(input.image)) tags.push(['image', input.image]);
  for (const address of input.appAddresses) {
    if (!/^32267:[0-9a-f]{64}:[^\s]+$/i.test(address)) throw new Error('Curation items must point to kind 32267 applications');
    tags.push(['a', address]);
  }
  return {
    kind: SOFTWARE_CURATION_KIND,
    content: input.encryptedPrivateItems || '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function certificateProofMessage(pubkey: string, createdAt: number, expiry: number): string {
  if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw new Error('Pubkey must be 64 hex characters');
  return `Verifying at ${createdAt} until ${expiry} that I control the following Nostr public key: ${pubkey.toLowerCase()}`;
}

export function buildCertificateProofTemplate(input: {
  certificateHash: string;
  signature: string;
  expiry: number;
  revokedReason?: string;
  createdAt?: number;
}): Nip82Template {
  if (!/^[0-9a-f]{64}$/i.test(input.certificateHash)) throw new Error('Certificate hash must be SHA-256 hex');
  if (!input.signature.trim()) throw new Error('Signature is required');
  const createdAt = Math.floor(input.createdAt ?? Date.now() / 1000);
  const tags: string[][] = [
    ['d', input.certificateHash.toLowerCase()],
    ['signature', input.signature.trim()],
    ['expiry', String(Math.floor(input.expiry))],
  ];
  if (input.revokedReason) tags.push(['revoked', input.revokedReason]);
  return {
    kind: SOFTWARE_CERT_PROOF_KIND,
    content: '',
    tags,
    created_at: createdAt,
  };
}

export function buildSoftwareRelayListTemplate(input: SoftwareRelayListInput): Nip82Template {
  const tags: string[][] = [];
  for (const relay of input.relays) {
    if (!/^wss?:\/\/[^\s]+$/i.test(relay.url)) throw new Error('Invalid relay URL');
    const tag = ['r', relay.url];
    if (relay.read) tag.push('read');
    if (relay.write) tag.push('write');
    tags.push(tag);
  }
  return {
    kind: SOFTWARE_RELAY_LIST_KIND,
    content: '',
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}
