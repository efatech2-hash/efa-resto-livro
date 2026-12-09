-- ============================================================================
-- EFA RESTO-LIVRO (EFA SUITE) — MIGRATION SÉCURITÉ "MODE FORTERESSE"
-- Audit 6 Axes : RLS Intégral, Storage Sécurisé, Sessions Employés Hachées,
-- Rate-Limit Anti Brute-Force PIN, Validation Serveur & RBAC Strict.
-- Idempotent : peut être ré-exécuté sans erreur dans Supabase SQL Editor.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLES DE SÉCURITÉ INTERNES (RLS STRICTEMENT VERROUILLÉ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_sessions (
  token_hash text PRIMARY KEY,
  employe_id uuid NOT NULL REFERENCES public.employes(id) ON DELETE CASCADE,
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employee_sessions_emp
  ON public.employee_sessions(employe_id, etablissement_id);

CREATE TABLE IF NOT EXISTS public.login_rate_limits (
  bucket_key text PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz
);

CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid REFERENCES public.etablissements(id) ON DELETE CASCADE,
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_etab
  ON public.security_audit_logs(etablissement_id, created_at DESC);

ALTER TABLE public.employee_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "employee_sessions_deny_all" ON public.employee_sessions;
CREATE POLICY "employee_sessions_deny_all" ON public.employee_sessions
  FOR ALL USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS "login_rate_limits_deny_all" ON public.login_rate_limits;
CREATE POLICY "login_rate_limits_deny_all" ON public.login_rate_limits
  FOR ALL USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS "security_audit_logs_select_sa" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_select_sa" ON public.security_audit_logs
  FOR SELECT USING (public.is_super_admin());

DROP POLICY IF EXISTS "security_audit_logs_no_direct_write" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_no_direct_write" ON public.security_audit_logs
  FOR INSERT WITH CHECK (false);

-- ----------------------------------------------------------------------------
-- 2. CORRECTION POLICIES RLS & PROTECTION ANTI-ESCALADE / ANTI-AUTO-UPGRADE
-- ----------------------------------------------------------------------------

-- 2a. PROFILS : empêcher l'auto-élévation vers super_admin ou changement d'établissement
DROP POLICY IF EXISTS "profils_update_own" ON public.profils;
CREATE POLICY "profils_update_own" ON public.profils FOR UPDATE
  USING (id = auth.uid() OR public.is_super_admin())
  WITH CHECK (id = auth.uid() OR public.is_super_admin());

CREATE OR REPLACE FUNCTION public.protect_profils_immutable_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NOT public.is_super_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.etablissement_id IS DISTINCT FROM OLD.etablissement_id
       OR NEW.actif IS DISTINCT FROM OLD.actif THEN
      RAISE EXCEPTION 'Modification non autorisée des champs protégés du profil';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profils_immutable ON public.profils;
CREATE TRIGGER trg_protect_profils_immutable
  BEFORE UPDATE ON public.profils
  FOR EACH ROW EXECUTE FUNCTION public.protect_profils_immutable_fields();

-- 2b. ETABLISSEMENTS : empêcher un Patron de modifier sa formule/statut/fin sans Super-Admin
CREATE OR REPLACE FUNCTION public.protect_etab_subscription_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NOT public.is_super_admin() THEN
    IF NEW.formule IS DISTINCT FROM OLD.formule
       OR NEW.cycle_abonnement IS DISTINCT FROM OLD.cycle_abonnement
       OR NEW.statut_abonnement IS DISTINCT FROM OLD.statut_abonnement
       OR NEW.est_bloque IS DISTINCT FROM OLD.est_bloque
       OR NEW.abonnement_fin IS DISTINCT FROM OLD.abonnement_fin
       OR NEW.essai_debut IS DISTINCT FROM OLD.essai_debut
       OR NEW.essai_fin IS DISTINCT FROM OLD.essai_fin
       OR NEW.code_etablissement IS DISTINCT FROM OLD.code_etablissement THEN
      RAISE EXCEPTION 'Modification directe de l’abonnement ou du code interdite';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_etab_subscription ON public.etablissements;
CREATE TRIGGER trg_protect_etab_subscription
  BEFORE UPDATE ON public.etablissements
  FOR EACH ROW EXECUTE FUNCTION public.protect_etab_subscription_fields();

-- 2c. ABONNEMENTS : un Patron ne peut soumettre qu'une demande EN_ATTENTE ; seul Super-Admin passe PAYE
DROP POLICY IF EXISTS "abonnements_insert" ON public.abonnements;
CREATE POLICY "abonnements_insert" ON public.abonnements FOR INSERT
  WITH CHECK (
    public.is_super_admin()
    OR (
      etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() = 'patron'
      AND statut = 'EN_ATTENTE'
    )
  );

CREATE OR REPLACE FUNCTION public.activate_establishment_on_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.statut = 'PAYE'
     AND lower(NEW.mode_paiement) <> 'essai gratuit'
     AND NEW.montant > 0
     AND NEW.periode_fin > now() THEN
    UPDATE public.etablissements
    SET formule = NEW.formule,
        cycle_abonnement = NEW.cycle,
        statut_abonnement = 'actif',
        est_bloque = false,
        abonnement_fin = NEW.periode_fin
    WHERE id = NEW.etablissement_id;
  END IF;
  RETURN NEW;
END;
$$;

-- 2d. CLIENTS WHATSAPP : vérification stricte du tenant sur upsert direct
CREATE OR REPLACE FUNCTION public.upsert_client_whatsapp(
  p_workspace_id uuid,
  p_nom text,
  p_numero text,
  p_type text DEFAULT 'resto',
  p_bon text DEFAULT NULL,
  p_montant integer DEFAULT NULL,
  p_piece_type text DEFAULT NULL,
  p_piece_numero text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_norm text;
  v_nom text;
  v_type text;
BEGIN
  IF p_workspace_id IS NULL THEN
    RETURN;
  END IF;

  IF current_user = 'authenticated' AND NOT public.is_super_admin() THEN
    IF p_workspace_id IS DISTINCT FROM public.get_my_etablissement_id() THEN
      RAISE EXCEPTION 'Accès refusé à cet établissement';
    END IF;
  ELSIF current_user = 'anon' THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  v_norm := public.normalize_wa_phone(p_numero);
  IF length(v_norm) < 6 THEN
    RETURN;
  END IF;

  v_nom := left(COALESCE(NULLIF(trim(COALESCE(p_nom, '')), ''), 'Client'), 120);
  v_type := CASE
    WHEN lower(trim(COALESCE(p_type, ''))) IN ('resto', 'hotel', 'livraison', 'manuel')
      THEN lower(trim(p_type))
    ELSE 'resto'
  END;

  INSERT INTO public.clients_whatsapp (
    workspace_id, nom, numero, type, piece_type, piece_numero, dernier_bon, dernier_montant, date_creation
  ) VALUES (
    p_workspace_id,
    v_nom,
    v_norm,
    v_type,
    NULLIF(left(trim(COALESCE(p_piece_type, '')), 30), ''),
    NULLIF(left(trim(COALESCE(p_piece_numero, '')), 60), ''),
    NULLIF(left(trim(COALESCE(p_bon, '')), 40), ''),
    CASE WHEN p_montant IS NOT NULL AND p_montant >= 0 THEN p_montant ELSE NULL END,
    now()
  )
  ON CONFLICT (workspace_id, numero) DO UPDATE
  SET
    nom = CASE
      WHEN COALESCE(NULLIF(trim(EXCLUDED.nom), ''), 'Client') <> 'Client' THEN EXCLUDED.nom
      ELSE public.clients_whatsapp.nom
    END,
    type = EXCLUDED.type,
    piece_type = COALESCE(EXCLUDED.piece_type, public.clients_whatsapp.piece_type),
    piece_numero = COALESCE(EXCLUDED.piece_numero, public.clients_whatsapp.piece_numero),
    dernier_bon = COALESCE(EXCLUDED.dernier_bon, public.clients_whatsapp.dernier_bon),
    dernier_montant = COALESCE(EXCLUDED.dernier_montant, public.clients_whatsapp.dernier_montant),
    date_creation = now();
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. STORAGE BUCKET SÉCURISÉ + RLS SUR storage.objects
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES (
    'efa-suite-produits',
    'efa-suite-produits',
    false,
    8388608,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  )
  ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 8388608,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

  DROP POLICY IF EXISTS "storage_efa_select" ON storage.objects;
  CREATE POLICY "storage_efa_select" ON storage.objects FOR SELECT
    USING (
      bucket_id = 'efa-suite-produits'
      AND (
        public.is_super_admin()
        OR owner = auth.uid()
        OR split_part(name, '/', 1) = public.get_my_etablissement_id()::text
      )
    );

  DROP POLICY IF EXISTS "storage_efa_insert" ON storage.objects;
  CREATE POLICY "storage_efa_insert" ON storage.objects FOR INSERT
    WITH CHECK (
      bucket_id = 'efa-suite-produits'
      AND auth.role() = 'authenticated'
      AND (
        public.is_super_admin()
        OR (
          split_part(name, '/', 1) = public.get_my_etablissement_id()::text
          AND public.is_etablissement_actif(public.get_my_etablissement_id())
        )
      )
    );

  DROP POLICY IF EXISTS "storage_efa_update" ON storage.objects;
  CREATE POLICY "storage_efa_update" ON storage.objects FOR UPDATE
    USING (
      bucket_id = 'efa-suite-produits'
      AND (
        public.is_super_admin()
        OR owner = auth.uid()
        OR (
          split_part(name, '/', 1) = public.get_my_etablissement_id()::text
          AND public.get_my_role() IN ('patron', 'gerant')
        )
      )
    );

  DROP POLICY IF EXISTS "storage_efa_delete" ON storage.objects;
  CREATE POLICY "storage_efa_delete" ON storage.objects FOR DELETE
    USING (
      bucket_id = 'efa-suite-produits'
      AND (
        public.is_super_admin()
        OR owner = auth.uid()
        OR (
          split_part(name, '/', 1) = public.get_my_etablissement_id()::text
          AND public.get_my_role() IN ('patron', 'gerant')
        )
      )
    );
EXCEPTION
  WHEN insufficient_privilege OR undefined_table THEN
    NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 4. CONTRAINTES CHECK & TRIGGERS DE VALIDATION SERVEUR (PRIX / QUANTITÉS)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  ALTER TABLE public.menus DROP CONSTRAINT IF EXISTS menus_cout_revient_check;
  ALTER TABLE public.menus ADD CONSTRAINT menus_cout_revient_check CHECK (cout_revient >= 0);

  ALTER TABLE public.stock DROP CONSTRAINT IF EXISTS stock_quantite_check;
  ALTER TABLE public.stock ADD CONSTRAINT stock_quantite_check CHECK (quantite >= 0);
  ALTER TABLE public.stock DROP CONSTRAINT IF EXISTS stock_seuil_check;
  ALTER TABLE public.stock ADD CONSTRAINT stock_seuil_check CHECK (seuil_alerte >= 0);
  ALTER TABLE public.stock DROP CONSTRAINT IF EXISTS stock_prix_achat_check;
  ALTER TABLE public.stock ADD CONSTRAINT stock_prix_achat_check CHECK (prix_achat_unitaire >= 0);

  ALTER TABLE public.approvisionnements DROP CONSTRAINT IF EXISTS appro_prix_check;
  ALTER TABLE public.approvisionnements ADD CONSTRAINT appro_prix_check CHECK (prix_achat_unitaire >= 0);
  ALTER TABLE public.approvisionnements DROP CONSTRAINT IF EXISTS appro_montant_check;
  ALTER TABLE public.approvisionnements ADD CONSTRAINT appro_montant_check CHECK (montant_total >= 0);

  ALTER TABLE public.chambres DROP CONSTRAINT IF EXISTS chambres_prix_check;
  ALTER TABLE public.chambres ADD CONSTRAINT chambres_prix_check
    CHECK (prix_heure >= 0 AND prix_nuit >= 0 AND prix_journee >= 0);

  ALTER TABLE public.reservations DROP CONSTRAINT IF EXISTS reservations_acompte_check;
  ALTER TABLE public.reservations ADD CONSTRAINT reservations_acompte_check CHECK (acompte >= 0);

  ALTER TABLE public.sejours DROP CONSTRAINT IF EXISTS sejours_values_check;
  ALTER TABLE public.sejours ADD CONSTRAINT sejours_values_check CHECK (
    nb_personnes BETWEEN 1 AND 20
    AND duree_prevue BETWEEN 1 AND 365
    AND prix_unitaire >= 0
    AND montant_chambre >= 0
    AND supplement_prolongation >= 0
    AND acompte_verse >= 0
  );

  ALTER TABLE public.livraisons DROP CONSTRAINT IF EXISTS livraisons_montants_check;
  ALTER TABLE public.livraisons ADD CONSTRAINT livraisons_montants_check
    CHECK (frais_livraison >= 0 AND montant_a_encaisser >= 0);

  ALTER TABLE public.reservations_tables DROP CONSTRAINT IF EXISTS res_tables_nb_check;
  ALTER TABLE public.reservations_tables ADD CONSTRAINT res_tables_nb_check
    CHECK (nb_personnes BETWEEN 1 AND 100);

  ALTER TABLE public.commandes DROP CONSTRAINT IF EXISTS commandes_montants_check;
  ALTER TABLE public.commandes ADD CONSTRAINT commandes_montants_check
    CHECK (montant_items >= 0 AND frais_livraison >= 0 AND montant_total >= 0);
END $$;

-- Validation autoritaire des articles et montants de commande côté serveur
CREATE OR REPLACE FUNCTION public.validate_commande_server()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_qty integer;
  v_price numeric;
  v_auth_price integer;
  v_auth_cost integer;
  v_menu_id uuid;
  v_rebuilt_items jsonb := '[]'::jsonb;
  v_items_total integer := 0;
BEGIN
  IF jsonb_typeof(COALESCE(NEW.items, '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(NEW.items, '[]'::jsonb)) = 0
     OR jsonb_array_length(NEW.items) > 100 THEN
    RAISE EXCEPTION 'Une commande doit contenir entre 1 et 100 articles valides';
  END IF;

  NEW.frais_livraison := LEAST(GREATEST(COALESCE(NEW.frais_livraison, 0), 0), 500000);

  FOR v_item IN SELECT * FROM jsonb_array_elements(NEW.items)
  LOOP
    v_qty := COALESCE((v_item->>'quantite')::integer, 0);
    IF v_qty < 1 OR v_qty > 500 THEN
      RAISE EXCEPTION 'Quantité article invalide (1 à 500 autorisé)';
    END IF;

    v_price := COALESCE((v_item->>'prix')::numeric, -1);
    IF v_price < 0 OR v_price > 50000000 THEN
      RAISE EXCEPTION 'Prix article invalide ou négatif';
    END IF;

    v_auth_price := round(v_price)::integer;
    v_auth_cost := GREATEST(0, COALESCE(round((v_item->>'cout_revient')::numeric)::integer, 0));

    IF COALESCE(v_item->>'menu_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_menu_id := (v_item->>'menu_id')::uuid;
      SELECT m.prix, m.cout_revient
      INTO v_auth_price, v_auth_cost
      FROM public.menus m
      WHERE m.id = v_menu_id
        AND m.etablissement_id = NEW.etablissement_id
      LIMIT 1;
      IF NOT FOUND THEN
        v_auth_price := round(v_price)::integer;
      END IF;
    END IF;

    v_items_total := v_items_total + (v_auth_price * v_qty);
    v_rebuilt_items := v_rebuilt_items || jsonb_build_array(
      v_item || jsonb_build_object(
        'quantite', v_qty,
        'prix', v_auth_price,
        'cout_revient', v_auth_cost
      )
    );
  END LOOP;

  NEW.items := v_rebuilt_items;
  NEW.montant_items := v_items_total;
  NEW.montant_total := v_items_total + NEW.frais_livraison;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_commande_server ON public.commandes;
CREATE TRIGGER trg_validate_commande_server
  BEFORE INSERT ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.validate_commande_server();

-- ----------------------------------------------------------------------------
-- 5. SESSIONS EMPLOYÉS HACHÉES + RATE LIMIT PIN + RBAC STRICT SUR MUTATIONS
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.resolve_employee_access(
  p_etab_id uuid,
  p_employe_id uuid,
  p_pin_or_token text
)
RETURNS public.employes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employes%ROWTYPE;
  v_secret text := trim(COALESCE(p_pin_or_token, ''));
  v_hash text;
BEGIN
  SELECT * INTO v_emp
  FROM public.employes
  WHERE id = p_employe_id
    AND etablissement_id = p_etab_id
  LIMIT 1;

  IF NOT FOUND OR v_emp.actif = false THEN
    RAISE EXCEPTION 'Accès employé refusé ou bloqué';
  END IF;

  IF v_secret = '' THEN
    RAISE EXCEPTION 'Accès employé refusé ou bloqué';
  END IF;

  IF v_secret LIKE 'tok:%' THEN
    v_hash := encode(digest(v_secret, 'sha256'), 'hex');
    IF NOT EXISTS (
      SELECT 1
      FROM public.employee_sessions s
      WHERE s.token_hash = v_hash
        AND s.employe_id = p_employe_id
        AND s.etablissement_id = p_etab_id
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
    ) THEN
      RAISE EXCEPTION 'Session employé expirée ou révoquée. Reconnectez-vous avec votre PIN.';
    END IF;
  ELSE
    IF trim(v_emp.pin_code) <> v_secret THEN
      RAISE EXCEPTION 'Accès employé refusé ou bloqué';
    END IF;
  END IF;

  RETURN v_emp;
END;
$$;

CREATE OR REPLACE FUNCTION public.employee_logout(p_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean text := trim(COALESCE(p_token, ''));
BEGIN
  IF v_clean LIKE 'tok:%' THEN
    UPDATE public.employee_sessions
    SET revoked_at = now()
    WHERE token_hash = encode(digest(v_clean, 'sha256'), 'hex')
      AND revoked_at IS NULL;
  END IF;
END;
$$;

-- Connexion employé avec Rate-Limit persistant (5 échecs / 5 min) + Token opaque haché
CREATE OR REPLACE FUNCTION public.verify_employee_pin_login(
  p_code_etab text,
  p_employe_id uuid DEFAULT NULL,
  p_pin text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_code text := upper(trim(COALESCE(p_code_etab, '')));
  v_clean_pin text := trim(COALESCE(p_pin, ''));
  v_bucket text;
  v_rl public.login_rate_limits%ROWTYPE;
  v_attempts integer;
  v_etab_id uuid;
  v_etab_nom text;
  v_etab_code text;
  v_etab_telephone text;
  v_etab_adresse text;
  v_etab_ville text;
  v_etab_formule text;
  v_etab_cycle text;
  v_etab_statut text;
  v_etab_essai_debut timestamptz;
  v_etab_essai_fin timestamptz;
  v_etab_abo_fin timestamptz;
  v_etab_bloque boolean;
  v_etab_tables integer;
  v_etab_zones jsonb;
  v_etab_created timestamptz;
  v_emp_id uuid;
  v_emp_nom text;
  v_emp_role text;
  v_emp_sexe text;
  v_emp_etab_id uuid;
  v_emp_pin text;
  v_emp_actif boolean;
  v_session_token text;
  v_token_hash text;
BEGIN
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Code établissement requis');
  END IF;

  v_bucket := 'pin:' || v_clean_code || ':' || COALESCE(p_employe_id::text, 'direct');
  SELECT * INTO v_rl FROM public.login_rate_limits WHERE bucket_key = v_bucket LIMIT 1;
  IF FOUND AND v_rl.blocked_until IS NOT NULL AND v_rl.blocked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'Trop de tentatives PIN incorrectes. Patientez 5 minutes avant de réessayer.'
    );
  END IF;

  SELECT
    id, nom, code_etablissement, telephone, adresse, ville,
    formule, cycle_abonnement, statut_abonnement, essai_debut,
    essai_fin, abonnement_fin, est_bloque, nb_tables, zones_livraison, created_at
  INTO
    v_etab_id, v_etab_nom, v_etab_code, v_etab_telephone, v_etab_adresse, v_etab_ville,
    v_etab_formule, v_etab_cycle, v_etab_statut, v_etab_essai_debut,
    v_etab_essai_fin, v_etab_abo_fin, v_etab_bloque, v_etab_tables, v_etab_zones, v_etab_created
  FROM public.etablissements
  WHERE upper(trim(code_etablissement)) = v_clean_code
  LIMIT 1;

  IF v_etab_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Code établissement introuvable');
  END IF;

  IF p_employe_id IS NOT NULL THEN
    SELECT id, nom, role, COALESCE(sexe, 'homme'), etablissement_id, pin_code, actif
    INTO v_emp_id, v_emp_nom, v_emp_role, v_emp_sexe, v_emp_etab_id, v_emp_pin, v_emp_actif
    FROM public.employes
    WHERE id = p_employe_id
      AND etablissement_id = v_etab_id
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Compte employé supprimé ou introuvable');
    END IF;
    IF v_emp_actif = false THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Accès désactivé par le Patron. Contactez votre responsable.');
    END IF;
  ELSE
    SELECT id, nom, role, COALESCE(sexe, 'homme'), etablissement_id, pin_code, actif
    INTO v_emp_id, v_emp_nom, v_emp_role, v_emp_sexe, v_emp_etab_id, v_emp_pin, v_emp_actif
    FROM public.employes
    WHERE etablissement_id = v_etab_id
      AND pin_code = v_clean_pin
      AND role <> 'patron'
      AND actif = true
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  IF v_emp_id IS NULL OR trim(v_emp_pin) <> v_clean_pin THEN
    IF NOT FOUND AND p_employe_id IS NULL AND EXISTS (
      SELECT 1 FROM public.employes
      WHERE etablissement_id = v_etab_id
        AND pin_code = v_clean_pin
        AND role <> 'patron'
        AND actif = false
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'Accès désactivé par le Patron. Contactez votre responsable.');
    END IF;

    IF v_rl.bucket_key IS NULL OR v_rl.window_started_at < now() - interval '5 minutes' THEN
      v_attempts := 1;
    ELSE
      v_attempts := v_rl.attempts + 1;
    END IF;

    INSERT INTO public.login_rate_limits (bucket_key, attempts, window_started_at, blocked_until)
    VALUES (
      v_bucket,
      v_attempts,
      CASE WHEN v_attempts = 1 THEN now() ELSE COALESCE(v_rl.window_started_at, now()) END,
      CASE WHEN v_attempts >= 5 THEN now() + interval '5 minutes' ELSE NULL END
    )
    ON CONFLICT (bucket_key) DO UPDATE
      SET attempts = EXCLUDED.attempts,
          window_started_at = EXCLUDED.window_started_at,
          blocked_until = EXCLUDED.blocked_until;

    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      v_etab_id,
      COALESCE(p_employe_id::text, 'pin_direct'),
      'pin_login_failed',
      jsonb_build_object('attempts', v_attempts, 'locked', v_attempts >= 5)
    );

    RETURN jsonb_build_object(
      'ok', false,
      'error', CASE
        WHEN v_attempts >= 5 THEN 'Trop de tentatives PIN incorrectes. Compte bloqué 5 minutes.'
        ELSE 'Code PIN incorrect'
      END
    );
  END IF;

  DELETE FROM public.login_rate_limits WHERE bucket_key = v_bucket;

  v_session_token := 'tok:' || encode(gen_random_bytes(24), 'hex');
  v_token_hash := encode(digest(v_session_token, 'sha256'), 'hex');

  INSERT INTO public.employee_sessions (token_hash, employe_id, etablissement_id, expires_at)
  VALUES (v_token_hash, v_emp_id, v_etab_id, now() + interval '30 days');

  RETURN jsonb_build_object(
    'ok', true,
    'session_token', v_session_token,
    'etablissement', jsonb_build_object(
      'id', v_etab_id,
      'nom', v_etab_nom,
      'code_etablissement', v_etab_code,
      'telephone', v_etab_telephone,
      'adresse', v_etab_adresse,
      'ville', v_etab_ville,
      'formule', v_etab_formule,
      'cycle_abonnement', v_etab_cycle,
      'statut_abonnement', v_etab_statut,
      'essai_debut', v_etab_essai_debut,
      'essai_fin', v_etab_essai_fin,
      'abonnement_fin', v_etab_abo_fin,
      'est_bloque', v_etab_bloque,
      'nb_tables', v_etab_tables,
      'zones_livraison', v_etab_zones,
      'created_at', v_etab_created
    ),
    'employe', jsonb_build_object(
      'id', v_emp_id,
      'etablissement_id', v_emp_etab_id,
      'nom', v_emp_nom,
      'role', v_emp_role,
      'sexe', v_emp_sexe,
      'actif', v_emp_actif
    )
  );
END;
$$;

-- Lecture workspace employé acceptant Token haché ou PIN
CREATE OR REPLACE FUNCTION public.employee_get_workspace(
  p_etab_id uuid,
  p_employe_id uuid,
  p_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employes%ROWTYPE;
  v_etab jsonb;
  v_formule text;
BEGIN
  v_emp := public.resolve_employee_access(p_etab_id, p_employe_id, p_pin);

  SELECT
    jsonb_build_object(
      'id', id,
      'nom', nom,
      'code_etablissement', code_etablissement,
      'telephone', telephone,
      'adresse', adresse,
      'ville', ville,
      'formule', formule,
      'cycle_abonnement', cycle_abonnement,
      'statut_abonnement', statut_abonnement,
      'essai_debut', essai_debut,
      'essai_fin', essai_fin,
      'abonnement_fin', abonnement_fin,
      'est_bloque', est_bloque,
      'nb_tables', nb_tables,
      'zones_livraison', zones_livraison,
      'created_at', created_at
    ),
    formule
  INTO v_etab, v_formule
  FROM public.etablissements
  WHERE id = p_etab_id
  LIMIT 1;

  RETURN jsonb_build_object(
    'etab', v_etab,
    'employes', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'etablissement_id', e.etablissement_id, 'profil_id', e.profil_id, 'nom', e.nom, 'telephone', e.telephone, 'email', e.email, 'role', e.role, 'sexe', COALESCE(e.sexe, 'homme'), 'pin_code', '****', 'actif', e.actif, 'created_at', e.created_at) ORDER BY e.created_at) FROM public.employes e WHERE e.etablissement_id = p_etab_id AND e.actif = true), '[]'::jsonb),
    'menus', COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.created_at) FROM public.menus m WHERE m.etablissement_id = p_etab_id), '[]'::jsonb),
    'stock', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.nom) FROM public.stock s WHERE s.etablissement_id = p_etab_id), '[]'::jsonb),
    'approvisionnements', '[]'::jsonb,
    'commandes', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC) FROM (SELECT * FROM public.commandes WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 500) c), '[]'::jsonb),
    'paiements', COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at DESC) FROM (SELECT * FROM public.paiements WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 500) p), '[]'::jsonb),
    'livraisons', CASE WHEN v_formule = 'bar' THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.created_at DESC) FROM (SELECT * FROM public.livraisons WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 200) l), '[]'::jsonb) END,
    'chambres', CASE WHEN v_formule <> 'premium' THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(ch) ORDER BY ch.numero) FROM public.chambres ch WHERE ch.etablissement_id = p_etab_id), '[]'::jsonb) END,
    'reservations', CASE WHEN v_formule <> 'premium' THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.date_arrivee DESC) FROM public.reservations r WHERE r.etablissement_id = p_etab_id), '[]'::jsonb) END,
    'sejours', CASE WHEN v_formule <> 'premium' THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(sj) ORDER BY sj.heure_arrivee DESC) FROM (SELECT * FROM public.sejours WHERE etablissement_id = p_etab_id ORDER BY heure_arrivee DESC LIMIT 200) sj), '[]'::jsonb) END,
    'menage', CASE WHEN v_formule <> 'premium' THEN '[]'::jsonb ELSE COALESCE((SELECT jsonb_agg(to_jsonb(mn) ORDER BY mn.created_at DESC) FROM (SELECT * FROM public.menage WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 150) mn), '[]'::jsonb) END,
    'clients_whatsapp', COALESCE((SELECT jsonb_agg(to_jsonb(cw) ORDER BY cw.date_creation DESC) FROM (SELECT * FROM public.clients_whatsapp WHERE workspace_id = p_etab_id ORDER BY date_creation DESC LIMIT 500) cw), '[]'::jsonb),
    'reservations_tables', COALESCE((SELECT jsonb_agg(to_jsonb(rt) ORDER BY rt.date_reservation DESC, rt.heure_reservation ASC) FROM (SELECT * FROM public.reservations_tables WHERE etablissement_id = p_etab_id ORDER BY date_reservation DESC, created_at DESC LIMIT 300) rt), '[]'::jsonb)
  );
