-- ============================================================================
-- EFA RESTO-LIVRO — MIGRATION 2026-12-29
-- 1. Table public.depenses (Bilan / Caisse Patron : dépenses & achats marchandises)
--    avec clé d'idempotence client_request_id (anti double soustraction) + RLS strict
-- 2. Stock : Quantité destinée par plat (recette[].quantite_destinee /
--    quantite_destinee_restante) avec blocage serveur + déduction double
--    (stock total + quantité destinée restante du plat) à l'encaissement
-- 3. Rétrocompatibilité totale : les anciens plats liés sans quantité destinée
--    continuent de fonctionner sans erreur ni allocation inventée.
-- 4. RPC employee_get_workspace & employee_mutate_workspace mises à jour en
--    préservant 100 % du durcissement Sécurité Étape 3.
--
-- Migration IDEMPOTENTE et RELANÇABLE sans perte de données.
-- Aucune table existante supprimée. Aucun impact sur Super Admin Rate Limit / TOTP.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. TABLE public.depenses (dépenses du jour + achats de marchandises)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.depenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  type_depense text NOT NULL CHECK (type_depense IN ('depense', 'achat_marchandise')),
  montant integer NOT NULL CHECK (montant > 0),
  motif text,
  cree_par text,
  client_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Colonnes additionnelles si la table existait déjà sous une forme partielle
ALTER TABLE public.depenses
  ADD COLUMN IF NOT EXISTS type_depense text,
  ADD COLUMN IF NOT EXISTS montant integer,
  ADD COLUMN IF NOT EXISTS motif text,
  ADD COLUMN IF NOT EXISTS cree_par text,
  ADD COLUMN IF NOT EXISTS client_request_id uuid,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_depenses_etab_created
  ON public.depenses (etablissement_id, created_at DESC);

-- Contrainte d'unicité anti double soustraction (par établissement + UUID client)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'depenses_etab_client_request_id_key'
      AND conrelid = 'public.depenses'::regclass
  ) THEN
    ALTER TABLE public.depenses
      ADD CONSTRAINT depenses_etab_client_request_id_key
      UNIQUE (etablissement_id, client_request_id);
  END IF;
END $$;

ALTER TABLE public.depenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "depenses_select" ON public.depenses;
CREATE POLICY "depenses_select" ON public.depenses FOR SELECT
  USING (
    public.is_super_admin()
    OR (
      etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() IN ('patron', 'gerant')
    )
  );

DROP POLICY IF EXISTS "depenses_insert" ON public.depenses;
CREATE POLICY "depenses_insert" ON public.depenses FOR INSERT
  WITH CHECK (
    public.is_super_admin()
    OR (
      etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() IN ('patron', 'gerant')
      AND public.is_etablissement_actif(etablissement_id)
    )
  );

DROP POLICY IF EXISTS "depenses_update" ON public.depenses;
CREATE POLICY "depenses_update" ON public.depenses FOR UPDATE
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS "depenses_delete" ON public.depenses;
CREATE POLICY "depenses_delete" ON public.depenses FOR DELETE
  USING (public.is_super_admin());

REVOKE ALL ON TABLE public.depenses FROM PUBLIC;
GRANT SELECT, INSERT ON TABLE public.depenses TO authenticated;
GRANT ALL ON TABLE public.depenses TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.depenses;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. VALIDATION SERVEUR : QUANTITÉ DESTINÉE PAR PLAT (BLOCAGE RÉALITÉ)
--    Empêche que la somme des quantités destinées restantes sur un même stock
--    dépasse la quantité réelle disponible en stock.
--    Ignore les anciens plats liés sans champ quantite_destinee (rétrocompatible).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_menu_stock_allocations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_skip text;
  v_rec jsonb;
  v_stock_id_raw text;
  v_stock_id uuid;
  v_dest_raw text;
  v_rest_raw text;
  v_requested_val numeric(12,3);
  v_req_map jsonb := '{}'::jsonb;
  v_prev_req numeric(12,3);
  v_key text;
  v_val text;
  v_stock_row record;
  v_other_allocated numeric(12,3);
  v_total_stock numeric(12,3);
  v_free numeric(12,3);
  v_req_total numeric(12,3);
  v_free_txt text;
  v_total_txt text;
