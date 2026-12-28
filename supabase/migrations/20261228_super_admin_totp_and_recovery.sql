-- ============================================================================
-- EFA RESTO-LIVRO — SÉCURITÉ ÉTAPE 2 (CORRIGÉE) : GOOGLE AUTHENTICATOR TOTP
--                                + 8 CODES DE SECOURS (SANS RESEND / SANS EMAIL)
-- ============================================================================
-- Migration IDEMPOTENTE et RELANÇABLE sans perte de données.
-- Remplace définitivement l'ancienne approche email Resend (abandonnée).
-- Ne nécessite :
--   - AUCUNE Edge Function
--   - AUCUNE clé RESEND_API_KEY
--   - AUCUN domaine email à vérifier
--   - AUCUNE clé service_role côté client
--
-- Prérequis : 20261228_super_admin_rate_limit.sql déjà déployé (inchangé).
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- 1. TABLES PROTÉGÉES (RLS DENY ALL + REVOKE TOTAL)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.super_admin_totp (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  secret_base32 text NOT NULL,
  pending_secret_base32 text,
  enabled_at timestamptz,
  last_used_step bigint,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Compatibilité si une table partielle existe déjà
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_totp' AND column_name = 'pending_secret_base32'
  ) THEN
    ALTER TABLE public.super_admin_totp ADD COLUMN pending_secret_base32 text;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_totp' AND column_name = 'last_used_step'
  ) THEN
    ALTER TABLE public.super_admin_totp ADD COLUMN last_used_step bigint;
  END IF;
END $$;

ALTER TABLE public.super_admin_totp ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sa_totp_deny_all" ON public.super_admin_totp;
CREATE POLICY "sa_totp_deny_all" ON public.super_admin_totp
  FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.super_admin_totp FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.super_admin_mfa_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  method text NOT NULL DEFAULT 'totp' CHECK (method IN ('totp', 'recovery_code')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_mfa_sessions' AND column_name = 'method'
  ) THEN
    ALTER TABLE public.super_admin_mfa_sessions ADD COLUMN method text NOT NULL DEFAULT 'totp';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sa_mfa_sessions_user_active
  ON public.super_admin_mfa_sessions(user_id, expires_at DESC);

ALTER TABLE public.super_admin_mfa_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sa_mfa_sessions_deny_all" ON public.super_admin_mfa_sessions;
CREATE POLICY "sa_mfa_sessions_deny_all" ON public.super_admin_mfa_sessions
  FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.super_admin_mfa_sessions FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.super_admin_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  salt text NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sa_recovery_codes_user_active
  ON public.super_admin_recovery_codes(user_id, created_at DESC);

ALTER TABLE public.super_admin_recovery_codes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sa_recovery_codes_deny_all" ON public.super_admin_recovery_codes;
CREATE POLICY "sa_recovery_codes_deny_all" ON public.super_admin_recovery_codes
  FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.super_admin_recovery_codes FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.super_admin_recovery_attempts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.super_admin_recovery_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sa_recovery_attempts_deny_all" ON public.super_admin_recovery_attempts;
