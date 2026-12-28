-- ============================================================================
-- EFA RESTO-LIVRO — SÉCURITÉ ÉTAPE 1 : RATE LIMIT + ANTI BRUTE FORCE
-- CONNEXION SUPER ADMIN DASHBOARD UNIQUEMENT
-- ============================================================================
-- IMPORTANT :
--   1. Migration SÛRE et IDEMPOTENTE (peut être ré-exécutée sans erreur).
--   2. Ne supprime AUCUNE donnée client existante.
--   3. Ne modifie PAS la connexion des clients (Patron, Gérant, Serveur,
--      Caissier, Cuisinier, Barman, Livreur, Réceptionniste, Ménage).
--   4. Ne modifie PAS le mot de passe Super Admin ni les sessions en cours.
--
-- STOCKAGE CÔTÉ SERVEUR :
--   - Table : public.super_admin_login_attempts (RLS strict : deny all aux clients)
--   - Journal : public.security_audit_logs (lecture réservée au Super Admin)
--   - Fonctions RPC SECURITY DEFINER :
--       * public.sa_login_check(p_email text)
--       * public.sa_login_record_failure(p_email text)
--       * public.sa_login_record_success()
--       * public.sa_get_security_logs(p_limit integer)
--
-- ORDRE DE DÉPLOIEMENT :
--   1. Exécuter CE fichier SQL en premier dans Supabase SQL Editor.
--   2. Déployer ensuite le code frontend mis à jour.
--
-- PROCÉDURE DE DÉBLOCAGE D'URGENCE (si le vrai Super Admin est bloqué) :
--   Dans Supabase SQL Editor (accès administrateur projet) :
--     DELETE FROM public.super_admin_login_attempts;
--   Pour ne débloquer qu'un seul email précis :
--     DELETE FROM public.super_admin_login_attempts
--     WHERE bucket_key = 'sa:acct:' || encode(
--       extensions.digest(convert_to(lower(trim('EMAIL_SA')), 'UTF8'), 'sha256'),
--       'hex'
--     );
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- 1. TABLE DE SUIVI DES TENTATIVES SUPER ADMIN (100% CÔTÉ SERVEUR)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.super_admin_login_attempts (
  bucket_key text PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('account', 'ip')),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  lockout_level integer NOT NULL DEFAULT 0 CHECK (lockout_level >= 0),
  last_failed_at timestamptz,
  blocked_until timestamptz,
  last_blocked_log_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Vérification idempotente des colonnes au cas où la table existait déjà
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'scope'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN scope text NOT NULL DEFAULT 'account';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'lockout_level'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN lockout_level integer NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'last_failed_at'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN last_failed_at timestamptz;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'blocked_until'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN blocked_until timestamptz;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'last_blocked_log_at'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN last_blocked_log_at timestamptz;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'super_admin_login_attempts' AND column_name = 'updated_at'
  ) THEN
    ALTER TABLE public.super_admin_login_attempts ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sa_login_attempts_blocked_until
  ON public.super_admin_login_attempts(blocked_until);

-- RLS STRICT : aucun client (anon, patron, serveur, caissier, etc.) ni même lecture directe
ALTER TABLE public.super_admin_login_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sa_login_attempts_deny_all" ON public.super_admin_login_attempts;
CREATE POLICY "sa_login_attempts_deny_all" ON public.super_admin_login_attempts
  FOR ALL USING (false) WITH CHECK (false);

REVOKE ALL ON TABLE public.super_admin_login_attempts FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. JOURNAL DE SÉCURITÉ (public.security_audit_logs — réutilisation sûre)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid REFERENCES public.etablissements(id) ON DELETE CASCADE,
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_action_created
  ON public.security_audit_logs(action, created_at DESC);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "security_audit_logs_select_sa" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_select_sa" ON public.security_audit_logs
  FOR SELECT USING (public.is_super_admin());

DROP POLICY IF EXISTS "security_audit_logs_no_direct_write" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_no_direct_write" ON public.security_audit_logs
  FOR INSERT WITH CHECK (false);

