-- ============================================================================
-- EFA RESTO-LIVRO — SÉCURITÉ ÉTAPE 3 : AUDIT COMPLET + DURCISSEMENT NON CASSANT
-- ============================================================================
-- Migration IDEMPOTENTE et RELANÇABLE sans perte de données.
-- Ne casse PAS : Bar simple, Restaurant, Livraison, Hôtel, Stock/Recettes,
-- Rate Limit Étape 1, 2FA Gmail Étape 2, 8 Codes de Secours Étape 2 bis.
--
-- Contenu :
--   1. Extension pgcrypto qualifiée (extensions.digest / extensions.gen_random_bytes)
--      dans resolve_employee_access, employee_logout, verify_employee_pin_login.
--   2. Verrouillage conditionnel de bootstrap_super_admin si un Super Admin existe déjà.
--   3. Anti-Mass Assignment :
--        - validate_commande_server() bloque tout menu_id d'un autre établissement
--          et s'applique aussi sur UPDATE lorsque items/frais_livraison changent.
--        - Trigger trg_a_protect_commandes_integrity (exécuté AVANT trg_deduct_stock_on_order)
--          protège etablissement_id, numero_bon, stock_deduit et statut_caisse.
--        - Durcissement employee_mutate_workspace() (préserve 100 % des actions existantes) :
--            * create_commande : interdit ENCAISSEE/VALIDEE/CREDIT/ANNULEE à la création
--              (préserve SUR_CHAMBRE uniquement si type_service = 'Chambre' + sejour_id valide).
--            * encaisser_commande : valide statut_caisse et utilise commandes.montant_total serveur.
--            * update_chambre_statut : valide enum et limite le rôle menage à 'LIBRE'.
--            * update_reservation_statut / update_table_reservation_statut : valide enum.
--            * upsert_client_whatsapp : vérifie le rôle autorisé.
--   4. Anti-Path Traversal dans les politiques RLS storage.objects (efa-suite-produits).
--   5. Journaux d'audit automatiques (abonnements, annulations/suppressions commandes,
--      suppressions paiements/menus/stock) sans aucun secret ni mot de passe.
--      Politique SELECT étendue au Patron uniquement sur son propre établissement.
--   6. Script commenté de vérification RLS multi-tenant (2 établissements, ROLLBACK).
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- 1. CORRECTION pgcrypto QUALIFIÉ (fonctions sessions & PIN employés)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_employee_access(
  p_etab_id uuid,
  p_employe_id uuid,
  p_pin_or_token text
)
RETURNS public.employes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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
    v_hash := encode(extensions.digest(convert_to(v_secret, 'UTF8'), 'sha256'), 'hex');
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
SET search_path = public, extensions
AS $$
DECLARE
  v_clean text := trim(COALESCE(p_token, ''));
BEGIN
  IF v_clean LIKE 'tok:%' THEN
    UPDATE public.employee_sessions
    SET revoked_at = now()
    WHERE token_hash = encode(extensions.digest(convert_to(v_clean, 'UTF8'), 'sha256'), 'hex')
      AND revoked_at IS NULL;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_employee_pin_login(
  p_code_etab text,
  p_employe_id uuid DEFAULT NULL,
  p_pin text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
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

  v_session_token := 'tok:' || encode(extensions.gen_random_bytes(24), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_session_token, 'UTF8'), 'sha256'), 'hex');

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

-- ----------------------------------------------------------------------------
-- 2. VERROUILLAGE CONDITIONNEL DE bootstrap_super_admin
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profils WHERE role = 'super_admin') THEN
    IF to_regprocedure('public.bootstrap_super_admin(text)') IS NOT NULL THEN
      EXECUTE 'REVOKE ALL ON FUNCTION public.bootstrap_super_admin(text) FROM PUBLIC, anon, authenticated';
    END IF;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. ANTI-MASS ASSIGNMENT SUR COMMANDES (TRIGGERS + VALIDATION MENU TENANT)
-- ----------------------------------------------------------------------------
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
  v_menu_etab_id uuid;
  v_rebuilt_items jsonb := '[]'::jsonb;
  v_items_total integer := 0;
