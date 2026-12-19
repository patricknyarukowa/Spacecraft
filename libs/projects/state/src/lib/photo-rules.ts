import type { AccountResponse } from '@spacecraft/shared/models';

/**
 * Mirrors the server's rules (PhotoRules, MagickImageProcessor, PrivacyNotice) so people hear about a problem
 * before a 15 MB upload, not after. The server checks everything again: magic bytes, dimensions, quotas, consent.
 */
export const PHOTO_RULES = {
  maxBytes: 15 * 1024 * 1024,
  maxPhotosPerRoom: 60,
  /** Uploads that run at once; the rest wait in the queue. */
  maxParallelUploads: 3,
  accept: 'image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif',
} as const;

/**
 * The photo privacy notice version the server currently requires consent to (UserRules.CurrentPhotoNoticeVersion).
 * Version 3 covers floor-plan images too (ADR-138); version 4, finding rooms on them (ADR-156).
 */
export const PHOTO_NOTICE_VERSION = 4;

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const EXTENSIONS = /\.(jpe?g|png|webp|hei[cf])$/i;

export function hasPhotoConsent(
  user: Pick<AccountResponse, 'photoConsentVersion'> | null | undefined,
): boolean {
  return user?.photoConsentVersion === PHOTO_NOTICE_VERSION;
}

/**
 * Why a file can't be uploaded, or null if it may be. Android pickers sometimes give HEIC files an empty type,
 * so an allowed extension is enough when the browser doesn't know the type; a known wrong type is refused.
 */
export function photoProblem(file: Pick<File, 'name' | 'size' | 'type'>): string | null {
  const typeOk = file.type ? TYPES.has(file.type.toLowerCase()) : EXTENSIONS.test(file.name);
  if (!typeOk) {
    return 'Only JPEG, PNG, WebP and HEIC photos can be uploaded.';
  }
  if (file.size === 0) {
    return 'This file is empty.';
  }
  if (file.size > PHOTO_RULES.maxBytes) {
    return `This photo is ${formatBytes(file.size)}; the limit is 15 MB.`;
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Floor plans (ADR-138): images only, the same formats and size as photos, up to 10 per project. */
export const PLAN_RULES = {
  maxPlansPerProject: 10,
  accept: PHOTO_RULES.accept,
} as const;

/**
 * Why a file can't be used as a floor plan, or null. PDFs are common for plans, so they get their own answer
 * (PLAN 19.3): the server refuses them anyway, but the person should hear how to get an image instead.
 */
export function planFileProblem(file: Pick<File, 'name' | 'size' | 'type'>): string | null {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    return 'PDFs can’t be traced yet. Open the PDF, save or screenshot the plan page as a PNG or JPEG, and upload that.';
  }
  const problem = photoProblem(file);
  return problem?.replace('photos can be uploaded', 'images can be used as a floor plan') ?? null;
}
