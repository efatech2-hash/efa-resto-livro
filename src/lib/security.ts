import {z} from 'zod';
import type {Employe, FormuleId, ModePaiement, RoleType} from '../types/efa';

// ============================================================================
// 1. SANITIZATION & XSS / URL PROTECTION
// ============================================================================

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function sanitizeText(value: unknown, maxLength = 300): string {
  const str = typeof value === 'string' ? value : String(value ?? '');
  return str
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function sanitizeMultilineText(value: unknown, maxLength = 1000): string {
  const str = typeof value === 'string' ? value : String(value ?? '');
  return str.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLength);
}

export function escapeHtml(value: unknown): string {
  const str = typeof value === 'string' ? value : String(value ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_LOCAL_ASSET_RE = /^\/(?:src\/assets\/images\/|pwa-|apple-touch-icon|favicon|logo-)[a-zA-Z0-9._/-]+$/;

export function sanitizeImageUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Allow strictly raster image data URLs (never SVG or HTML)
  if (trimmed.toLowerCase().startsWith('data:')) {
    if (!SAFE_DATA_IMAGE_RE.test(trimmed)) return null;
    if (trimmed.length > 2_500_000) return null;
    return trimmed;
  }

  // Allow bundled static assets without path traversal
  if (trimmed.startsWith('/')) {
    if (trimmed.includes('..') || trimmed.startsWith('//')) return null;
    return SAFE_LOCAL_ASSET_RE.test(trimmed) ? trimmed : null;
  }

  // Allow strictly HTTPS URLs (blocks javascript:, vbscript:, file:, http:)
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (/\.svg(\?.*)?$/i.test(parsed.pathname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isSafeExternalUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// ============================================================================
// 2. FILE UPLOAD SECURITY (EXTENSION + SIZE + REAL MAGIC BYTES)
// ============================================================================

const BLOCKED_UPLOAD_EXT_RE =
  /\.(exe|dll|bat|cmd|com|msi|scr|vbs|vbe|js|mjs|cjs|jsx|ts|tsx|php|phtml|phar|py|rb|pl|sh|bash|zsh|svg|svgz|html|htm|xhtml|xml|asp|aspx|jsp|jar|apk|ipa)$/i;
const ALLOWED_IMAGE_MIME_RE =
  /^image\/(jpeg|jpg|pjpeg|jfif|png|x-png|webp|heic|heif|heic-sequence|heif-sequence|avif|bmp|x-ms-bmp|gif)$/i;
const GENERIC_BINARY_MIME_RE = /^application\/octet-stream$/i;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 Mo brut avant compression JPEG côté client

export type AcceptedImageMime =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'image/heic'
  | 'image/heif'
  | 'image/avif'
  | 'image/bmp'
  | 'image/gif';

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

export async function validateImageUploadFile(
  file: File
): Promise<{ok: true; mime: AcceptedImageMime} | {ok: false; error: string}> {
  if (!file) {
    return {ok: false, error: 'Aucun fichier sélectionné.'};
  }

  const fileName = (file.name || '').trim();
  if (fileName && BLOCKED_UPLOAD_EXT_RE.test(fileName)) {
    return {ok: false, error: 'Type de fichier interdit (exécutable, script ou SVG bloqué).'};
  }

  if (file.size <= 0) {
    return {ok: false, error: 'Fichier vide ou invalide. Veuillez reprendre la photo.'};
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    const sizeMo = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `Photo trop volumineuse (${sizeMo} Mo — maximum 20 Mo avant compression). Réduisez la résolution ou réessayez.`,
    };
  }

  const rawType = (file.type || '').trim();
  if (
    rawType &&
    !ALLOWED_IMAGE_MIME_RE.test(rawType) &&
    !GENERIC_BINARY_MIME_RE.test(rawType)
  ) {
    return {
      ok: false,
      error: `Format de fichier non pris en charge (${rawType}). Utilisez une photo JPG, PNG, WEBP ou HEIC.`,
    };
  }

  try {
    const buffer = await file.slice(0, 32).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 4) {
      return {ok: false, error: 'Fichier image corrompu ou incomplet.'};
    }

    // Bloquer exécutables PE (.exe/.dll "MZ"), binaires ELF, scripts "#!", XML/SVG/HTML/PHP
    const asciiPrefix = String.fromCharCode(...bytes.slice(0, 16)).toLowerCase();
    if (
      (bytes[0] === 0x4d && bytes[1] === 0x5a) || // MZ executable
      (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) || // ELF
      asciiPrefix.startsWith('#!') ||
      asciiPrefix.trimStart().startsWith('<svg') ||
      asciiPrefix.trimStart().startsWith('<?xml') ||
      asciiPrefix.trimStart().startsWith('<script') ||
      asciiPrefix.trimStart().startsWith('<!doctype') ||
      asciiPrefix.trimStart().startsWith('<html') ||
      asciiPrefix.trimStart().startsWith('<?php')
    ) {
      return {ok: false, error: 'Contenu dangereux détecté : import refusé.'};
    }

    // JPEG magic bytes: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return {ok: true, mime: 'image/jpeg'};
    }

    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return {ok: true, mime: 'image/png'};
    }

    // WEBP magic bytes: RIFF....WEBP
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return {ok: true, mime: 'image/webp'};
    }

    // ISO BMFF (HEIC / HEIF / AVIF caméra mobile) : "ftyp" aux octets 4..7 + brand aux octets 8..11
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 && // f
      bytes[5] === 0x74 && // t
      bytes[6] === 0x79 && // y
      bytes[7] === 0x70 // p
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
      if (HEIC_BRANDS.has(brand)) {
        return {
          ok: true,
          mime: brand === 'mif1' || brand === 'msf1' ? 'image/heif' : 'image/heic',
        };
      }
      if (AVIF_BRANDS.has(brand)) {
        return {ok: true, mime: 'image/avif'};
      }
      // Certains fichiers HEIF mobiles listent le brand compatible plus loin dans la boîte ftyp
      if (bytes.length >= 16) {
        const compatAscii = String.fromCharCode(...bytes.slice(12, Math.min(bytes.length, 32))).toLowerCase();
        for (const b of HEIC_BRANDS) {
          if (compatAscii.includes(b)) {
            return {ok: true, mime: b === 'mif1' || b === 'msf1' ? 'image/heif' : 'image/heic'};
          }
        }
        for (const b of AVIF_BRANDS) {
          if (compatAscii.includes(b)) {
            return {ok: true, mime: 'image/avif'};
          }
        }
      }
    }

    // GIF87a / GIF89a
    if (
      bytes.length >= 6 &&
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61
    ) {
      return {ok: true, mime: 'image/gif'};
    }

    // BMP: BM
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return {ok: true, mime: 'image/bmp'};
    }

    return {
      ok: false,
      error:
        'Ce fichier ne semble pas être une photo valide (JPG, PNG, WEBP, HEIC/HEIF). Vérifiez le format ou essayez depuis la galerie.',
    };
  } catch {
    return {ok: false, error: 'Impossible de lire cette photo sur votre appareil. Réessayez.'};
  }
}