BEGIN
  -- Sur UPDATE, ne recalculer que si items ou frais_livraison changent réellement
  IF TG_OP = 'UPDATE'
     AND NEW.items IS NOT DISTINCT FROM OLD.items
     AND NEW.frais_livraison IS NOT DISTINCT FROM OLD.frais_livraison THEN
    RETURN NEW;
  END IF;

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
      SELECT m.prix, m.cout_revient, m.etablissement_id
      INTO v_auth_price, v_auth_cost, v_menu_etab_id
      FROM public.menus m
      WHERE m.id = v_menu_id
      LIMIT 1;

      IF FOUND THEN
        IF v_menu_etab_id <> NEW.etablissement_id THEN
          RAISE EXCEPTION 'Article menu appartenant à un autre établissement interdit';
        END IF;
      ELSE
        -- Menu supprimé ou article libre : conserve le comportement historique
        v_auth_price := round(v_price)::integer;
        v_auth_cost := GREATEST(0, COALESCE(round((v_item->>'cout_revient')::numeric)::integer, 0));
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
  BEFORE INSERT OR UPDATE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.validate_commande_server();

-- Trigger exécuté AVANT trg_deduct_stock_on_order (ordre alphabétique : 'a' < 'd')
-- Empêche le contournement de la déduction de stock ou la falsification de statut_caisse.
CREATE OR REPLACE FUNCTION public.protect_commandes_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_privileged boolean := public.is_super_admin() OR COALESCE(auth.role(), '') = 'service_role';
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Toujours false à la création : seul trg_deduct_stock_on_order peut le passer à true
    NEW.stock_deduit := false;

    IF NOT v_is_privileged THEN
      IF NEW.statut_caisse = 'SUR_CHAMBRE' THEN
        IF NEW.type_service <> 'Chambre'
           OR NEW.sejour_id IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM public.sejours s
             WHERE s.id = NEW.sejour_id
               AND s.etablissement_id = NEW.etablissement_id
           ) THEN
          RAISE EXCEPTION 'Imputation sur chambre refusée : séjour hôtel invalide';
        END IF;
      ELSIF NEW.statut_caisse <> 'EN_ATTENTE' THEN
        RAISE EXCEPTION 'Statut caisse initial non autorisé à la création (%)', NEW.statut_caisse;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE : champs immuables
  IF NEW.etablissement_id IS DISTINCT FROM OLD.etablissement_id THEN
    RAISE EXCEPTION 'Changement d''établissement interdit sur une commande';
  END IF;
  IF NEW.numero_bon IS DISTINCT FROM OLD.numero_bon THEN
    RAISE EXCEPTION 'Modification du numéro de bon interdite';
  END IF;

  -- Protection du drapeau interne stock_deduit :
  -- Bloquer un passage manuel false -> true (seul trg_deduct_stock_on_order, exécuté APRÈS, le fait)
  -- Bloquer une remise true -> false (évite toute double déduction)
  IF NOT v_is_privileged THEN
    IF COALESCE(OLD.stock_deduit, false) = false AND COALESCE(NEW.stock_deduit, false) = true THEN
      NEW.stock_deduit := false;
    ELSIF COALESCE(OLD.stock_deduit, false) = true AND COALESCE(NEW.stock_deduit, false) = false THEN
      NEW.stock_deduit := true;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_a_protect_commandes_integrity ON public.commandes;
CREATE TRIGGER trg_a_protect_commandes_integrity
  BEFORE INSERT OR UPDATE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.protect_commandes_integrity();