BEGIN
  -- Bypass interne uniquement lors de la déduction automatique après vente payée
  v_skip := current_setting('efa.skip_alloc_check', true);
  IF v_skip = '1' THEN
    RETURN NEW;
  END IF;

  IF COALESCE(NEW.actif, true) = false THEN
    RETURN NEW;
  END IF;

  IF NEW.recette IS NULL OR jsonb_typeof(NEW.recette) <> 'array' OR jsonb_array_length(NEW.recette) = 0 THEN
    RETURN NEW;
  END IF;

  -- Agrège les quantités destinées demandées par stock_id dans CE plat
  FOR v_rec IN SELECT * FROM jsonb_array_elements(NEW.recette)
  LOOP
    v_stock_id_raw := COALESCE(v_rec->>'stock_id', '');
    IF v_stock_id_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      CONTINUE;
    END IF;

    v_rest_raw := NULLIF(trim(COALESCE(v_rec->>'quantite_destinee_restante', '')), '');
    v_dest_raw := NULLIF(trim(COALESCE(v_rec->>'quantite_destinee', '')), '');

    -- Ancien plat sans quantité destinée : rétrocompatible, ne bloque pas
    IF v_rest_raw IS NULL AND v_dest_raw IS NULL THEN
      CONTINUE;
    END IF;

    BEGIN
      IF v_rest_raw IS NOT NULL THEN
        v_requested_val := GREATEST(0, round(v_rest_raw::numeric, 3));
      ELSE
        v_requested_val := GREATEST(0, round(v_dest_raw::numeric, 3));
      END IF;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Quantité destinée invalide dans la recette du plat.';
    END;

    v_prev_req := COALESCE((v_req_map->>v_stock_id_raw)::numeric, 0);
    v_req_map := jsonb_set(v_req_map, ARRAY[v_stock_id_raw], to_jsonb(round((v_prev_req + v_requested_val)::numeric, 3)));
  END LOOP;

  -- Vérifie chaque stock_id verrouillé (anti race-condition)
  FOR v_key, v_val IN SELECT key, value FROM jsonb_each_text(v_req_map)
  LOOP
    v_stock_id := v_key::uuid;
    v_req_total := round(v_val::numeric, 3);

    SELECT s.id, s.nom, s.unite, s.quantite
    INTO v_stock_row
    FROM public.stock s
    WHERE s.id = v_stock_id
      AND s.etablissement_id = NEW.etablissement_id
    FOR UPDATE;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_total_stock := GREATEST(0, round(COALESCE(v_stock_row.quantite, 0)::numeric, 3));

    SELECT COALESCE(SUM(
      CASE
        WHEN NULLIF(trim(COALESCE(r->>'quantite_destinee_restante', '')), '') ~ '^[0-9]+(\.[0-9]+)?$'
          THEN GREATEST(0, round((r->>'quantite_destinee_restante')::numeric, 3))
        WHEN NULLIF(trim(COALESCE(r->>'quantite_destinee', '')), '') ~ '^[0-9]+(\.[0-9]+)?$'
          THEN GREATEST(0, round((r->>'quantite_destinee')::numeric, 3))
        ELSE 0
      END
    ), 0)
    INTO v_other_allocated
    FROM public.menus m
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(m.recette) = 'array' THEN m.recette ELSE '[]'::jsonb END
    ) AS r
    WHERE m.etablissement_id = NEW.etablissement_id
      AND COALESCE(m.actif, true) = true
      AND (NEW.id IS NULL OR m.id <> NEW.id)
      AND COALESCE(r->>'stock_id', '') = v_key;

    v_other_allocated := round(COALESCE(v_other_allocated, 0)::numeric, 3);
    v_free := GREATEST(0, round((v_total_stock - v_other_allocated)::numeric, 3));

    IF v_req_total > v_free + 0.0005 THEN
      v_free_txt := trim(to_char(v_free, 'FM999999990.###'));
      v_total_txt := trim(to_char(v_total_stock, 'FM999999990.###'));
      v_free_txt := regexp_replace(v_free_txt, '\.$', '');
      v_total_txt := regexp_replace(v_total_txt, '\.$', '');
      RAISE EXCEPTION 'Impossible : il ne reste que % % non destinés sur % %. Réduisez à % % maximum ou ajoutez du stock.',
        v_free_txt, v_stock_row.unite, v_total_txt, v_stock_row.unite, v_free_txt, v_stock_row.unite;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_menu_stock_allocations ON public.menus;
