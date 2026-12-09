# Rapport d’Audit Sécurité — Mode Forteresse (EFA SUITE / EFA RESTO-LIVRO)

**Date** : 2026-12-09  
**Portée** : Application web/PWA React + Vite (`src/`, `index.html`, `vite.config.ts`, `public/_headers`), dépendances NPM, et base PostgreSQL / Storage Supabase (`supabase/schema.sql`, `supabase/migrations/20261209_forteresse_security.sql`).

---

## Synthèse des 6 Axes de Durcissement

### Axe 1 — Variables d’Environnement, Secrets & Hygiène Stockage Client
| Constat AVANT | Correction APRÈS |
|---|---|
| Session employé (`efa_employee_session_v1`) stockait le code PIN en clair dans `localStorage`. | Remplacement du PIN en clair par un jeton opaque serveur `sessionToken` (`tok:...` généré côté PostgreSQL dans `public.employee_sessions`, TTL 12 h) ; révocation à la déconnexion via `employee_logout`. |
| Le cache offline (`efa_workspace_cache_v1_*`) sauvegardait la colonne `pin_code` des employés en clair dans `localStorage`. | Masquage systématique via `stripSensitivePinsFromEmployes()` (`pin_code: '****'`) avant écriture dans `localStorage` (`src/lib/offlineSync.ts`). |
| Clés Supabase ou journaux sensibles à vérifier dans le frontend. | Scan complet `src/` (`grep`) : aucune clé `service_role`, aucun mot de passe ni secret en dur ; toutes les variables passent par `import.meta.env.VITE_*`. `.env*` est exclu dans `.gitignore` et `.env.example` ne contient aucun secret. |
| Traces résiduelles après déconnexion. | `clearAllSensitiveClientStorage()` purge `localStorage` (`efa_*`, jetons `sb-*-auth-token`), `sessionStorage` et les compteurs mémoire à chaque déconnexion. |

---

### Axe 2 — RLS (Row Level Security), Isolation Multi-Tenant & Sécurité Storage Supabase
Migration dédiée : `supabase/migrations/20261209_forteresse_security.sql` (synchronisée avec `supabase/schema.sql`).

#### 1. Activation RLS sur 100 % des tables (20 / 20)
1. `public.formules`
2. `public.etablissements`
3. `public.profils`
4. `public.employes`
5. `public.stock`
6. `public.approvisionnements`
7. `public.menus`
8. `public.chambres`
9. `public.reservations`
10. `public.sejours`
11. `public.commandes`
12. `public.paiements`
13. `public.livraisons`
14. `public.menage`
15. `public.abonnements`
16. `public.clients_whatsapp`
17. `public.reservations_tables`
18. `public.employee_sessions` *(nouvelle table interne — politique `employee_sessions_deny_all`)*
19. `public.login_rate_limits` *(nouvelle table interne — politique `login_rate_limits_deny_all`)*
20. `public.security_audit_logs` *(nouvelle table d’audit — lecture réservée `super_admin`, écriture directe bloquée)*

#### 2. Corrections Anti-Escalade & Anti-IDOR
- **`profils` (`profils_update_own` + trigger `prevent_privilege_escalation`)** : Un utilisateur authentifié ne peut plus modifier son `role` (blocage d’auto-promotion `super_admin`), son `etablissement_id` ni son statut `actif`.
- **`etablissements` (trigger `protect_etablissement_plan`)** : Seul le `super_admin` peut changer `formule`, `statut_abonnement` ou `abonnement_expire_le` (blocage d’auto-activation gratuite de la formule `premium`).
- **`abonnements` (`abonnements_insert`)** : Insertion limitée aux paiements légitimes côté serveur/super-admin avec montant et formule validés.
- **RBAC strict dans `employee_mutate_workspace`** : Vérification de session par jeton opaque `tok:...` (ou PIN avec verrouillage serveur après 5 échecs), contrôle de rôle par action (`serveur`, `caissier`, `cuisinier`, `barman`, `livreur`, `receptionniste`, `menage`, `gerant`) et journalisation dans `security_audit_logs`.

#### 3. Sécurité Storage (`storage.objects`)
- Création du bucket privé `efa-suite-produits` (`public = false`, taille max 5 Mo, types autorisés strictement `image/jpeg`, `image/png`, `image/webp` — SVG exclu).
- 4 politiques RLS dédiées sur `storage.objects` :
  - `storage_efa_select`
  - `storage_efa_insert`
  - `storage_efa_update`
  - `storage_efa_delete`
  Restreignant l’accès aux fichiers préfixés par l’`etablissement_id` du propriétaire (`auth.uid()`) ou du `super_admin`.

---