-- ----------------------------------------------------------------------------
-- 4. RPC employee_mutate_workspace DURCIE (100 % des actions préservées)
-- ----------------------------------------------------------------------------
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
    DECLARE
      v_type_service text := COALESCE(NULLIF(p_payload->>'type_service', ''), 'Table');
      v_req_statut_caisse text := COALESCE(NULLIF(p_payload->>'statut_caisse', ''), 'EN_ATTENTE');
      v_sejour_id uuid := NULLIF(p_payload->>'sejour_id', '')::uuid;
      v_final_statut_caisse text := 'EN_ATTENTE';
      v_final_validated_at timestamptz := NULL;
    BEGIN
      IF v_req_statut_caisse = 'SUR_CHAMBRE' THEN
        IF v_type_service <> 'Chambre'
           OR v_sejour_id IS NULL
           OR NOT EXISTS (
             SELECT 1 FROM public.sejours s
             WHERE s.id = v_sejour_id AND s.etablissement_id = p_etab_id
           ) THEN
          RAISE EXCEPTION 'Imputation sur chambre refusée : séjour hôtel invalide';
        END IF;
        v_final_statut_caisse := 'SUR_CHAMBRE';
        v_final_validated_at := now();
      ELSIF v_req_statut_caisse <> 'EN_ATTENTE' THEN
        RAISE EXCEPTION 'Statut caisse initial non autorisé (%)', v_req_statut_caisse;
      END IF;

      INSERT INTO public.commandes (
        etablissement_id, numero_bon, type_service, cible, chambre_id, sejour_id,
        serveur_id, serveur_nom, items, montant_items, frais_livraison, montant_total,
        statut_caisse, statut_cuisine, client_nom, client_tel, note, validated_at
      ) VALUES (
        p_etab_id,
        COALESCE(NULLIF(p_payload->>'numero_bon', ''), 'BON-' || to_char(now(), 'HH24MI') || '-' || floor(100 + random() * 900)::int),
        v_type_service,
        COALESCE(NULLIF(p_payload->>'cible', ''), 'Table 1'),
        NULLIF(p_payload->>'chambre_id', '')::uuid,
        v_sejour_id,
        v_emp.id,
        COALESCE(NULLIF(p_payload->>'serveur_nom', ''), v_emp.nom),
        COALESCE(p_payload->'items', '[]'::jsonb),
        GREATEST(0, COALESCE((p_payload->>'montant_items')::integer, 0)),
        GREATEST(0, COALESCE((p_payload->>'frais_livraison')::integer, 0)),
        GREATEST(0, COALESCE((p_payload->>'montant_total')::integer, 0)),
        v_final_statut_caisse,
        'EN_ATTENTE',
        NULLIF(p_payload->>'client_nom', ''),
        NULLIF(p_payload->>'client_tel', ''),
        NULLIF(p_payload->>'note', ''),
        v_final_validated_at
      )
      RETURNING * INTO v_cmd;
    END;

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
    DECLARE
      v_enc_statut text := p_payload->>'statut_caisse';
      v_enc_cmd_id uuid := (p_payload->>'commande_id')::uuid;
      v_enc_sejour_id uuid := NULLIF(p_payload->>'sejour_id', '')::uuid;
      v_enc_cmd public.commandes%ROWTYPE;
    BEGIN
      IF v_enc_statut NOT IN ('ENCAISSEE', 'CREDIT', 'SUR_CHAMBRE') THEN
        RAISE EXCEPTION 'Statut d''encaissement invalide (%)', COALESCE(v_enc_statut, 'null');
      END IF;

      SELECT * INTO v_enc_cmd
      FROM public.commandes
      WHERE id = v_enc_cmd_id AND etablissement_id = p_etab_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Commande introuvable pour cet établissement';
      END IF;

      IF v_enc_statut = 'SUR_CHAMBRE' AND v_enc_sejour_id IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.sejours s
          WHERE s.id = v_enc_sejour_id AND s.etablissement_id = p_etab_id
        ) THEN
          RAISE EXCEPTION 'Séjour hôtel invalide pour cet établissement';
        END IF;
      END IF;

      UPDATE public.commandes
      SET statut_caisse = v_enc_statut,
          chambre_id = COALESCE(NULLIF(p_payload->>'chambre_id', '')::uuid, chambre_id),
          sejour_id = COALESCE(v_enc_sejour_id, sejour_id),
          cible = COALESCE(NULLIF(p_payload->>'cible', ''), cible),
          type_service = COALESCE(NULLIF(p_payload->>'type_service', ''), type_service),
          caissier_nom = COALESCE(p_payload->>'caissier_nom', v_emp.nom),
          validated_at = COALESCE(validated_at, now()),
          paid_at = CASE WHEN v_enc_statut = 'SUR_CHAMBRE' THEN NULL ELSE now() END
      WHERE id = v_enc_cmd_id AND etablissement_id = p_etab_id;

      -- Montant strictement calculé côté serveur depuis commandes.montant_total
      IF v_enc_statut <> 'SUR_CHAMBRE' THEN
        INSERT INTO public.paiements (
          etablissement_id, commande_id, sejour_id, type_paiement, mode_paiement,
          montant, client_nom, client_tel, est_regle, caissier_nom, reference
        ) VALUES (
          p_etab_id,
          v_enc_cmd_id,
          v_enc_sejour_id,
          'commande',
          p_payload->>'mode_paiement',
          GREATEST(0, COALESCE(v_enc_cmd.montant_total, 0)),
          NULLIF(p_payload->>'client_nom', ''),
          NULLIF(p_payload->>'client_tel', ''),
          CASE WHEN v_enc_statut = 'CREDIT' THEN false ELSE true END,
          COALESCE(p_payload->>'caissier_nom', v_emp.nom),
          NULLIF(p_payload->>'reference', '')
        );
      END IF;
    END;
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
      IF v_next_statut NOT IN ('LIBRE', 'OCCUPEE', 'EN_NETTOYAGE', 'RESERVEE', 'HORS_SERVICE') THEN
        RAISE EXCEPTION 'Statut chambre invalide (%)', COALESCE(v_next_statut, 'null');
      END IF;
      IF v_emp.role = 'menage' AND v_next_statut <> 'LIBRE' THEN
        RAISE EXCEPTION 'Accès refusé : le personnel de ménage peut uniquement passer une chambre à LIBRE';
      END IF;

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
    IF p_payload->>'statut' NOT IN ('CONFIRMEE', 'HONOREE', 'ANNULEE') THEN
      RAISE EXCEPTION 'Statut réservation invalide';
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
    IF p_payload->>'statut' NOT IN ('EN_ATTENTE', 'VALIDEE', 'ANNULEE') THEN
      RAISE EXCEPTION 'Statut réservation table invalide';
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

  ELSIF p_action = 'update_menu' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    UPDATE public.menus
    SET nom = COALESCE(NULLIF(p_payload->>'nom', ''), nom),
        categorie = COALESCE(NULLIF(p_payload->>'categorie', ''), categorie),
        prix = GREATEST(0, COALESCE((p_payload->>'prix')::integer, prix)),
        cout_revient = GREATEST(0, COALESCE((p_payload->>'cout_revient')::integer, cout_revient)),
        photo_url = CASE WHEN p_payload ? 'photo_url' THEN NULLIF(p_payload->>'photo_url', '') ELSE photo_url END,
        recette = CASE WHEN p_payload ? 'recette' AND jsonb_typeof(p_payload->'recette') = 'array' THEN p_payload->'recette' ELSE recette END
    WHERE id = (p_payload->>'id')::uuid AND etablissement_id = p_etab_id;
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
    DECLARE
      v_new_stock record;
      v_init_qty numeric(12,3) := GREATEST(0, round(COALESCE((p_payload->>'quantite')::numeric, 0), 3));
    BEGIN
      INSERT INTO public.stock (
        etablissement_id, nom, categorie, unite, quantite, seuil_alerte, prix_achat_unitaire, photo_url
      ) VALUES (
        p_etab_id,
        p_payload->>'nom',
        COALESCE(NULLIF(p_payload->>'categorie', ''), 'cuisine'),
        COALESCE(NULLIF(p_payload->>'unite', ''), 'unité'),
        v_init_qty,
        GREATEST(0, round(COALESCE((p_payload->>'seuil_alerte')::numeric, 5), 3)),
        GREATEST(0, COALESCE((p_payload->>'prix_achat_unitaire')::integer, 0)),
        NULLIF(p_payload->>'photo_url', '')
      )
      RETURNING * INTO v_new_stock;

      IF v_init_qty > 0 THEN
        INSERT INTO public.stock_mouvements (
          etablissement_id, stock_id, stock_nom, unite, type_mouvement,
          quantite_delta, ancienne_quantite, nouvelle_quantite,
          note, cree_par
        ) VALUES (
          p_etab_id,
          v_new_stock.id,
          v_new_stock.nom,
          v_new_stock.unite,
          'initial',
          v_init_qty,
          0,
          v_init_qty,
          'Stock initial',
          v_emp.nom
        );
      END IF;
    END;
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'update_stock' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    DECLARE
      v_st_id uuid := (p_payload->>'id')::uuid;
      v_cur_stock record;
      v_ajout numeric(12,3) := GREATEST(0, round(COALESCE((p_payload->>'ajout_quantite')::numeric, 0), 3));
      v_target_qty numeric(12,3);
      v_old_q numeric(12,3);
      v_new_q numeric(12,3);
      v_delta numeric(12,3);
      v_mv_type text;
      v_mv_note text;
    BEGIN
      SELECT * INTO v_cur_stock
      FROM public.stock
      WHERE id = v_st_id AND etablissement_id = p_etab_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Article de stock introuvable';
      END IF;

      v_old_q := GREATEST(0, COALESCE(v_cur_stock.quantite, 0));

      IF v_ajout > 0 THEN
        v_new_q := GREATEST(0, round((v_old_q + v_ajout)::numeric, 3));
        v_mv_type := 'ajout';
        v_mv_note := COALESCE(NULLIF(p_payload->>'note', ''), 'Ajout rapide de stock');
      ELSE
        v_target_qty := GREATEST(0, round(COALESCE((p_payload->>'quantite')::numeric, v_old_q), 3));
        v_new_q := v_target_qty;
        v_mv_type := 'modification';
        v_mv_note := COALESCE(NULLIF(p_payload->>'note', ''), 'Modification manuelle');
      END IF;

      v_delta := round((v_new_q - v_old_q)::numeric, 3);

      UPDATE public.stock
      SET nom = COALESCE(NULLIF(p_payload->>'nom', ''), nom),
          categorie = COALESCE(NULLIF(p_payload->>'categorie', ''), categorie),
          unite = COALESCE(NULLIF(p_payload->>'unite', ''), unite),
          quantite = v_new_q,
          seuil_alerte = GREATEST(0, round(COALESCE((p_payload->>'seuil_alerte')::numeric, seuil_alerte), 3)),
          prix_achat_unitaire = GREATEST(0, COALESCE((p_payload->>'prix_achat_unitaire')::integer, prix_achat_unitaire)),
          photo_url = CASE WHEN p_payload ? 'photo_url' THEN NULLIF(p_payload->>'photo_url', '') ELSE photo_url END,
          updated_at = now()
      WHERE id = v_st_id AND etablissement_id = p_etab_id;

      IF v_delta <> 0 THEN
        INSERT INTO public.stock_mouvements (
          etablissement_id, stock_id, stock_nom, unite, type_mouvement,
          quantite_delta, ancienne_quantite, nouvelle_quantite,
          note, cree_par
        ) VALUES (
          p_etab_id,
          v_st_id,
          COALESCE(NULLIF(p_payload->>'nom', ''), v_cur_stock.nom),
          COALESCE(NULLIF(p_payload->>'unite', ''), v_cur_stock.unite),
          v_mv_type,
          v_delta,
          v_old_q,
          v_new_q,
          v_mv_note,
          COALESCE(NULLIF(p_payload->>'cree_par', ''), v_emp.nom)
        );
      END IF;
    END;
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
      GREATEST(0.001, (p_payload->>'quantite')::numeric),
      GREATEST(0, COALESCE((p_payload->>'prix_achat_unitaire')::integer, 0)),
      GREATEST(0, COALESCE((p_payload->>'montant_total')::integer, 0)),
      NULLIF(p_payload->>'fournisseur', ''),
      NULLIF(p_payload->>'note', ''),
      COALESCE(NULLIF(p_payload->>'cree_par', ''), v_emp.nom)
    );
    RETURN jsonb_build_object('ok', true);

  ELSIF p_action = 'upsert_client_whatsapp' THEN
    IF v_emp.role NOT IN ('serveur', 'caissier', 'receptionniste', 'livreur', 'gerant', 'patron') THEN
      RAISE EXCEPTION 'Accès refusé pour ce rôle (%)', v_emp.role;
    END IF;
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
-- 5. ANTI-PATH TRAVERSAL SUR storage.objects (bucket efa-suite-produits)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  DROP POLICY IF EXISTS "storage_efa_select" ON storage.objects;
  CREATE POLICY "storage_efa_select" ON storage.objects FOR SELECT
    USING (
      bucket_id = 'efa-suite-produits'
      AND name NOT LIKE '%..%'
      AND name NOT LIKE '/%'
      AND name NOT LIKE '%\%'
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
      AND name NOT LIKE '%..%'
      AND name NOT LIKE '/%'
      AND name NOT LIKE '%\%'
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
      AND name NOT LIKE '%..%'
      AND name NOT LIKE '/%'
      AND name NOT LIKE '%\%'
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
      AND name NOT LIKE '%..%'
      AND name NOT LIKE '/%'
      AND name NOT LIKE '%\%'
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
-- 6. JOURNAUX D'AUDIT AUTOMATIQUES (SANS SECRETS) + LECTURE PATRON SCOPÉE
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "security_audit_logs_select_sa" ON public.security_audit_logs;
CREATE POLICY "security_audit_logs_select_sa" ON public.security_audit_logs
  FOR SELECT USING (
    public.is_super_admin()
    OR (
      etablissement_id IS NOT NULL
      AND etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() = 'patron'
    )
  );

CREATE OR REPLACE FUNCTION public.audit_critical_domain_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor text := COALESCE(auth.uid()::text, current_user);
BEGIN
  IF TG_TABLE_NAME = 'abonnements' THEN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NEW.etablissement_id,
        v_actor,
        'abonnement_created',
        jsonb_build_object(
          'abonnement_id', NEW.id,
          'formule', NEW.formule,
          'cycle', NEW.cycle,
          'montant', NEW.montant,
          'statut', NEW.statut
        )
      );
    ELSIF TG_OP = 'UPDATE' AND (
      OLD.statut IS DISTINCT FROM NEW.statut
      OR OLD.formule IS DISTINCT FROM NEW.formule
      OR OLD.periode_fin IS DISTINCT FROM NEW.periode_fin
    ) THEN
      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NEW.etablissement_id,
        v_actor,
        'abonnement_updated',
        jsonb_build_object(
          'abonnement_id', NEW.id,
          'old_statut', OLD.statut,
          'new_statut', NEW.statut,
          'old_formule', OLD.formule,
          'new_formule', NEW.formule
        )
      );
    END IF;
    RETURN NEW;

  ELSIF TG_TABLE_NAME = 'commandes' THEN
    IF TG_OP = 'UPDATE'
       AND OLD.statut_caisse IS DISTINCT FROM NEW.statut_caisse
       AND NEW.statut_caisse = 'ANNULEE' THEN
      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        NEW.etablissement_id,
        v_actor,
        'commande_annulee',
        jsonb_build_object(
          'commande_id', NEW.id,
          'numero_bon', NEW.numero_bon,
          'old_statut', OLD.statut_caisse,
          'montant_total', NEW.montant_total
        )
      );
      RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
      INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
      VALUES (
        OLD.etablissement_id,
        v_actor,
        'commande_deleted',
        jsonb_build_object(
          'commande_id', OLD.id,
          'numero_bon', OLD.numero_bon,
          'statut_caisse', OLD.statut_caisse,
          'montant_total', OLD.montant_total
        )
      );
      RETURN OLD;
    END IF;
    RETURN COALESCE(NEW, OLD);

  ELSIF TG_TABLE_NAME = 'paiements' AND TG_OP = 'DELETE' THEN
    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      OLD.etablissement_id,
      v_actor,
      'paiement_deleted',
      jsonb_build_object(
        'paiement_id', OLD.id,
        'type_paiement', OLD.type_paiement,
        'mode_paiement', OLD.mode_paiement,
        'montant', OLD.montant
      )
    );
    RETURN OLD;

  ELSIF TG_TABLE_NAME = 'menus' AND TG_OP = 'DELETE' THEN
    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      OLD.etablissement_id,
      v_actor,
      'menu_deleted',
      jsonb_build_object('menu_id', OLD.id, 'nom', OLD.nom, 'prix', OLD.prix)
    );
    RETURN OLD;

  ELSIF TG_TABLE_NAME = 'stock' AND TG_OP = 'DELETE' THEN
    INSERT INTO public.security_audit_logs (etablissement_id, actor, action, detail)
    VALUES (
      OLD.etablissement_id,
      v_actor,
      'stock_deleted',
      jsonb_build_object('stock_id', OLD.id, 'nom', OLD.nom, 'quantite', OLD.quantite)
    );
    RETURN OLD;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_abonnements ON public.abonnements;