// ============================================================================
// 3. ZOD VALIDATION SCHEMAS (CLIENT + SERVER BOUNDARY)
// ============================================================================

const uuidSchema = z.string().uuid('Identifiant invalide');

export const PatronLoginSchema = z.object({
  email: z.string().trim().email('Adresse e-mail invalide').max(254),
  password: z.string().min(6, 'Mot de passe trop court (6 caractères minimum)').max(128),
});

export const PatronRegisterSchema = z.object({
  email: z.string().trim().email('Adresse e-mail invalide').max(254),
  password: z.string().min(6, 'Mot de passe trop court (6 caractères minimum)').max(128),
  nom_etab: z.string().trim().min(2, 'Nom de l’établissement requis').max(120),
  nom_patron: z.string().trim().min(2, 'Votre nom est requis').max(120),
  telephone: z.string().trim().max(30).optional().default(''),
  ville: z.string().trim().max(80).optional().default('Lomé'),
  formule: z.enum(['bar', 'resto', 'premium']),
  sexe: z.enum(['homme', 'femme']),
});

export const EmployeePinSchema = z.object({
  codeEtab: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^EFA-[A-Z0-9]{4,12}$|^[A-Z0-9-]{4,20}$/, 'Code établissement invalide'),
  employeId: z.string().uuid().nullable().optional(),
  pin: z.string().trim().regex(/^\d{4}$/, 'Code PIN à 4 chiffres requis'),
});