### Axe 3 — Validation Active des Entrées (Zod + Contraintes & Triggers PostgreSQL)
| Couche | Protections appliquées |
|---|---|
| **Frontend (`src/lib/security.ts`)** | Schémas `zod` (`PatronLoginSchema`, `PatronRegisterSchema`, `EmployeePinSchema`, `MenuSchema`, `StockSchema`, `ApprovisionnementSchema`, `CommandeItemSchema`, `CreateCommandeSchema`, `ChambreSchema`, `CheckInSchema`, `ReservationSchema`, `TableReservationSchema`, `EmployeCreateSchema`, `DeliveryOrderSchema`) validés avant tout appel RPC ou requête Supabase (`App.tsx`, `AuthScreen.tsx`, `MenuStockView.tsx`, `HotelView.tsx`, `ServeurView.tsx`). Quantités strictement bornées (`1..500`, max 100 lignes par commande), montants/prix entiers `>= 0`. |
| **PostgreSQL (`CHECK` + `validate_commande_server`)** | Contraintes `CHECK` sur `menus`, `stock`, `approvisionnements`, `chambres`, `reservations`, `sejours`, `commandes`, `paiements`, `abonnements`. Le trigger `validate_commande_server` recalcule côté serveur les prix unitaires depuis `public.menus`, rejette les quantités `<= 0` ou `> 500`, vérifie `montant_items` et `montant_total`, et empêche toute falsification de prix côté client. |

---

### Axe 4 — Audit des Dépendances & Nettoyage
- **Paquets inutilisés supprimés de `package.json`** : `@google/genai`, `dotenv`, `express`, `motion`, `@types/express`.
- **Résultat `bun audit`** : 0 vulnérabilité dans les dépendances d’exécution navigateur/Supabase (`react`, `react-dom`, `@supabase/supabase-js`, `jspdf`, `lucide-react`, `zod`). Les 7 alertes signalées par `bun audit` concernent uniquement des outils de build dev (`vite-plugin-pwa > workbox-build > glob > minimatch / cross-spawn`), sans exposition en production client.

---

### Axe 5 — Authentification, Sessions & Protection des Routes
- **Vérification JWT active** : `loadProfilAndData()` vérifie systématiquement la session via `supabase.auth.getUser()` avant de charger les données de l’établissement.
- **Garde d’accès explicite (`<ProtectedRoute>`)** : Chaque vue métier (`serveur`, `reservations_tables`, `caissier`, `cuisine`, `livraison`, `hotel`, `config`, `admin`, `stats`) est encapsulée dans `<ProtectedRoute allowed={canAccessTab(...)}>` dans `src/App.tsx`, bloquant tout accès hors rôle ou hors formule (ex. `config` réservé au `patron`, `hotel` réservé à la formule `premium`).
- **Route Super Admin (`/#/super-admin`)** : Protégée par authentification `supabase.auth.signInWithPassword`, vérification stricte `profil.role === 'super_admin'`, et limitation de débit anti brute-force.

---

### Axe 6 — Durcissement Applicatif (XSS, Uploads, Rate Limiting & Headers HTTP)
1. **Anti-XSS & URLs sûres** :
   - Suppression de tous les puits DOM risqués (`innerHTML` remplacé par `replaceChildren()` dans `src/utils/ticketPdf.ts` ; `grep` sur `src/` confirme `0` occurrences de `innerHTML`, `outerHTML`, `dangerouslySetInnerHTML`, `eval`, `new Function`, `document.write`).
   - Validation stricte de toutes les URLs d’images (`sanitizeImageUrl`) bloquant `javascript:`, `data:text/html`, `http://` et `.svg`, aussi bien sur la recherche en ligne (`src/utils/dishImageSearch.ts`) que sur les balises `<img>` (`MenuStockView.tsx`, `HotelView.tsx`, `ServeurView.tsx`).
   - Nettoyage des chaînes utilisateur (`sanitizeText`, `sanitizeMultilineText`, `escapeHtml`).
2. **Contrôle binaire des uploads (`validateImageUploadFile`)** :
   - Vérification des signatures magiques (JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, WEBP `RIFF....WEBP`), taille max 8 Mo, et blocage explicite des exécutables/scripts (`MZ`, `ELF`, `#!`, `<svg`, `<?xml`, `<script`, `<!doctype`, `<html`, `<?php` et extensions `.exe`, `.js`, `.php`, `.svg`, `.html`, etc.).
3. **Anti Brute-Force (Rate Limiting)** :
   - Limitation client (`checkRateLimit` : 5 tentatives / 5 min sur login Patron, login Employé PIN, bascule PIN, et Super Admin) doublée côté serveur PostgreSQL dans `login_rate_limits`.
4. **En-têtes HTTP & CSP** :
   - `index.html` : balises `<meta http-equiv="Content-Security-Policy">` (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`) et `<meta name="referrer" content="strict-origin-when-cross-origin" />`.
   - `vite.config.ts` : `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=()` (sans `X-Frame-Options` en dev pour préserver la compatibilité iframe).
   - `public/_headers` : configuration complète de production incluant `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `Cross-Origin-Opener-Policy: same-origin`, et CSP avec `frame-ancestors 'none'` et `upgrade-insecure-requests`.

---

## Déploiement Base de Données Requis
Exécuter le script `supabase/migrations/20261209_forteresse_security.sql` dans l’éditeur SQL de votre projet Supabase (ou via CLI Supabase) afin d’appliquer les nouvelles tables internes, politiques RLS, triggers serveur et règles Storage sur l’environnement distant.