CREATE TRIGGER trg_validate_menu_stock_allocations
  BEFORE INSERT OR UPDATE OF recette, actif ON public.menus
  FOR EACH ROW EXECUTE FUNCTION public.validate_menu_stock_allocations();

-- ----------------------------------------------------------------------------
-- 3. DÉDUCTION STOCK À L'ENCAISSEMENT :
--    Déduit du stock réel TOTAL (public.stock.quantite)
--    ET de la quantité destinée restante DU PLAT (public.menus.recette[].quantite_destinee_restante)
--    si ce plat possède une quantité destinée.
--    Toujours protégé contre la double déduction par NEW.stock_deduit.
--    Ne bloque jamais une vente payée (clamp >= 0).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deduct_stock_on_order_validation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_rec jsonb;
  v_recipe jsonb;
  v_item_qty numeric(12,3);
  v_per_unit numeric(12,3);
  v_rec_qty numeric(12,3);
  v_stock_id_raw text;
  v_stock_id uuid;
  v_menu_id_raw text;
  v_menu_id uuid;
  v_stock_row record;
  v_old_qty numeric(12,3);
  v_new_qty numeric(12,3);
  v_menu_recette jsonb;
  v_updated_recette jsonb;
  v_entry jsonb;
  v_entry_changed boolean;
  v_has_rest boolean;
  v_has_dest boolean;
  v_cur_alloc numeric(12,3);
  v_new_alloc numeric(12,3);
  v_deducted_once boolean;