CREATE TRIGGER trg_audit_abonnements
  AFTER INSERT OR UPDATE ON public.abonnements
  FOR EACH ROW EXECUTE FUNCTION public.audit_critical_domain_event();

DROP TRIGGER IF EXISTS trg_audit_commandes ON public.commandes;
CREATE TRIGGER trg_audit_commandes
  AFTER UPDATE OR DELETE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.audit_critical_domain_event();

DROP TRIGGER IF EXISTS trg_audit_paiements_delete ON public.paiements;
CREATE TRIGGER trg_audit_paiements_delete
  AFTER DELETE ON public.paiements
  FOR EACH ROW EXECUTE FUNCTION public.audit_critical_domain_event();

DROP TRIGGER IF EXISTS trg_audit_menus_delete ON public.menus;
CREATE TRIGGER trg_audit_menus_delete
  AFTER DELETE ON public.menus
  FOR EACH ROW EXECUTE FUNCTION public.audit_critical_domain_event();

DROP TRIGGER IF EXISTS trg_audit_stock_delete ON public.stock;
CREATE TRIGGER trg_audit_stock_delete
  AFTER DELETE ON public.stock
  FOR EACH ROW EXECUTE FUNCTION public.audit_critical_domain_event();

-- ----------------------------------------------------------------------------
-- 7. PERMISSIONS RPC EXPLICITES
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.resolve_employee_access(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.employee_logout(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_logout(text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.verify_employee_pin_login(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_employee_pin_login(text, uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.audit_critical_domain_event() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.protect_commandes_integrity() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.validate_commande_server() FROM PUBLIC;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- 8. SCRIPT DE VÉRIFICATION RLS MULTI-TENANT (À LANCER DANS SQL EDITOR — ROLLBACK)
--    Remplacer les UUID ci-dessous par 2 vrais établissements / utilisateurs Patron.
-- ============================================================================
/*
BEGIN;
-- Simule Patron de l'établissement A (remplacer <UUID_PATRON_A> et <UUID_ETAB_B>)
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"<UUID_PATRON_A>","role":"authenticated"}';

-- 1. Doit retourner 0 ligne (isolation tenant strict)
SELECT count(*) AS leak_commandes_etab_b FROM public.commandes WHERE etablissement_id = '<UUID_ETAB_B>';
SELECT count(*) AS leak_menus_etab_b FROM public.menus WHERE etablissement_id = '<UUID_ETAB_B>';
SELECT count(*) AS leak_stock_etab_b FROM public.stock WHERE etablissement_id = '<UUID_ETAB_B>';
SELECT count(*) AS leak_paiements_etab_b FROM public.paiements WHERE etablissement_id = '<UUID_ETAB_B>';
-- 2. Doit retourner 0 ligne (logs Super Admin ont etablissement_id IS NULL)
SELECT count(*) AS leak_sa_audit_logs FROM public.security_audit_logs WHERE etablissement_id IS NULL;
-- 3. Doit être bloqué (tables sensibles deny_all)
SELECT count(*) AS leak_sa_recovery FROM public.super_admin_recovery_codes;
ROLLBACK;
*/