DROP POLICY IF EXISTS "security_audit_logs_no_direct_update" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_no_direct_update" ON public.security_audit_logs
  FOR UPDATE USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS "security_audit_logs_no_direct_delete" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_no_direct_delete" ON public.security_audit_logs
  FOR DELETE USING (false);

-- ----------------------------------------------------------------------------
-- 3. UTILITAIRE INTERNE : EXTRACTION SÛRE DE L'IP CLIENT (PostgREST headers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_request_client_ip()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_headers_raw text;
  v_headers jsonb;
  v_ip text;
BEGIN
  v_headers_raw := current_setting('request.headers', true);
  IF v_headers_raw IS NULL OR trim(v_headers_raw) = '' THEN
    RETURN 'unknown';
  END IF;

  v_headers := v_headers_raw::jsonb;
  v_ip := COALESCE(
    NULLIF(trim(v_headers->>'cf-connecting-ip'), ''),
    NULLIF(trim(split_part(COALESCE(v_headers->>'x-forwarded-for', ''), ',', 1)), ''),
    NULLIF(trim(v_headers->>'x-real-ip'), '')
  );

  IF v_ip IS NULL OR v_ip = '' THEN
    RETURN 'unknown';
  END IF;

  -- Ne garder que les caractères valides d'une IPv4 / IPv6
  v_ip := LEFT(regexp_replace(v_ip, '[^0-9a-fA-F:\.]', '', 'g'), 64);
  IF v_ip = '' THEN
    RETURN 'unknown';
  END IF;

  RETURN v_ip;
EXCEPTION WHEN OTHERS THEN
  RETURN 'unknown';
END;
$$;