export const RecetteIngredientSchema = z.object({
  stock_id: uuidSchema,
  nom: z.string().trim().min(1).max(120),
  quantite: z.number().finite().positive().max(10_000),
  unite: z.string().trim().max(40).optional(),
  quantite_destinee: z.number().finite().min(0, 'Quantité destinée négative interdite').max(1_000_000).nullable().optional(),
  quantite_destinee_restante: z.number().finite().min(0, 'Quantité destinée restante négative interdite').max(1_000_000).nullable().optional(),
});

export const DepenseSchema = z
  .object({
    etablissement_id: uuidSchema,
    type_depense: z.enum(['depense', 'achat_marchandise']),
    montant: z.number().finite().int('Le montant doit être un nombre entier').positive('Le montant doit être supérieur à 0').max(500_000_000),
    motif: z.string().trim().max(300).nullable().optional(),
    cree_par: z.string().trim().max(120).nullable().optional(),
    client_request_id: uuidSchema,
  })
  .superRefine((val, ctx) => {
    if (val.type_depense === 'depense' && !val.motif?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Le motif est obligatoire pour une dépense.',
        path: ['motif'],
      });
    }
  });

export const MenuSchema = z.object({
  etablissement_id: uuidSchema,
  nom: z.string().trim().min(1, 'Nom du produit requis').max(120),
  categorie: z.enum(['boisson', 'plat', 'grillade']),
  prix: z.number().finite().int().min(0, 'Prix négatif interdit').max(50_000_000),
  cout_revient: z.number().finite().int().min(0, 'Coût négatif interdit').max(50_000_000),
  photo_url: z.string().nullable().optional(),
  est_plat_du_jour: z.boolean(),
  est_epuise: z.boolean(),
  recette: z.array(RecetteIngredientSchema).max(50),
});

export const StockSchema = z.object({
  etablissement_id: uuidSchema,
  nom: z.string().trim().min(1, 'Nom de l’article requis').max(120),
  categorie: z.enum(['boisson', 'cuisine', 'hotel', 'autre']),
  unite: z.string().trim().min(1, 'Unité requise').max(40),
  quantite: z.number().finite().min(0, 'Quantité négative interdite').max(1_000_000),
  seuil_alerte: z.number().finite().min(0, 'Seuil négatif interdit').max(1_000_000),
  prix_achat_unitaire: z.number().finite().int().min(0, 'Prix négatif interdit').max(50_000_000),
  photo_url: z.string().nullable().optional(),
});

export const StockUpdateSchema = z.object({
  id: uuidSchema,
  etablissement_id: uuidSchema,
  nom: z.string().trim().min(1, 'Nom de l’article requis').max(120),
  categorie: z.enum(['boisson', 'cuisine', 'hotel', 'autre']),
  unite: z.string().trim().min(1, 'Unité requise').max(40),
  quantite: z.number().finite().min(0, 'Quantité négative interdite').max(1_000_000),
  ajout_quantite: z.number().finite().min(0, 'Ajout négatif interdit').max(1_000_000).optional().default(0),
  seuil_alerte: z.number().finite().min(0, 'Seuil négatif interdit').max(1_000_000),
  prix_achat_unitaire: z.number().finite().int().min(0, 'Prix négatif interdit').max(50_000_000),
  photo_url: z.string().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
  cree_par: z.string().trim().max(120).nullable().optional(),
});

