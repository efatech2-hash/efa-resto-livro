import {supabase} from '../lib/supabase';
import {checkRateLimit, peekRateLimit, resetRateLimit} from '../lib/security';

export const SA_GENERIC_ERROR = 'Identifiant ou mot de passe incorrect.';
export const SA_MFA_SESSION_KEY = 'efa_sa_mfa_session_v1';

export function readStoredSaMfaToken(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const val = sessionStorage.getItem(SA_MFA_SESSION_KEY);
    return val && val.startsWith('samfa:') ? val : null;
  } catch {
    return null;
  }
}

export function storeSaMfaToken(token: string): void {
  if (typeof sessionStorage === 'undefined' || !token) return;
  try {
    sessionStorage.setItem(SA_MFA_SESSION_KEY, token);
  } catch {
    // Ignore storage errors
  }
}

export function clearStoredSaMfaToken(): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.removeItem(SA_MFA_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface SaLoginCheckResult {
  allowed: boolean;
  locked: boolean;
  retryAfterSeconds: number;
  retryAfterMinutes: number;
  fallbackLocal?: boolean;
}

export type SaAuditAction =
  | 'super_admin_login_failed'
  | 'super_admin_login_locked'
  | 'super_admin_login_blocked'
  | 'super_admin_login_success'
  | 'super_admin_totp_enrolled'
  | 'super_admin_totp_verified'
  | 'super_admin_totp_failed'
  | 'super_admin_totp_replayed'
  | 'super_admin_totp_max_attempts'
  | 'super_admin_totp_reset'
  | 'super_admin_mfa_session_revoked'
  | 'super_admin_recovery_codes_generated'
  | 'super_admin_recovery_codes_regenerated'
  | 'super_admin_recovery_code_used'
  | 'super_admin_recovery_code_failed'
  | 'super_admin_recovery_code_max_attempts';

export interface SaSecurityLogRow {
  id: string;
  actor: string;
  action: SaAuditAction | string;
  detail: {
    ip?: string | null;
    locked?: boolean;
    duration_minutes?: number;
    retry_after_minutes?: number;
    phase?: string;
    attempt?: number;
  } | null;
  created_at: string;
}

export function formatSaLockoutMessage(retryAfterMinutes: number): string {
  const safeMins = Number.isFinite(retryAfterMinutes)
    ? Math.max(1, Math.ceil(retryAfterMinutes))
    : 5;
  return `Trop de tentatives. Réessayez dans ${safeMins} minute${safeMins > 1 ? 's' : ''}.`;
}

export function getSaAuditActionLabel(action: string): {
  label: string;
  tone: 'success' | 'warn' | 'danger' | 'neutral';
} {
  switch (action) {
    case 'super_admin_login_success':
      return {label: 'Connexion réussie', tone: 'success'};
    case 'super_admin_login_locked':
      return {label: 'Blocage déclenché', tone: 'danger'};
    case 'super_admin_login_blocked':
      return {label: 'Tentative bloquée', tone: 'warn'};
    case 'super_admin_login_failed':
      return {label: 'Échec connexion', tone: 'warn'};
    case 'super_admin_totp_enrolled':
      return {label: 'Authenticator activé', tone: 'success'};
    case 'super_admin_totp_verified':
      return {label: 'Code Authenticator validé', tone: 'success'};
    case 'super_admin_totp_failed':
      return {label: 'Code Authenticator incorrect', tone: 'warn'};
    case 'super_admin_totp_replayed':
      return {label: 'Code Authenticator déjà utilisé', tone: 'warn'};
    case 'super_admin_totp_max_attempts':
      return {label: 'Trop d’essais Authenticator', tone: 'danger'};
    case 'super_admin_totp_reset':
      return {label: 'Authenticator réinitialisé', tone: 'neutral'};
    case 'super_admin_mfa_session_revoked':
      return {label: 'Session 2FA révoquée', tone: 'neutral'};
    case 'super_admin_recovery_codes_generated':
      return {label: '8 codes secours générés', tone: 'neutral'};
    case 'super_admin_recovery_codes_regenerated':
      return {label: '8 codes secours régénérés', tone: 'neutral'};
    case 'super_admin_recovery_code_used':
      return {label: 'Code secours utilisé', tone: 'success'};
    case 'super_admin_recovery_code_failed':
      return {label: 'Code secours incorrect', tone: 'warn'};
    case 'super_admin_recovery_code_max_attempts':
      return {label: 'Trop d’essais secours', tone: 'danger'};
    default:
      return {label: action, tone: 'neutral'};
  }
}

export function formatSaAuditDuration(row: SaSecurityLogRow): string {
  const mins = row.detail?.duration_minutes ?? row.detail?.retry_after_minutes;
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return '—';
  return `${Math.round(mins)} min`;
}

export function formatSaAuditIp(row: SaSecurityLogRow): string {
  const ip = row.detail?.ip;
  if (typeof ip !== 'string' || !ip.trim()) return 'Non disponible';
  return ip.trim().slice(0, 64);
}

function isMissingRpcError(err: {code?: string; message?: string} | null | undefined): boolean {
  if (!err) return false;
  const code = err.code || '';
  const msg = (err.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

function parseRpcCheckPayload(data: unknown): SaLoginCheckResult {
  const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const locked = Boolean(obj.locked);
  const allowed = obj.allowed === false ? false : !locked;
  const retrySecRaw = Number(obj.retry_after_seconds);
  const retryMinRaw = Number(obj.retry_after_minutes);
  const retryAfterSeconds = Number.isFinite(retrySecRaw) ? Math.max(0, Math.ceil(retrySecRaw)) : 0;
  const retryAfterMinutes = Number.isFinite(retryMinRaw)
    ? Math.max(locked ? 1 : 0, Math.ceil(retryMinRaw))
    : locked
    ? Math.max(1, Math.ceil(retryAfterSeconds / 60))
    : 0;
  return {
    allowed,
    locked,
    retryAfterSeconds,
    retryAfterMinutes,
  };
}

// ---------------------------------------------------------------------------
// ÉTAPE 1 : RATE LIMIT & ANTI BRUTE FORCE SUPER ADMIN (INCHANGÉ)
// ---------------------------------------------------------------------------

export async function checkSuperAdminLoginAllowed(email: string): Promise<SaLoginCheckResult> {
  const normalizedEmail = (email || '').trim().toLowerCase();
  try {
    const {data, error} = await supabase.rpc('sa_login_check', {
      p_email: normalizedEmail,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        const rl = peekRateLimit('sa_login_fallback');
        return {
          allowed: rl.allowed,
          locked: !rl.allowed,
          retryAfterSeconds: rl.retryAfterSec,
          retryAfterMinutes: rl.allowed ? 0 : Math.max(1, Math.ceil(rl.retryAfterSec / 60)),
          fallbackLocal: true,
        };
      }
      return {allowed: true, locked: false, retryAfterSeconds: 0, retryAfterMinutes: 0};
    }
    return parseRpcCheckPayload(data);
  } catch {
    return {allowed: true, locked: false, retryAfterSeconds: 0, retryAfterMinutes: 0};
  }
}

export async function recordSuperAdminLoginFailure(email: string): Promise<SaLoginCheckResult> {
  const normalizedEmail = (email || '').trim().toLowerCase();
  try {
    const {data, error} = await supabase.rpc('sa_login_record_failure', {
      p_email: normalizedEmail,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        const rl = checkRateLimit('sa_login_fallback', 5, 300_000, 300_000);
        return {
          allowed: rl.allowed,
          locked: !rl.allowed,
          retryAfterSeconds: rl.retryAfterSec,
          retryAfterMinutes: rl.allowed ? 0 : Math.max(1, Math.ceil(rl.retryAfterSec / 60)),
          fallbackLocal: true,
        };
      }
      return {allowed: true, locked: false, retryAfterSeconds: 0, retryAfterMinutes: 0};
    }
    return parseRpcCheckPayload(data);
  } catch {
    return {allowed: true, locked: false, retryAfterSeconds: 0, retryAfterMinutes: 0};
  }
}

export async function recordSuperAdminLoginSuccess(): Promise<void> {
  resetRateLimit('sa_login_fallback');
  try {
    await supabase.rpc('sa_login_record_success');
  } catch {
    // Non-blocking audit call
  }
}

export async function fetchSuperAdminSecurityLogs(
  limit: number = 50
): Promise<{rows: SaSecurityLogRow[]; migrationMissing: boolean}> {
  try {
    const {data, error} = await supabase.rpc('sa_get_security_logs', {
      p_limit: Math.min(200, Math.max(1, Math.floor(limit))),
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {rows: [], migrationMissing: true};
      }
      return {rows: [], migrationMissing: false};
    }
    return {
      rows: Array.isArray(data) ? (data as SaSecurityLogRow[]) : [],
      migrationMissing: false,
    };
  } catch {
    return {rows: [], migrationMissing: false};
  }
}

// ---------------------------------------------------------------------------
// ÉTAPE 2 (CORRIGÉE) : GOOGLE AUTHENTICATOR TOTP (RFC 6238, SANS RESEND)
// ---------------------------------------------------------------------------

export interface SaTotpStatusResult {
  ok: boolean;
  enrolled: boolean;
  migrationMissing?: boolean;
  error?: string;
}

export async function fetchSuperAdminTotpStatus(): Promise<SaTotpStatusResult> {
  try {
    const {data, error} = await supabase.rpc('sa_totp_get_status');
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          enrolled: false,
          migrationMissing: true,
          error: 'La migration SQL Google Authenticator est requise avant la connexion Super Admin.',
        };
      }
      return {ok: false, enrolled: false, error: 'Impossible de vérifier le statut Google Authenticator.'};
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return {
      ok: Boolean(obj.ok),
      enrolled: Boolean(obj.enrolled),
      error: typeof obj.error === 'string' ? obj.error : undefined,
    };
  } catch {
    return {ok: false, enrolled: false, error: 'Impossible de vérifier le statut Google Authenticator.'};
  }
}

export interface SaTotpEnrollBeginResult {
  ok: boolean;
  secretBase32?: string;
  otpauthUri?: string;
  accountLabel?: string;
  issuer?: string;
  isReset?: boolean;
  migrationMissing?: boolean;
  error?: string;
}

export async function beginSuperAdminTotpEnroll(
  mfaSessionToken?: string | null
): Promise<SaTotpEnrollBeginResult> {
  try {
    const {data, error} = await supabase.rpc('sa_totp_begin_enroll', {
      p_mfa_session_token: mfaSessionToken || null,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          migrationMissing: true,
          error: 'La migration SQL Google Authenticator est requise.',
        };
      }
      return {ok: false, error: 'Impossible de démarrer la configuration Google Authenticator.'};
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!obj.ok) {
      return {
        ok: false,
        error:
          typeof obj.error === 'string' && obj.error.trim()
            ? obj.error.trim()
            : 'Configuration Google Authenticator refusée.',
      };
    }
    return {
      ok: true,
      secretBase32: typeof obj.secret_base32 === 'string' ? obj.secret_base32 : undefined,
      otpauthUri: typeof obj.otpauth_uri === 'string' ? obj.otpauth_uri : undefined,
      accountLabel:
        typeof obj.account_label === 'string'
          ? obj.account_label
          : 'Efa-Resto-Livro Super Admin',
      issuer: typeof obj.issuer === 'string' ? obj.issuer : 'Efa-Resto-Livro',
      isReset: Boolean(obj.is_reset),
    };
  } catch {
    return {ok: false, error: 'Impossible de démarrer la configuration Google Authenticator.'};
  }
}

