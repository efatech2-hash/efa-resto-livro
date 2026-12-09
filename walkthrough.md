# Security Summary

EFA RESTO-LIVRO (EFA SUITE) has been hardened across all layers (client application, dependencies, HTTP headers/CSP, and Supabase PostgreSQL + Storage) without modifying visual layouts, workflows, or FR/EN/AR translations:

- **Secrets & Session Hygiene**: Removed plaintext employee PIN persistence from `localStorage` (`efa_employee_session_v1` now stores opaque `tok:...` server tokens from `public.employee_sessions`; `efa_workspace_cache_v1_*` masks PINs as `'****'`). Confirmed zero hardcoded secrets in `src/` and clean logout wiping across `localStorage`, `sessionStorage`, memory buckets, and Supabase Auth.
- **Database & Storage Isolation (Supabase)**: Enabled RLS on all 20 tables (`formules`, `etablissements`, `profils`, `employes`, `stock`, `approvisionnements`, `menus`, `chambres`, `reservations`, `sejours`, `commandes`, `paiements`, `livraisons`, `menage`, `abonnements`, `clients_whatsapp`, `reservations_tables`, `employee_sessions`, `login_rate_limits`, `security_audit_logs`). Added anti-escalation triggers on `profils` and `etablissements`, server-side order pricing triggers, strict per-role RBAC checks in `employee_mutate_workspace`, and private Storage bucket (`efa-suite-produits`) policies.
- **Active Input & Upload Validation**: Enforced `zod` schemas on all mutations and login forms, numeric `CHECK` constraints in PostgreSQL, and magic-byte binary verification (`validateImageUploadFile`) for JPEG/PNG/WEBP uploads.
- **Route/Tab Protection & Brute-Force Defense**: Added JWT verification via `supabase.auth.getUser()`, `<ProtectedRoute>` guards with `canAccessTab`, and 5-attempt / 5-minute client + server rate limiting on Patron, Employee PIN, and Super Admin logins.
- **XSS & Security Headers**: Eliminated unsafe DOM sinks (`replaceChildren()` instead of `innerHTML`), enforced HTTPS/raster-only `sanitizeImageUrl` + `escapeHtml`, and configured CSP + security headers in `index.html`, `vite.config.ts`, and `public/_headers`.
- **Dependency Cleanup**: Removed unused `@google/genai`, `dotenv`, `express`, `motion`, and `@types/express`.

---

## PoC Verification

All security controls below were verified by TypeScript compilation (`npm run lint`), production build (`npm run build`), static source scans, and automated executable PoC tests via `npx tsx`:

### 1. Malicious File Upload & XSS Payload Rejection
- **Attack simulated**:
  - Uploading an executable masquerading as PNG (`evil.png` with `MZ` header `[0x4d, 0x5a, ...]`).
  - Uploading `<svg onload=alert(1)>`, `<script>alert(1)</script>` disguised as `.jpg`, and `<?php system(1); ?>` double-extension (`shell.php.jpg`).
  - Injecting dangerous URLs (`javascript:alert(1)`, `data:text/html,<script>alert(1)</script>`, insecure `http://...`) and HTML characters (`<script>alert(1)</script>`).
- **Result**:
  - `validateImageUploadFile()` rejected every spoofed executable/script/SVG payload (`ok: false`), while accepting valid PNG (`89 50 4E 47`) and JPEG (`FF D8 FF`) binary headers (`ok: true`).
  - `sanitizeImageUrl()` returned `null` for `javascript:`, `data:text/html`, and `http://` URLs while preserving `https://` and raster `data:image/png;base64,...` URLs.
  - `escapeHtml()` escaped HTML tags (`&lt;script&gt;...`), `sanitizeText()` stripped null/control bytes, and `grep` across `src/` confirmed zero `innerHTML`, `outerHTML`, `dangerouslySetInnerHTML`, `eval(`, `new Function`, or `document.write` sinks.

### 2. Price, Quantity & Role Tampering Rejection
- **Attack simulated**:
  - Submitting negative dish price (`prix: -500`) in `MenuSchema` and negative room rate (`prix_heure: -100`) in `ChambreSchema`.
  - Ordering `quantite: 501` or `prix: -100` in `CreateCommandeSchema`.
  - Attempting to create an employee with `role: 'patron'` via `EmployeCreateSchema` or pay with an unknown payment method (`'hacked'`).
- **Result**:
  - All tampered payloads were rejected (`success: false`) by Zod schemas and `isValidPaymentMode()`, while valid payloads (`quantite: 2`, `prix: 2500`, `Wave`) passed cleanly.
  - PostgreSQL `validate_commande_server` trigger and `CHECK` constraints enforce authoritative `menus.prix` lookup and quantity bounds (`1..500`) server-side.

### 3. Cross-Tenant IDOR, Privilege Escalation & Unauthorized Route Access
- **Attack simulated**:
  - Checking whether `serveur`, `caissier`, or `gerant` can open restricted tabs (`admin`, `stats`, `config`), whether a non-`premium` establishment can open `hotel`, or whether a `serveur` can open `cuisine`.
  - Checking employee cache/storage serialization for exposed PIN codes.
- **Result**:
  - `canAccessTab()` denied `admin` for `serveur`, `stats` for `caissier`, `config` for `gerant`, `hotel` for non-`premium` formulas, and `cuisine` for `serveur`, while allowing `receptionniste` (`hotel` on `premium`) and `barman` (`cuisine`).
  - `stripSensitivePinsFromEmployes()` replaced `pin_code` with `'****'` before `localStorage` persistence.
  - `<ProtectedRoute>` blocks rendering unauthorized tabs in `App.tsx`, and Supabase triggers (`prevent_privilege_escalation`, `protect_etablissement_plan`) + 20 RLS policies enforce tenant isolation and prevent `super_admin` or free `premium` self-escalation.

### 4. Brute-Force Login & PIN Throttling
- **Attack simulated**:
  - Executing 6 consecutive login attempts against the same rate-limit bucket (`checkRateLimit('poc-pin', 5, 60000)`).
- **Result**:
  - Attempts 1 through 5 were allowed; the 6th attempt was blocked (`allowed: false`) with a non-zero `retryAfterSec` cooldown. Server-side `public.login_rate_limits` mirrors this lockout in PostgreSQL.

### 5. Build, Lint & Static Verification
- `tsc --noEmit` (`lint_applet`): **Passed (0 errors)**.
- `vite build` (`compile_applet`): **Passed (production bundle built cleanly)**.
- Static secret scan (`grep` across `src/`): **0 hardcoded secrets / keys**.
