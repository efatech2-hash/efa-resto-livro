-- ============================================================================
-- EFA RESTO-LIVRO — Schéma Complet PostgreSQL + RLS + Triggers + Realtime
-- À coller et exécuter dans l'Éditeur SQL de Supabase
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABLE FORMULES (Tarifs & Limites strictes modifiables par Super-Admin)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.formules (
  id text PRIMARY KEY CHECK (id IN ('bar', 'resto', 'premium')),
  nom text NOT NULL,
  description text NOT NULL,
  prix_mensuel integer NOT NULL CHECK (prix_mensuel >= 0),
  prix_annuel integer NOT NULL CHECK (prix_annuel >= 0),
  max_employes integer NOT NULL,
  max_appareils integer NOT NULL,
  max_tables integer, -- NULL = illimité
  max_produits integer, -- NULL = illimité
  max_chambres integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.formules (id, nom, description, prix_mensuel, prix_annuel, max_employes, max_appareils, max_tables, max_produits, max_chambres)
VALUES
  ('bar', 'Formules BAR', 'Boissons seulement · Serveur, Caissier, Stock Boissons, Paiement', 7500, 75000, 3, 3, 10, 30, 0),
  ('resto', 'Formules RESTO', 'Bar + Menu Plats + Cuisine + Crédit Client + Stats + Livraison', 20000, 200000, 9, 8, 25, 80, 0),
  ('premium', 'Formules PREMIUM', 'Tout RESTO + Module Hôtel Complet (Chambres, Check-in/out, Ménage)', 35000, 350000, 20, 15, NULL, NULL, 50)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. TABLE ETABLISSEMENTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.etablissements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nom text NOT NULL,
  code_etablissement text UNIQUE NOT NULL,
  telephone text,
  adresse text,
  ville text DEFAULT 'Lomé',
  formule text NOT NULL DEFAULT 'bar' REFERENCES public.formules(id),
  cycle_abonnement text NOT NULL DEFAULT 'mensuel' CHECK (cycle_abonnement IN ('mensuel', 'annuel')),
  statut_abonnement text NOT NULL DEFAULT 'essai' CHECK (statut_abonnement IN ('essai', 'actif', 'expire', 'bloque')),
  essai_debut timestamptz NOT NULL DEFAULT now(),
  essai_fin timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  abonnement_fin timestamptz,
  est_bloque boolean NOT NULL DEFAULT false,
  nb_tables integer NOT NULL DEFAULT 10,
  zones_livraison jsonb NOT NULL DEFAULT '[
    {"quartier":"Centre-ville","frais":500},
    {"quartier":"Bè","frais":500},
    {"quartier":"Agoè","frais":1000},
    {"quartier":"Adidogomé","frais":1000},
    {"quartier":"Tokoin","frais":500}
  ]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. TABLE PROFILS (Lien 1-1 avec auth.users)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profils (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  etablissement_id uuid REFERENCES public.etablissements(id) ON DELETE CASCADE,
  nom text NOT NULL,
  email text,
  telephone text,
  role text NOT NULL CHECK (role IN ('super_admin', 'patron', 'caissier', 'serveur', 'cuisinier', 'barman', 'livreur', 'receptionniste', 'menage', 'gerant')),
  sexe text NOT NULL DEFAULT 'homme' CHECK (sexe IN ('homme', 'femme')),
  actif boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 4. TABLE EMPLOYES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  profil_id uuid REFERENCES public.profils(id) ON DELETE SET NULL,
  nom text NOT NULL,
  telephone text,
  email text,
  role text NOT NULL CHECK (role IN ('patron', 'caissier', 'serveur', 'cuisinier', 'barman', 'livreur', 'receptionniste', 'menage', 'gerant')),
  sexe text NOT NULL DEFAULT 'homme' CHECK (sexe IN ('homme', 'femme')),
  pin_code text NOT NULL DEFAULT '1234',
  actif boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 5. TABLE STOCK
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  nom text NOT NULL,
  categorie text NOT NULL DEFAULT 'cuisine' CHECK (categorie IN ('boisson', 'cuisine', 'hotel', 'autre')),
  unite text NOT NULL DEFAULT 'unité',
  quantite numeric(12,2) NOT NULL DEFAULT 0,
  seuil_alerte numeric(12,2) NOT NULL DEFAULT 5,
  prix_achat_unitaire integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 6. TABLE APPROVISIONNEMENTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.approvisionnements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  stock_id uuid NOT NULL REFERENCES public.stock(id) ON DELETE CASCADE,
  quantite numeric(12,2) NOT NULL CHECK (quantite > 0),
  prix_achat_unitaire integer NOT NULL DEFAULT 0,
  montant_total integer NOT NULL DEFAULT 0,
  fournisseur text,
  note text,
  cree_par text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 7. TABLE MENUS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.menus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  nom text NOT NULL,
  categorie text NOT NULL CHECK (categorie IN ('boisson', 'plat', 'grillade')),
  prix integer NOT NULL CHECK (prix >= 0),
  cout_revient integer NOT NULL DEFAULT 0,
  photo_url text,
  est_plat_du_jour boolean NOT NULL DEFAULT false,
  est_epuise boolean NOT NULL DEFAULT false,
  recette jsonb NOT NULL DEFAULT '[]'::jsonb,
  actif boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 8. TABLE CHAMBRES (PREMIUM UNIQUEMENT)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.chambres (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  numero text NOT NULL,
  type_chambre text NOT NULL DEFAULT 'Standard' CHECK (type_chambre IN ('Standard', 'Deluxe', 'Suite', 'Ventilateur', 'Climatisé')),
  prix_heure integer NOT NULL DEFAULT 5000,
  prix_nuit integer NOT NULL DEFAULT 20000,
  prix_journee integer NOT NULL DEFAULT 15000,
  statut text NOT NULL DEFAULT 'LIBRE' CHECK (statut IN ('LIBRE', 'OCCUPEE', 'EN_NETTOYAGE', 'RESERVEE', 'HORS_SERVICE')),
  photo_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(etablissement_id, numero)
);

-- ----------------------------------------------------------------------------
-- 9. TABLE RESERVATIONS (PREMIUM UNIQUEMENT)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  chambre_id uuid NOT NULL REFERENCES public.chambres(id) ON DELETE CASCADE,
  client_nom text NOT NULL,
  client_tel text NOT NULL,
  date_arrivee timestamptz NOT NULL,
  date_depart timestamptz NOT NULL,
  type_sejour text NOT NULL DEFAULT 'Nuit' CHECK (type_sejour IN ('Heure', 'Nuit', 'Journée')),
  acompte integer NOT NULL DEFAULT 0,
  statut text NOT NULL DEFAULT 'CONFIRMEE' CHECK (statut IN ('CONFIRMEE', 'HONOREE', 'ANNULEE')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 10. TABLE SEJOURS (Check-in / Check-out - PREMIUM UNIQUEMENT)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sejours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  chambre_id uuid NOT NULL REFERENCES public.chambres(id) ON DELETE CASCADE,
  chambre_numero text NOT NULL,
  client_nom text NOT NULL,
  client_tel text NOT NULL,
  piece_identite text NOT NULL,
  piece_type text DEFAULT 'CENI',
  piece_numero text DEFAULT '',
  nb_personnes integer NOT NULL DEFAULT 1,
  type_sejour text NOT NULL CHECK (type_sejour IN ('Heure', 'Nuit', 'Journée')),
  duree_prevue integer NOT NULL DEFAULT 1,
  prix_unitaire integer NOT NULL DEFAULT 0,
  montant_chambre integer NOT NULL DEFAULT 0,
  supplement_prolongation integer NOT NULL DEFAULT 0,
  acompte_verse integer NOT NULL DEFAULT 0,
  heure_arrivee timestamptz NOT NULL DEFAULT now(),
  heure_depart_prevue timestamptz NOT NULL,
  heure_depart_reelle timestamptz,
  statut text NOT NULL DEFAULT 'EN_COURS' CHECK (statut IN ('EN_COURS', 'TERMINE')),
  receptionniste_nom text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 11. TABLE COMMANDES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commandes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  numero_bon text NOT NULL,
  type_service text NOT NULL CHECK (type_service IN ('Table', 'Terrasse', 'A Emporter', 'Chambre', 'Livraison')),
  cible text NOT NULL,
  chambre_id uuid REFERENCES public.chambres(id) ON DELETE SET NULL,
  sejour_id uuid REFERENCES public.sejours(id) ON DELETE SET NULL,
  serveur_id uuid REFERENCES public.employes(id) ON DELETE SET NULL,
  serveur_nom text NOT NULL,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  montant_items integer NOT NULL DEFAULT 0,
  frais_livraison integer NOT NULL DEFAULT 0,
  montant_total integer NOT NULL DEFAULT 0,
  statut_caisse text NOT NULL DEFAULT 'EN_ATTENTE' CHECK (statut_caisse IN ('EN_ATTENTE', 'VALIDEE', 'ENCAISSEE', 'CREDIT', 'SUR_CHAMBRE', 'ANNULEE')),
  statut_cuisine text NOT NULL DEFAULT 'EN_ATTENTE' CHECK (statut_cuisine IN ('EN_ATTENTE', 'EN_PREPARATION', 'PRET', 'SERVI')),
  stock_deduit boolean NOT NULL DEFAULT false,
  caissier_nom text,
  client_nom text,
  client_tel text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  validated_at timestamptz,
  paid_at timestamptz
);

-- ----------------------------------------------------------------------------
-- 12. TABLE PAIEMENTS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.paiements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  commande_id uuid REFERENCES public.commandes(id) ON DELETE SET NULL,
  sejour_id uuid REFERENCES public.sejours(id) ON DELETE SET NULL,
  type_paiement text NOT NULL DEFAULT 'commande' CHECK (type_paiement IN ('commande', 'sejour_checkout', 'reglement_credit', 'acompte_reservation')),
  mode_paiement text NOT NULL CHECK (lower(mode_paiement) IN ('mix by yas', 'moov money', 'wave', 'orange money', 'carte bancaire', 'espèces', 'especes', 'credit')),
  montant integer NOT NULL CHECK (montant >= 0),
  client_nom text,
  client_tel text,
  est_regle boolean NOT NULL DEFAULT true,
  caissier_nom text NOT NULL,
  reference text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 13. TABLE LIVRAISONS (RESTO & PREMIUM)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.livraisons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  commande_id uuid NOT NULL REFERENCES public.commandes(id) ON DELETE CASCADE,
  client_nom text NOT NULL,
  client_tel text NOT NULL,
  quartier text NOT NULL,
  adresse_detail text NOT NULL,
  frais_livraison integer NOT NULL DEFAULT 0,
  montant_a_encaisser integer NOT NULL DEFAULT 0,
  livreur_id uuid REFERENCES public.employes(id) ON DELETE SET NULL,
  livreur_nom text,
  statut text NOT NULL DEFAULT 'EN_ATTENTE' CHECK (statut IN ('EN_ATTENTE', 'EN_COURS', 'LIVRE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);

-- ----------------------------------------------------------------------------
-- 14. TABLE MENAGE (PREMIUM)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.menage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  chambre_id uuid NOT NULL REFERENCES public.chambres(id) ON DELETE CASCADE,
  chambre_numero text NOT NULL,
  sejour_id uuid REFERENCES public.sejours(id) ON DELETE SET NULL,
  statut text NOT NULL DEFAULT 'A_NETTOYER' CHECK (statut IN ('A_NETTOYER', 'EN_COURS', 'NETTOYEE')),
  agent_nom text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- ----------------------------------------------------------------------------
-- 15. TABLE ABONNEMENTS (Paiements SaaS des établissements)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.abonnements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  formule text NOT NULL REFERENCES public.formules(id),
  cycle text NOT NULL CHECK (cycle IN ('mensuel', 'annuel')),
  montant integer NOT NULL DEFAULT 0,
  mode_paiement text NOT NULL CHECK (lower(mode_paiement) IN ('mix by yas', 'moov money', 'wave', 'orange money', 'carte bancaire', 'espèces', 'especes', 'essai gratuit')),
  reference_transaction text,
  statut text NOT NULL DEFAULT 'PAYE' CHECK (statut IN ('EN_ATTENTE', 'PAYE', 'REFUSE')),
  periode_debut timestamptz NOT NULL DEFAULT now(),
  periode_fin timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 16. TABLE CLIENTS WHATSAPP (Partagée Resto / Bar / Livraison / Hôtel)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clients_whatsapp (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  nom text NOT NULL DEFAULT 'Client',
  numero text NOT NULL,
  type text NOT NULL DEFAULT 'resto' CHECK (type IN ('resto', 'hotel', 'livraison', 'manuel')),
  piece_type text,
  piece_numero text,
  dernier_bon text,
  dernier_montant integer,
  date_creation timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, numero)
);

-- ----------------------------------------------------------------------------
-- 17. TABLE RESERVATIONS_TABLES (Bar-Resto : Réservations de Tables)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reservations_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  client_nom text NOT NULL,
  client_tel text NOT NULL DEFAULT '',
  date_reservation date NOT NULL,
  heure_reservation text NOT NULL,
  nb_personnes integer NOT NULL DEFAULT 2,
  numero_table text NOT NULL,
  statut text NOT NULL DEFAULT 'EN_ATTENTE' CHECK (statut IN ('EN_ATTENTE', 'VALIDEE', 'ANNULEE')),
  cree_par text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 18. TABLES INTERNES DE SÉCURITÉ (RLS VERROUILLÉ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_sessions (
  token_hash text PRIMARY KEY,
  employe_id uuid NOT NULL REFERENCES public.employes(id) ON DELETE CASCADE,
  etablissement_id uuid NOT NULL REFERENCES public.etablissements(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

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

-- ----------------------------------------------------------------------------
-- INDEXES DE PERFORMANCE
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_profils_etab ON public.profils(etablissement_id);
CREATE INDEX IF NOT EXISTS idx_etablissements_code ON public.etablissements(code_etablissement);
CREATE INDEX IF NOT EXISTS idx_employes_etab ON public.employes(etablissement_id);
CREATE INDEX IF NOT EXISTS idx_employes_etab_pin ON public.employes(etablissement_id, pin_code);
CREATE INDEX IF NOT EXISTS idx_menus_etab ON public.menus(etablissement_id);
CREATE INDEX IF NOT EXISTS idx_stock_etab ON public.stock(etablissement_id);
CREATE INDEX IF NOT EXISTS idx_commandes_etab_date ON public.commandes(etablissement_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_paiements_etab_date ON public.paiements(etablissement_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_livraisons_etab ON public.livraisons(etablissement_id, statut);
CREATE INDEX IF NOT EXISTS idx_chambres_etab ON public.chambres(etablissement_id);
CREATE INDEX IF NOT EXISTS idx_sejours_etab ON public.sejours(etablissement_id, statut);
CREATE INDEX IF NOT EXISTS idx_menage_etab ON public.menage(etablissement_id, statut);
CREATE INDEX IF NOT EXISTS idx_clients_whatsapp_ws_date ON public.clients_whatsapp(workspace_id, date_creation DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_tables_etab_date ON public.reservations_tables(etablissement_id, date_reservation DESC);
CREATE INDEX IF NOT EXISTS idx_employee_sessions_emp ON public.employee_sessions(employe_id, etablissement_id);
CREATE INDEX IF NOT EXISTS idx_security_audit_logs_etab ON public.security_audit_logs(etablissement_id, created_at DESC);

-- Helper normalisation + upsert sans doublon pour clients_whatsapp
CREATE OR REPLACE FUNCTION public.normalize_wa_phone(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean text;
BEGIN
  v_clean := regexp_replace(COALESCE(p_raw, ''), '[^0-9]', '', 'g');
  IF v_clean = '' THEN
    RETURN '';
  END IF;
  IF left(v_clean, 2) = '00' AND length(v_clean) > 2 THEN
    v_clean := substr(v_clean, 3);
  END IF;
  IF length(v_clean) = 8 THEN
    v_clean := '228' || v_clean;
  END IF;
  RETURN v_clean;
END;
$$;

DROP FUNCTION IF EXISTS public.upsert_client_whatsapp(uuid, text, text, text, text, integer);
DROP FUNCTION IF EXISTS public.upsert_client_whatsapp(uuid, text, text, text, text, integer, text, text);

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
-- FONCTIONS HELPER RLS (SECURITY DEFINER -> ZÉRO RÉCURSION RLS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profils WHERE id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_my_etablissement_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT etablissement_id FROM public.profils WHERE id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profils WHERE id = auth.uid() AND role = 'super_admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_etablissement_actif(p_etab_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.etablissements e
    WHERE e.id = p_etab_id
      AND e.est_bloque = false
      AND (
        (e.statut_abonnement = 'actif' AND (e.abonnement_fin IS NULL OR e.abonnement_fin >= now()))
        OR
        (e.statut_abonnement = 'essai' AND e.essai_fin >= now())
      )
  );
$$;

-- ----------------------------------------------------------------------------
-- RPC : BOOTSTRAP SUPER-ADMIN (1ère exécution uniquement, verrouillé ensuite)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bootstrap_super_admin(p_nom text DEFAULT 'Super Admin EFA')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_exists boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.profils WHERE role = 'super_admin') INTO v_exists;
  IF v_exists THEN
    RAISE EXCEPTION 'Un Super-Admin existe déjà sur la plateforme';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;

  INSERT INTO public.profils (id, etablissement_id, nom, email, role)
  VALUES (v_uid, NULL, COALESCE(NULLIF(trim(p_nom), ''), 'Super Admin EFA'), v_email, 'super_admin')
  ON CONFLICT (id) DO UPDATE
    SET role = 'super_admin', etablissement_id = NULL, nom = EXCLUDED.nom;

  RETURN jsonb_build_object('ok', true, 'role', 'super_admin');
END;
$$;

-- ----------------------------------------------------------------------------
-- RPC : INSCRIPTION PATRON + CRÉATION ÉTABLISSEMENT (7 jours d'essai gratuit)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_patron_establishment(
  p_nom_etab text,
  p_nom_patron text,
  p_telephone text DEFAULT '',
  p_ville text DEFAULT 'Lomé',
  p_formule text DEFAULT 'resto',
  p_sexe text DEFAULT 'homme'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_etab_id uuid;
  v_code text;
  v_tables integer := 10;
  v_sexe text := CASE WHEN lower(trim(COALESCE(p_sexe, 'homme'))) = 'femme' THEN 'femme' ELSE 'homme' END;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF EXISTS (SELECT 1 FROM public.profils WHERE id = v_uid AND etablissement_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Ce compte est déjà rattaché à un établissement';
  END IF;

  IF p_formule NOT IN ('bar', 'resto', 'premium') THEN
    RAISE EXCEPTION 'Formule invalide';
  END IF;

  IF p_formule = 'resto' THEN v_tables := 20; END IF;
  IF p_formule = 'premium' THEN v_tables := 30; END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
  v_code := 'EFA-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO public.etablissements (nom, code_etablissement, telephone, ville, formule, statut_abonnement, essai_debut, essai_fin, nb_tables)
  VALUES (trim(p_nom_etab), v_code, p_telephone, COALESCE(NULLIF(trim(p_ville), ''), 'Lomé'), p_formule, 'essai', now(), now() + interval '7 days', v_tables)
  RETURNING id INTO v_etab_id;

  INSERT INTO public.profils (id, etablissement_id, nom, email, telephone, role, sexe)
  VALUES (v_uid, v_etab_id, trim(p_nom_patron), v_email, p_telephone, 'patron', v_sexe)
  ON CONFLICT (id) DO UPDATE
    SET etablissement_id = v_etab_id, nom = EXCLUDED.nom, telephone = EXCLUDED.telephone, role = 'patron', sexe = v_sexe;

  INSERT INTO public.employes (etablissement_id, profil_id, nom, telephone, email, role, sexe, pin_code)
  VALUES (v_etab_id, v_uid, trim(p_nom_patron), p_telephone, v_email, 'patron', v_sexe, '0000');

  INSERT INTO public.abonnements (etablissement_id, formule, cycle, montant, mode_paiement, reference_transaction, statut, periode_debut, periode_fin)
  VALUES (v_etab_id, p_formule, 'mensuel', 0, 'essai gratuit', 'ESSAI-7J', 'PAYE', now(), now() + interval '7 days');

  RETURN jsonb_build_object('ok', true, 'etablissement_id', v_etab_id, 'code_etablissement', v_code);
END;
$$;

-- ----------------------------------------------------------------------------
-- RPC : LISTE DES EMPLOYÉS ACTIFS PAR CODE ÉTABLISSEMENT (Connexion sans email)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_active_employees_for_login(p_code_etab text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_code text := upper(trim(COALESCE(p_code_etab, '')));
  v_etab_id uuid;
  v_etab_nom text;
  v_etab_code text;
  v_etab_formule text;
  v_etab_ville text;
  v_emps jsonb;
BEGIN
  IF v_clean_code = '' THEN
    RAISE EXCEPTION 'Code établissement requis';
  END IF;

  SELECT id, nom, code_etablissement, formule, ville
  INTO v_etab_id, v_etab_nom, v_etab_code, v_etab_formule, v_etab_ville
  FROM public.etablissements
  WHERE code_etablissement = v_clean_code
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT id, nom, code_etablissement, formule, ville
    INTO v_etab_id, v_etab_nom, v_etab_code, v_etab_formule, v_etab_ville
    FROM public.etablissements
    WHERE upper(trim(code_etablissement)) = v_clean_code
    LIMIT 1;
  END IF;

  IF v_etab_id IS NULL THEN
    RAISE EXCEPTION 'Code établissement introuvable';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('id', e.id, 'nom', e.nom, 'role', e.role, 'sexe', COALESCE(e.sexe, 'homme'))
      ORDER BY e.nom ASC
    ),
    '[]'::jsonb
  )
  INTO v_emps
  FROM public.employes e
  WHERE e.etablissement_id = v_etab_id
    AND e.actif = true
    AND e.role <> 'patron';

  RETURN jsonb_build_object(
    'etablissement', jsonb_build_object(
      'id', v_etab_id,
      'nom', v_etab_nom,
      'code_etablissement', v_etab_code,
      'formule', v_etab_formule,
      'ville', v_etab_ville
    ),
    'employes', v_emps
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- HELPER SESSIONS EMPLOYÉS (Token opaque SHA-256 ou PIN 4 chiffres)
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

  IF NOT FOUND OR v_emp.actif = false OR v_secret = '' THEN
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

-- ----------------------------------------------------------------------------
-- RPC : CONNEXION EMPLOYÉ PAR CODE ÉTABLISSEMENT + PIN (RATE-LIMIT + TOKEN)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.verify_employee_pin_login(text, text, text);
DROP FUNCTION IF EXISTS public.verify_employee_pin_login(text, uuid, text);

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

-- ----------------------------------------------------------------------------
-- RPC : LECTURE WORKSPACE POUR EMPLOYÉ CONNECTÉ PAR TOKEN OU PIN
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

-- ----------------------------------------------------------------------------
-- RPC : MUTATIONS POS POUR EMPLOYÉ CONNECTÉ PAR TOKEN OU PIN (RBAC STRICT)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.employee_mutate_workspace(uuid, uuid, text, text, jsonb);
DROP FUNCTION IF EXISTS public.employee_mutate_workspace(text, uuid, uuid, jsonb, text);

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

-- ----------------------------------------------------------------------------
-- TRIGGERS MÉTIER : LIMITES STRICTES PAR FORMULE + STOCK AUTO + HÔTEL AUTO
-- ----------------------------------------------------------------------------

-- A. Vérification limite employés
CREATE OR REPLACE FUNCTION public.check_employe_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_formule text;
  v_max integer;
  v_count integer;
BEGIN
  SELECT formule INTO v_formule FROM public.etablissements WHERE id = NEW.etablissement_id;
  SELECT max_employes INTO v_max FROM public.formules WHERE id = v_formule;
  SELECT count(*) INTO v_count FROM public.employes WHERE etablissement_id = NEW.etablissement_id AND actif = true;

  IF v_count >= v_max THEN
    RAISE EXCEPTION 'Limite de % employés atteinte pour la formule %. Passez à une formule supérieure.', v_max, upper(v_formule);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_employe_limit ON public.employes;
CREATE TRIGGER trg_check_employe_limit
  BEFORE INSERT ON public.employes
  FOR EACH ROW EXECUTE FUNCTION public.check_employe_limit();

-- B. Vérification limite produits menu & restrictions BAR
CREATE OR REPLACE FUNCTION public.check_menu_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_formule text;
  v_max integer;
  v_count integer;
BEGIN
  SELECT formule INTO v_formule FROM public.etablissements WHERE id = NEW.etablissement_id;
  SELECT max_produits INTO v_max FROM public.formules WHERE id = v_formule;

  IF v_formule = 'bar' AND NEW.categorie IN ('plat', 'grillade') THEN
    RAISE EXCEPTION 'La formule BAR autorise uniquement les boissons. Passez à RESTO pour ajouter des plats.';
  END IF;

  IF v_max IS NOT NULL THEN
    SELECT count(*) INTO v_count FROM public.menus WHERE etablissement_id = NEW.etablissement_id AND actif = true;
    IF v_count >= v_max THEN
      RAISE EXCEPTION 'Limite de % produits atteinte pour la formule %.', v_max, upper(v_formule);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_menu_limit ON public.menus;
CREATE TRIGGER trg_check_menu_limit
  BEFORE INSERT ON public.menus
  FOR EACH ROW EXECUTE FUNCTION public.check_menu_limit();

-- C. Vérification limite tables sur etablissements
CREATE OR REPLACE FUNCTION public.check_tables_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
BEGIN
  SELECT max_tables INTO v_max FROM public.formules WHERE id = NEW.formule;
  IF v_max IS NOT NULL AND NEW.nb_tables > v_max THEN
    RAISE EXCEPTION 'La formule % limite le nombre de tables à %.', upper(NEW.formule), v_max;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_tables_limit ON public.etablissements;
CREATE TRIGGER trg_check_tables_limit
  BEFORE INSERT OR UPDATE OF nb_tables, formule ON public.etablissements
  FOR EACH ROW EXECUTE FUNCTION public.check_tables_limit();

-- D. Vérification module Hôtel & limite chambres (PREMIUM uniquement)
CREATE OR REPLACE FUNCTION public.check_chambre_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_formule text;
  v_max integer;
  v_count integer;
BEGIN
  SELECT formule INTO v_formule FROM public.etablissements WHERE id = NEW.etablissement_id;
  IF v_formule <> 'premium' THEN
    RAISE EXCEPTION 'Le module Hôtel est réservé à la formule PREMIUM.';
  END IF;

  SELECT max_chambres INTO v_max FROM public.formules WHERE id = v_formule;
  SELECT count(*) INTO v_count FROM public.chambres WHERE etablissement_id = NEW.etablissement_id;
  IF v_count >= v_max THEN
    RAISE EXCEPTION 'Limite de % chambres atteinte pour la formule PREMIUM.', v_max;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_chambre_limit ON public.chambres;
CREATE TRIGGER trg_check_chambre_limit
  BEFORE INSERT ON public.chambres
  FOR EACH ROW EXECUTE FUNCTION public.check_chambre_limit();

-- E. Vérification livraison autorisée (RESTO & PREMIUM)
CREATE OR REPLACE FUNCTION public.check_livraison_formule()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_formule text;
BEGIN
  SELECT formule INTO v_formule FROM public.etablissements WHERE id = NEW.etablissement_id;
  IF v_formule = 'bar' THEN
    RAISE EXCEPTION 'Le module Livraison nécessite la formule RESTO ou PREMIUM.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_livraison_formule ON public.livraisons;
CREATE TRIGGER trg_check_livraison_formule
  BEFORE INSERT ON public.livraisons
  FOR EACH ROW EXECUTE FUNCTION public.check_livraison_formule();

-- F. Diminution automatique du stock à la validation caisse
CREATE OR REPLACE FUNCTION public.deduct_stock_on_order_validation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item jsonb;
  v_rec jsonb;
  v_item_qty numeric;
  v_rec_qty numeric;
  v_stock_id uuid;
BEGIN
  IF NEW.statut_caisse IN ('VALIDEE', 'ENCAISSEE', 'CREDIT', 'SUR_CHAMBRE') AND COALESCE(NEW.stock_deduit, false) = false THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(NEW.items, '[]'::jsonb))
    LOOP
      v_item_qty := COALESCE((v_item->>'quantite')::numeric, 1);
      FOR v_rec IN SELECT * FROM jsonb_array_elements(COALESCE(v_item->'recette', '[]'::jsonb))
      LOOP
        IF v_rec->>'stock_id' IS NOT NULL AND v_rec->>'stock_id' <> '' THEN
          v_stock_id := (v_rec->>'stock_id')::uuid;
          v_rec_qty := COALESCE((v_rec->>'quantite')::numeric, 0) * v_item_qty;
          UPDATE public.stock
          SET quantite = GREATEST(0, quantite - v_rec_qty),
              updated_at = now()
          WHERE id = v_stock_id AND etablissement_id = NEW.etablissement_id;
        END IF;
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

-- G. Mise à jour automatique du stock lors d'un approvisionnement
CREATE OR REPLACE FUNCTION public.add_stock_on_approvisionnement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.stock
  SET quantite = quantite + NEW.quantite,
      prix_achat_unitaire = CASE WHEN NEW.prix_achat_unitaire > 0 THEN NEW.prix_achat_unitaire ELSE prix_achat_unitaire END,
      updated_at = now()
  WHERE id = NEW.stock_id AND etablissement_id = NEW.etablissement_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_add_stock_on_appro ON public.approvisionnements;
CREATE TRIGGER trg_add_stock_on_appro
  AFTER INSERT ON public.approvisionnements
  FOR EACH ROW EXECUTE FUNCTION public.add_stock_on_approvisionnement();

-- H. Déclenchement automatique Ménage lors du check-out hôtel
CREATE OR REPLACE FUNCTION public.trigger_menage_on_checkout()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.statut = 'EN_COURS' AND NEW.statut = 'TERMINE' THEN
    UPDATE public.chambres
    SET statut = 'EN_NETTOYAGE'
    WHERE id = NEW.chambre_id;

    INSERT INTO public.menage (etablissement_id, chambre_id, chambre_numero, sejour_id, statut)
    VALUES (NEW.etablissement_id, NEW.chambre_id, NEW.chambre_numero, NEW.id, 'A_NETTOYER');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_menage_on_checkout ON public.sejours;
CREATE TRIGGER trg_menage_on_checkout
  AFTER UPDATE ON public.sejours
  FOR EACH ROW EXECUTE FUNCTION public.trigger_menage_on_checkout();

-- I. Activation immédiate / upgrade lors d'un paiement abonnement PAYE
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

DROP TRIGGER IF EXISTS trg_activate_on_subscription ON public.abonnements;
CREATE TRIGGER trg_activate_on_subscription
  AFTER INSERT OR UPDATE ON public.abonnements
  FOR EACH ROW EXECUTE FUNCTION public.activate_establishment_on_subscription();

-- I2. Validation serveur autoritaire des commandes (prix catalogue + bornes)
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

-- J. Synchronisation automatique clients_whatsapp sur Commandes / Livraisons / Séjours / Réservations
CREATE OR REPLACE FUNCTION public.sync_client_whatsapp_from_record()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_TABLE_NAME = 'commandes' THEN
    PERFORM public.upsert_client_whatsapp(
      NEW.etablissement_id,
      NEW.client_nom,
      NEW.client_tel,
      CASE
        WHEN NEW.type_service = 'Chambre' THEN 'hotel'
        WHEN NEW.type_service = 'Livraison' THEN 'livraison'
        ELSE 'resto'
      END,
      NEW.numero_bon,
      NEW.montant_total
    );
  ELSIF TG_TABLE_NAME = 'livraisons' THEN
    PERFORM public.upsert_client_whatsapp(
      NEW.etablissement_id,
      NEW.client_nom,
      NEW.client_tel,
      'livraison',
      NULL,
      NEW.montant_a_encaisser
    );
  ELSIF TG_TABLE_NAME = 'sejours' THEN
    PERFORM public.upsert_client_whatsapp(
      NEW.etablissement_id,
      NEW.client_nom,
      NEW.client_tel,
      'hotel',
      'CH-' || COALESCE(NEW.chambre_numero, ''),
      NEW.montant_chambre,
      NEW.piece_type,
      NEW.piece_numero
    );
  ELSIF TG_TABLE_NAME = 'reservations' THEN
    PERFORM public.upsert_client_whatsapp(
      NEW.etablissement_id,
      NEW.client_nom,
      NEW.client_tel,
      'hotel',
      'RES',
      NEW.acompte
    );
  ELSIF TG_TABLE_NAME = 'reservations_tables' THEN
    PERFORM public.upsert_client_whatsapp(
      NEW.etablissement_id,
      NEW.client_nom,
      NEW.client_tel,
      'resto',
      'RES-T' || COALESCE(NEW.numero_table, ''),
      NULL
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_wa_commandes ON public.commandes;
CREATE TRIGGER trg_sync_wa_commandes
  AFTER INSERT OR UPDATE OF client_tel, client_nom ON public.commandes
  FOR EACH ROW EXECUTE FUNCTION public.sync_client_whatsapp_from_record();

DROP TRIGGER IF EXISTS trg_sync_wa_livraisons ON public.livraisons;
CREATE TRIGGER trg_sync_wa_livraisons
  AFTER INSERT ON public.livraisons
  FOR EACH ROW EXECUTE FUNCTION public.sync_client_whatsapp_from_record();

DROP TRIGGER IF EXISTS trg_sync_wa_sejours ON public.sejours;
CREATE TRIGGER trg_sync_wa_sejours
  AFTER INSERT ON public.sejours
  FOR EACH ROW EXECUTE FUNCTION public.sync_client_whatsapp_from_record();

DROP TRIGGER IF EXISTS trg_sync_wa_reservations ON public.reservations;
CREATE TRIGGER trg_sync_wa_reservations
  AFTER INSERT ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.sync_client_whatsapp_from_record();

DROP TRIGGER IF EXISTS trg_sync_wa_reservations_tables ON public.reservations_tables;
CREATE TRIGGER trg_sync_wa_reservations_tables
  AFTER INSERT ON public.reservations_tables
  FOR EACH ROW EXECUTE FUNCTION public.sync_client_whatsapp_from_record();

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY (RLS) + POLICIES SANS RÉCURSION
-- ----------------------------------------------------------------------------
ALTER TABLE public.formules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.etablissements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profils ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approvisionnements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chambres ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sejours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commandes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paiements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.livraisons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.abonnements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients_whatsapp ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations_tables ENABLE ROW LEVEL SECURITY;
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

-- 1. FORMULES : lecture publique authentifiée/anon, modification Super-Admin uniquement
DROP POLICY IF EXISTS "formules_select_all" ON public.formules;
CREATE POLICY "formules_select_all" ON public.formules FOR SELECT USING (true);

DROP POLICY IF EXISTS "formules_update_super_admin" ON public.formules;
CREATE POLICY "formules_update_super_admin" ON public.formules FOR UPDATE
  USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- 2. PROFILS (anti-auto-élévation vers super_admin ou autre établissement)
DROP POLICY IF EXISTS "profils_select" ON public.profils;
CREATE POLICY "profils_select" ON public.profils FOR SELECT
  USING (id = auth.uid() OR public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());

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

-- 3. ETABLISSEMENTS (champs abonnement protégés par trigger)
DROP POLICY IF EXISTS "etab_select" ON public.etablissements;
CREATE POLICY "etab_select" ON public.etablissements FOR SELECT
  USING (public.is_super_admin() OR id = public.get_my_etablissement_id());

DROP POLICY IF EXISTS "etab_update" ON public.etablissements;
CREATE POLICY "etab_update" ON public.etablissements FOR UPDATE
  USING (public.is_super_admin() OR (id = public.get_my_etablissement_id() AND public.get_my_role() = 'patron'))
  WITH CHECK (public.is_super_admin() OR (id = public.get_my_etablissement_id() AND public.get_my_role() = 'patron'));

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

-- 4. ABONNEMENTS (Seul Super-Admin passe PAYE ; Patron peut soumettre EN_ATTENTE)
DROP POLICY IF EXISTS "abonnements_select" ON public.abonnements;
CREATE POLICY "abonnements_select" ON public.abonnements FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());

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

DROP POLICY IF EXISTS "abonnements_update_sa" ON public.abonnements;
CREATE POLICY "abonnements_update_sa" ON public.abonnements FOR UPDATE
  USING (public.is_super_admin());

-- 5. STORAGE BUCKET & RLS POLICIES (efa-suite-produits)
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

-- Helper macro logique : Lecture établissement + Écriture uniquement si abonnement actif (non bloqué / non expiré)
-- Tables opérationnelles : employes, stock, approvisionnements, menus, chambres, reservations, sejours, commandes, paiements, livraisons, menage

-- EMPLOYES
DROP POLICY IF EXISTS "employes_select" ON public.employes;
CREATE POLICY "employes_select" ON public.employes FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "employes_write" ON public.employes;
CREATE POLICY "employes_write" ON public.employes FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.get_my_role() = 'patron' AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.get_my_role() = 'patron' AND public.is_etablissement_actif(etablissement_id)));

-- STOCK
DROP POLICY IF EXISTS "stock_select" ON public.stock;
CREATE POLICY "stock_select" ON public.stock FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "stock_write" ON public.stock;
CREATE POLICY "stock_write" ON public.stock FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- APPROVISIONNEMENTS
DROP POLICY IF EXISTS "appro_select" ON public.approvisionnements;
CREATE POLICY "appro_select" ON public.approvisionnements FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "appro_write" ON public.approvisionnements;
CREATE POLICY "appro_write" ON public.approvisionnements FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- MENUS
DROP POLICY IF EXISTS "menus_select" ON public.menus;
CREATE POLICY "menus_select" ON public.menus FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "menus_write" ON public.menus;
CREATE POLICY "menus_write" ON public.menus FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- COMMANDES
DROP POLICY IF EXISTS "commandes_select" ON public.commandes;
CREATE POLICY "commandes_select" ON public.commandes FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "commandes_write" ON public.commandes;
CREATE POLICY "commandes_write" ON public.commandes FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- PAIEMENTS
DROP POLICY IF EXISTS "paiements_select" ON public.paiements;
CREATE POLICY "paiements_select" ON public.paiements FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "paiements_write" ON public.paiements;
CREATE POLICY "paiements_write" ON public.paiements FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- LIVRAISONS
DROP POLICY IF EXISTS "livraisons_select" ON public.livraisons;
CREATE POLICY "livraisons_select" ON public.livraisons FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "livraisons_write" ON public.livraisons;
CREATE POLICY "livraisons_write" ON public.livraisons FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- CHAMBRES
DROP POLICY IF EXISTS "chambres_select" ON public.chambres;
CREATE POLICY "chambres_select" ON public.chambres FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "chambres_write" ON public.chambres;
CREATE POLICY "chambres_write" ON public.chambres FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- RESERVATIONS
DROP POLICY IF EXISTS "reservations_select" ON public.reservations;
CREATE POLICY "reservations_select" ON public.reservations FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "reservations_write" ON public.reservations;
CREATE POLICY "reservations_write" ON public.reservations FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- SEJOURS
DROP POLICY IF EXISTS "sejours_select" ON public.sejours;
CREATE POLICY "sejours_select" ON public.sejours FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "sejours_write" ON public.sejours;
CREATE POLICY "sejours_write" ON public.sejours FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- MENAGE
DROP POLICY IF EXISTS "menage_select" ON public.menage;
CREATE POLICY "menage_select" ON public.menage FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "menage_write" ON public.menage;
CREATE POLICY "menage_write" ON public.menage FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- CLIENTS WHATSAPP
DROP POLICY IF EXISTS "clients_whatsapp_select" ON public.clients_whatsapp;
CREATE POLICY "clients_whatsapp_select" ON public.clients_whatsapp FOR SELECT
  USING (public.is_super_admin() OR workspace_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "clients_whatsapp_write" ON public.clients_whatsapp;
CREATE POLICY "clients_whatsapp_write" ON public.clients_whatsapp FOR ALL
  USING (public.is_super_admin() OR (workspace_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(workspace_id)))
  WITH CHECK (public.is_super_admin() OR (workspace_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(workspace_id)));

-- RESERVATIONS TABLES
DROP POLICY IF EXISTS "reservations_tables_select" ON public.reservations_tables;
CREATE POLICY "reservations_tables_select" ON public.reservations_tables FOR SELECT
  USING (public.is_super_admin() OR etablissement_id = public.get_my_etablissement_id());
DROP POLICY IF EXISTS "reservations_tables_write" ON public.reservations_tables;
CREATE POLICY "reservations_tables_write" ON public.reservations_tables FOR ALL
  USING (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)))
  WITH CHECK (public.is_super_admin() OR (etablissement_id = public.get_my_etablissement_id() AND public.is_etablissement_actif(etablissement_id)));

-- ----------------------------------------------------------------------------
-- MIGRATION IDEMPOTENTE PAIEMENTS TOGO & RÔLES ÉQUIPE
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  UPDATE public.paiements
  SET mode_paiement = CASE lower(trim(mode_paiement))
    WHEN 'flooz' THEN 'mix by yas'
    WHEN 'mixx by yas' THEN 'mix by yas'
    WHEN 'mix by yas' THEN 'mix by yas'
    WHEN 'moov money' THEN 'moov money'
    WHEN 'wave' THEN 'wave'
    WHEN 'orange money' THEN 'orange money'
    WHEN 'carte bancaire' THEN 'carte bancaire'
    WHEN 'especes' THEN 'espèces'
    WHEN 'espèces' THEN 'espèces'
    WHEN 'credit' THEN 'credit'
    ELSE 'espèces'
  END;

  UPDATE public.abonnements
  SET mode_paiement = CASE lower(trim(mode_paiement))
    WHEN 'flooz' THEN 'mix by yas'
    WHEN 'mixx by yas' THEN 'mix by yas'
    WHEN 'mix by yas' THEN 'mix by yas'
    WHEN 'moov money' THEN 'moov money'
    WHEN 'wave' THEN 'wave'
    WHEN 'orange money' THEN 'orange money'
    WHEN 'carte bancaire' THEN 'carte bancaire'
    WHEN 'especes' THEN 'espèces'
    WHEN 'espèces' THEN 'espèces'
    WHEN 'essai gratuit' THEN 'essai gratuit'
    ELSE 'mix by yas'
  END;

  UPDATE public.formules SET nom = 'Formules BAR' WHERE id = 'bar';
  UPDATE public.formules SET nom = 'Formules RESTO' WHERE id = 'resto';
  UPDATE public.formules SET nom = 'Formules PREMIUM' WHERE id = 'premium';

  ALTER TABLE public.profils ADD COLUMN IF NOT EXISTS sexe text NOT NULL DEFAULT 'homme';
  ALTER TABLE public.employes ADD COLUMN IF NOT EXISTS sexe text NOT NULL DEFAULT 'homme';
  ALTER TABLE public.sejours ADD COLUMN IF NOT EXISTS piece_type text DEFAULT 'CENI';
  ALTER TABLE public.sejours ADD COLUMN IF NOT EXISTS piece_numero text DEFAULT '';
  ALTER TABLE public.clients_whatsapp ADD COLUMN IF NOT EXISTS piece_type text;
  ALTER TABLE public.clients_whatsapp ADD COLUMN IF NOT EXISTS piece_numero text;

  FOR v_con IN
    SELECT conname, conrelid::regclass AS tbl
    FROM pg_constraint
    WHERE contype = 'c'
      AND conrelid IN ('public.paiements'::regclass, 'public.abonnements'::regclass, 'public.employes'::regclass, 'public.profils'::regclass)
      AND (
        pg_get_constraintdef(oid) ILIKE '%mode_paiement%'
        OR pg_get_constraintdef(oid) ILIKE '%role%'
        OR pg_get_constraintdef(oid) ILIKE '%sexe%'
      )
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', v_con.tbl, v_con.conname);
  END LOOP;

  ALTER TABLE public.paiements ADD CONSTRAINT paiements_mode_paiement_check
    CHECK (lower(mode_paiement) IN ('mix by yas', 'moov money', 'flooz', 't-money', 'tmoney', 'mixx', 'wave', 'orange money', 'carte bancaire', 'espèces', 'especes', 'credit'));

  ALTER TABLE public.abonnements ADD CONSTRAINT abonnements_mode_paiement_check
    CHECK (lower(mode_paiement) IN ('mix by yas', 'moov money', 'flooz', 't-money', 'tmoney', 'mixx', 'wave', 'orange money', 'carte bancaire', 'espèces', 'especes', 'essai gratuit'));

  ALTER TABLE public.employes ADD CONSTRAINT employes_role_check
    CHECK (role IN ('patron', 'caissier', 'serveur', 'cuisinier', 'barman', 'livreur', 'receptionniste', 'menage', 'gerant'));

  ALTER TABLE public.profils ADD CONSTRAINT profils_role_check
    CHECK (role IN ('super_admin', 'patron', 'caissier', 'serveur', 'cuisinier', 'barman', 'livreur', 'receptionniste', 'menage', 'gerant'));

  ALTER TABLE public.employes ADD CONSTRAINT employes_sexe_check
    CHECK (sexe IN ('homme', 'femme'));

  ALTER TABLE public.profils ADD CONSTRAINT profils_sexe_check
    CHECK (sexe IN ('homme', 'femme'));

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

-- ----------------------------------------------------------------------------
-- REALTIME PUBLICATION (Idempotent, zéro erreur doublon)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'etablissements', 'formules', 'employes', 'menus', 'commandes',
    'stock', 'paiements', 'livraisons', 'chambres', 'reservations',
    'sejours', 'menage', 'abonnements', 'clients_whatsapp', 'reservations_tables'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables
  LOOP
    BEGIN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', v_table);
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    EXCEPTION
      WHEN duplicate_object THEN NULL;
      WHEN others THEN NULL;
    END;
  END LOOP;
END $$;