-- Helper interne : hash SHA-256 pour ne pas exposer de clés en clair
CREATE OR REPLACE FUNCTION public.sa_bucket_hash(p_prefix text, p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT p_prefix || ':' || encode(
    extensions.digest(convert_to(lower(trim(COALESCE(p_value, ''))), 'UTF8'), 'sha256'),
    'hex'
  );
$$;

-- Helper interne : assainir l'email dans le journal d'audit (évite d'enregistrer un mot de passe tapé par erreur dans le champ email)
CREATE OR REPLACE FUNCTION public.sa_sanitize_actor_email(p_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN COALESCE(trim(p_email), '') = '' THEN 'inconnu'
    WHEN position('@' IN trim(p_email)) = 0 THEN 'identifiant_invalide'
    ELSE LEFT(regexp_replace(lower(trim(p_email)), '[[:cntrl:]]', '', 'g'), 120)
  END;
$$;

REVOKE ALL ON FUNCTION public.get_request_client_ip() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_bucket_hash(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_sanitize_actor_email(text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. RPC : VÉRIFIER SI LA CONNEXION SUPER ADMIN EST AUTORISÉE OU BLOQUÉE
-- ----------------------------------------------------------------------------
-- Appelée AVANT supabase.auth.signInWithPassword.
-- Refuse même le bon mot de passe pendant la période de blocage.
-- Ne révèle jamais si l'email existe ou non.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_login_check(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_ip text := public.get_request_client_ip();
  v_acct_key text := public.sa_bucket_hash('sa:acct', v_email);
  v_ip_key text := CASE WHEN v_ip <> 'unknown' THEN public.sa_bucket_hash('sa:ip', v_ip) ELSE NULL END;
  v_max_blocked_until timestamptz := NULL;
  v_acct_blocked timestamptz := NULL;
  v_ip_blocked timestamptz := NULL;
  v_retry_sec integer := 0;
  v_retry_min integer := 0;
  v_should_log_blocked boolean := false;
BEGIN
  IF v_email <> '' THEN
    SELECT blocked_until INTO v_acct_blocked
    FROM public.super_admin_login_attempts
    WHERE bucket_key = v_acct_key
    LIMIT 1;
  END IF;

  IF v_ip_key IS NOT NULL THEN
    SELECT blocked_until INTO v_ip_blocked
    FROM public.super_admin_login_attempts
    WHERE bucket_key = v_ip_key
    LIMIT 1;
  END IF;

  IF v_acct_blocked IS NOT NULL AND v_acct_blocked > now() THEN
    v_max_blocked_until := v_acct_blocked;
  END IF;

  IF v_ip_blocked IS NOT NULL AND v_ip_blocked > now() THEN
    IF v_max_blocked_until IS NULL OR v_ip_blocked > v_max_blocked_until THEN
      v_max_blocked_until := v_ip_blocked;
    END IF;
  END IF;

  IF v_max_blocked_until IS NOT NULL THEN
    v_retry_sec := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_max_blocked_until - now())))::integer);
    v_retry_min := GREATEST(1, CEIL(v_retry_sec / 60.0)::integer);

    -- Limiter le bruit dans le journal (au plus 1 entrée "blocked" / min / bucket)
    IF v_email <> '' THEN
      UPDATE public.super_admin_login_attempts
      SET last_blocked_log_at = now(), updated_at = now()
      WHERE bucket_key = v_acct_key
        AND blocked_until > now()
        AND (last_blocked_log_at IS NULL OR last_blocked_log_at < now() - interval '60 seconds')
      RETURNING true INTO v_should_log_blocked;
    END IF;

    IF NOT COALESCE(v_should_log_blocked, false) AND v_ip_key IS NOT NULL THEN
      UPDATE public.super_admin_login_attempts
      SET last_blocked_log_at = now(), updated_at = now()
      WHERE bucket_key = v_ip_key
        AND blocked_until > now()
        AND (last_blocked_log_at IS NULL OR last_blocked_log_at < now() - interval '60 seconds')
      RETURNING true INTO v_should_log_blocked;
    END IF;

    IF COALESCE(v_should_log_blocked, false) THEN
      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NULL,
        public.sa_sanitize_actor_email(v_email),
        'super_admin_login_blocked',
        jsonb_build_object(
          'ip', CASE WHEN v_ip = 'unknown' THEN NULL ELSE v_ip END,
          'retry_after_minutes', v_retry_min
        )
      );
    END IF;

    RETURN jsonb_build_object(
      'allowed', false,
      'locked', true,
      'retry_after_seconds', v_retry_sec,
      'retry_after_minutes', v_retry_min
    );
  END IF;

  RETURN jsonb_build_object(
    'allowed', true,
    'locked', false,
    'retry_after_seconds', 0,
    'retry_after_minutes', 0
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. RPC INTERNE : INCRÉMENTER UN BUCKET DE MANIÈRE ATOMIQUE (FOR UPDATE)
-- ----------------------------------------------------------------------------
-- Progression sûre (sans blocage définitif automatique) :
--   - Cycle 1 (level 0) : 5 échecs consécutifs -> blocage 5 min  (level 1)
--   - Cycle 2 (level 1) : 3 nouveaux échecs    -> blocage 15 min (level 2)
--   - Cycle 3+(level 2+): 3 nouveaux échecs    -> blocage 30 min (level 3 max)
--   - Décroissance auto : après 24h sans échec, compteurs remis à zéro.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_bump_attempt_bucket(
  p_bucket_key text,
  p_scope text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.super_admin_login_attempts%ROWTYPE;
  v_attempts integer;
  v_level integer;
  v_threshold integer;
  v_lock_minutes integer := 0;
  v_blocked_until timestamptz := NULL;
  v_retry_sec integer := 0;
BEGIN
  INSERT INTO public.super_admin_login_attempts (bucket_key, scope, failed_attempts, lockout_level, updated_at)
  VALUES (p_bucket_key, p_scope, 0, 0, now())
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_row
  FROM public.super_admin_login_attempts
  WHERE bucket_key = p_bucket_key
  FOR UPDATE;

  -- Si déjà bloqué, ne pas rallonger artificiellement la durée pendant le blocage
  IF v_row.blocked_until IS NOT NULL AND v_row.blocked_until > now() THEN
    v_retry_sec := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.blocked_until - now())))::integer);
    RETURN jsonb_build_object(
      'locked', true,
      'newly_locked', false,
      'lock_minutes', 0,
      'retry_after_seconds', v_retry_sec,
      'retry_after_minutes', GREATEST(1, CEIL(v_retry_sec / 60.0)::integer),
      'attempts', v_row.failed_attempts
    );
  END IF;

  -- Décroissance automatique après 24h sans échec
  IF v_row.last_failed_at IS NULL OR v_row.last_failed_at < now() - interval '24 hours' THEN
    v_attempts := 1;
    v_level := 0;
  ELSE
    v_attempts := v_row.failed_attempts + 1;
    v_level := v_row.lockout_level;
  END IF;

  -- Seuil : 5 échecs pour le 1er blocage (5 min), 3 ensuite (15 min, puis 30 min max)
  v_threshold := CASE WHEN v_level = 0 THEN 5 ELSE 3 END;

  IF v_attempts >= v_threshold THEN
    IF v_level = 0 THEN
      v_lock_minutes := 5;
      v_level := 1;
    ELSIF v_level = 1 THEN
      v_lock_minutes := 15;
      v_level := 2;
    ELSE
      v_lock_minutes := 30;
      v_level := 3;
    END IF;

    v_blocked_until := now() + make_interval(mins => v_lock_minutes);
    v_attempts := 0;
    v_retry_sec := v_lock_minutes * 60;

    UPDATE public.super_admin_login_attempts
    SET failed_attempts = v_attempts,
        lockout_level = v_level,
        last_failed_at = now(),
        blocked_until = v_blocked_until,
        last_blocked_log_at = now(),
        updated_at = now()
    WHERE bucket_key = p_bucket_key;

    RETURN jsonb_build_object(
      'locked', true,
      'newly_locked', true,
      'lock_minutes', v_lock_minutes,
      'retry_after_seconds', v_retry_sec,
      'retry_after_minutes', v_lock_minutes,
      'attempts', v_threshold
    );
  END IF;

  UPDATE public.super_admin_login_attempts
  SET failed_attempts = v_attempts,
      lockout_level = v_level,
      last_failed_at = now(),
      blocked_until = NULL,
      updated_at = now()
  WHERE bucket_key = p_bucket_key;

  RETURN jsonb_build_object(
    'locked', false,
    'newly_locked', false,
    'lock_minutes', 0,
    'retry_after_seconds', 0,
    'retry_after_minutes', 0,
    'attempts', v_attempts
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sa_bump_attempt_bucket(text, text) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 6. RPC : ENREGISTRER UN ÉCHEC DE CONNEXION SUPER ADMIN (SANS MOT DE PASSE)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_login_record_failure(p_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_ip text := public.get_request_client_ip();
  v_acct_res jsonb := jsonb_build_object('locked', false, 'newly_locked', false, 'lock_minutes', 0, 'retry_after_seconds', 0, 'retry_after_minutes', 0, 'attempts', 0);
  v_ip_res jsonb := jsonb_build_object('locked', false, 'newly_locked', false, 'lock_minutes', 0, 'retry_after_seconds', 0, 'retry_after_minutes', 0, 'attempts', 0);
  v_locked boolean := false;
  v_newly_locked boolean := false;
  v_lock_minutes integer := 0;
  v_retry_sec integer := 0;
  v_retry_min integer := 0;
  v_ip_json jsonb := CASE WHEN v_ip = 'unknown' THEN NULL ELSE to_jsonb(v_ip) END;
BEGIN
  IF v_email <> '' THEN
    v_acct_res := public.sa_bump_attempt_bucket(public.sa_bucket_hash('sa:acct', v_email), 'account');
  END IF;

  IF v_ip <> 'unknown' THEN
    v_ip_res := public.sa_bump_attempt_bucket(public.sa_bucket_hash('sa:ip', v_ip), 'ip');
  END IF;

  v_locked := COALESCE((v_acct_res->>'locked')::boolean, false)
           OR COALESCE((v_ip_res->>'locked')::boolean, false);
  v_newly_locked := COALESCE((v_acct_res->>'newly_locked')::boolean, false)
                 OR COALESCE((v_ip_res->>'newly_locked')::boolean, false);
  v_lock_minutes := GREATEST(
    COALESCE((v_acct_res->>'lock_minutes')::integer, 0),
    COALESCE((v_ip_res->>'lock_minutes')::integer, 0)
  );
  v_retry_sec := GREATEST(
    COALESCE((v_acct_res->>'retry_after_seconds')::integer, 0),
    COALESCE((v_ip_res->>'retry_after_seconds')::integer, 0)
  );
  v_retry_min := GREATEST(
    COALESCE((v_acct_res->>'retry_after_minutes')::integer, 0),
    COALESCE((v_ip_res->>'retry_after_minutes')::integer, 0)
  );

  -- Enregistrer la tentative échouée (JAMAIS le mot de passe)
  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    public.sa_sanitize_actor_email(v_email),
    'super_admin_login_failed',
    jsonb_build_object(
      'ip', v_ip_json,
      'locked', v_locked
    )
  );

  -- Enregistrer explicitement le déclenchement du blocage et sa durée
  IF v_newly_locked THEN
    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      NULL,
      public.sa_sanitize_actor_email(v_email),
      'super_admin_login_locked',
      jsonb_build_object(
        'ip', v_ip_json,
        'duration_minutes', v_lock_minutes
      )
    );
  END IF;

  -- Ne pas exposer le nombre exact de tentatives ni si l'email existe
  RETURN jsonb_build_object(
    'allowed', NOT v_locked,
    'locked', v_locked,
    'retry_after_seconds', v_retry_sec,
    'retry_after_minutes', v_retry_min
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC : CONNEXION SUPER ADMIN RÉUSSIE -> RESET COMPTEUR + JOURNAL
-- ----------------------------------------------------------------------------
-- STRICTEMENT réservée à un utilisateur authentifié ayant le rôle super_admin.
-- Impossible à appeler par anon, patron, gérant ou employé pour reset le compteur.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sa_login_record_success()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_ip text := public.get_request_client_ip();
BEGIN
  IF v_uid IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé';
  END IF;

  SELECT lower(trim(email)) INTO v_email
  FROM auth.users
  WHERE id = v_uid
  LIMIT 1;

  IF COALESCE(v_email, '') <> '' THEN
    DELETE FROM public.super_admin_login_attempts
    WHERE bucket_key = public.sa_bucket_hash('sa:acct', v_email);
  END IF;

  IF v_ip <> 'unknown' THEN
    DELETE FROM public.super_admin_login_attempts
    WHERE bucket_key = public.sa_bucket_hash('sa:ip', v_ip);
  END IF;

  INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
  VALUES (
    NULL,
    public.sa_sanitize_actor_email(v_email),
    'super_admin_login_success',
    jsonb_build_object(
      'ip', CASE WHEN v_ip = 'unknown' THEN NULL ELSE v_ip END
    )
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. RPC : LIRE LE JOURNAL DE SÉCURITÉ SUPER ADMIN (SUPER ADMIN UNIQUEMENT)
-- ----------------------------------------------------------------------------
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
  v_limit integer := LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé';
  END IF;

  RETURN QUERY
  SELECT l.id, l.actor, l.action, l.detail, l.created_at
  FROM public.security_audit_logs l
  WHERE l.action IN (
    'super_admin_login_failed',
    'super_admin_login_locked',
    'super_admin_login_blocked',
    'super_admin_login_success'
  )
  ORDER BY l.created_at DESC
  LIMIT v_limit;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. PERMISSIONS RPC STRICTES
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.sa_login_check(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_login_check(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.sa_login_record_failure(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_login_record_failure(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.sa_login_record_success() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_login_record_success() TO authenticated;

REVOKE ALL ON FUNCTION public.sa_get_security_logs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_get_security_logs(integer) TO authenticated;