export interface SaTotpConfirmResult {
  ok: boolean;
  revoked?: boolean;
  reason?: string;
  token?: string;
  recoveryCodes?: string[];
  isReset?: boolean;
  error?: string;
}

export async function confirmSuperAdminTotpEnroll(
  code: string,
  mfaSessionToken?: string | null
): Promise<SaTotpConfirmResult> {
  const cleanCode = (code || '').replace(/\D/g, '').slice(0, 6);
  if (cleanCode.length !== 6) {
    return {ok: false, revoked: false, reason: 'format', error: 'Saisissez un code à 6 chiffres.'};
  }
  try {
    const {data, error} = await supabase.rpc('sa_totp_confirm_enroll', {
      p_code: cleanCode,
      p_mfa_session_token: mfaSessionToken || null,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          revoked: false,
          reason: 'migration_missing',
          error: 'La migration SQL Google Authenticator est requise.',
        };
      }
      return {ok: false, revoked: false, error: 'Impossible de valider le code pour le moment.'};
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!obj.ok) {
      return {
        ok: false,
        revoked: Boolean(obj.revoked),
        reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        error:
          typeof obj.error === 'string' && obj.error.trim()
            ? obj.error.trim()
            : 'Code incorrect.',
      };
    }
    const token = typeof obj.mfa_session_token === 'string' ? obj.mfa_session_token : '';
    const recoveryCodes = Array.isArray(obj.recovery_codes)
      ? obj.recovery_codes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : [];
    if (!token || recoveryCodes.length !== 8) {
      return {ok: false, revoked: false, error: 'Activation incomplète. Veuillez réessayer.'};
    }
    storeSaMfaToken(token);
    return {
      ok: true,
      token,
      recoveryCodes,
      isReset: Boolean(obj.is_reset),
    };
  } catch {
    return {ok: false, revoked: false, error: 'Impossible de valider le code pour le moment.'};
  }
}