END;
$$;

-- Mutations employé avec RBAC strict par action + validation des bornes
CREATE OR REPLACE FUNCTION public.employee_mutate_workspace(
  p_action text,
  p_employe_id uuid,
  p_etab_id uuid,
  p_payload jsonb,
  p_pin text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp public.employes%ROWTYPE;
  v_cmd public.commandes%ROWTYPE;
  v_etab_actif boolean := false;
BEGIN
  v_emp := public.resolve_employee_access(p_etab_id, p_employe_id, p_pin);
  v_etab_actif := public.is_etablissement_actif(p_etab_id);

  IF NOT v_etab_actif THEN
    RAISE EXCEPTION 'Établissement en lecture seule (abonnement expiré ou bloqué)';
  END IF;

  IF p_action = 'create_commande' THEN
    IF v_emp.role NOT IN ('serveur', 'caissier', 'receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé pour ce rôle (%)', v_emp.role;
    END IF;
    INSERT INTO public.commandes (
      etablissement_id, numero_bon, type_service, cible, chambre_id, sejour_id,
      serveur_id, serveur_nom, items, montant_items, frais_livraison, montant_total,
      statut_caisse, statut_cuisine, client_nom, client_tel, note, validated_at
    ) VALUES (
      p_etab_id,
      COALESCE(NULLIF(p_payload->>'numero_bon', ''), 'BON-' || to_char(now(), 'HH24MI') || '-' || floor(100 + random() * 900)::int),
      COALESCE(NULLIF(p_payload->>'type_service', ''), 'Table'),
      COALESCE(NULLIF(p_payload->>'cible', ''), 'Table 1'),
      NULLIF(p_payload->>'chambre_id', '')::uuid,
      NULLIF(p_payload->>'sejour_id', '')::uuid,
      v_emp.id,
      COALESCE(NULLIF(p_payload->>'serveur_nom', ''), v_emp.nom),
      COALESCE(p_payload->'items', '[]'::jsonb),
      GREATEST(0, COALESCE((p_payload->>'montant_items')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'frais_livraison')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'montant_total')::integer, 0)),
      COALESCE(NULLIF(p_payload->>'statut_caisse', ''), 'EN_ATTENTE'),
      COALESCE(NULLIF(p_payload->>'statut_cuisine', ''), 'EN_ATTENTE'),
      NULLIF(p_payload->>'client_nom', ''),
      NULLIF(p_payload->>'client_tel', ''),
      NULLIF(p_payload->>'note', ''),
      NULLIF(p_payload->>'validated_at', '')::timestamptz
    )
    RETURNING * INTO v_cmd;

    PERFORM public.upsert_client_whatsapp(
      p_etab_id,
      p_payload->>'client_nom',
      p_payload->>'client_tel',
      CASE
        WHEN p_payload->>'type_service' = 'Chambre' THEN 'hotel'
        WHEN p_payload->>'type_service' = 'Livraison' THEN 'livraison'
        ELSE 'resto'
      END,
      v_cmd.numero_bon,
      v_cmd.montant_total
    );
    RETURN jsonb_build_object('ok', true, 'data', to_jsonb(v_cmd));

  ELSIF p_action = 'validate_commande' THEN
    IF v_emp.role NOT IN ('caissier', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : validation réservée à la Caisse ou au Gérant';
    END IF;
    UPDATE public.commandes
    SET statut_caisse = 'VALIDEE',
        caissier_nom = COALESCE(p_payload->>'caissier_nom', v_emp.nom),
        validated_at = now()
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'encaisser_commande' THEN
    IF v_emp.role NOT IN ('caissier', 'receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : encaissement réservé à la Caisse';
    END IF;
    IF COALESCE((p_payload->>'montant')::integer, 0) < 0 THEN
      RAISE EXCEPTION 'Montant négatif interdit';
    END IF;
    UPDATE public.commandes
    SET statut_caisse = p_payload->>'statut_caisse',
        chambre_id = COALESCE(NULLIF(p_payload->>'chambre_id', '')::uuid, chambre_id),
        sejour_id = COALESCE(NULLIF(p_payload->>'sejour_id', '')::uuid, sejour_id),
        cible = COALESCE(NULLIF(p_payload->>'cible', ''), cible),
        type_service = COALESCE(NULLIF(p_payload->>'type_service', ''), type_service),
        caissier_nom = COALESCE(p_payload->>'caissier_nom', v_emp.nom),
        validated_at = COALESCE(validated_at, now()),
        paid_at = CASE WHEN p_payload->>'statut_caisse' = 'SUR_CHAMBRE' THEN NULL ELSE now() END
    WHERE id = (p_payload->>'commande_id')::uuid AND etablissement_id = p_etab_id;

    IF p_payload->>'statut_caisse' <> 'SUR_CHAMBRE' THEN
      INSERT INTO public.paiements (
        etablissement_id, commande_id, sejour_id, type_paiement, mode_paiement,
        montant, client_nom, client_tel, est_regle, caissier_nom, reference
      ) VALUES (
        p_etab_id,
        (p_payload->>'commande_id')::uuid,
        NULLIF(p_payload->>'sejour_id', '')::uuid,
        'commande',
        p_payload->>'mode_paiement',
        (p_payload->>'montant')::integer,
        NULLIF(p_payload->>'client_nom', ''),
        NULLIF(p_payload->>'client_tel', ''),
        COALESCE((p_payload->>'est_regle')::boolean, true),
        COALESCE(p_payload->>'caissier_nom', v_emp.nom),
        NULLIF(p_payload->>'reference', '')
      );
    END IF;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'settle_credit' THEN
    IF v_emp.role NOT IN ('caissier', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : règlement crédit réservé à la Caisse';
    END IF;
    IF COALESCE((p_payload->>'montant')::integer, 0) < 0 THEN
      RAISE EXCEPTION 'Montant négatif interdit';
    END IF;
    UPDATE public.paiements
    SET est_regle = true
    WHERE id = (p_payload->>'paiement_id')::uuid AND etablissement_id = p_etab_id;

    INSERT INTO public.paiements (
      etablissement_id, commande_id, type_paiement, mode_paiement, montant,
      client_nom, client_tel, est_regle, caissier_nom, reference
    ) VALUES (
      p_etab_id,
      NULLIF(p_payload->>'commande_id', '')::uuid,
      'reglement_credit',
      p_payload->>'mode_paiement',
      (p_payload->>'montant')::integer,
      NULLIF(p_payload->>'client_nom', ''),
      NULLIF(p_payload->>'client_tel', ''),
      true,
      COALESCE(p_payload->>'caissier_nom', v_emp.nom),
      p_payload->>'reference'
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_kitchen_status' THEN
    IF v_emp.role NOT IN ('cuisinier', 'barman', 'serveur', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé pour ce rôle';
    END IF;
    IF p_payload->>'statut_cuisine' NOT IN ('EN_ATTENTE', 'EN_PREPARATION', 'PRET', 'SERVI') THEN
      RAISE EXCEPTION 'Statut cuisine invalide';
    END IF;
    UPDATE public.commandes
    SET statut_cuisine = p_payload->>'statut_cuisine'
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'create_delivery' THEN
    IF v_emp.role NOT IN ('gerant', 'patron', 'caissier', 'serveur') THEN
      RAISE EXCEPTION 'Accès refusé pour créer une livraison';
    END IF;
    INSERT INTO public.commandes (
      etablissement_id, numero_bon, type_service, cible, serveur_id, serveur_nom, items,
      montant_items, frais_livraison, montant_total, statut_caisse, statut_cuisine,
      client_nom, client_tel, validated_at
    ) VALUES (
      p_etab_id,
      p_payload->>'numero_bon',
      'Livraison',
      p_payload->>'cible',
      v_emp.id,
      COALESCE(p_payload->>'operateur_nom', v_emp.nom),
      COALESCE(p_payload->'items', '[]'::jsonb),
      GREATEST(0, COALESCE((p_payload->>'montant_items')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'frais_livraison')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'montant_total')::integer, 0)),
      'EN_ATTENTE',
      'EN_ATTENTE',
      p_payload->>'client_nom',
      p_payload->>'client_tel',
      NULL
    )
    RETURNING * INTO v_cmd;

    INSERT INTO public.livraisons (
      etablissement_id, commande_id, client_nom, client_tel, quartier,
      adresse_detail, frais_livraison, montant_a_encaisser, livreur_id, livreur_nom, statut
    ) VALUES (
      p_etab_id,
      v_cmd.id,
      p_payload->>'client_nom',
      p_payload->>'client_tel',
      p_payload->>'quartier',
      p_payload->>'adresse_detail',
      v_cmd.frais_livraison,
      v_cmd.montant_total,
      NULLIF(p_payload->>'livreur_id', '')::uuid,
      NULLIF(p_payload->>'livreur_nom', ''),
      'EN_ATTENTE'
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_delivery_status' THEN
    IF v_emp.role NOT IN ('livreur', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Livreur ou au Gérant';
    END IF;
    IF p_payload->>'statut' NOT IN ('EN_COURS', 'LIVRE') THEN
      RAISE EXCEPTION 'Statut livraison invalide';
    END IF;
    UPDATE public.livraisons
    SET statut = p_payload->>'statut',
        livreur_id = COALESCE(NULLIF(p_payload->>'livreur_id', '')::uuid, livreur_id, v_emp.id),
        livreur_nom = COALESCE(NULLIF(p_payload->>'livreur_nom', ''), v_emp.nom),
        delivered_at = CASE WHEN p_payload->>'statut' = 'LIVRE' THEN now() ELSE delivered_at END
    WHERE id = (p_payload->>'livraison_id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_chambre_statut' THEN
    IF v_emp.role NOT IN ('receptionniste', 'menage', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : module Hôtel';
    END IF;
    DECLARE
      v_ch_id uuid := (p_payload->>'chambre_id')::uuid;
      v_ch_num text;
      v_next_statut text := p_payload->>'statut';
    BEGIN
      UPDATE public.chambres SET statut = v_next_statut
      WHERE id = v_ch_id AND etablissement_id = p_etab_id
      RETURNING numero INTO v_ch_num;

      IF v_next_statut = 'LIBRE' THEN
        UPDATE public.menage
        SET statut = 'NETTOYEE',
            agent_nom = COALESCE(NULLIF(agent_nom, ''), v_emp.nom),
            completed_at = COALESCE(completed_at, now())
        WHERE chambre_id = v_ch_id AND etablissement_id = p_etab_id AND statut <> 'NETTOYEE';
      ELSIF v_next_statut = 'EN_NETTOYAGE' AND v_ch_num IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.menage
          WHERE chambre_id = v_ch_id AND etablissement_id = p_etab_id AND statut <> 'NETTOYEE'
        ) THEN
          INSERT INTO public.menage (etablissement_id, chambre_id, chambre_numero, statut)
          VALUES (p_etab_id, v_ch_id, v_ch_num, 'A_NETTOYER');
        END IF;
      END IF;
    END;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'check_in' THEN
    IF v_emp.role NOT IN ('receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : Check-in réservé à la Réception';
    END IF;
    DECLARE
      v_sejour_id uuid;
      v_pay_mode text := NULLIF(trim(COALESCE(p_payload->>'paiement_immediat_mode', '')), '');
      v_montant_ch integer := GREATEST(0, COALESCE((p_payload->>'montant_chambre')::integer, 0));
      v_acompte integer := GREATEST(0, COALESCE((p_payload->>'acompte_verse')::integer, 0));
    BEGIN
      INSERT INTO public.sejours (
        etablissement_id, chambre_id, chambre_numero, client_nom, client_tel, piece_identite,
        piece_type, piece_numero, nb_personnes, type_sejour, duree_prevue, prix_unitaire, montant_chambre,
        acompte_verse, heure_arrivee, heure_depart_prevue, receptionniste_nom, statut
      ) VALUES (
        p_etab_id,
        (p_payload->>'chambre_id')::uuid,
        p_payload->>'chambre_numero',
        p_payload->>'client_nom',
        p_payload->>'client_tel',
        p_payload->>'piece_identite',
        COALESCE(NULLIF(p_payload->>'piece_type', ''), 'CENI'),
        COALESCE(NULLIF(p_payload->>'piece_numero', ''), p_payload->>'piece_identite'),
        GREATEST(1, LEAST(20, COALESCE((p_payload->>'nb_personnes')::integer, 1))),
        p_payload->>'type_sejour',
        GREATEST(1, LEAST(365, COALESCE((p_payload->>'duree_prevue')::integer, 1))),
        GREATEST(0, COALESCE((p_payload->>'prix_unitaire')::integer, 0)),
        v_montant_ch,
        v_acompte,
        (p_payload->>'heure_arrivee')::timestamptz,
        (p_payload->>'heure_depart_prevue')::timestamptz,
        COALESCE(p_payload->>'receptionniste_nom', v_emp.nom),
        'EN_COURS'
      )
      RETURNING id INTO v_sejour_id;

      UPDATE public.chambres SET statut = 'OCCUPEE'
      WHERE id = (p_payload->>'chambre_id')::uuid AND etablissement_id = p_etab_id;

      IF NULLIF(p_payload->>'reservation_id', '') IS NOT NULL THEN
        UPDATE public.reservations SET statut = 'HONOREE'
        WHERE id = (p_payload->>'reservation_id')::uuid AND etablissement_id = p_etab_id;
      END IF;

      IF v_pay_mode IS NOT NULL AND v_montant_ch > 0 THEN
        INSERT INTO public.paiements (
          etablissement_id, sejour_id, type_paiement, mode_paiement, montant,
          client_nom, client_tel, est_regle, caissier_nom, reference
        ) VALUES (
          p_etab_id,
          v_sejour_id,
          'sejour_checkout',
          v_pay_mode,
          v_montant_ch,
          p_payload->>'client_nom',
          p_payload->>'client_tel',
          true,
          COALESCE(p_payload->>'receptionniste_nom', v_emp.nom),
          'CHECKIN-CH-' || COALESCE(p_payload->>'chambre_numero', '')
        );
      END IF;
    END;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'check_out' THEN
    IF v_emp.role NOT IN ('receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : Check-out réservé à la Réception';
    END IF;
    DECLARE
      v_co_sejour_id uuid := (p_payload->>'sejour_id')::uuid;
      v_co_ch_id uuid;
      v_co_ch_num text;
    BEGIN
      UPDATE public.sejours
      SET supplement_prolongation = GREATEST(0, COALESCE((p_payload->>'supplement_prolongation')::integer, 0)),
          heure_depart_reelle = now(),
          statut = 'TERMINE'
      WHERE id = v_co_sejour_id AND etablissement_id = p_etab_id
      RETURNING chambre_id, chambre_numero INTO v_co_ch_id, v_co_ch_num;

      IF v_co_ch_id IS NOT NULL THEN
        UPDATE public.chambres SET statut = 'EN_NETTOYAGE'
        WHERE id = v_co_ch_id AND etablissement_id = p_etab_id;

        IF NOT EXISTS (
          SELECT 1 FROM public.menage
          WHERE chambre_id = v_co_ch_id AND etablissement_id = p_etab_id AND statut <> 'NETTOYEE'
        ) THEN
          INSERT INTO public.menage (etablissement_id, chambre_id, chambre_numero, sejour_id, statut)
          VALUES (p_etab_id, v_co_ch_id, COALESCE(v_co_ch_num, ''), v_co_sejour_id, 'A_NETTOYER');
        END IF;
      END IF;
    END;

    UPDATE public.commandes
    SET statut_caisse = 'ENCAISSEE', paid_at = now()
    WHERE sejour_id = (p_payload->>'sejour_id')::uuid
      AND etablissement_id = p_etab_id
      AND statut_caisse = 'SUR_CHAMBRE';

    IF COALESCE((p_payload->>'montant')::integer, 0) > 0 THEN
      INSERT INTO public.paiements (
        etablissement_id, sejour_id, type_paiement, mode_paiement, montant,
        client_nom, client_tel, est_regle, caissier_nom, reference
      ) VALUES (
        p_etab_id,
        (p_payload->>'sejour_id')::uuid,
        'sejour_checkout',
        p_payload->>'mode_paiement',
        GREATEST(0, (p_payload->>'montant')::integer),
        p_payload->>'client_nom',
        p_payload->>'client_tel',
        true,
        COALESCE(p_payload->>'caissier_nom', v_emp.nom),
        p_payload->>'reference'
      );
    END IF;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'create_reservation' THEN
    IF v_emp.role NOT IN ('receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : réservations Hôtel réservées à la Réception';
    END IF;
    DECLARE
      v_ch_num text;
      v_acompte_res integer := GREATEST(0, COALESCE((p_payload->>'acompte')::integer, 0));
      v_res_mode text := COALESCE(NULLIF(trim(COALESCE(p_payload->>'mode_paiement', '')), ''), 'espèces');
    BEGIN
      INSERT INTO public.reservations (
        etablissement_id, chambre_id, client_nom, client_tel, date_arrivee,
        date_depart, type_sejour, acompte, notes, statut
      ) VALUES (
        p_etab_id,
        (p_payload->>'chambre_id')::uuid,
        p_payload->>'client_nom',
        p_payload->>'client_tel',
        (p_payload->>'date_arrivee')::timestamptz,
        (p_payload->>'date_depart')::timestamptz,
        p_payload->>'type_sejour',
        v_acompte_res,
        NULLIF(p_payload->>'notes', ''),
        'CONFIRMEE'
      );
      UPDATE public.chambres SET statut = 'RESERVEE'
      WHERE id = (p_payload->>'chambre_id')::uuid AND etablissement_id = p_etab_id
      RETURNING numero INTO v_ch_num;

      IF v_acompte_res > 0 THEN
        INSERT INTO public.paiements (
          etablissement_id, type_paiement, mode_paiement, montant,
          client_nom, client_tel, est_regle, caissier_nom, reference
        ) VALUES (
          p_etab_id,
          'acompte_reservation',
          v_res_mode,
          v_acompte_res,
          p_payload->>'client_nom',
          p_payload->>'client_tel',
          true,
          COALESCE(NULLIF(p_payload->>'caissier_nom', ''), v_emp.nom),
          'RES-CH-' || COALESCE(v_ch_num, '')
        );
      END IF;
    END;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_reservation_statut' THEN
    IF v_emp.role NOT IN ('receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : réservations Hôtel';
    END IF;
    UPDATE public.reservations SET statut = p_payload->>'statut'
    WHERE id = (p_payload->>'reservation_id')::uuid AND etablissement_id = p_etab_id;
    IF p_payload->>'statut' = 'ANNULEE' THEN
      UPDATE public.chambres SET statut = 'LIBRE'
      WHERE id = (p_payload->>'chambre_id')::uuid AND etablissement_id = p_etab_id;
    END IF;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'create_table_reservation' THEN
    IF v_emp.role NOT IN ('serveur', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé pour réserver une table';
    END IF;
    INSERT INTO public.reservations_tables (
      etablissement_id, client_nom, client_tel, date_reservation,
      heure_reservation, nb_personnes, numero_table, statut, cree_par, notes
    ) VALUES (
      p_etab_id,
      p_payload->>'client_nom',
      COALESCE(p_payload->>'client_tel', ''),
      (p_payload->>'date_reservation')::date,
      p_payload->>'heure_reservation',
      GREATEST(1, LEAST(100, COALESCE((p_payload->>'nb_personnes')::integer, 2))),
      p_payload->>'numero_table',
      'EN_ATTENTE',
      COALESCE(NULLIF(p_payload->>'cree_par', ''), v_emp.nom),
      NULLIF(p_payload->>'notes', '')
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_table_reservation_statut' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    UPDATE public.reservations_tables
    SET statut = p_payload->>'statut'
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'clean_room' THEN
    IF v_emp.role NOT IN ('menage', 'receptionniste', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Ménage ou Réception';
    END IF;
    DECLARE
      v_clean_ch_id uuid := (p_payload->>'chambre_id')::uuid;
      v_clean_task_raw text := COALESCE(p_payload->>'task_id', '');
      v_clean_task_uuid uuid := CASE
        WHEN v_clean_task_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN v_clean_task_raw::uuid
        ELSE NULL
      END;
    BEGIN
      UPDATE public.menage
      SET statut = 'NETTOYEE',
          agent_nom = COALESCE(NULLIF(p_payload->>'agent_nom', ''), v_emp.nom),
          completed_at = now()
      WHERE etablissement_id = p_etab_id
        AND (
          (v_clean_task_uuid IS NOT NULL AND id = v_clean_task_uuid)
          OR (chambre_id = v_clean_ch_id AND statut <> 'NETTOYEE')
        );

      UPDATE public.chambres SET statut = 'LIBRE'
      WHERE id = v_clean_ch_id AND etablissement_id = p_etab_id;
    END;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'create_menu' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    INSERT INTO public.menus (
      etablissement_id, nom, categorie, prix, cout_revient, photo_url,
      est_plat_du_jour, est_epuise, recette, actif
    ) VALUES (
      p_etab_id,
      p_payload->>'nom',
      COALESCE(NULLIF(p_payload->>'categorie', ''), 'plat'),
      GREATEST(0, COALESCE((p_payload->>'prix')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'cout_revient')::integer, 0)),
      NULLIF(p_payload->>'photo_url', ''),
      COALESCE((p_payload->>'est_plat_du_jour')::boolean, false),
      COALESCE((p_payload->>'est_epuise')::boolean, false),
      COALESCE(p_payload->'recette', '[]'::jsonb),
      true
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'toggle_menu_flag' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    IF p_payload->>'field' = 'est_plat_du_jour' THEN
      UPDATE public.menus
      SET est_plat_du_jour = COALESCE((p_payload->>'val')::boolean, false)
      WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    ELSIF p_payload->>'field' = 'est_epuise' THEN
      UPDATE public.menus
      SET est_epuise = COALESCE((p_payload->>'val')::boolean, false)
      WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    ELSE
      RAISE EXCEPTION 'Champ menu non autorisé';
    END IF;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'delete_menu' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    DELETE FROM public.menus
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'create_stock' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    INSERT INTO public.stock (
      etablissement_id, nom, categorie, unite, quantite, seuil_alerte, prix_achat_unitaire
    ) VALUES (
      p_etab_id,
      p_payload->>'nom',
      COALESCE(NULLIF(p_payload->>'categorie', ''), 'cuisine'),
      COALESCE(NULLIF(p_payload->>'unite', ''), 'unité'),
      GREATEST(0, COALESCE((p_payload->>'quantite')::numeric, 0)),
      GREATEST(0, COALESCE((p_payload->>'seuil_alerte')::numeric, 5)),
      GREATEST(0, COALESCE((p_payload->>'prix_achat_unitaire')::integer, 0))
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'delete_stock' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    DELETE FROM public.stock
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'approvisionner' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    INSERT INTO public.approvisionnements (
      etablissement_id, stock_id, quantite, prix_achat_unitaire,
      montant_total, fournisseur, note, cree_par
    ) VALUES (
      p_etab_id,
      (p_payload->>'stock_id')::uuid,
      GREATEST(0.01, (p_payload->>'quantite')::numeric),
      GREATEST(0, COALESCE((p_payload->>'prix_achat_unitaire')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'montant_total')::integer, 0)),
      NULLIF(p_payload->>'fournisseur', ''),
      NULLIF(p_payload->>'note', ''),
      COALESCE(NULLIF(p_payload->>'cree_par', ''), v_emp.nom)
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'upsert_client_whatsapp' THEN
    PERFORM public.upsert_client_whatsapp(
      p_etab_id,
      p_payload->>'nom',
      p_payload->>'numero',
      COALESCE(NULLIF(p_payload->>'type', ''), 'resto'),
      p_payload->>'dernier_bon',
      (p_payload->>'dernier_montant')::integer,
      p_payload->>'piece_type',
      p_payload->>'piece_numero'
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'delete_client_whatsapp' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    DELETE FROM public.clients_whatsapp
    WHERE id = (p_payload->>'id')::uuid AND workspace_id = p_etab_id;
    RETURN jsonb_build_object('ok', true);

  ELSE
    RAISE EXCEPTION 'Action non reconnue: %', p_action;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. PERMISSIONS RPC STRICTES (REVOKE PUBLIC + SCOPED GRANTS)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.bootstrap_super_admin(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_super_admin(text) TO authenticated;

REVOKE ALL ON FUNCTION public.register_patron_establishment(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_patron_establishment(text, text, text, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.upsert_client_whatsapp(uuid, text, text, text, text, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upsert_client_whatsapp(uuid, text, text, text, text, integer, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_active_employees_for_login(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_active_employees_for_login(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.verify_employee_pin_login(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_employee_pin_login(text, uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.employee_get_workspace(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_get_workspace(uuid, uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.employee_logout(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_logout(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