export const ApprovisionnementSchema = z.object({
  etablissement_id: uuidSchema,
  stock_id: uuidSchema,
  quantite: z.number().finite().positive('La quantité doit être supérieure à 0').max(1_000_000),
  prix_achat_unitaire: z.number().finite().int().min(0, 'Prix négatif interdit').max(50_000_000),
  montant_total: z.number().finite().int().min(0).max(500_000_000),
  fournisseur: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
  cree_par: z.string().trim().max(120).nullable().optional(),
});

export const CommandeItemSchema = z.object({
  menu_id: uuidSchema,
  nom: z.string().trim().min(1).max(150),
  categorie: z.enum(['boisson', 'plat', 'grillade']),
  prix: z.number().finite().min(0, 'Prix article négatif interdit').max(50_000_000),
  cout_revient: z.number().finite().min(0).max(50_000_000),
  quantite: z.number().finite().int().min(1, 'Quantité minimale 1').max(500, 'Quantité max 500 par ligne'),
  recette: z.array(RecetteIngredientSchema).max(50).optional().default([]),
});

export const CreateCommandeSchema = z.object({
  etablissement_id: uuidSchema,
  numero_bon: z.string().trim().min(2).max(40),
  type_service: z.enum(['Table', 'Terrasse', 'A Emporter', 'Chambre', 'Livraison']),
  cible: z.string().trim().min(1).max(120),
  chambre_id: uuidSchema.nullable().optional(),
  sejour_id: uuidSchema.nullable().optional(),
  serveur_id: uuidSchema.nullable().optional(),
  serveur_nom: z.string().trim().min(1).max(120),
  items: z.array(CommandeItemSchema).min(1, 'Au moins un article requis').max(100),
  montant_items: z.number().finite().int().min(0).max(500_000_000),
  frais_livraison: z.number().finite().int().min(0).max(500_000),
  montant_total: z.number().finite().int().min(0).max(500_000_000),
  statut_caisse: z.enum(['EN_ATTENTE', 'VALIDEE', 'ENCAISSEE', 'CREDIT', 'SUR_CHAMBRE', 'ANNULEE']),
  statut_cuisine: z.enum(['EN_ATTENTE', 'EN_PREPARATION', 'PRET', 'SERVI']),
  stock_deduit: z.boolean().optional(),
  caissier_nom: z.string().trim().max(120).nullable().optional(),
  client_nom: z.string().trim().max(120).nullable().optional(),
  client_tel: z.string().trim().max(30).nullable().optional(),
  note: z.string().trim().max(400).nullable().optional(),
});

export const ChambreSchema = z.object({
  etablissement_id: uuidSchema,
  numero: z.string().trim().min(1, 'Numéro de chambre requis').max(20),
  type_chambre: z.enum(['Standard', 'Deluxe', 'Suite', 'Ventilateur', 'Climatisé']),
  prix_heure: z.number().finite().int().min(0, 'Tarif négatif interdit').max(10_000_000),
  prix_nuit: z.number().finite().int().min(0, 'Tarif négatif interdit').max(10_000_000),
  prix_journee: z.number().finite().int().min(0, 'Tarif négatif interdit').max(10_000_000),
  statut: z.enum(['LIBRE', 'OCCUPEE', 'EN_NETTOYAGE', 'RESERVEE', 'HORS_SERVICE']),
  photo_url: z.string().nullable().optional(),
});

export const CheckInSchema = z.object({
  etablissement_id: uuidSchema,
  chambre_id: uuidSchema,
  chambre_numero: z.string().trim().min(1).max(20),
  client_nom: z.string().trim().min(1, 'Nom du client requis').max(120),
  client_tel: z.string().trim().min(4, 'Numéro WhatsApp requis').max(30),
  piece_identite: z.string().trim().min(2).max(80),
  piece_type: z.string().trim().max(30).nullable().optional(),
  piece_numero: z.string().trim().min(2, 'Numéro de pièce requis').max(60),
  nb_personnes: z.number().finite().int().min(1).max(20),
  type_sejour: z.enum(['Heure', 'Nuit', 'Journée']),
  duree_prevue: z.number().finite().int().min(1).max(365),
  prix_unitaire: z.number().finite().int().min(0).max(10_000_000),
  montant_chambre: z.number().finite().int().min(0).max(500_000_000),
  acompte_verse: z.number().finite().int().min(0).max(500_000_000),
  heure_arrivee: z.string().min(10),
  heure_depart_prevue: z.string().min(10),
  receptionniste_nom: z.string().trim().max(120).nullable().optional(),
});