export interface SaMfaVerifyResult {
  ok: boolean;
  revoked?: boolean;
  reason?: string;
  token?: string;
  error?: string;
}

export async function verifySuperAdminTotpCode(code: string): Promise<SaMfaVerifyResult> {
  const cleanCode = (code || '').replace(/\D/g, '').slice(0, 6);
  if (cleanCode.length !== 6) {
    return {ok: false, revoked: false, reason: 'format', error: 'Saisissez un code à 6 chiffres.'};
  }
  try {
    const {data, error} = await supabase.rpc('sa_totp_verify_code', {
      p_code: cleanCode,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          revoked: false,
          reason: 'migration_missing',
          error: 'La migration SQL Google Authenticator est requise.',
        };
      }
      return {ok: false, revoked: false, error: 'Impossible de vérifier le code pour le moment.'};
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!obj.ok) {
      return {
        ok: false,
        revoked: Boolean(obj.revoked),
        reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        error:
          typeof obj.error === 'string' && obj.error.trim()
            ? obj.error.trim()
            : 'Code incorrect.',
      };
    }
    const token = typeof obj.mfa_session_token === 'string' ? obj.mfa_session_token : '';
    if (!token) {
      return {ok: false, revoked: false, error: 'Validation incomplète. Veuillez réessayer.'};
    }
    storeSaMfaToken(token);
    return {ok: true, token};
  } catch {
    return {ok: false, revoked: false, error: 'Impossible de vérifier le code pour le moment.'};
  }
}

