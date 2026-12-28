-- ============================================================================
-- MIGRATION SÛRE & IDEMPOTENTE : STOCK RESTAURANT <-> INGRÉDIENTS + JOURNAL
-- Fichier : supabase/migrations/20261228_stock_recettes_journal.sql
--
-- ORDRE DE DÉPLOIEMENT RECOMMANDÉ :
--   1. EXÉCUTER CE SQL EN PREMIER dans Supabase SQL Editor (ne supprime aucune donnée).
--   2. Déployer ensuite le code frontend (qui reste aussi rétrocompatible si exécuté avant).
--
-- GARANTIES :
--   - 100% idempotent (relançable sans erreur).
--   - Vérifie information_schema avant chaque ALTER.
--   - Zéro suppression de données existantes (menus, stock, commandes intacts).
--   - Les plats sans ingrédients liés (recette = []) fonctionnent exactement comme avant.
--   - Le stock ne diminue qu'APRÈS paiement validé (statut_caisse = 'ENCAISSEE'), une seule fois.
-- ============================================================================

-- 1. Colonnes facultatives sûres sur public.stock & précision numeric(12,3)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'stock'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'stock' AND column_name = 'photo_url'
    ) THEN
      ALTER TABLE public.stock ADD COLUMN photo_url text;
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'stock' AND column_name = 'quantite'
        AND data_type = 'numeric' AND COALESCE(numeric_scale, 0) < 3
    ) THEN
      ALTER TABLE public.stock ALTER COLUMN quantite TYPE numeric(12,3);
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'stock' AND column_name = 'seuil_alerte'
        AND data_type = 'numeric' AND COALESCE(numeric_scale, 0) < 3
    ) THEN
      ALTER TABLE public.stock ALTER COLUMN seuil_alerte TYPE numeric(12,3);
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'approvisionnements'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'approvisionnements' AND column_name = 'quantite'
        AND data_type = 'numeric' AND COALESCE(numeric_scale, 0) < 3
    ) THEN
      ALTER TABLE public.approvisionnements ALTER COLUMN quantite TYPE numeric(12,3);
    END IF;
  END IF;

  -- Vérification défensive : s'assurer que menus.recette existe bien (normalement déjà présent)
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'menus'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'menus' AND column_name = 'recette'
  ) THEN
    ALTER TABLE public.menus ADD COLUMN recette jsonb NOT NULL DEFAULT '[]'::jsonb;
  END IF;
END $$;