export const ReservationSchema = z.object({
  etablissement_id: uuidSchema,
  chambre_id: uuidSchema,
  client_nom: z.string().trim().min(1, 'Nom du client requis').max(120),
  client_tel: z.string().trim().min(4, 'Numéro WhatsApp requis').max(30),
  date_arrivee: z.string().min(10),
  date_depart: z.string().min(10),
  type_sejour: z.enum(['Heure', 'Nuit', 'Journée']),
  acompte: z.number().finite().int().min(1, 'Acompte obligatoire (> 0)').max(50_000_000),
});

export const TableReservationSchema = z.object({
  etablissement_id: uuidSchema,
  client_nom: z.string().trim().min(1, 'Nom client requis').max(120),
  client_tel: z.string().trim().max(30).optional().default(''),
  date_reservation: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  heure_reservation: z.string().trim().min(3).max(10),
  nb_personnes: z.number().finite().int().min(1).max(100),
  numero_table: z.string().trim().min(1).max(20),
});

export const EmployeCreateSchema = z.object({
  etablissement_id: uuidSchema,
  nom: z.string().trim().min(2, 'Nom de l’employé requis').max(120),
  role: z.enum([
    'caissier',
    'serveur',
    'cuisinier',
    'barman',
    'livreur',
    'receptionniste',
    'menage',
    'gerant',
  ]),
  sexe: z.enum(['homme', 'femme']),
  pin_code: z.string().trim().regex(/^\d{4}$/, 'Code PIN 4 chiffres requis'),
  telephone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email('Email invalide').max(254).nullable().optional(),
});

export const DeliveryOrderSchema = z.object({
  clientNom: z.string().trim().min(1, 'Nom client requis').max(120),
  clientTel: z.string().trim().min(4, 'Téléphone client requis').max(30),
  quartier: z.string().trim().min(1, 'Quartier requis').max(80),
  adresseDetail: z.string().trim().min(1, 'Adresse requise').max(250),
  fraisLivraison: z.number().finite().int().min(0).max(500_000),
  items: z.array(CommandeItemSchema).min(1, 'Au moins un article requis').max(100),
});

export function validateWithSchema<T>(
  schema: z.ZodType<T>,
  data: unknown
): {ok: true; data: T} | {ok: false; error: string} {
  const res = schema.safeParse(data);
  if (res.success) {
    return {ok: true, data: res.data};
  }
  const firstMsg = res.error.issues[0]?.message || 'Données invalides';
  return {ok: false, error: firstMsg};
}

// ============================================================================
// 4. CLIENT RATE LIMITER (ANTI BRUTE-FORCE & ANTI SPAM)
// ============================================================================

interface RateLimitBucket {
  timestamps: number[];
  blockedUntil: number;
}

const memoryBuckets = new Map<string, RateLimitBucket>();
const RATE_LIMIT_PREFIX = 'efa_rl_v1_';

function readBucket(key: string): RateLimitBucket {
  const mem = memoryBuckets.get(key);
  if (mem) return mem;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(`${RATE_LIMIT_PREFIX}${key}`);
      if (raw) {
        const parsed = JSON.parse(raw) as RateLimitBucket;
        if (parsed && Array.isArray(parsed.timestamps)) {
          memoryBuckets.set(key, parsed);
          return parsed;
        }
      }
    } catch {
      // Ignore storage failures
    }
  }
  return {timestamps: [], blockedUntil: 0};
}