export async function checkSuperAdminMfaSession(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const {data, error} = await supabase.rpc('sa_mfa_check_session', {
      p_session_token: token,
    });
    if (error) return false;
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    return Boolean(obj.valid);
  } catch {
    return false;
  }
}

export async function revokeSuperAdminMfaSession(token?: string | null): Promise<void> {
  const effectiveToken = token ?? readStoredSaMfaToken();
  clearStoredSaMfaToken();
  try {
    await supabase.rpc('sa_mfa_revoke_session', {
      p_session_token: effectiveToken || null,
    });
  } catch {
    // Ignore transient network errors on logout
  }
}

// ---------------------------------------------------------------------------
// 8 CODES DE SECOURS SUPER ADMIN (FORMAT XXXX-XXXX, SANS 0/O/1/I)
// ---------------------------------------------------------------------------

export const SA_RECOVERY_ALPHABET_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

export function formatRecoveryCodeInput(raw: string): string {
  const cleaned = (raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export function isValidRecoveryCodeFormat(code: string): boolean {
  const cleaned = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return SA_RECOVERY_ALPHABET_REGEX.test(cleaned);
}

export function buildRecoveryCodesText(codes: string[]): string {
  const dateStr = new Date().toLocaleString('fr-FR');
  const lines = [
    'EFA RESTO-LIVRO — CODES DE SECOURS SUPER ADMIN (GOOGLE AUTHENTICATOR)',
    `Date de génération : ${dateStr}`,
    '',
    'IMPORTANT :',
    '- Conservez ces 8 codes dans un endroit sûr (hors de cet appareil).',
    '- Chaque code ne peut être utilisé qu’une seule fois.',
    '- Ils ne seront plus jamais affichés dans le tableau de bord.',
    '- Régénérer 8 nouveaux codes ou réinitialiser Authenticator annule immédiatement les anciens.',
    '',
    ...codes.map((c, idx) => `${idx + 1}. ${c}`),
    '',
  ];
  return lines.join('\n');
}

export interface SaRecoveryStatusResult {
  ok: boolean;
  remaining: number;
  total: number;
  hasEverGenerated: boolean;
  migrationMissing?: boolean;
  error?: string;
}

export async function fetchRecoveryCodesStatus(
  mfaToken: string
): Promise<SaRecoveryStatusResult> {
  if (!mfaToken) {
    return {
      ok: false,
      remaining: 0,
      total: 8,
      hasEverGenerated: false,
      error: 'Session 2FA requise.',
    };
  }
  try {
    const {data, error} = await supabase.rpc('sa_recovery_get_status', {
      p_mfa_session_token: mfaToken,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          remaining: 0,
          total: 8,
          hasEverGenerated: false,
          migrationMissing: true,
        };
      }
      return {
        ok: false,
        remaining: 0,
        total: 8,
        hasEverGenerated: false,
        error: 'Impossible de charger le statut des codes de secours.',
      };
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const remainingRaw = Number(obj.remaining);
    const totalRaw = Number(obj.total);
    return {
      ok: Boolean(obj.ok),
      remaining: Number.isFinite(remainingRaw) ? Math.max(0, Math.floor(remainingRaw)) : 0,
      total: Number.isFinite(totalRaw) && totalRaw > 0 ? Math.floor(totalRaw) : 8,
      hasEverGenerated: Boolean(obj.has_ever_generated),
      migrationMissing: false,
    };
  } catch {
    return {
      ok: false,
      remaining: 0,
      total: 8,
      hasEverGenerated: false,
      error: 'Impossible de charger le statut des codes de secours.',
    };
  }
}

export interface SaRecoveryGenerateResult {
  ok: boolean;
  codes?: string[];
  remaining?: number;
  total?: number;
  reason?: string;
  error?: string;
}

export async function generateSuperAdminRecoveryCodes(
  mfaToken: string,
  isRegeneration: boolean
): Promise<SaRecoveryGenerateResult> {
  if (!mfaToken) {
    return {ok: false, error: 'Session 2FA requise.'};
  }
  try {
    const {data, error} = await supabase.rpc('sa_recovery_generate_codes', {
      p_mfa_session_token: mfaToken,
      p_is_regeneration: isRegeneration,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          reason: 'migration_missing',
          error: 'La migration SQL des codes de secours est requise.',
        };
      }
      return {ok: false, error: 'Impossible de générer les codes de secours.'};
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!obj.ok) {
      return {
        ok: false,
        reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        error:
          typeof obj.error === 'string' && obj.error.trim()
            ? obj.error.trim()
            : 'Impossible de générer les codes de secours.',
      };
    }
    const codes = Array.isArray(obj.codes)
      ? obj.codes.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : [];
    if (codes.length !== 8) {
      return {ok: false, error: 'Génération incomplète des codes de secours.'};
    }
    return {
      ok: true,
      codes,
      remaining: 8,
      total: 8,
    };
  } catch {
    return {ok: false, error: 'Impossible de générer les codes de secours.'};
  }
}

export async function verifySuperAdminRecoveryCode(code: string): Promise<SaMfaVerifyResult> {
  const formatted = formatRecoveryCodeInput(code);
  if (!isValidRecoveryCodeFormat(formatted)) {
    return {
      ok: false,
      revoked: false,
      reason: 'format',
      error: 'Saisissez un code de secours valide au format XXXX-XXXX.',
    };
  }
  try {
    const {data, error} = await supabase.rpc('sa_recovery_verify_code', {
      p_code: formatted,
    });
    if (error) {
      if (isMissingRpcError(error)) {
        return {
          ok: false,
          revoked: false,
          reason: 'migration_missing',
          error: 'La migration SQL des codes de secours est requise.',
        };
      }
      return {
        ok: false,
        revoked: false,
        error: 'Impossible de vérifier le code de secours pour le moment.',
      };
    }
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    if (!obj.ok) {
      return {
        ok: false,
        revoked: Boolean(obj.revoked),
        reason: typeof obj.reason === 'string' ? obj.reason : undefined,
        error:
          typeof obj.error === 'string' && obj.error.trim()
            ? obj.error.trim()
            : 'Code de secours incorrect.',
      };
    }
    const token = typeof obj.mfa_session_token === 'string' ? obj.mfa_session_token : '';
    if (!token) {
      return {ok: false, revoked: false, error: 'Validation incomplète. Veuillez réessayer.'};
    }
    storeSaMfaToken(token);
    return {ok: true, token};
  } catch {
    return {
      ok: false,
      revoked: false,
      error: 'Impossible de vérifier le code de secours pour le moment.',
    };
  }
}