CREATE POLICY "sa_recovery_attempts_deny_all" ON public.super_admin_recovery_attempts
  FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.super_admin_recovery_attempts FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. HELPERS INTERNES RFC 4648 (Base32) / RFC 6238 (TOTP SHA-1 6 chiffres)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_mfa_hash(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $$
  SELECT encode(extensions.digest(convert_to(COALESCE(p_value, ''), 'UTF8'), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.sa_base32_encode(p_bytes bytea)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  v_len integer := octet_length(p_bytes);
  v_idx integer := 0;
  v_buffer integer := 0;
  v_bits integer := 0;
  v_out text := '';
  v_val integer;
BEGIN
  IF v_len = 0 THEN
    RETURN '';
  END IF;

  WHILE v_idx < v_len LOOP
    v_buffer := (v_buffer << 8) | get_byte(p_bytes, v_idx);
    v_bits := v_bits + 8;
    v_idx := v_idx + 1;

    WHILE v_bits >= 5 LOOP
      v_bits := v_bits - 5;
      v_val := (v_buffer >> v_bits) & 31;
      v_out := v_out || substr(v_alphabet, v_val + 1, 1);
      v_buffer := CASE WHEN v_bits = 0 THEN 0 ELSE v_buffer & ((1 << v_bits) - 1) END;
    END LOOP;
  END LOOP;

  IF v_bits > 0 THEN
    v_val := (v_buffer << (5 - v_bits)) & 31;
    v_out := v_out || substr(v_alphabet, v_val + 1, 1);
  END IF;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_base32_decode(p_input text)
RETURNS bytea
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
DECLARE
  v_alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  v_clean text := regexp_replace(upper(COALESCE(p_input, '')), '[^A-Z2-7]', '', 'g');
  v_len integer := length(v_clean);
  v_i integer := 1;
  v_ch text;
  v_pos integer;
  v_buffer integer := 0;
  v_bits integer := 0;
  v_byte integer;
  v_hex text := '';
BEGIN
  IF v_len = 0 THEN
    RETURN ''::bytea;
  END IF;

  WHILE v_i <= v_len LOOP
    v_ch := substr(v_clean, v_i, 1);
    v_pos := strpos(v_alphabet, v_ch) - 1;
    IF v_pos >= 0 THEN
      v_buffer := (v_buffer << 5) | v_pos;
      v_bits := v_bits + 5;
      IF v_bits >= 8 THEN
        v_bits := v_bits - 8;
        v_byte := (v_buffer >> v_bits) & 255;
        v_hex := v_hex || lpad(to_hex(v_byte), 2, '0');
        v_buffer := CASE WHEN v_bits = 0 THEN 0 ELSE v_buffer & ((1 << v_bits) - 1) END;
      END IF;
    END IF;
    v_i := v_i + 1;
  END LOOP;

  IF v_hex = '' THEN
    RETURN ''::bytea;
  END IF;

  RETURN decode(v_hex, 'hex');
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_totp_code_for_step(
  p_secret_base32 text,
  p_step bigint
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v_key bytea := public.sa_base32_decode(p_secret_base32);
  v_counter bytea := decode(lpad(to_hex(p_step), 16, '0'), 'hex');
  v_hmac bytea;
  v_offset integer;
  v_bin integer;
BEGIN
  IF octet_length(v_key) = 0 THEN
    RAISE EXCEPTION 'Secret TOTP invalide';
  END IF;

  v_hmac := extensions.hmac(v_counter, v_key, 'sha1');
  v_offset := get_byte(v_hmac, 19) & 15;

  v_bin := ((get_byte(v_hmac, v_offset) & 127) << 24)
         | ((get_byte(v_hmac, v_offset + 1) & 255) << 16)
         | ((get_byte(v_hmac, v_offset + 2) & 255) << 8)
         | (get_byte(v_hmac, v_offset + 3) & 255);

  RETURN lpad((v_bin % 1000000)::text, 6, '0');
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_random_recovery_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea := extensions.gen_random_bytes(8);
  v_code text := '';
  v_i integer;
  v_idx integer;
BEGIN
  FOR v_i IN 0..7 LOOP
    v_idx := get_byte(v_bytes, v_i) % 32;
    v_code := v_code || substr(v_alphabet, v_idx + 1, 1);
  END LOOP;
  RETURN substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4);
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_issue_mfa_session(
  p_user_id uuid,
  p_method text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_token text := 'samfa:' || encode(extensions.gen_random_bytes(32), 'hex');
  v_hash text := public.sa_mfa_hash(v_token);
BEGIN
  INSERT INTO public.super_admin_mfa_sessions (user_id, token_hash, method, expires_at)
  VALUES (
    p_user_id,
    v_hash,
    CASE WHEN p_method = 'recovery_code' THEN 'recovery_code' ELSE 'totp' END,
    now() + interval '12 hours'
  );
  RETURN v_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_is_valid_mfa_session(
  p_user_id uuid,
  p_session_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(COALESCE(p_session_token, ''));
BEGIN
  IF p_user_id IS NULL OR v_clean = '' OR v_clean NOT LIKE 'samfa:%' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.super_admin_mfa_sessions s
    WHERE s.user_id = p_user_id
      AND s.token_hash = public.sa_mfa_hash(v_clean)
      AND s.revoked_at IS NULL
      AND s.expires_at > now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_internal_generate_recovery_codes(
  p_user_id uuid,
  p_is_regeneration boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_i integer;
  v_plain text;
  v_norm text;
  v_salt text;
  v_codes jsonb := '[]'::jsonb;
BEGIN
  UPDATE public.super_admin_recovery_codes
  SET revoked_at = now()
  WHERE user_id = p_user_id
    AND used_at IS NULL
    AND revoked_at IS NULL;

  DELETE FROM public.super_admin_recovery_attempts WHERE user_id = p_user_id;

  FOR v_i IN 1..8 LOOP
    v_plain := public.sa_random_recovery_code();
    v_norm := regexp_replace(upper(v_plain), '[^A-Z0-9]', '', 'g');
    v_salt := encode(extensions.gen_random_bytes(16), 'hex');

    INSERT INTO public.super_admin_recovery_codes (user_id, code_hash, salt)
    VALUES (
      p_user_id,
      public.sa_mfa_hash(v_salt || ':' || v_norm),
      v_salt
    );

    v_codes := v_codes || to_jsonb(v_plain);
  END LOOP;

  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    p_user_id::text,
    CASE WHEN p_is_regeneration THEN 'super_admin_recovery_codes_regenerated' ELSE 'super_admin_recovery_codes_generated' END,
    jsonb_build_object('count', 8, 'ip', public.get_request_client_ip())
  );

  RETURN v_codes;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. RPCs PUBLIQUES SUPER ADMIN (JWT + is_super_admin() STRICT)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_totp_get_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.super_admin_totp%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'enrolled', false, 'error', 'Accès refusé.');
  END IF;

  SELECT * INTO v_row FROM public.super_admin_totp WHERE user_id = v_uid LIMIT 1;

  RETURN jsonb_build_object(
    'ok', true,
    'enrolled', (FOUND AND v_row.enabled_at IS NOT NULL)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_totp_begin_enroll(
  p_mfa_session_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.super_admin_totp%ROWTYPE;
  v_is_reset boolean := false;
  v_secret text;
  v_issuer constant text := 'Efa-Resto-Livro';
  v_account constant text := 'Efa-Resto-Livro Super Admin';
  v_uri text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Accès refusé.');
  END IF;

  SELECT * INTO v_row FROM public.super_admin_totp WHERE user_id = v_uid FOR UPDATE;

  IF FOUND AND v_row.enabled_at IS NOT NULL THEN
    -- Un Authenticator déjà actif ne peut être réinitialisé QU'APRÈS 2FA vérifiée (TOTP ou code de secours)
    IF NOT public.sa_is_valid_mfa_session(v_uid, p_mfa_session_token) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'reason', 'mfa_required',
        'error', 'Double authentification requise pour réinitialiser Google Authenticator.'
      );
    END IF;
    v_is_reset := true;
  END IF;

  -- Génère un secret 160 bits (20 octets = 32 caractères Base32 RFC 4648)
  v_secret := public.sa_base32_encode(extensions.gen_random_bytes(20));

  IF NOT FOUND THEN
    INSERT INTO public.super_admin_totp (user_id, secret_base32, pending_secret_base32, enabled_at, failed_attempts)
    VALUES (v_uid, v_secret, v_secret, NULL, 0);
  ELSE
    -- Utilise pending_secret_base32 afin de ne jamais enfermer le Super Admin si la fenêtre est fermée avant confirmation
    UPDATE public.super_admin_totp
    SET pending_secret_base32 = v_secret,
        failed_attempts = 0,
        updated_at = now()
    WHERE user_id = v_uid;
  END IF;

  v_uri := 'otpauth://totp/' || replace(v_account, ' ', '%20')
         || '?secret=' || v_secret
         || '&issuer=' || replace(v_issuer, ' ', '%20')
         || '&algorithm=SHA1&digits=6&period=30';

  RETURN jsonb_build_object(
    'ok', true,
    'secret_base32', v_secret,
    'otpauth_uri', v_uri,
    'account_label', v_account,
    'issuer', v_issuer,
    'is_reset', v_is_reset
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_totp_confirm_enroll(
  p_code text,
  p_mfa_session_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean text := regexp_replace(COALESCE(p_code, ''), '\D', '', 'g');
  v_row public.super_admin_totp%ROWTYPE;
  v_candidate_secret text;
  v_is_reset boolean := false;
  v_now_step bigint := floor(extract(epoch from now()) / 30)::bigint;
  v_offset integer;
  v_expected text;
  v_matched_step bigint := NULL;
  v_new_attempts integer;
  v_token text;
  v_codes jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Accès refusé.');
  END IF;

  IF length(v_clean) <> 6 THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'reason', 'format', 'error', 'Saisissez un code à 6 chiffres.');
  END IF;

  SELECT * INTO v_row FROM public.super_admin_totp WHERE user_id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Configuration Authenticator introuvable. Recommencez.');
  END IF;

  IF v_row.enabled_at IS NOT NULL THEN
    IF NOT public.sa_is_valid_mfa_session(v_uid, p_mfa_session_token) THEN
      RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Session 2FA requise pour confirmer la réinitialisation.');
    END IF;
    v_is_reset := true;
    v_candidate_secret := v_row.pending_secret_base32;
  ELSE
    v_candidate_secret := COALESCE(NULLIF(v_row.pending_secret_base32, ''), v_row.secret_base32);
  END IF;

  IF v_candidate_secret IS NULL OR length(v_candidate_secret) < 16 THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Aucun QR code en attente de confirmation.');
  END IF;

  -- Fenêtre RFC 6238 standard (±1 pas de 30s)
  FOR v_offset IN -1..1 LOOP
    v_expected := public.sa_totp_code_for_step(v_candidate_secret, v_now_step + v_offset);
    IF public.sa_mfa_hash(v_expected) = public.sa_mfa_hash(v_clean) THEN
      v_matched_step := v_now_step + v_offset;
      EXIT;
    END IF;
  END LOOP;

  IF v_matched_step IS NULL THEN
    v_new_attempts := v_row.failed_attempts + 1;
    IF v_new_attempts >= v_row.max_attempts THEN
      UPDATE public.super_admin_totp
      SET failed_attempts = 0,
          pending_secret_base32 = CASE WHEN enabled_at IS NOT NULL THEN NULL ELSE pending_secret_base32 END,
          updated_at = now()
      WHERE user_id = v_uid;

      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NULL,
        v_uid::text,
        'super_admin_totp_max_attempts',
        jsonb_build_object('phase', 'enroll', 'ip', public.get_request_client_ip())
      );

      RETURN jsonb_build_object(
        'ok', false,
        'revoked', true,
        'reason', 'max_attempts',
        'error', 'Trop de codes incorrects. Veuillez recommencer.'
      );
    END IF;

    UPDATE public.super_admin_totp
    SET failed_attempts = v_new_attempts, updated_at = now()
    WHERE user_id = v_uid;

    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      NULL,
      v_uid::text,
      'super_admin_totp_failed',
      jsonb_build_object('phase', 'enroll', 'attempt', v_new_attempts, 'ip', public.get_request_client_ip())
    );

    RETURN jsonb_build_object(
      'ok', false,
      'revoked', false,
      'reason', 'invalid',
      'error', 'Code incorrect. Vérifiez l’heure de votre téléphone et le code affiché dans Google Authenticator.'
    );
  END IF;

  -- Activation confirmée !
  UPDATE public.super_admin_totp
  SET secret_base32 = v_candidate_secret,
      pending_secret_base32 = NULL,
      enabled_at = now(),
      last_used_step = v_matched_step,
      failed_attempts = 0,
      updated_at = now()
  WHERE user_id = v_uid;

  IF v_is_reset THEN
    UPDATE public.super_admin_mfa_sessions
    SET revoked_at = now()
    WHERE user_id = v_uid AND revoked_at IS NULL;
  END IF;

  v_token := public.sa_issue_mfa_session(v_uid, 'totp');

  -- Génère (ou régénère) automatiquement les 8 codes de secours à usage unique
  v_codes := public.sa_internal_generate_recovery_codes(v_uid, v_is_reset);

  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    v_uid::text,
    CASE WHEN v_is_reset THEN 'super_admin_totp_reset' ELSE 'super_admin_totp_enrolled' END,
    jsonb_build_object('ip', public.get_request_client_ip())
  );

  RETURN jsonb_build_object(
    'ok', true,
    'mfa_session_token', v_token,
    'recovery_codes', v_codes,
    'is_reset', v_is_reset
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_totp_verify_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean text := regexp_replace(COALESCE(p_code, ''), '\D', '', 'g');
  v_row public.super_admin_totp%ROWTYPE;
  v_now_step bigint := floor(extract(epoch from now()) / 30)::bigint;
  v_offset integer;
  v_expected text;
  v_matched_step bigint := NULL;
  v_new_attempts integer;
  v_token text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Accès refusé.');
  END IF;

  IF length(v_clean) <> 6 THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'reason', 'format', 'error', 'Saisissez un code à 6 chiffres.');
  END IF;

  SELECT * INTO v_row FROM public.super_admin_totp WHERE user_id = v_uid FOR UPDATE;
  IF NOT FOUND OR v_row.enabled_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'reason', 'not_enrolled', 'error', 'Google Authenticator n’est pas encore configuré.');
  END IF;

  FOR v_offset IN -1..1 LOOP
    v_expected := public.sa_totp_code_for_step(v_row.secret_base32, v_now_step + v_offset);
    IF public.sa_mfa_hash(v_expected) = public.sa_mfa_hash(v_clean) THEN
      v_matched_step := v_now_step + v_offset;
      EXIT;
    END IF;
  END LOOP;

  -- Anti-rejeu strict : un même code TOTP (ou plus ancien) ne peut jamais être réutilisé
  IF v_matched_step IS NOT NULL AND v_row.last_used_step IS NOT NULL AND v_matched_step <= v_row.last_used_step THEN
    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      NULL,
      v_uid::text,
      'super_admin_totp_replayed',
      jsonb_build_object('ip', public.get_request_client_ip())
    );
    RETURN jsonb_build_object(
      'ok', false,
      'revoked', false,
      'reason', 'replayed',
      'error', 'Ce code vient déjà d’être utilisé. Attendez le prochain code dans Google Authenticator.'
    );
  END IF;

  IF v_matched_step IS NULL THEN
    v_new_attempts := v_row.failed_attempts + 1;
    IF v_new_attempts >= v_row.max_attempts THEN
      UPDATE public.super_admin_totp
      SET failed_attempts = 0, updated_at = now()
      WHERE user_id = v_uid;

      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NULL,
        v_uid::text,
        'super_admin_totp_max_attempts',
        jsonb_build_object('phase', 'login', 'ip', public.get_request_client_ip())
      );

      RETURN jsonb_build_object(
        'ok', false,
        'revoked', true,
        'reason', 'max_attempts',
        'error', 'Trop de codes incorrects. Veuillez vous reconnecter.'
      );
    END IF;

    UPDATE public.super_admin_totp
    SET failed_attempts = v_new_attempts, updated_at = now()
    WHERE user_id = v_uid;

    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      NULL,
      v_uid::text,
      'super_admin_totp_failed',
      jsonb_build_object('phase', 'login', 'attempt', v_new_attempts, 'ip', public.get_request_client_ip())
    );

    RETURN jsonb_build_object(
      'ok', false,
      'revoked', false,
      'reason', 'invalid',
      'error', 'Code incorrect. Réessayez avec le code actuel de Google Authenticator.'
    );
  END IF;

  UPDATE public.super_admin_totp
  SET last_used_step = v_matched_step,
      failed_attempts = 0,
      updated_at = now()
  WHERE user_id = v_uid;

  DELETE FROM public.super_admin_recovery_attempts WHERE user_id = v_uid;

  v_token := public.sa_issue_mfa_session(v_uid, 'totp');

  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    v_uid::text,
    'super_admin_totp_verified',
    jsonb_build_object('ip', public.get_request_client_ip())
  );

  RETURN jsonb_build_object('ok', true, 'mfa_session_token', v_token);
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_mfa_check_session(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('valid', false);
  END IF;
  RETURN jsonb_build_object('valid', public.sa_is_valid_mfa_session(v_uid, p_session_token));
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_mfa_revoke_session(p_session_token text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean text := trim(COALESCE(p_session_token, ''));
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN;
  END IF;

  IF v_clean LIKE 'samfa:%' THEN
    UPDATE public.super_admin_mfa_sessions
    SET revoked_at = now()
    WHERE user_id = v_uid
      AND token_hash = public.sa_mfa_hash(v_clean)
      AND revoked_at IS NULL;
  END IF;

  -- Nettoie tout secret temporaire de réinitialisation non confirmé
  UPDATE public.super_admin_totp
  SET pending_secret_base32 = NULL,
      failed_attempts = 0
  WHERE user_id = v_uid AND enabled_at IS NOT NULL;

  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    v_uid::text,
    'super_admin_mfa_session_revoked',
    jsonb_build_object('ip', public.get_request_client_ip())
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_recovery_get_status(p_mfa_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_remaining integer := 0;
  v_total_ever integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Accès refusé.');
  END IF;

  IF NOT public.sa_is_valid_mfa_session(v_uid, p_mfa_session_token) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Session 2FA invalide.');
  END IF;

  SELECT
    count(*) FILTER (WHERE used_at IS NULL AND revoked_at IS NULL),
    count(*)
  INTO v_remaining, v_total_ever
  FROM public.super_admin_recovery_codes
  WHERE user_id = v_uid;

  RETURN jsonb_build_object(
    'ok', true,
    'remaining', COALESCE(v_remaining, 0),
    'total', 8,
    'has_ever_generated', COALESCE(v_total_ever, 0) > 0
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_recovery_generate_codes(
  p_mfa_session_token text,
  p_is_regeneration boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_codes jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Accès refusé.');
  END IF;

  IF NOT public.sa_is_valid_mfa_session(v_uid, p_mfa_session_token) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'mfa_required', 'error', 'Session 2FA invalide.');
  END IF;

  v_codes := public.sa_internal_generate_recovery_codes(v_uid, COALESCE(p_is_regeneration, false));

  RETURN jsonb_build_object(
    'ok', true,
    'codes', v_codes,
    'remaining', 8,
    'total', 8
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sa_recovery_verify_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_norm text := regexp_replace(upper(COALESCE(p_code, '')), '[^A-Z0-9]', '', 'g');
  v_att public.super_admin_recovery_attempts%ROWTYPE;
  v_match_id uuid := NULL;
  v_new_attempts integer;
  v_token text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RETURN jsonb_build_object('ok', false, 'revoked', false, 'error', 'Accès refusé.');
  END IF;

  IF v_norm !~ '^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'revoked', false,
      'reason', 'format',
      'error', 'Saisissez un code de secours valide au format XXXX-XXXX.'
    );
  END IF;

  INSERT INTO public.super_admin_recovery_attempts (user_id, failed_attempts, max_attempts)
  VALUES (v_uid, 0, 5)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_att FROM public.super_admin_recovery_attempts WHERE user_id = v_uid FOR UPDATE;

  SELECT rc.id INTO v_match_id
  FROM public.super_admin_recovery_codes rc
  WHERE rc.user_id = v_uid
    AND rc.used_at IS NULL
    AND rc.revoked_at IS NULL
    AND rc.code_hash = public.sa_mfa_hash(rc.salt || ':' || v_norm)
  LIMIT 1
  FOR UPDATE;

  IF v_match_id IS NULL THEN
    v_new_attempts := v_att.failed_attempts + 1;
    IF v_new_attempts >= v_att.max_attempts THEN
      UPDATE public.super_admin_recovery_attempts
      SET failed_attempts = 0, updated_at = now()
      WHERE user_id = v_uid;

      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NULL,
        v_uid::text,
        'super_admin_recovery_code_max_attempts',
        jsonb_build_object('ip', public.get_request_client_ip())
      );

      RETURN jsonb_build_object(
        'ok', false,
        'revoked', true,
        'reason', 'max_attempts',
        'error', 'Trop de codes de secours incorrects. Veuillez vous reconnecter.'
      );
    END IF;

    UPDATE public.super_admin_recovery_attempts
    SET failed_attempts = v_new_attempts, updated_at = now()
    WHERE user_id = v_uid;

    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      NULL,
      v_uid::text,
      'super_admin_recovery_code_failed',
      jsonb_build_object('attempt', v_new_attempts, 'ip', public.get_request_client_ip())
    );

    RETURN jsonb_build_object(
      'ok', false,
      'revoked', false,
      'reason', 'invalid',
      'error', 'Code de secours incorrect ou déjà utilisé.'
    );
  END IF;

  -- Usage unique garanti (transaction verrouillée FOR UPDATE)
  UPDATE public.super_admin_recovery_codes
  SET used_at = now()
  WHERE id = v_match_id;

  DELETE FROM public.super_admin_recovery_attempts WHERE user_id = v_uid;

  UPDATE public.super_admin_totp
  SET failed_attempts = 0, updated_at = now()
  WHERE user_id = v_uid;

  v_token := public.sa_issue_mfa_session(v_uid, 'recovery_code');

  -- Aucune valeur de code ni compteur restant retourné à la page de connexion
  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    v_uid::text,
    'super_admin_recovery_code_used',
    jsonb_build_object('ip', public.get_request_client_ip())
  );

  RETURN jsonb_build_object('ok', true, 'mfa_session_token', v_token);
END;
$$;

-- Préserve la signature RETURNS TABLE de l'Étape 1 Rate Limit et évite ERROR 42P13
-- si une version précédente (RETURNS jsonb ou RETURNS TABLE) existe déjà.
DROP FUNCTION IF EXISTS public.sa_get_security_logs(integer);
CREATE OR REPLACE FUNCTION public.sa_get_security_logs(p_limit integer DEFAULT 50)
RETURNS TABLE (
  id uuid,
  actor text,
  action text,
  detail jsonb,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_safe_limit integer := LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé';
  END IF;

  RETURN QUERY
  SELECT l.id, l.actor, l.action, l.detail, l.created_at
  FROM public.security_audit_logs l
  WHERE l.action LIKE 'super_admin_%'
  ORDER BY l.created_at DESC
  LIMIT v_safe_limit;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. PERMISSIONS STRICTES
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.sa_mfa_hash(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_base32_encode(bytea) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_base32_decode(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_totp_code_for_step(text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_random_recovery_code() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_issue_mfa_session(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_is_valid_mfa_session(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_internal_generate_recovery_codes(uuid, boolean) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.sa_totp_get_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_totp_get_status() TO authenticated;

REVOKE ALL ON FUNCTION public.sa_totp_begin_enroll(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_totp_begin_enroll(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_totp_confirm_enroll(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_totp_confirm_enroll(text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_totp_verify_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_totp_verify_code(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_mfa_check_session(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_mfa_check_session(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_mfa_revoke_session(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_mfa_revoke_session(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_recovery_get_status(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_recovery_get_status(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_recovery_generate_codes(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_recovery_generate_codes(text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_recovery_verify_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_recovery_verify_code(text) TO authenticated;

REVOKE ALL ON FUNCTION public.sa_get_security_logs(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_get_security_logs(integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- 5. PROCÉDURE D'URGENCE (PROPRIÉTAIRE SUPABASE UNIQUEMENT)
--    Si le téléphone ET les 8 codes de secours sont perdus :
--    exécuter ce bloc dans Supabase SQL Editor (remplacer l'email Super Admin).
--    Aucun code maître, aucune porte dérobée dans l'application.
-- ============================================================================
/*
DELETE FROM public.super_admin_mfa_sessions
WHERE user_id = (SELECT id FROM auth.users WHERE lower(email) = lower('VOTRE_EMAIL_SUPER_ADMIN'));

DELETE FROM public.super_admin_recovery_codes
WHERE user_id = (SELECT id FROM auth.users WHERE lower(email) = lower('VOTRE_EMAIL_SUPER_ADMIN'));

DELETE FROM public.super_admin_recovery_attempts
WHERE user_id = (SELECT id FROM auth.users WHERE lower(email) = lower('VOTRE_EMAIL_SUPER_ADMIN'));

DELETE FROM public.super_admin_totp
WHERE user_id = (SELECT id FROM auth.users WHERE lower(email) = lower('VOTRE_EMAIL_SUPER_ADMIN'));
-- À la prochaine connexion, un nouveau QR code Google Authenticator + 8 nouveaux codes seront générés.
*/