BEGIN
  IF NEW.statut_caisse = 'ENCAISSEE' AND COALESCE(NEW.stock_deduit, false) = false THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(NEW.items, '[]'::jsonb))
    LOOP
      BEGIN
        v_item_qty := GREATEST(0, COALESCE((v_item->>'quantite')::numeric, 0));
      EXCEPTION WHEN others THEN
        v_item_qty := 0;
      END;

      IF v_item_qty <= 0 THEN
        CONTINUE;
      END IF;

      v_menu_id_raw := COALESCE(v_item->>'menu_id', '');
      v_menu_id := CASE
        WHEN v_menu_id_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN v_menu_id_raw::uuid
        ELSE NULL
      END;

      -- Recette embarquée dans l'article, sinon repli sur la recette actuelle du menu
      v_recipe := CASE
        WHEN jsonb_typeof(v_item->'recette') = 'array' AND jsonb_array_length(v_item->'recette') > 0
          THEN v_item->'recette'
        ELSE '[]'::jsonb
      END;

      IF jsonb_array_length(v_recipe) = 0 AND v_menu_id IS NOT NULL THEN
        SELECT COALESCE(m.recette, '[]'::jsonb)
        INTO v_recipe
        FROM public.menus m
        WHERE m.id = v_menu_id
          AND m.etablissement_id = NEW.etablissement_id
        LIMIT 1;
        IF v_recipe IS NULL OR jsonb_typeof(v_recipe) <> 'array' THEN
          v_recipe := '[]'::jsonb;
        END IF;
      END IF;

      FOR v_rec IN SELECT * FROM jsonb_array_elements(v_recipe)
      LOOP
        v_stock_id_raw := COALESCE(v_rec->>'stock_id', '');
        IF v_stock_id_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          CONTINUE;
        END IF;

        BEGIN
          v_per_unit := GREATEST(0, COALESCE((v_rec->>'quantite')::numeric, 0));
        EXCEPTION WHEN others THEN
          v_per_unit := 0;
        END;

        v_rec_qty := round((v_per_unit * v_item_qty)::numeric, 3);
        IF v_rec_qty <= 0 THEN
          CONTINUE;
        END IF;

        v_stock_id := v_stock_id_raw::uuid;
        SELECT s.id, s.nom, s.unite, s.quantite
        INTO v_stock_row
        FROM public.stock s
        WHERE s.id = v_stock_id
          AND s.etablissement_id = NEW.etablissement_id
        FOR UPDATE;

        IF NOT FOUND THEN
          CONTINUE;
        END IF;

        -- 1. Déduction du stock réel TOTAL
        v_old_qty := GREATEST(0, COALESCE(v_stock_row.quantite, 0));
        v_new_qty := GREATEST(0, round((v_old_qty - v_rec_qty)::numeric, 3));

        UPDATE public.stock
        SET quantite = v_new_qty,
            updated_at = now()
        WHERE id = v_stock_id
          AND etablissement_id = NEW.etablissement_id;

        -- 2. Déduction de la quantité destinée restante DU PLAT (si renseignée)
        IF v_menu_id IS NOT NULL THEN
          SELECT m.recette
          INTO v_menu_recette
          FROM public.menus m
          WHERE m.id = v_menu_id
            AND m.etablissement_id = NEW.etablissement_id
          FOR UPDATE;

          IF FOUND AND v_menu_recette IS NOT NULL AND jsonb_typeof(v_menu_recette) = 'array' THEN
            v_updated_recette := '[]'::jsonb;
            v_entry_changed := false;
            v_deducted_once := false;

            FOR v_entry IN SELECT * FROM jsonb_array_elements(v_menu_recette)
            LOOP
              IF NOT v_deducted_once AND COALESCE(v_entry->>'stock_id', '') = v_stock_id_raw THEN
                v_has_rest := NULLIF(trim(COALESCE(v_entry->>'quantite_destinee_restante', '')), '') ~ '^[0-9]+(\.[0-9]+)?$';
                v_has_dest := NULLIF(trim(COALESCE(v_entry->>'quantite_destinee', '')), '') ~ '^[0-9]+(\.[0-9]+)?$';

                IF v_has_rest OR v_has_dest THEN
                  v_cur_alloc := CASE
                    WHEN v_has_rest THEN GREATEST(0, (v_entry->>'quantite_destinee_restante')::numeric)
                    ELSE GREATEST(0, (v_entry->>'quantite_destinee')::numeric)
                  END;
                  v_new_alloc := GREATEST(0, round((v_cur_alloc - v_rec_qty)::numeric, 3));
                  v_entry := jsonb_set(v_entry, '{quantite_destinee_restante}', to_jsonb(v_new_alloc));
                  IF NOT v_has_dest THEN
                    v_entry := jsonb_set(v_entry, '{quantite_destinee}', to_jsonb(round(v_cur_alloc::numeric, 3)));
                  END IF;
                  v_entry_changed := true;
                  v_deducted_once := true;
                END IF;
              END IF;
              v_updated_recette := v_updated_recette || jsonb_build_array(v_entry);
            END LOOP;

            IF v_entry_changed THEN
              PERFORM set_config('efa.skip_alloc_check', '1', true);
              UPDATE public.menus
              SET recette = v_updated_recette
              WHERE id = v_menu_id
                AND etablissement_id = NEW.etablissement_id;
              PERFORM set_config('efa.skip_alloc_check', '0', true);
            END IF;
          END IF;
        END IF;

        -- 3. Journalisation dans stock_mouvements
        INSERT INTO public.stock_mouvements (
          etablissement_id, stock_id, stock_nom, unite, type_mouvement,
          quantite_delta, ancienne_quantite, nouvelle_quantite,
          plat_nom, reference, note, cree_par
        ) VALUES (
          NEW.etablissement_id,
          v_stock_id,
          v_stock_row.nom,
          v_stock_row.unite,
          'vente',
          -v_rec_qty,
          v_old_qty,
          v_new_qty,
          NULLIF(COALESCE(v_item->>'nom', ''), ''),
          NEW.numero_bon,
          CASE WHEN v_old_qty < v_rec_qty THEN 'Vente payée (stock insuffisant)' ELSE 'Vente payée' END,
          COALESCE(NULLIF(NEW.caissier_nom, ''), NULLIF(NEW.serveur_nom, ''), 'Caisse')
        );
      END LOOP;
    END LOOP;

    NEW.stock_deduit := true;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deduct_stock_on_order ON public.commandes;