function writeBucket(key: string, bucket: RateLimitBucket): void {
  memoryBuckets.set(key, bucket);
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(`${RATE_LIMIT_PREFIX}${key}`, JSON.stringify(bucket));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowMs: number,
  blockMs: number = windowMs
): {allowed: boolean; remaining: number; retryAfterSec: number} {
  const now = Date.now();
  const bucket = readBucket(key);

  if (bucket.blockedUntil > now) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000)),
    };
  }

  const fresh = bucket.timestamps.filter((ts) => now - ts < windowMs);
  if (fresh.length >= maxAttempts) {
    const nextBucket: RateLimitBucket = {
      timestamps: fresh,
      blockedUntil: now + blockMs,
    };
    writeBucket(key, nextBucket);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil(blockMs / 1000)),
    };
  }

  fresh.push(now);
  writeBucket(key, {timestamps: fresh, blockedUntil: 0});
  return {
    allowed: true,
    remaining: Math.max(0, maxAttempts - fresh.length),
    retryAfterSec: 0,
  };
}

export function peekRateLimit(key: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const bucket = readBucket(key);
  if (bucket.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000)),
    };
  }
  return {allowed: true, retryAfterSec: 0};
}

export function resetRateLimit(key: string): void {
  memoryBuckets.delete(key);
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(`${RATE_LIMIT_PREFIX}${key}`);
    } catch {
      // Ignore
    }
  }
}

// ============================================================================
// 5. STORAGE HYGIENE & PIN / TOKEN CLEANING
// ============================================================================

export function stripSensitivePinsFromEmployes(employes: Employe[]): Employe[] {
  return (employes || []).map((emp) => ({
    ...emp,
    pin_code: '****',
  }));
}

export function clearAllSensitiveClientStorage(): void {
  if (typeof localStorage !== 'undefined') {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          k === 'efa_employee_session_v1' ||
          k === 'efa_offline_queue_v1' ||
          k === 'efa_emp_sexe_v1' ||
          k.startsWith('efa_workspace_cache_v1_') ||
          k.startsWith('efa_emp_candidates_') ||
          k.startsWith('efa_user_sexe_') ||
          (k.startsWith('sb-') && k.includes('-auth-token'))
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignore storage access errors
    }
  }

  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.clear();
    } catch {
      // Ignore
    }
  }
  memoryBuckets.clear();
}

// ============================================================================
// 6. AUTHORIZATION / PROTECTED TAB GUARD
// ============================================================================

export type ProtectedTab =
  | 'serveur'
  | 'reservations_tables'
  | 'caissier'
  | 'cuisine'
  | 'livraison'
  | 'hotel'
  | 'config'
  | 'admin'
  | 'stats';

export function canAccessTab(
  tab: ProtectedTab,
  role: RoleType,
  formule: FormuleId
): boolean {
  const isPatron = role === 'patron';
  const isGerant = role === 'gerant';

  switch (tab) {
    case 'serveur':
      return isPatron || isGerant || role === 'serveur';
    case 'reservations_tables':
      return formule !== 'premium' && (isPatron || isGerant || role === 'serveur');
    case 'caissier':
      return isPatron || isGerant || role === 'caissier';
    case 'cuisine':
      return isPatron || isGerant
        ? formule !== 'bar'
        : role === 'cuisinier' || role === 'barman';
    case 'livraison':
      return isPatron || isGerant
        ? formule === 'resto' || formule === 'premium'
        : role === 'livreur';
    case 'hotel':
      return formule === 'premium' && (
        isPatron || isGerant || role === 'receptionniste' || role === 'menage'
      );
    case 'config':
      return isPatron;
    case 'admin':
      return isPatron || isGerant;
    case 'stats':
      return isPatron || isGerant;
    default:
      return false;
  }
}

export function isValidPaymentMode(mode: string): mode is ModePaiement {
  return [
    'mix by yas',
    'moov money',
    'wave',
    'orange money',
    'carte bancaire',
    'espèces',
    'credit',
  ].includes(mode.trim().toLowerCase());
}