-- 2. Table du journal quotidien des mouvements de stock
CREATE TABLE IF NOT EXISTS public.stock_mouvements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  stock_id uuid REFERENCES public.stock(id) ON DELETE SET NULL,
  stock_nom text NOT NULL,
  unite text NOT NULL DEFAULT 'unité',
  type_mouvement text NOT NULL CHECK (type_mouvement IN ('initial', 'ajout', 'vente', 'modification')),
  quantite_delta numeric(12,3) NOT NULL DEFAULT 0,
  ancienne_quantite numeric(12,3) NOT NULL DEFAULT 0,
  nouvelle_quantite numeric(12,3) NOT NULL DEFAULT 0,
  plat_nom text,
  reference text,
  note text,
  cree_par text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_mouvements_etab_date
  ON public.stock_mouvements (etablissement_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_mouvements_stock
  ON public.stock_mouvements (stock_id, created_at DESC);

-- 3. Sécurité RLS stricte sur public.stock_mouvements (Patron & Gérant de l'établissement uniquement)
ALTER TABLE public.stock_mouvements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stock_mouvements_select" ON public.stock_mouvements;
CREATE POLICY "stock_mouvements_select" ON public.stock_mouvements FOR SELECT
  USING (
    public.is_super_admin()
    OR (
      etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() IN ('patron', 'gerant')
    )
  );

DROP POLICY IF EXISTS "stock_mouvements_insert" ON public.stock_mouvements;
CREATE POLICY "stock_mouvements_insert" ON public.stock_mouvements FOR INSERT
  WITH CHECK (
    public.is_super_admin()
    OR (
      etablissement_id = public.get_my_etablissement_id()
      AND public.get_my_role() IN ('patron', 'gerant')
      AND public.is_etablissement_actif(etablissement_id)
    )
  );

DROP POLICY IF EXISTS "stock_mouvements_update" ON public.stock_mouvements;
CREATE POLICY "stock_mouvements_update" ON public.stock_mouvements FOR UPDATE
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

DROP POLICY IF EXISTS "stock_mouvements_delete" ON public.stock_mouvements;
CREATE POLICY "stock_mouvements_delete" ON public.stock_mouvements FOR DELETE
  USING (public.is_super_admin());

-- Publication Realtime idempotente pour le journal stock
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'stock_mouvements'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.stock_mouvements;
    END IF;
  END IF;
EXCEPTION WHEN others THEN
  -- Ignore si l'instance n'autorise pas la modification de publication
  NULL;
END $$;

-- 4. Déduction automatique du stock SEULEMENT APRÈS PAIEMENT VALIDÉ (ENCAISSEE)
--    - Ne diminue PAS à la commande serveur (EN_ATTENTE)
--    - Ne diminue PAS à la validation bon caisse (VALIDEE)
--    - Ne diminue PAS pendant la préparation cuisine
--    - Ne diminue PAS deux fois (verrou NEW.stock_deduit)
--    - Ne bloque JAMAIS une vente si stock insuffisant (clamp >= 0)
--    - Ignore les plats sans ingrédients liés (recette = [])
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
  v_stock_row record;
  v_old_qty numeric(12,3);
  v_new_qty numeric(12,3);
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

      -- Recette embarquée dans l'article, sinon repli sur la recette actuelle du menu
      v_recipe := CASE
        WHEN jsonb_typeof(v_item->'recette') = 'array' AND jsonb_array_length(v_item->'recette') > 0
          THEN v_item->'recette'
        ELSE '[]'::jsonb
      END;

      IF jsonb_array_length(v_recipe) = 0 THEN
        v_menu_id_raw := COALESCE(v_item->>'menu_id', '');
        IF v_menu_id_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          SELECT COALESCE(m.recette, '[]'::jsonb)
          INTO v_recipe
          FROM public.menus m
          WHERE m.id = v_menu_id_raw::uuid
            AND m.etablissement_id = NEW.etablissement_id
          LIMIT 1;
          IF v_recipe IS NULL OR jsonb_typeof(v_recipe) <> 'array' THEN
            v_recipe := '[]'::jsonb;
          END IF;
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

        v_old_qty := GREATEST(0, COALESCE(v_stock_row.quantite, 0));
        v_new_qty := GREATEST(0, round((v_old_qty - v_rec_qty)::numeric, 3));

        UPDATE public.stock
        SET quantite = v_new_qty,
            updated_at = now()
        WHERE id = v_stock_id
          AND etablissement_id = NEW.etablissement_id;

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

-- 5. Journalisation automatique des approvisionnements dans stock_mouvements
CREATE OR REPLACE FUNCTION public.add_stock_on_approvisionnement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_stock_row record;
  v_old_qty numeric(12,3);
  v_new_qty numeric(12,3);
BEGIN
  SELECT s.id, s.nom, s.unite, s.quantite
  INTO v_stock_row
  FROM public.stock s
  WHERE s.id = NEW.stock_id
    AND s.etablissement_id = NEW.etablissement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  v_old_qty := GREATEST(0, COALESCE(v_stock_row.quantite, 0));
  v_new_qty := GREATEST(0, round((v_old_qty + NEW.quantite)::numeric, 3));

  UPDATE public.stock
  SET quantite = v_new_qty,
      prix_achat_unitaire = CASE WHEN NEW.prix_achat_unitaire > 0 THEN NEW.prix_achat_unitaire ELSE prix_achat_unitaire END,
      updated_at = now()
  WHERE id = NEW.stock_id
    AND etablissement_id = NEW.etablissement_id;

  INSERT INTO public.stock_mouvements (
    etablissement_id, stock_id, stock_nom, unite, type_mouvement,
    quantite_delta, ancienne_quantite, nouvelle_quantite,
    plat_nom, reference, note, cree_par
  ) VALUES (
    NEW.etablissement_id,
    NEW.stock_id,
    v_stock_row.nom,
    v_stock_row.unite,
    'ajout',
    round(NEW.quantite::numeric, 3),
    v_old_qty,
    v_new_qty,
    NULL,
    NULLIF(NEW.fournisseur, ''),
    COALESCE(NULLIF(NEW.note, ''), CASE WHEN NULLIF(NEW.fournisseur, '') IS NOT NULL THEN 'Approvisionnement (' || NEW.fournisseur || ')' ELSE 'Approvisionnement' END),
    NULLIF(NEW.cree_par, '')
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_add_stock_on_appro ON public.approvisionnements;
CREATE TRIGGER trg_add_stock_on_appro
  AFTER INSERT ON public.approvisionnements
  FOR EACH ROW EXECUTE FUNCTION public.add_stock_on_approvisionnement();

-- 6. RPC employee_get_workspace : retourne stock_mouvements & approvisionnements uniquement au Patron / Gérant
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

-- 7. RPC employee_mutate_workspace : ajout update_menu, update_stock, photo_url stock & journalisation mouvements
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