CREATE TRIGGER trg_deduct_stock_on_order
  BEFORE INSERT OR UPDATE ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.deduct_stock_on_order_validation();

-- ----------------------------------------------------------------------------
-- 4. RPC employee_get_workspace : expose depenses uniquement au Patron / Gérant
-- ----------------------------------------------------------------------------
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
    'approvisionnements', CASE WHEN v_emp.role IN ('patron', 'gerant') THEN COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC) FROM (SELECT * FROM public.approvisionnements WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 100) a), '[]'::jsonb) ELSE '[]'::jsonb END,
    'stock_mouvements', CASE WHEN v_emp.role IN ('patron', 'gerant') THEN COALESCE((SELECT jsonb_agg(to_jsonb(sm) ORDER BY sm.created_at DESC) FROM (SELECT * FROM public.stock_mouvements WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 200) sm), '[]'::jsonb) ELSE '[]'::jsonb END,
    'depenses', CASE WHEN v_emp.role IN ('patron', 'gerant') THEN COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.created_at DESC) FROM (SELECT * FROM public.depenses WHERE etablissement_id = p_etab_id ORDER BY created_at DESC LIMIT 500) d), '[]'::jsonb) ELSE '[]'::jsonb END,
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

-- ----------------------------------------------------------------------------
-- 5. RPC employee_mutate_workspace :
--    100 % du durcissement Étape 3 préservé + ajout action create_depense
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

  ELSIF p_action = 'create_depense' THEN
    IF v_emp.role NOT IN ('patron', 'gerant') THEN
      RAISE EXCEPTION 'Accès refusé : réservé au Patron ou Gérant';
    END IF;
    DECLARE
      v_dep_type text := COALESCE(NULLIF(trim(COALESCE(p_payload->>'type_depense', '')), ''), 'depense');
      v_dep_montant integer := COALESCE((p_payload->>'montant')::integer, 0);
      v_dep_motif text := NULLIF(trim(COALESCE(p_payload->>'motif', '')), '');
      v_dep_req_raw text := COALESCE(p_payload->>'client_request_id', '');
      v_dep_req_id uuid := CASE
        WHEN v_dep_req_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN v_dep_req_raw::uuid
        ELSE NULL
      END;
      v_dep_row public.depenses%ROWTYPE;
    BEGIN
      IF v_dep_type NOT IN ('depense', 'achat_marchandise') THEN
        RAISE EXCEPTION 'Type de mouvement invalide (%)', v_dep_type;
      END IF;
      IF v_dep_montant <= 0 THEN
        RAISE EXCEPTION 'Le montant doit être supérieur à 0.';
      END IF;
      IF v_dep_type = 'depense' AND v_dep_motif IS NULL THEN
        RAISE EXCEPTION 'Le motif est obligatoire pour une dépense.';
      END IF;

      INSERT INTO public.depenses (
        etablissement_id, type_depense, montant, motif, cree_par, client_request_id
      ) VALUES (
        p_etab_id,
        v_dep_type,
        v_dep_montant,
        v_dep_motif,
        COALESCE(NULLIF(p_payload->>'cree_par', ''), v_emp.nom),
        v_dep_req_id
      )
      ON CONFLICT (etablissement_id, client_request_id) DO NOTHING
      RETURNING * INTO v_dep_row;

      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', true, 'duplicate', true);
      END IF;

      RETURN jsonb_build_object('ok', true, 'data', to_jsonb(v_dep_row));
    END;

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
-- 6. PERMISSIONS RPC EXPLICITES & RECHARGEMENT SCHÉMA POSTGREST
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.validate_menu_stock_allocations() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.deduct_stock_on_order_validation() FROM PUBLIC;

REVOKE ALL ON FUNCTION public.employee_get_workspace(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_get_workspace(uuid, uuid, text) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.employee_mutate_workspace(text, uuid, uuid, jsonb, text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
