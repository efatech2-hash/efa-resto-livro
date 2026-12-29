import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Camera,
  Download,
  ExternalLink,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  MessageCircle,
  PackagePlus,
  Pencil,
  Plus,
  Search,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  formatFormuleName,
  getWhatsAppFormuleUrl,
  type Approvisionnement,
  type ClientWhatsApp,
  type Commande,
  type Etablissement,
  type Formule,
  type FormuleId,
  type Livraison,
  type MenuItem,
  type Paiement,
  type RecetteIngredient,
  type Reservation,
  type Sejour,
  type StockItem,
  type StockMouvement,
} from '../types/efa';
import {
  estimateRemainingServings,
  formatQty,
  formatSignedQty,
  getDishRemainingAllocation,
  getStockAllocationSummary,
  getStockStatus,
  hasDishAllocation,
  isMovementToday,
  roundQty,
  safeQty,
  STOCK_UNIT_OPTIONS,
} from '../utils/stockUtils';
import {useI18n} from '../i18n/I18nContext';
import {
  buildMenuDuJourWhatsAppText,
  buildWhatsAppDirectUrl,
  downloadMenuDuJourImage,
  openWhatsAppUrl,
} from '../utils/whatsappClients';
import {searchDishImages, type DishImageResult} from '../utils/dishImageSearch';
import {WhatsAppClientsPanel} from './WhatsAppClientsPanel';
import {
  ApprovisionnementSchema,
  checkRateLimit,
  MenuSchema,
  sanitizeImageUrl,
  sanitizeText,
  StockSchema,
  validateImageUploadFile,
  validateWithSchema,
} from '../lib/security';

const MAX_PHOTO_DIMENSION = 560;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('READ_ERROR'));
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('READ_ERROR'));
      }
    };
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('DECODE_ERROR'));
    img.src = src;
  });
}

function computeScaledDimensions(srcW: number, srcH: number, maxDim = MAX_PHOTO_DIMENSION) {
  let width = Math.max(1, srcW);
  let height = Math.max(1, srcH);
  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.max(1, Math.round((height * maxDim) / width));
      width = maxDim;
    } else {
      width = Math.max(1, Math.round((width * maxDim) / height));
      height = maxDim;
    }
  }
  return {width, height};
}

/**
 * Pipeline unique Caméra + Galerie (Menu & Stock) :
 * - Vérifie sécurité, taille (<= 20 Mo brut) et signature binaire (JPG, PNG, WEBP, HEIC/HEIF, AVIF, BMP, GIF)
 * - Convertit toute image décodable en JPEG compressé <= 560 px
 * - N'efface jamais le formulaire et retourne un message français explicite en cas d'échec
 */
async function processAndCompressPhotoFile(
  file: File,
  quality = 0.76
): Promise<{ok: true; dataUrl: string} | {ok: false; error: string}> {
  const check = await validateImageUploadFile(file);
  if (!check.ok) {
    return {ok: false, error: check.error};
  }

  const isHeifFamily =
    check.mime === 'image/heic' || check.mime === 'image/heif' || check.mime === 'image/avif';

  const drawToJpeg = (source: CanvasImageSource, srcW: number, srcH: number): string | null => {
    const {width, height} = computeScaledDimensions(srcW, srcH);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    const compressed = canvas.toDataURL('image/jpeg', quality);
    return sanitizeImageUrl(compressed);
  };

  // 1) createImageBitmap : rapide, gère l'orientation EXIF et les très grandes photos mobiles
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const jpegUrl = drawToJpeg(bitmap, bitmap.width, bitmap.height);
      if (jpegUrl) return {ok: true, dataUrl: jpegUrl};
    } catch {
      // Fallback ci-dessous
    } finally {
      try {
        bitmap?.close();
      } catch {
        // Ignorer
      }
    }
  }

  // 2) URL.createObjectURL : évite de dupliquer des photos caméra 10-15 Mo en base64 avant compression
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await loadHtmlImage(objectUrl);
      const jpegUrl = drawToJpeg(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
      if (jpegUrl) return {ok: true, dataUrl: jpegUrl};
    } catch {
      // Fallback ci-dessous
    } finally {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignorer
      }
    }
  }

  // 3) Fallback FileReader DataURL (compatibilité anciens WebViews)
  try {
    const rawDataUrl = await readFileAsDataUrl(file);
    const img = await loadHtmlImage(rawDataUrl);
    const jpegUrl = drawToJpeg(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
    if (jpegUrl) return {ok: true, dataUrl: jpegUrl};
    const safeRaw = sanitizeImageUrl(rawDataUrl);
    if (safeRaw) return {ok: true, dataUrl: safeRaw};
  } catch {
    // Géré ci-dessous
  }

  if (isHeifFamily) {
    return {
      ok: false,
      error:
        'Votre téléphone a pris la photo en format HEIC/HEIF non lisible par ce navigateur. Choisissez une photo JPG/PNG depuis la galerie ou réglez l’appareil photo sur « Compatible / JPG ». Votre formulaire reste intact.',
    };
  }

  return {
    ok: false,
    error:
      'Impossible de lire ou convertir cette photo sur cet appareil. Essayez depuis la galerie ou enregistrez sans photo (le formulaire reste intact).',
  };
}

interface MenuStockViewProps {
  etab: Etablissement;
  formuleObj: Formule;
  formules: Formule[];
  menus: MenuItem[];
  stock: StockItem[];
  stockMouvements?: StockMouvement[];
  approvisionnements: Approvisionnement[];
  clientsWhatsApp?: ClientWhatsApp[];
  commandes?: Commande[];
  livraisons?: Livraison[];
  paiements?: Paiement[];
  sejours?: Sejour[];
  reservations?: Reservation[];
  operatorName: string;
  isPatron?: boolean;
  readOnly: boolean;
  onCreateMenu: (m: Omit<MenuItem, 'id' | 'created_at' | 'actif'>) => Promise<{ok: boolean; error?: string}>;
  onUpdateMenu?: (id: string, m: Omit<MenuItem, 'id' | 'created_at' | 'actif'>) => Promise<{ok: boolean; error?: string}>;
  onToggleMenuFlag: (id: string, field: 'est_plat_du_jour' | 'est_epuise', val: boolean) => Promise<void>;
  onDeleteMenu: (id: string) => Promise<{ok: boolean; error?: string}>;
  onCreateStock: (s: Omit<StockItem, 'id' | 'updated_at'>) => Promise<{ok: boolean; error?: string}>;
  onUpdateStock?: (params: {
    id: string;
    etablissement_id: string;
    nom: string;
    categorie: StockItem['categorie'];
    unite: string;
    quantite: number;
    ajout_quantite?: number;
    seuil_alerte: number;
    prix_achat_unitaire: number;
    photo_url?: string | null;
    note?: string | null;
  }) => Promise<{ok: boolean; error?: string}>;
  onDeleteStock: (id: string) => Promise<{ok: boolean; error?: string}>;
  onApprovisionner: (a: Omit<Approvisionnement, 'id' | 'created_at'>) => Promise<{ok: boolean; error?: string}>;
  onUpsertClientWhatsApp?: (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
  }) => Promise<{ok: boolean; error?: string}>;
  onDeleteClientWhatsApp?: (id: string) => Promise<{ok: boolean; error?: string}>;
}

export const MenuStockView: React.FC<MenuStockViewProps> = ({
  etab,
  formuleObj,
  formules,
  menus,
  stock,
  stockMouvements = [],
  approvisionnements,
  clientsWhatsApp = [],
  commandes = [],
  livraisons = [],
  paiements = [],
  sejours = [],
  reservations = [],
  operatorName,
  isPatron = true,
  readOnly,
  onCreateMenu,
  onUpdateMenu,
  onToggleMenuFlag,
  onDeleteMenu,
  onCreateStock,
  onUpdateStock,
  onDeleteStock,
  onApprovisionner,
  onUpsertClientWhatsApp,
  onDeleteClientWhatsApp,
}) => {
  const {t, lang} = useI18n();
  const isBarOnly = etab.formule === 'bar';
  const [subTab, setSubTab] = useState<'menu' | 'stock' | 'clients' | 'abonnement'>('menu');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!isPatron && subTab === 'abonnement') {
      setSubTab('menu');
    }
  }, [isPatron, subTab]);

  // Menu form (Create & Edit existing)
  const [showNewMenu, setShowNewMenu] = useState(false);
  const [editingMenu, setEditingMenu] = useState<MenuItem | null>(null);
  const [mNom, setMNom] = useState('');
  const [mCat, setMCat] = useState<'boisson' | 'plat' | 'grillade'>(isBarOnly ? 'boisson' : 'plat');
  const [mPrix, setMPrix] = useState('');
  const [mCout, setMCout] = useState('');
  const [mPhoto, setMPhoto] = useState('');
  const [mRecette, setMRecette] = useState<RecetteIngredient[]>([]);
  const [mPhotoBusy, setMPhotoBusy] = useState(false);
  const [menuModalError, setMenuModalError] = useState<string | null>(null);
  const [stockModalError, setStockModalError] = useState<string | null>(null);

  // Internet dish photo search (clean & empty on open, no default suggested dishes)
  const [photoQuery, setPhotoQuery] = useState('');
  const [photoSearchCustom, setPhotoSearchCustom] = useState(false);
  const [photoResults, setPhotoResults] = useState<DishImageResult[]>([]);
  const [photoSearching, setPhotoSearching] = useState(false);
  const [photoSearchedOnce, setPhotoSearchedOnce] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const restoredDraftRef = useRef<string | null>(null);

  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const menuDraftKey = `efa_menu_draft_v1_${etab.id}`;
  const menuPhotoDraftKey = `efa_menu_photo_draft_v1_${etab.id}`;
  const stockDraftKey = `efa_stock_draft_v1_${etab.id}`;
  const stockPhotoDraftKey = `efa_stock_photo_draft_v1_${etab.id}`;

  const clearMenuDraft = () => {
    try {
      window.sessionStorage.removeItem(menuDraftKey);
      window.sessionStorage.removeItem(menuPhotoDraftKey);
    } catch {
      // Ignore storage restrictions
    }
  };

  const clearStockDraft = () => {
    try {
      window.sessionStorage.removeItem(stockDraftKey);
      window.sessionStorage.removeItem(stockPhotoDraftKey);
    } catch {
      // Ignore storage restrictions
    }
  };

  const runImmediatePhotoSearch = async (raw: string) => {
    const clean = raw.trim();
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
    if (clean.length < 2) {
      setPhotoResults([]);
      setPhotoSearching(false);
      setPhotoSearchedOnce(false);
      return;
    }
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setPhotoSearching(true);
    try {
      const items = await searchDishImages(clean, controller.signal);
      if (!controller.signal.aborted) {
        setPhotoResults(items);
        setPhotoSearchedOnce(true);
      }
    } catch {
      if (!controller.signal.aborted) {
        setPhotoResults([]);
        setPhotoSearchedOnce(true);
      }
    } finally {
      if (!controller.signal.aborted) {
        setPhotoSearching(false);
      }
    }
  };

  useEffect(() => {
    if (!showNewMenu) return;
    const clean = photoQuery.trim();
    if (clean.length < 2) {
      setPhotoResults([]);
      setPhotoSearching(false);
      setPhotoSearchedOnce(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void runImmediatePhotoSearch(clean);
    }, 600);
    return () => {
      window.clearTimeout(timer);
    };
  }, [photoQuery, showNewMenu]);

  const openFreshNewMenuModal = () => {
    setEditingMenu(null);
    setMNom('');
    setMCat(isBarOnly ? 'boisson' : 'plat');
    setMPrix('');
    setMCout('');
    setMPhoto('');
    setMRecette([]);
    setMenuModalError(null);
    setPhotoQuery('');
    setPhotoSearchCustom(false);
    setPhotoResults([]);
    setPhotoSearching(false);
    setPhotoSearchedOnce(false);
    setShowNewMenu(true);
  };

  const openEditMenuModal = (menu: MenuItem) => {
    setEditingMenu(menu);
    setMNom(menu.nom);
    setMCat(menu.categorie);
    setMPrix(menu.prix != null ? String(menu.prix) : '');
    setMCout(menu.cout_revient != null && menu.cout_revient > 0 ? String(menu.cout_revient) : '');
    setMPhoto(menu.photo_url || '');
    setMRecette(Array.isArray(menu.recette) ? menu.recette.map((r) => ({...r})) : []);
    setMenuModalError(null);
    setPhotoQuery('');
    setPhotoSearchCustom(true);
    setPhotoResults([]);
    setPhotoSearching(false);
    setPhotoSearchedOnce(false);
    setShowNewMenu(true);
  };

  const closeMenuModal = () => {
    clearMenuDraft();
    setMenuModalError(null);
    setShowNewMenu(false);
    setEditingMenu(null);
  };

  const handleLocalPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const rl = checkRateLimit('upload_photo', 20, 60_000);
    if (!rl.allowed) {
      setMenuModalError(`Trop d’imports d’images. Patientez ${rl.retryAfterSec}s.`);
      return;
    }

    setMPhotoBusy(true);
    setMenuModalError(null);
    try {
      const processed = await processAndCompressPhotoFile(file, 0.76);
      if (!processed.ok) {
        setMenuModalError(processed.error);
        return;
      }
      setMPhoto(processed.dataUrl);
    } catch {
      setMenuModalError('Erreur lors du traitement de la photo. Vous pouvez enregistrer sans photo.');
    } finally {
      setMPhotoBusy(false);
    }
  };

  // Stock form (Create & Edit existing via Pencil)
  const [showNewStock, setShowNewStock] = useState(false);
  const [editingStock, setEditingStock] = useState<StockItem | null>(null);
  const [sNom, setSNom] = useState('');
  const [sCat, setSCat] = useState<StockItem['categorie']>(isBarOnly ? 'boisson' : 'cuisine');
  const [sUnite, setSUnite] = useState('kilo');
  const [sQty, setSQty] = useState(5);
  const [sAjoutRapide, setSAjoutRapide] = useState<number>(0);
  const [sSeuil, setSSeuil] = useState(1);
  const [sPrixAchat, setSPrixAchat] = useState(0);
  const [sPhoto, setSPhoto] = useState('');
  const [sNote, setSNote] = useState('');
  const [sPhotoBusy, setSPhotoBusy] = useState(false);
  const stockGalleryInputRef = useRef<HTMLInputElement | null>(null);
  const stockCameraInputRef = useRef<HTMLInputElement | null>(null);

  // Stock journal filters
  const [journalScope, setJournalScope] = useState<'today' | 'all'>('today');
  const [journalStockFilter, setJournalStockFilter] = useState<string>('all');
  const [journalTypeFilter, setJournalTypeFilter] = useState<'all' | 'ajout' | 'vente' | 'modification'>('all');

  const openNewStockModal = () => {
    setEditingStock(null);
    setSNom('');
    setSCat(isBarOnly ? 'boisson' : 'cuisine');
    setSUnite(isBarOnly ? 'bouteille' : 'kilo');
    setSQty(0);
    setSAjoutRapide(0);
    setSSeuil(1);
    setSPrixAchat(0);
    setSPhoto('');
    setSNote('');
    setStockModalError(null);
    setShowNewStock(true);
  };

  const openEditStockModal = (item: StockItem) => {
    setEditingStock(item);
    setSNom(item.nom);
    setSCat(item.categorie);
    setSUnite(item.unite);
    setSQty(safeQty(item.quantite));
    setSAjoutRapide(0);
    setSSeuil(safeQty(item.seuil_alerte));
    setSPrixAchat(Math.round(Number(item.prix_achat_unitaire || 0)));
    setSPhoto(item.photo_url || '');
    setSNote('');
    setStockModalError(null);
    setShowNewStock(true);
  };

  const closeStockModal = () => {
    clearStockDraft();
    setStockModalError(null);
    setShowNewStock(false);
    setEditingStock(null);
  };

  const persistMenuDraftNow = () => {
    try {
      window.sessionStorage.setItem(
        menuDraftKey,
        JSON.stringify({
          editingMenuId: editingMenu?.id ?? null,
          mNom,
          mCat,
          mPrix,
          mCout,
          mRecette,
          photoQuery,
          photoSearchCustom,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
    // Photo enregistrée séparément en best-effort pour ne jamais perdre les champs texte
    try {
      if (mPhoto) {
        window.sessionStorage.setItem(menuPhotoDraftKey, mPhoto);
      } else {
        window.sessionStorage.removeItem(menuPhotoDraftKey);
      }
    } catch {
      // Ignore photo quota error
    }
  };

  const persistStockDraftNow = () => {
    try {
      window.sessionStorage.setItem(
        stockDraftKey,
        JSON.stringify({
          editingStockId: editingStock?.id ?? null,
          sNom,
          sCat,
          sUnite,
          sQty,
          sAjoutRapide,
          sSeuil,
          sPrixAchat,
          sNote,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
    try {
      if (sPhoto) {
        window.sessionStorage.setItem(stockPhotoDraftKey, sPhoto);
      } else {
        window.sessionStorage.removeItem(stockPhotoDraftKey);
      }
    } catch {
      // Ignore photo quota error
    }
  };

  // Sauvegarde automatique des brouillons tant qu'une modale est ouverte
  useEffect(() => {
    if (!showNewMenu) return;
    persistMenuDraftNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNewMenu, editingMenu?.id, mNom, mCat, mPrix, mCout, mRecette, mPhoto, photoQuery, photoSearchCustom]);

  useEffect(() => {
    if (!showNewStock) return;
    persistStockDraftNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showNewStock, editingStock?.id, sNom, sCat, sUnite, sQty, sAjoutRapide, sSeuil, sPrixAchat, sPhoto, sNote]);

  // Restauration immédiate du brouillon au retour d'une recharge d'onglet mobile (caméra / galerie)
  useEffect(() => {
    if (restoredDraftRef.current === etab.id) return;
    restoredDraftRef.current = etab.id;
    try {
      const rawMenuDraft = window.sessionStorage.getItem(menuDraftKey);
      if (rawMenuDraft) {
        const d = JSON.parse(rawMenuDraft) as {
          editingMenuId?: string | null;
          mNom?: string;
          mCat?: 'boisson' | 'plat' | 'grillade';
          mPrix?: string | number;
          mCout?: string | number;
          mRecette?: RecetteIngredient[];
          photoQuery?: string;
          photoSearchCustom?: boolean;
        };
        const foundMenu = d.editingMenuId ? menus.find((m) => m.id === d.editingMenuId) || null : null;
        setSubTab('menu');
        setEditingMenu(foundMenu);
        setMNom(d.mNom ?? '');
        setMCat(d.mCat ?? (isBarOnly ? 'boisson' : 'plat'));
        setMPrix(typeof d.mPrix === 'string' ? d.mPrix : typeof d.mPrix === 'number' ? String(d.mPrix) : '');
        setMCout(typeof d.mCout === 'string' ? d.mCout : typeof d.mCout === 'number' ? String(d.mCout) : '');
        setMRecette(Array.isArray(d.mRecette) ? d.mRecette : []);
        setPhotoQuery(d.photoQuery ?? '');
        setPhotoSearchCustom(Boolean(d.photoSearchCustom));
        const savedMenuPhoto = window.sessionStorage.getItem(menuPhotoDraftKey);
        if (savedMenuPhoto) setMPhoto(savedMenuPhoto);
        setShowNewMenu(true);
        return;
      }

      const rawStockDraft = window.sessionStorage.getItem(stockDraftKey);
      if (rawStockDraft) {
        const d = JSON.parse(rawStockDraft) as {
          editingStockId?: string | null;
          sNom?: string;
          sCat?: StockItem['categorie'];
          sUnite?: string;
          sQty?: number;
          sAjoutRapide?: number;
          sSeuil?: number;
          sPrixAchat?: number;
          sNote?: string;
        };
        const foundStock = d.editingStockId ? stock.find((s) => s.id === d.editingStockId) || null : null;
        setSubTab('stock');
        setEditingStock(foundStock);
        setSNom(d.sNom ?? '');
        setSCat(d.sCat ?? (isBarOnly ? 'boisson' : 'cuisine'));
        setSUnite(d.sUnite ?? (isBarOnly ? 'bouteille' : 'kilo'));
        setSQty(typeof d.sQty === 'number' ? d.sQty : 0);
        setSAjoutRapide(typeof d.sAjoutRapide === 'number' ? d.sAjoutRapide : 0);
        setSSeuil(typeof d.sSeuil === 'number' ? d.sSeuil : 1);
        setSPrixAchat(typeof d.sPrixAchat === 'number' ? d.sPrixAchat : 0);
        setSNote(d.sNote ?? '');
        const savedStockPhoto = window.sessionStorage.getItem(stockPhotoDraftKey);
        if (savedStockPhoto) setSPhoto(savedStockPhoto);
        setShowNewStock(true);
      }
    } catch {
      // Ignore corrupted draft
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etab.id]);

  const handleStockPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const rl = checkRateLimit('upload_stock_photo', 20, 60_000);
    if (!rl.allowed) {
      setStockModalError(`Trop d’imports d’images. Patientez ${rl.retryAfterSec}s.`);
      return;
    }

    setSPhotoBusy(true);
    setStockModalError(null);
    try {
      const processed = await processAndCompressPhotoFile(file, 0.72);
      if (!processed.ok) {
        setStockModalError(processed.error);
        return;
      }
      setSPhoto(processed.dataUrl);
    } catch {
      setStockModalError('Erreur lors du traitement de la photo. Vous pouvez enregistrer sans photo.');
    } finally {
      setSPhotoBusy(false);
    }
  };

  // Approvisionnement modal
  const [approStock, setApproStock] = useState<StockItem | null>(null);
  const [approQty, setApproQty] = useState(10);
  const [approPrixUnit, setApproPrixUnit] = useState(500);
  const [approFournisseur, setApproFournisseur] = useState('');

  // Delete confirmations for Menu & Stock
  const [confirmDeleteMenuId, setConfirmDeleteMenuId] = useState<string | null>(null);
  const [confirmDeleteStockId, setConfirmDeleteStockId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Formules selected for WhatsApp info panel
  const [subFormule, setSubFormule] = useState<FormuleId>(etab.formule);

  const outOfStockItems = useMemo(
    () => stock.filter((s) => getStockStatus(s) === 'FINI'),
    [stock]
  );

  const lowStockItems = useMemo(
    () => stock.filter((s) => getStockStatus(s) === 'BAS'),
    [stock]
  );

  const filteredMovements = useMemo(() => {
    return stockMouvements.filter((mv) => {
      if (journalScope === 'today' && !isMovementToday(mv.created_at)) return false;
      if (journalStockFilter !== 'all' && mv.stock_id !== journalStockFilter && mv.stock_nom !== journalStockFilter) {
        return false;
      }
      if (journalTypeFilter !== 'all') {
        if (journalTypeFilter === 'ajout' && mv.type_mouvement !== 'ajout' && mv.type_mouvement !== 'initial') {
          return false;
        }
        if (journalTypeFilter !== 'ajout' && mv.type_mouvement !== journalTypeFilter) {
          return false;
        }
      }
      return true;
    });
  }, [stockMouvements, journalScope, journalStockFilter, journalTypeFilter]);

  const handleAddMenu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setMenuModalError(null);

    const activeRows = mRecette.filter((r) => r.stock_id && safeQty(r.quantite) > 0);
    const originalByStockId = new Map<string, RecetteIngredient>();
    if (editingMenu && Array.isArray(editingMenu.recette)) {
      for (const orig of editingMenu.recette) {
        if (orig?.stock_id) originalByStockId.set(orig.stock_id, orig);
      }
    }

    // Contrôle obligatoire + blocage réalité sur les quantités destinées par plat
    const requestedTotalsByStock = new Map<string, number>();
    const cleanedRecette: RecetteIngredient[] = [];

    for (const r of activeRows) {
      const st = stock.find((s) => s.id === r.stock_id);
      const unitLabel = st?.unite || r.unite || 'unité';
      const orig = originalByStockId.get(r.stock_id);
      const wasLegacyUnallocated = Boolean(orig && !hasDishAllocation(orig));
      const rowHasAlloc =
        r.quantite_destinee !== null &&
        r.quantite_destinee !== undefined &&
        String(r.quantite_destinee) !== '';

      if (!rowHasAlloc) {
        if (!wasLegacyUnallocated) {
          setMenuModalError(
            `Veuillez indiquer la quantité de « ${st?.nom || r.nom} » destinée à ce plat (${unitLabel}).`
          );
          return;
        }
        // Ancien plat lié sans quantité destinée : préservé tel quel sans inventer d'allocation
        cleanedRecette.push({
          stock_id: r.stock_id,
          nom: st?.nom || r.nom,
          quantite: roundQty(safeQty(r.quantite)),
          unite: unitLabel,
        });
        continue;
      }

      const destVal = roundQty(safeQty(r.quantite_destinee));
      if (destVal <= 0) {
        setMenuModalError(
          `La quantité destinée de « ${st?.nom || r.nom} » doit être supérieure à 0 ${unitLabel}.`
        );
        return;
      }

      requestedTotalsByStock.set(
        r.stock_id,
        roundQty((requestedTotalsByStock.get(r.stock_id) || 0) + destVal)
      );

      // Si l'allocation n'a pas changé lors de l'édition, conserve la valeur initiale et restante exactes
      const origRem = orig ? getDishRemainingAllocation(orig) : null;
      const unchangedExisting =
        origRem !== null && Math.abs(destVal - origRem) < 1e-6 && orig?.quantite_destinee != null;

      cleanedRecette.push({
        stock_id: r.stock_id,
        nom: st?.nom || r.nom,
        quantite: roundQty(safeQty(r.quantite)),
        unite: unitLabel,
        quantite_destinee: unchangedExisting ? safeQty(orig!.quantite_destinee) : destVal,
        quantite_destinee_restante: unchangedExisting ? origRem : destVal,
      });
    }

    // Blocage strict : la somme destinée à tous les plats ne peut jamais dépasser le stock réel
    for (const [stockId, requested] of requestedTotalsByStock.entries()) {
      const st = stock.find((s) => s.id === stockId);
      if (!st) continue;
      const summary = getStockAllocationSummary(st, menus, editingMenu?.id);
      if (requested > summary.freeAvailable + 1e-6) {
        setMenuModalError(
          `Impossible : il ne reste que ${formatQty(summary.freeAvailable)} ${st.unite} non destinés sur ${formatQty(summary.total)} ${st.unite}. Réduisez à ${formatQty(summary.freeAvailable)} ${st.unite} maximum ou ajoutez du stock.`
        );
        return;
      }
    }

    const cleanPrixStr = mPrix.trim().replace(/\s+/g, '').replace(',', '.');
    const parsedPrix = cleanPrixStr === '' ? NaN : Math.round(Number(cleanPrixStr));
    if (!Number.isFinite(parsedPrix) || parsedPrix <= 0) {
      setMenuModalError('Le prix de vente est obligatoire et doit être supérieur à 0.');
      return;
    }

    const cleanCoutStr = mCout.trim().replace(/\s+/g, '').replace(',', '.');
    const parsedCout = cleanCoutStr === '' ? 0 : Math.round(Number(cleanCoutStr));
    if (!Number.isFinite(parsedCout) || parsedCout < 0) {
      setMenuModalError('Le coût de revient doit être un montant positif ou vide.');
      return;
    }

    const candidate = {
      etablissement_id: etab.id,
      nom: sanitizeText(mNom, 120),
      categorie: isBarOnly ? ('boisson' as const) : mCat,
      prix: parsedPrix,
      cout_revient: parsedCout,
      photo_url: sanitizeImageUrl(mPhoto),
      est_plat_du_jour: editingMenu?.est_plat_du_jour ?? false,
      est_epuise: editingMenu?.est_epuise ?? false,
      recette: cleanedRecette,
    };
    const valid = validateWithSchema(MenuSchema, candidate);
    if (!valid.ok) {
      setMenuModalError(valid.error);
      return;
    }

    const res =
      editingMenu && onUpdateMenu
        ? await onUpdateMenu(editingMenu.id, {
            ...valid.data,
            photo_url: valid.data.photo_url ?? null,
          })
        : await onCreateMenu({
            ...valid.data,
            photo_url: valid.data.photo_url ?? null,
          });
    if (!res.ok) {
      setMenuModalError(res.error || 'Erreur enregistrement produit');
      return;
    }
    const wasEdit = Boolean(editingMenu);
    clearMenuDraft();
    setShowNewMenu(false);
    setEditingMenu(null);
    setMenuModalError(null);
    setMNom('');
    setMPrix('');
    setMCout('');
    setMPhoto('');
    setMRecette([]);
    setPhotoQuery('');
    setPhotoSearchCustom(false);
    setPhotoResults([]);
    setPhotoSearching(false);
    setPhotoSearchedOnce(false);
    setFeedback(
      wasEdit
        ? `Produit « ${valid.data.nom} » mis à jour.`
        : `Produit « ${valid.data.nom} » ajouté au menu.`
    );
  };

  const handleAddStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setStockModalError(null);
    const cleanUnite = sanitizeText(sUnite, 40) || 'pièce';
    const cleanPhoto = sanitizeImageUrl(sPhoto);

    if (editingStock && onUpdateStock) {
      const ajout = roundQty(safeQty(sAjoutRapide));
      const res = await onUpdateStock({
        id: editingStock.id,
        etablissement_id: etab.id,
        nom: sanitizeText(sNom, 120),
        categorie: sCat,
        unite: cleanUnite,
        quantite: roundQty(safeQty(sQty)),
        ajout_quantite: ajout,
        seuil_alerte: roundQty(safeQty(sSeuil)),
        prix_achat_unitaire: Math.round(Math.max(0, Number(sPrixAchat) || 0)),
        photo_url: cleanPhoto,
        note: sanitizeText(sNote, 300) || null,
      });
      if (!res.ok) {
        setStockModalError(res.error || 'Erreur modification stock');
        return;
      }
      clearStockDraft();
      setShowNewStock(false);
      setEditingStock(null);
      setStockModalError(null);
      setSNom('');
      setSPhoto('');
      setSAjoutRapide(0);
      setSNote('');
      setFeedback(
        ajout > 0
          ? `Ajout rapide +${formatQty(ajout)} ${cleanUnite} sur « ${sanitizeText(sNom, 120)} ».`
          : `Article « ${sanitizeText(sNom, 120)} » mis à jour.`
      );
      return;
    }

    const candidate = {
      etablissement_id: etab.id,
      nom: sanitizeText(sNom, 120),
      categorie: sCat,
      unite: cleanUnite,
      quantite: roundQty(safeQty(sQty)),
      seuil_alerte: roundQty(safeQty(sSeuil)),
      prix_achat_unitaire: Math.round(Math.max(0, Number(sPrixAchat) || 0)),
      photo_url: cleanPhoto,
    };
    const valid = validateWithSchema(StockSchema, candidate);
    if (!valid.ok) {
      setStockModalError(valid.error);
      return;
    }
    const res = await onCreateStock({
      ...valid.data,
      photo_url: valid.data.photo_url ?? null,
    });
    if (!res.ok) {
      setStockModalError(res.error || 'Erreur ajout stock');
      return;
    }
    clearStockDraft();
    setShowNewStock(false);
    setStockModalError(null);
    setSNom('');
    setSPhoto('');
    setFeedback(`Article de stock « ${valid.data.nom} » enregistré.`);
  };

  const handleConfirmAppro = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approStock || readOnly) return;
    const candidate = {
      etablissement_id: etab.id,
      stock_id: approStock.id,
      quantite: roundQty(safeQty(approQty)),
      prix_achat_unitaire: Math.round(Math.max(0, Number(approPrixUnit) || 0)),
      montant_total: Math.round(safeQty(approQty) * Math.max(0, Number(approPrixUnit) || 0)),
      fournisseur: sanitizeText(approFournisseur, 120) || null,
      note: null,
      cree_par: sanitizeText(operatorName, 120),
    };
    const valid = validateWithSchema(ApprovisionnementSchema, candidate);
    if (!valid.ok) {
      setFeedback(valid.error);
      return;
    }
    const res = await onApprovisionner({
      ...valid.data,
      fournisseur: valid.data.fournisseur ?? null,
      note: valid.data.note ?? null,
      cree_par: valid.data.cree_par || operatorName,
    });
    if (!res.ok) {
      setFeedback(res.error || 'Erreur approvisionnement');
      return;
    }
    setFeedback(`Approvisionnement +${formatQty(valid.data.quantite)} ${approStock.unite} de ${approStock.nom} enregistré.`);
    setApproStock(null);
  };

  const handleConfirmDeleteMenu = async (menu: MenuItem) => {
    if (readOnly) return;
    setDeletingId(menu.id);
    const res = await onDeleteMenu(menu.id);
    setDeletingId(null);
    setConfirmDeleteMenuId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Impossible de supprimer ce produit du menu');
      return;
    }
    setFeedback(`Produit « ${menu.nom} » supprimé du menu.`);
  };

  const handleConfirmDeleteStock = async (item: StockItem) => {
    if (readOnly) return;
    setDeletingId(item.id);
    const res = await onDeleteStock(item.id);
    setDeletingId(null);
    setConfirmDeleteStockId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Impossible de supprimer cet article du stock');
      return;
    }
    setFeedback(`Article « ${item.nom} » supprimé du stock.`);
  };

  const targetFormule = formules.find((f) => f.id === subFormule) || formules[0];

  const availableTabs = [
    {id: 'menu' as const, label: `${t('tabMenu')} (${menus.length}${formuleObj.max_produits ? `/${formuleObj.max_produits}` : ''})`},
    {id: 'stock' as const, label: `${t('tabStock')} (${stock.length})`},
    {id: 'clients' as const, label: t('tabClientsWa')},
    ...(isPatron ? [{id: 'abonnement' as const, label: t('tabSubscriptions')}] : []),
  ];

  const handleShareMenuDuJourWhatsApp = () => {
    const text = buildMenuDuJourWhatsAppText(etab, menus, lang);
    openWhatsAppUrl(buildWhatsAppDirectUrl('', text));
  };

  const handleDownloadMenuDuJourImage = async () => {
    const ok = await downloadMenuDuJourImage(etab, menus, lang);
    if (ok) {
      setFeedback(t('menuImgDownloaded'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">
            {t('stockMenuTitle')} · {etab.nom}
          </h1>
          <p className="text-xs text-stone-500">
            {t('etabCodeLabel')} : <strong className="font-mono text-[#161614]">{etab.code_etablissement}</strong> ·{' '}
            <strong className="uppercase">{etab.formule}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
          {availableTabs.map((tItem) => (
            <button
              key={tItem.id}
              type="button"
              onClick={() => setSubTab(tItem.id)}
              className={`flex-1 sm:flex-initial rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[48px] ${
                subTab === tItem.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              {tItem.label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            {t('close')}
          </button>
        </div>
      )}

      {/* TAB 1: MENU */}
      {subTab === 'menu' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-stone-600">
              {isBarOnly
                ? 'Formules BAR : Boissons uniquement (max 30 produits).'
                : `Plats, Grillades et Boissons · Recettes liées au stock pour déduction automatique.`}
            </p>
            {!readOnly && (
              <button
                type="button"
                disabled={formuleObj.max_produits !== null && menus.length >= formuleObj.max_produits}
                onClick={openFreshNewMenuModal}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px]"
              >
                <Plus className="w-4 h-4" />
                {t('addToMenuBtn')}
              </button>
            )}
          </div>

          {/* Menu du Jour WhatsApp + Image Card Export */}
          {menus.length > 0 && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-[#161614] flex items-center gap-2">
                  <MessageCircle className="w-4 h-4 text-[#25D366] shrink-0" />
                  <span>{t('menuDuJourShareBoxTitle')}</span>
                </p>
                <p className="text-xs text-stone-600 mt-0.5">{t('menuDuJourShareBoxDesc')}</p>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleShareMenuDuJourWhatsApp}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#1EB954] transition-colors min-h-[44px]"
                >
                  <MessageCircle className="w-4 h-4 shrink-0" />
                  <span>{t('whatsappMenuDuJour')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadMenuDuJourImage()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-700 bg-white px-4 py-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-50 transition-colors min-h-[44px]"
                >
                  <ImageIcon className="w-4 h-4 shrink-0" />
                  <span>{t('downloadMenuImg')}</span>
                  <Download className="w-3.5 h-3.5 shrink-0 opacity-75" />
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {menus.map((m) => {
              const isConfirmDelete = confirmDeleteMenuId === m.id;
              const isBusyDelete = deletingId === m.id;
              const remaining = estimateRemainingServings(m, stock);
              return (
                <div key={m.id} className="rounded-2xl border border-stone-200 bg-white overflow-hidden flex flex-col justify-between">
                  <div className="flex gap-3 p-4">
                    <div className="w-20 h-20 rounded-xl bg-stone-100 overflow-hidden shrink-0">
                      {sanitizeImageUrl(m.photo_url) ? (
                        <img src={sanitizeImageUrl(m.photo_url) || ''} alt={m.nom} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-stone-400">
                          <UtensilsCrossed className="w-6 h-6" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[11px] font-medium text-stone-500 capitalize">{m.categorie}</span>
                          <h3 className="font-display font-bold text-base text-[#161614] truncate">{m.nom}</h3>
                        </div>
                        {!readOnly && (
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditMenuModal(m)}
                              title="Modifier ce plat et ses ingrédients"
                              aria-label={`Modifier ${m.nom}`}
                              className="p-1.5 rounded-lg text-stone-400 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMenuId(isConfirmDelete ? null : m.id)}
                              title="Supprimer ce menu"
                              aria-label={`Supprimer ${m.nom}`}
                              className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs tabular-nums">
                        <span className="font-bold text-[#0E8A55]">{formatFCFA(m.prix)}</span>
                        <span className="text-stone-400">Coût : {formatFCFA(m.cout_revient)}</span>
                      </div>
                      {m.recette?.length > 0 && (
                        <p className="mt-1 text-[11px] text-stone-500 truncate">
                          Ingrédients :{' '}
                          {m.recette
                            .map((r) => {
                              const st = stock.find((s) => s.id === r.stock_id);
                              const u = r.unite || st?.unite || '';
                              return `${formatQty(r.quantite)}${u ? ` ${u}` : ''} ${st?.nom || r.nom}`;
                            })
                            .join(', ')}
                        </p>
                      )}
                      {remaining !== null && (
                        <p
                          className={`mt-1 text-[11px] font-bold ${
                            remaining === 0
                              ? 'text-red-700'
                              : remaining <= 3
                              ? 'text-amber-700'
                              : 'text-emerald-800'
                          }`}
                        >
                          {remaining === 0
                            ? 'Stock insuffisant (0 restant)'
                            : `Reste environ ${remaining} ${m.categorie === 'boisson' ? (remaining > 1 ? 'boissons' : 'boisson') : remaining > 1 ? 'plats' : 'plat'}`}
                        </p>
                      )}
                    </div>
                  </div>

                  {isConfirmDelete && !readOnly && (
                    <div className="mx-3 mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-red-800">Supprimer ?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusyDelete}
                          onClick={() => void handleConfirmDeleteMenu(m)}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 min-h-[34px]"
                        >
                          {isBusyDelete ? '...' : 'Oui'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteMenuId(null)}
                          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[34px]"
                        >
                          Non
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 border-t border-stone-100 p-3 bg-[#FAF9F6]">
                    {!isBarOnly && (
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => onToggleMenuFlag(m.id, 'est_plat_du_jour', !m.est_plat_du_jour)}
                        className={`rounded-lg py-2 text-xs font-semibold border transition-colors min-h-[48px] ${
                          m.est_plat_du_jour
                            ? 'border-amber-600 bg-amber-50 text-amber-900'
                            : 'border-stone-200 bg-white text-stone-600'
                        }`}
                      >
                        {m.est_plat_du_jour ? '★ Plat du Jour' : 'Plat du Jour'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => onToggleMenuFlag(m.id, 'est_epuise', !m.est_epuise)}
                      className={`${isBarOnly ? 'col-span-2' : ''} rounded-lg py-2 text-xs font-semibold border transition-colors min-h-[48px] ${
                        m.est_epuise
                          ? 'border-red-600 bg-red-50 text-red-800'
                          : 'border-stone-200 bg-white text-stone-600'
                      }`}
                    >
                      {m.est_epuise ? 'Épuisé (Réactiver)' : 'Marquer Plat Fini'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: STOCK & APPROVISIONNEMENTS */}
      {subTab === 'stock' && (
        <div className="space-y-5">
          {outOfStockItems.length > 0 && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold text-red-900">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Stock fini ({outOfStockItems.length}) :{' '}
                  {outOfStockItems.map((s) => `${s.nom} (0 ${s.unite})`).join(', ')}
                </span>
              </div>
            </div>
          )}

          {lowStockItems.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Alerte stock bas ({lowStockItems.length}) :{' '}
                  {lowStockItems.map((s) => `${s.nom} (${formatQty(s.quantite)} ${s.unite})`).join(', ')}
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-[#161614]">Inventaire Stock en direct</h2>
            {!readOnly && (
              <button
                type="button"
                onClick={openNewStockModal}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] px-4 py-2 text-xs font-bold text-white min-h-[48px]"
              >
                <Plus className="w-4 h-4" />
                {t('newIngredientBtn')}
              </button>
            )}
          </div>

          {/* Mobile Cards for Stock (< md) */}
          <div className="md:hidden space-y-3">
            {stock.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
                Aucun article en stock. Ajoutez vos ingrédients (Riz, Poulet, Tomate, Huile, Boissons).
              </div>
            ) : (
                  stock.map((s) => {
                const status = getStockStatus(s);
                const alloc = getStockAllocationSummary(s, menus);
                const safePhoto = sanitizeImageUrl(s.photo_url);
                const isConfirmDelete = confirmDeleteStockId === s.id;
                const isBusyDelete = deletingId === s.id;
                return (
                  <div key={s.id} className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        {safePhoto && (
                          <img
                            src={safePhoto}
                            alt={s.nom}
                            referrerPolicy="no-referrer"
                            className="w-12 h-12 rounded-xl object-cover border border-stone-200 shrink-0"
                          />
                        )}
                        <div className="min-w-0">
                          <p className="font-display text-base font-bold text-[#161614] truncate">{s.nom}</p>
                          <p className="text-xs capitalize text-stone-500">{s.categorie}</p>
                          {alloc.hasAnyAllocation && (
                            <p className={`text-[11px] font-mono mt-0.5 ${alloc.isOverAllocated ? 'text-amber-800 font-semibold' : 'text-stone-500'}`}>
                              Destiné : {formatQty(alloc.allocatedOthers)} {s.unite} · Libre : {formatQty(alloc.freeAvailable)} {s.unite}
                              {alloc.isOverAllocated ? ' (stock < destiné)' : ''}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className={`font-mono text-xs font-extrabold tabular-nums px-2 py-1 rounded-lg ${
                            status === 'FINI'
                              ? 'bg-red-100 text-red-800'
                              : status === 'BAS'
                              ? 'bg-amber-100 text-amber-900'
                              : 'text-emerald-800'
                          }`}
                        >
                          {formatQty(s.quantite)} {s.unite}
                          {status === 'FINI' ? ' · FINI' : status === 'BAS' ? ' · BAS' : ''}
                        </span>
                        {!readOnly && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditStockModal(s)}
                              title="Modifier ce produit stock"
                              aria-label={`Modifier ${s.nom}`}
                              className="p-1.5 rounded-lg text-stone-500 hover:text-emerald-700 hover:bg-emerald-50 transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteStockId(isConfirmDelete ? null : s.id)}
                              title="Supprimer cet ingrédient"
                              aria-label={`Supprimer ${s.nom}`}
                              className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isConfirmDelete && !readOnly && (
                      <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-red-800">Supprimer ?</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusyDelete}
                            onClick={() => void handleConfirmDeleteStock(s)}
                            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 min-h-[34px]"
                          >
                            {isBusyDelete ? '...' : 'Oui'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteStockId(null)}
                            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[34px]"
                          >
                            Non
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-xs text-stone-500 border-t border-stone-100 pt-2">
                      <span>Seuil : {formatQty(s.seuil_alerte)} {s.unite}</span>
                      <span className="font-mono font-semibold text-stone-700 tabular-nums">
                        Achat : {formatFCFA(s.prix_achat_unitaire)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        setApproStock(s);
                        setApproPrixUnit(s.prix_achat_unitaire);
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#161614] px-3 py-2.5 text-xs font-bold text-white hover:bg-stone-800 min-h-[48px]"
                    >
                      <PackagePlus className="w-4 h-4" />
                      Approvisionner
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Tablet/Desktop Table for Stock (md+) */}
          <div className="hidden md:block rounded-2xl border border-stone-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                  <tr>
                    <th className="px-4 py-3">Produit / Ingrédient</th>
                    <th className="px-4 py-3">Catégorie</th>
                    <th className="px-4 py-3 text-right">Stock actuel</th>
                    <th className="px-4 py-3 text-right">Seuil alerte</th>
                    <th className="px-4 py-3 text-right">Dernier prix achat</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {stock.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-xs text-stone-500">
                        Aucun article en stock. Ajoutez vos ingrédients (Riz, Poulet, Tomate, Huile, Boissons).
                      </td>
                    </tr>
                  ) : (
                    stock.map((s) => {
                      const status = getStockStatus(s);
                      const alloc = getStockAllocationSummary(s, menus);
                      const safePhoto = sanitizeImageUrl(s.photo_url);
                      const isConfirmDelete = confirmDeleteStockId === s.id;
                      const isBusyDelete = deletingId === s.id;
                      return (
                        <tr key={s.id}>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              {safePhoto && (
                                <img
                                  src={safePhoto}
                                  alt={s.nom}
                                  referrerPolicy="no-referrer"
                                  className="w-10 h-10 rounded-lg object-cover border border-stone-200 shrink-0"
                                />
                              )}
                              <div>
                                <span className="font-semibold text-[#161614] block">{s.nom}</span>
                                {alloc.hasAnyAllocation && (
                                  <span
                                    className={`text-[11px] font-mono block ${
                                      alloc.isOverAllocated ? 'text-amber-800 font-semibold' : 'text-stone-500'
                                    }`}
                                  >
                                    Destiné : {formatQty(alloc.allocatedOthers)} {s.unite} · Libre : {formatQty(alloc.freeAvailable)} {s.unite}
                                    {alloc.isOverAllocated ? ' (stock inférieur au total destiné)' : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs capitalize text-stone-500">{s.categorie}</td>
                          <td className="px-4 py-3 text-right font-mono font-bold tabular-nums">
                            <span
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs ${
                                status === 'FINI'
                                  ? 'bg-red-100 text-red-800'
                                  : status === 'BAS'
                                  ? 'bg-amber-100 text-amber-900'
                                  : 'text-emerald-800'
                              }`}
                            >
                              {formatQty(s.quantite)} {s.unite}
                              {status === 'FINI' ? ' · FINI' : status === 'BAS' ? ' · BAS' : ''}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs text-stone-500 tabular-nums">
                            {formatQty(s.seuil_alerte)} {s.unite}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                            {formatFCFA(s.prix_achat_unitaire)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              {isConfirmDelete && !readOnly ? (
                                <div className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1">
                                  <span className="text-xs font-bold text-red-800">Supprimer ?</span>
                                  <button
                                    type="button"
                                    disabled={isBusyDelete}
                                    onClick={() => void handleConfirmDeleteStock(s)}
                                    className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                                  >
                                    {isBusyDelete ? '...' : 'Oui'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteStockId(null)}
                                    className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                                  >
                                    Non
                                  </button>
                                </div>
                              ) : (
                                <>
                                  {!readOnly && (
                                    <button
                                      type="button"
                                      onClick={() => openEditStockModal(s)}
                                      title="Modifier cet article (quantité, ajout rapide, unité, seuil, photo)"
                                      aria-label={`Modifier ${s.nom}`}
                                      className="p-2 rounded-lg border border-stone-200 bg-white text-stone-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-300 transition-colors min-h-[44px] min-w-[40px] inline-flex items-center justify-center"
                                    >
                                      <Pencil className="w-4 h-4" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={readOnly}
                                    onClick={() => {
                                      setApproStock(s);
                                      setApproPrixUnit(s.prix_achat_unitaire);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-lg bg-[#161614] px-3 py-2 text-xs font-semibold text-white hover:bg-stone-800 min-h-[44px]"
                                  >
                                    <PackagePlus className="w-3.5 h-3.5" />
                                    Approvisionner
                                  </button>
                                  {!readOnly && (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteStockId(s.id)}
                                      title="Supprimer cet ingrédient"
                                      aria-label={`Supprimer ${s.nom}`}
                                      className="p-2 rounded-lg border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 transition-colors min-h-[44px] min-w-[40px] inline-flex items-center justify-center"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Journal quotidien du stock (Patron & Gérant uniquement) */}
          <div className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="font-display text-base font-bold text-[#161614]">
                Journal quotidien du stock
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div className="inline-flex rounded-lg bg-stone-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => setJournalScope('today')}
                    className={`rounded-md px-2.5 py-1 font-semibold ${
                      journalScope === 'today' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                    }`}
                  >
                    Aujourd’hui
                  </button>
                  <button
                    type="button"
                    onClick={() => setJournalScope('all')}
                    className={`rounded-md px-2.5 py-1 font-semibold ${
                      journalScope === 'all' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                    }`}
                  >
                    Tout
                  </button>
                </div>
                <select
                  value={journalStockFilter}
                  onChange={(e) => setJournalStockFilter(e.target.value)}
                  className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="all">Tous ingrédients</option>
                  {stock.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.nom}
                    </option>
                  ))}
                </select>
                <select
                  value={journalTypeFilter}
                  onChange={(e) => setJournalTypeFilter(e.target.value as typeof journalTypeFilter)}
                  className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="all">Tous types</option>
                  <option value="ajout">Ajouts / Entrées</option>
                  <option value="vente">Ventes payées</option>
                  <option value="modification">Modifications</option>
                </select>
              </div>
            </div>

            {filteredMovements.length === 0 ? (
              <p className="text-xs text-stone-500 py-3">
                Aucun mouvement enregistré pour cette période.
              </p>
            ) : (
              <div className="space-y-2 text-xs max-h-80 overflow-y-auto pr-1">
                {filteredMovements.slice(0, 50).map((mv) => {
                  const isSale = mv.type_mouvement === 'vente';
                  const isMod = mv.type_mouvement === 'modification';
                  const badgeCls = isSale
                    ? 'bg-blue-50 text-blue-800 border-blue-200'
                    : isMod
                    ? 'bg-stone-100 text-stone-700 border-stone-200'
                    : 'bg-emerald-50 text-emerald-800 border-emerald-200';
                  const label = isSale
                    ? 'Vente'
                    : isMod
                    ? 'Modif'
                    : mv.type_mouvement === 'initial'
                    ? 'Initial'
                    : 'Ajout';
                  return (
                    <div
                      key={mv.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-stone-100 pb-2"
                    >
                      <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className={`inline-block rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${badgeCls}`}>
                          {label}
                        </span>
                        <strong className="text-[#161614]">{mv.stock_nom}</strong>
                        <span className="font-mono font-bold tabular-nums text-stone-800">
                          {isMod
                            ? `${formatQty(mv.ancienne_quantite)} → ${formatQty(mv.nouvelle_quantite)} ${mv.unite}`
                            : `${formatSignedQty(mv.quantite_delta)} ${mv.unite}`}
                        </span>
                        {mv.plat_nom && <span className="text-stone-600">· {mv.plat_nom}</span>}
                        {mv.reference && <span className="font-mono text-[11px] text-stone-500">({mv.reference})</span>}
                        {mv.note && !mv.plat_nom && <span className="text-stone-500">· {mv.note}</span>}
                      </div>
                      <span className="text-[11px] text-stone-500 shrink-0 tabular-nums">
                        {formatDateTime(mv.created_at)}
                        {mv.cree_par ? ` · ${mv.cree_par}` : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {approvisionnements.length > 0 && (
            <div className="rounded-2xl border border-stone-200 bg-white p-5">
              <h3 className="font-display text-base font-bold text-[#161614] mb-3">
                Derniers approvisionnements
              </h3>
              <div className="space-y-2 text-xs">
                {approvisionnements.slice(0, 8).map((a) => {
                  const st = stock.find((s) => s.id === a.stock_id);
                  return (
                    <div key={a.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 border-b border-stone-100 pb-2">
                      <span>
                        <strong>{st?.nom || 'Article'}</strong> (+{formatQty(a.quantite)} {st?.unite || ''}) ·{' '}
                        {a.fournisseur || 'Fournisseur'} · {formatDateTime(a.created_at)}
                      </span>
                      <span className="font-mono font-bold tabular-nums">{formatFCFA(a.montant_total)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2b: CLIENTS WHATSAPP (Patron & Gérant) */}
      {subTab === 'clients' && (
        <WhatsAppClientsPanel
          etab={etab}
          clientsWhatsApp={clientsWhatsApp}
          commandes={commandes}
          livraisons={livraisons}
          paiements={paiements}
          sejours={sejours}
          reservations={reservations}
          readOnly={readOnly}
          onUpsertClientWhatsApp={onUpsertClientWhatsApp}
          onDeleteClientWhatsApp={onDeleteClientWhatsApp}
        />
      )}

      {/* TAB 3: FORMULES & ABONNEMENT (Patron uniquement · Paiement manuel WhatsApp EFA Technologies) */}
      {subTab === 'abonnement' && isPatron && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-3 gap-4">
            {formules.map((f) => {
              const isCurrent = etab.formule === f.id;
              const isChosen = subFormule === f.id;
              const displayNom = formatFormuleName(f.nom);
              return (
                <div
                  key={f.id}
                  onClick={() => setSubFormule(f.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSubFormule(f.id);
                  }}
                  className={`cursor-pointer text-left rounded-2xl border p-5 transition-all flex flex-col justify-between gap-4 ${
                    isChosen
                      ? 'border-emerald-700 bg-white ring-2 ring-emerald-700/20'
                      : 'border-stone-200 bg-white hover:border-stone-300'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display font-bold text-base text-[#161614]">{displayNom}</span>
                      {isCurrent && <span className="text-[11px] font-bold text-emerald-800">Actuelle</span>}
                    </div>
                    <p className="mt-1 text-xs text-stone-500">{f.description}</p>
                    <p className="mt-3 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
                      {formatFCFA(f.prix_mensuel)}
                      <span className="text-xs font-sans font-normal text-stone-500">/mois</span>
                    </p>
                    <p className="font-mono text-xs text-emerald-800 tabular-nums">
                      {formatFCFA(f.prix_annuel)}/an
                    </p>
                    <div className="mt-4 pt-3 border-t border-stone-100 text-[11px] text-stone-600 space-y-1">
                      <p>{f.max_employes} employés · {f.max_appareils} appareils</p>
                      <p>{f.max_tables ? `${f.max_tables} tables` : 'Tables illimitées'}</p>
                      <p>{f.max_produits ? `${f.max_produits} produits` : 'Produits illimités'}</p>
                      <p>{f.max_chambres > 0 ? `Hôtel ${f.max_chambres} chambres` : 'Sans hôtel'}</p>
                    </div>
                  </div>

                  <a
                    href={getWhatsAppFormuleUrl(f.nom)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-4 py-3 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>Payer</span>
                    <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                  </a>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-4 rounded-2xl border border-stone-200 bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-[#0E8A55]" />
              <h3 className="font-display text-lg font-bold text-[#161614]">
                Activation des Formules via WhatsApp
              </h3>
            </div>
            <p className="text-xs text-stone-600 leading-relaxed">
              Le paiement s’effectue manuellement avec l’équipe <strong>EFA Technologies</strong> (Mix by Yas, Moov Money, Wave, Orange Money, Carte Bancaire ou Espèces). Cliquez sur <strong>Payer</strong> sur les Formules de votre choix pour ouvrir WhatsApp.
            </p>
            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-stone-500">Statut actuel :</span>
                <strong className="uppercase text-[#161614]">{etab.statut_abonnement}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500">Formules actuelles :</span>
                <strong className="uppercase text-emerald-800">{etab.formule}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500">Code établissement :</span>
                <strong className="font-mono text-[#161614]">{etab.code_etablissement}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500">Échéance essai/abo :</span>
                <strong className="font-mono text-[#161614]">
                  {formatDateTime(etab.abonnement_fin || etab.essai_fin)}
                </strong>
              </div>
            </div>
            {targetFormule && (
              <a
                href={getWhatsAppFormuleUrl(targetFormule.nom)}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 px-4 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
              >
                <MessageCircle className="w-4 h-4" />
                Payer {formatFormuleName(targetFormule.nom)} sur WhatsApp
              </a>
            )}
            <p className="text-[11px] text-stone-500 text-center">
              WhatsApp officiel EFA Technologies : +228 96 10 09 72
            </p>
          </div>
        </div>
      )}

      {/* Modal Nouveau Produit Menu (Responsive, Recherche Images Internet + Caméra + Importer, sans URL ni plats par défaut) */}
      {showNewMenu && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleAddMenu}
            className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-bold text-[#161614]">
                {editingMenu ? `Modifier · ${editingMenu.nom}` : 'Ajouter un produit au menu'}
              </h3>
              <button
                type="button"
                onClick={closeMenuModal}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-stone-100"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            {menuModalError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{menuModalError}</span>
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom *</label>
                <input
                  type="text"
                  required
                  value={mNom}
                  onChange={(e) => {
                    const nextNom = e.target.value;
                    setMNom(nextNom);
                    if (!photoSearchCustom) {
                      setPhotoQuery(nextNom);
                    }
                  }}
                  placeholder="Ex : Poulet braisé, Sauce graine..."
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Catégorie</label>
                <select
                  value={isBarOnly ? 'boisson' : mCat}
                  disabled={isBarOnly}
                  onChange={(e) => setMCat(e.target.value as typeof mCat)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                >
                  <option value="boisson">Boisson</option>
                  {!isBarOnly && (
                    <>
                      <option value="plat">Plat</option>
                      <option value="grillade">Grillade</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Prix de vente (F) <span className="text-red-600">*</span>
                </label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  placeholder="1500"
                  value={mPrix}
                  onChange={(e) => setMPrix(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px] placeholder:text-stone-400"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Coût revient (F)</label>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  placeholder="700"
                  value={mCout}
                  onChange={(e) => setMCout(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px] placeholder:text-stone-400"
                />
              </div>
            </div>

            {/* Photo du plat : Recherche Images Internet + Caméra + Importer */}
            <div className="space-y-3 border-t border-stone-100 pt-3">
              <label className="block text-xs font-semibold text-stone-700">
                Photo du plat (recherche Internet, caméra ou importation)
              </label>

              {/* Barre de recherche d'images Internet */}
              <div className="relative flex items-center">
                <Search className="w-4 h-4 text-stone-400 absolute left-3 pointer-events-none" />
                <input
                  type="text"
                  value={photoQuery}
                  onChange={(e) => {
                    setPhotoSearchCustom(true);
                    setPhotoQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void runImmediatePhotoSearch(photoQuery);
                    }
                  }}
                  placeholder="Rechercher une photo... Ex : sauce graine, poulet braisé"
                  className="w-full rounded-xl border border-stone-300 bg-[#FAF9F6] pl-9 pr-20 py-2.5 text-sm focus:border-[#0E8A55] focus:bg-white focus:outline-none min-h-[46px]"
                />
                {photoQuery.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => void runImmediatePhotoSearch(photoQuery)}
                    className="absolute right-1.5 rounded-lg bg-[#0E8A55] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#0B7145]"
                  >
                    Chercher
                  </button>
                )}
              </div>

              {photoSearching && (
                <div className="flex items-center gap-2 text-xs text-stone-500 py-1">
                  <Loader2 className="w-4 h-4 animate-spin text-[#0E8A55]" />
                  <span>Recherche de photos...</span>
                </div>
              )}

              {!photoSearching && photoResults.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {photoResults.map((item) => {
                    const safeThumb = sanitizeImageUrl(item.thumb);
                    const safeUrl = sanitizeImageUrl(item.url);
                    if (!safeThumb || !safeUrl) return null;
                    const selected = mPhoto === safeUrl;
                    return (
                      <button
                        key={safeUrl}
                        type="button"
                        onClick={() => setMPhoto(safeUrl)}
                        title={item.title}
                        className={`group relative aspect-[4/3] rounded-xl overflow-hidden bg-stone-100 transition-all ${
                          selected
                            ? 'border-2 border-[#0E8A55] ring-2 ring-emerald-500/40'
                            : 'border border-stone-200 hover:border-stone-400'
                        }`}
                      >
                        <img
                          src={safeThumb}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                        {selected && (
                          <span className="absolute bottom-1 right-1 rounded-md bg-[#0E8A55] px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                            Choisie
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {!photoSearching && photoSearchedOnce && photoQuery.trim().length >= 2 && photoResults.length === 0 && (
                <p className="text-xs text-stone-500 py-1">
                  Aucune photo trouvée, essaie un autre nom
                </p>
              )}

              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void handleLocalPhotoSelect(e)}
                className="hidden"
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleLocalPhotoSelect(e)}
                className="hidden"
              />

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={mPhotoBusy}
                  onClick={() => {
                    persistMenuDraftNow();
                    cameraInputRef.current?.click();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-50 px-3 py-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 transition-colors min-h-[46px]"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span>{mPhotoBusy ? '...' : 'Caméra'}</span>
                </button>
                <button
                  type="button"
                  disabled={mPhotoBusy}
                  onClick={() => {
                    persistMenuDraftNow();
                    galleryInputRef.current?.click();
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50 transition-colors min-h-[46px]"
                >
                  <ImagePlus className="w-4 h-4 shrink-0" />
                  <span>{mPhotoBusy ? '...' : 'Importer'}</span>
                </button>
              </div>

              {sanitizeImageUrl(mPhoto) && (
                <div className="relative w-full aspect-[16/9] max-h-44 rounded-xl bg-stone-100 overflow-hidden border-2 border-[#0E8A55] shadow-sm">
                  <img
                    src={sanitizeImageUrl(mPhoto) || ''}
                    alt={mNom || 'Aperçu du plat'}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => setMPhoto('')}
                    className="absolute top-2 right-2 rounded-lg bg-black/65 hover:bg-black/80 px-2.5 py-1 text-[11px] font-bold text-white"
                  >
                    Retirer
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2.5 border-t border-stone-100 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-stone-700">
                  Ingrédients du stock (facultatif)
                </label>
                {stock.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const usedIds = new Set(mRecette.map((r) => r.stock_id));
                      const preferredCat = mCat === 'boisson' ? 'boisson' : 'cuisine';
                      const nextStock =
                        stock.find((s) => s.categorie === preferredCat && !usedIds.has(s.id)) ||
                        stock.find((s) => !usedIds.has(s.id)) ||
                        stock[0];
                      if (!nextStock) return;
                    setMRecette((prev) => [
                        ...prev,
                        {
                          stock_id: nextStock.id,
                          nom: nextStock.nom,
                          quantite: mCat === 'boisson' ? 1 : 0.5,
                          unite: nextStock.unite,
                          quantite_destinee: null,
                          quantite_destinee_restante: null,
                        },
                      ]);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Ajouter un ingrédient
                  </button>
                )}
              </div>

              {mCat === 'boisson' && (
                <p className="text-[11px] text-stone-500">
                  Boisson liée : 1 boisson vendue et payée = -1 unité du stock lié.
                </p>
              )}

              {stock.length === 0 ? (
                <p className="text-[11px] text-stone-500">
                  Aucun article de stock enregistré pour le moment. Vous pouvez enregistrer ce produit maintenant et lier des ingrédients plus tard.
                </p>
              ) : mRecette.length === 0 ? (
                <p className="text-[11px] text-stone-500">
                  Aucun ingrédient lié (ce produit se vendra normalement sans modifier le stock).
                </p>
              ) : (
                <div className="space-y-2.5 max-h-64 overflow-y-auto pr-0.5">
                  {mRecette.map((row, idx) => {
                    const selectedStock = stock.find((s) => s.id === row.stock_id);
                    const unitLabel = selectedStock?.unite || row.unite || '';
                    const allocSummary = selectedStock
                      ? getStockAllocationSummary(selectedStock, menus, editingMenu?.id)
                      : null;
                    const origMatch = editingMenu?.recette?.find((o) => o.stock_id === row.stock_id);
                    const isLegacyRow = Boolean(origMatch && !hasDishAllocation(origMatch));
                    const destInputVal =
                      row.quantite_destinee !== null && row.quantite_destinee !== undefined
                        ? row.quantite_destinee
                        : origMatch && hasDishAllocation(origMatch)
                        ? getDishRemainingAllocation(origMatch) ?? ''
                        : '';
                    const numericDest = destInputVal === '' ? 0 : safeQty(destInputVal);
                    const exceedsFree =
                      allocSummary !== null && destInputVal !== '' && numericDest > allocSummary.freeAvailable + 1e-6;
                    return (
                      <div
                        key={`${row.stock_id}-${idx}`}
                        className={`rounded-xl border p-2.5 space-y-2 ${
                          exceedsFree
                            ? 'border-red-300 bg-red-50/50'
                            : 'border-stone-200 bg-[#FAF9F6]'
                        }`}
                      >
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                          <select
                            value={row.stock_id}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              const st = stock.find((s) => s.id === nextId);
                              if (!st) return;
                              setMenuModalError(null);
                              setMRecette((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? {
                                        ...item,
                                        stock_id: st.id,
                                        nom: st.nom,
                                        unite: st.unite,
                                        quantite_destinee: null,
                                        quantite_destinee_restante: null,
                                      }
                                    : item
                                )
                              );
                            }}
                            className="flex-1 min-w-[140px] rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs font-medium min-h-[40px]"
                          >
                            {stock.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.nom} ({formatQty(s.quantite)} {s.unite})
                              </option>
                            ))}
                          </select>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <input
                              type="number"
                              step="any"
                              min={0.001}
                              value={row.quantite}
                              onChange={(e) => {
                                const raw = e.target.value.replace(',', '.');
                                const val = Number(raw);
                                setMRecette((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {...item, quantite: Number.isFinite(val) ? val : 0}
                                      : item
                                  )
                                );
                              }}
                              title="Quantité consommée pour 1 plat"
                              aria-label={`Quantité pour 1 ${mCat === 'boisson' ? 'boisson' : 'plat'}`}
                              className="w-20 rounded-lg border border-stone-300 bg-white px-2 py-2 text-right font-mono text-xs min-h-[40px]"
                            />
                            <span className="text-[11px] font-semibold text-stone-600 min-w-[42px] truncate">
                              {unitLabel}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setMenuModalError(null);
                                setMRecette((prev) => prev.filter((_, i) => i !== idx));
                              }}
                              title="Retirer cet ingrédient"
                              aria-label="Retirer cet ingrédient"
                              className="p-2 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 min-h-[40px]"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {allocSummary && (
                          <div className="space-y-1.5 border-t border-stone-200/70 pt-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                              <span className="text-stone-600">
                                Stock total : <strong>{formatQty(allocSummary.total)} {unitLabel}</strong>
                              </span>
                              <span className="text-stone-600">
                                Déjà destiné autres plats : <strong>{formatQty(allocSummary.allocatedOthers)} {unitLabel}</strong>
                              </span>
                              <span
                                className={
                                  allocSummary.freeAvailable > 0
                                    ? 'text-emerald-800 font-bold'
                                    : 'text-red-700 font-bold'
                                }
                              >
                                Reste libre : {formatQty(allocSummary.freeAvailable)} {unitLabel}
                              </span>
                            </div>

                            {allocSummary.isOverAllocated && (
                              <p className="text-[11px] font-semibold text-amber-800">
                                Attention : le stock réel ({formatQty(allocSummary.total)} {unitLabel}) est inférieur au total déjà destiné aux autres plats ({formatQty(allocSummary.allocatedOthers)} {unitLabel}).
                              </p>
                            )}

                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                              <label className="text-[11px] font-semibold text-stone-700 flex-1">
                                Quantité de ce stock destinée à ce plat {isLegacyRow ? '(facultatif · ancien lien)' : '*'}
                              </label>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  step="any"
                                  min={0}
                                  required={!isLegacyRow}
                                  value={destInputVal}
                                  placeholder="Ex : 5"
                                  onChange={(e) => {
                                    setMenuModalError(null);
                                    const raw = e.target.value.replace(',', '.');
                                    if (raw.trim() === '') {
                                      setMRecette((prev) =>
                                        prev.map((item, i) =>
                                          i === idx
                                            ? {...item, quantite_destinee: null, quantite_destinee_restante: null}
                                            : item
                                        )
                                      );
                                      return;
                                    }
                                    const val = Number(raw);
                                    setMRecette((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? {
                                              ...item,
                                              quantite_destinee: Number.isFinite(val) ? val : 0,
                                              quantite_destinee_restante: Number.isFinite(val) ? val : 0,
                                            }
                                          : item
                                      )
                                    );
                                  }}
                                  aria-label={`Quantité de ${selectedStock?.nom || 'stock'} destinée à ce plat`}
                                  className={`w-24 rounded-lg border bg-white px-2 py-1.5 text-right font-mono text-xs min-h-[38px] ${
                                    exceedsFree ? 'border-red-500 text-red-700 font-bold' : 'border-emerald-300'
                                  }`}
                                />
                                <span className="text-[11px] font-semibold text-stone-600 min-w-[42px] truncate">
                                  {unitLabel}
                                </span>
                              </div>
                            </div>

                            {exceedsFree && (
                              <p className="text-[11px] font-semibold text-red-700">
                                Impossible : il ne reste que {formatQty(allocSummary.freeAvailable)} {unitLabel} non destinés sur {formatQty(allocSummary.total)} {unitLabel}. Réduisez à {formatQty(allocSummary.freeAvailable)} {unitLabel} maximum ou ajoutez du stock.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeMenuModal}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold text-stone-700 min-h-[46px]"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={mPhotoBusy}
                className="flex-1 rounded-xl bg-[#0E8A55] py-2.5 px-4 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[46px]"
              >
                {editingMenu ? 'Enregistrer les modifications' : 'Enregistrer dans le Menu'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Stock (Nouveau & Modifier avec photo facultative + options unités + ajout rapide) */}
      {showNewStock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleAddStock}
            className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">
                {editingStock ? `Modifier · ${editingStock.nom}` : 'Nouvel article de stock'}
              </h3>
              <button
                type="button"
                onClick={closeStockModal}
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            {stockModalError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-800 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{stockModalError}</span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom *</label>
                <input
                  type="text"
                  required
                  value={sNom}
                  onChange={(e) => setSNom(e.target.value)}
                  placeholder="Ex : Riz, Huile, Tomate, Poisson, Castel..."
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Catégorie</label>
                <select
                  value={sCat}
                  onChange={(e) => setSCat(e.target.value as StockItem['categorie'])}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="boisson">Boisson</option>
                  {!isBarOnly && <option value="cuisine">Cuisine</option>}
                  <option value="autre">Autre</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Unité *</label>
                <input
                  type="text"
                  required
                  value={sUnite}
                  onChange={(e) => setSUnite(e.target.value)}
                  placeholder="kilo, litre, pièce..."
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="col-span-2 flex flex-wrap gap-1.5">
                {STOCK_UNIT_OPTIONS.map((unitOpt) => (
                  <button
                    key={unitOpt}
                    type="button"
                    onClick={() => setSUnite(unitOpt)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      sUnite.trim().toLowerCase() === unitOpt
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
                    }`}
                  >
                    {unitOpt}
                  </button>
                ))}
              </div>

              {editingStock ? (
                <div className="col-span-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-emerald-950">Ajout rapide (ne remplace pas l’ancien stock)</span>
                    <span className="font-mono font-bold text-emerald-900">
                      Actuel : {formatQty(editingStock.quantite)} {sUnite || editingStock.unite}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="any"
                      min={0}
                      value={sAjoutRapide}
                      onChange={(e) => setSAjoutRapide(Number(e.target.value.replace(',', '.')) || 0)}
                      placeholder="Ex : 5"
                      className="w-28 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-sm font-mono"
                    />
                    <span className="text-xs font-semibold text-emerald-900">
                      {safeQty(sAjoutRapide) > 0
                        ? `Nouveau total : ${formatQty(roundQty(safeQty(editingStock.quantite) + safeQty(sAjoutRapide)))} ${sUnite || editingStock.unite}`
                        : `Ex : +5 ${sUnite || editingStock.unite}`}
                    </span>
                  </div>
                </div>
              ) : null}

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  {editingStock ? 'Corriger quantité exacte' : 'Quantité en stock'}
                </label>
                <input
                  type="number"
                  step="any"
                  min={0}
                  disabled={Boolean(editingStock && safeQty(sAjoutRapide) > 0)}
                  value={sQty}
                  onChange={(e) => setSQty(Number(e.target.value.replace(',', '.')) || 0)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono disabled:bg-stone-100 disabled:text-stone-400"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Seuil stock bas</label>
                <input
                  type="number"
                  step="any"
                  min={0}
                  value={sSeuil}
                  onChange={(e) => setSSeuil(Number(e.target.value.replace(',', '.')) || 0)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-stone-700 mb-1">Prix d’achat unitaire (F)</label>
                <input
                  type="number"
                  min={0}
                  value={sPrixAchat}
                  onChange={(e) => setSPrixAchat(Number(e.target.value) || 0)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
                />
              </div>

              {editingStock && (
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-stone-700 mb-1">Note / motif (facultatif)</label>
                  <input
                    type="text"
                    value={sNote}
                    onChange={(e) => setSNote(e.target.value)}
                    placeholder="Ex : Rachat sac riz, inventaire du soir..."
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
              )}

              {/* Photo facultative du produit stock */}
              <div className="col-span-2 space-y-2 border-t border-stone-100 pt-3">
                <label className="block text-xs font-semibold text-stone-700">
                  Photo du produit (facultatif)
                </label>
                <input
                  ref={stockCameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => void handleStockPhotoSelect(e)}
                  className="hidden"
                />
                <input
                  ref={stockGalleryInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleStockPhotoSelect(e)}
                  className="hidden"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={sPhotoBusy}
                    onClick={() => {
                      persistStockDraftNow();
                      stockCameraInputRef.current?.click();
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 min-h-[42px]"
                  >
                    <Camera className="w-4 h-4 shrink-0" />
                    <span>{sPhotoBusy ? '...' : 'Caméra'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={sPhotoBusy}
                    onClick={() => {
                      persistStockDraftNow();
                      stockGalleryInputRef.current?.click();
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-bold text-stone-700 hover:bg-stone-50 disabled:opacity-50 min-h-[42px]"
                  >
                    <ImagePlus className="w-4 h-4 shrink-0" />
                    <span>{sPhotoBusy ? '...' : 'Choisir photo'}</span>
                  </button>
                </div>
                {sanitizeImageUrl(sPhoto) && (
                  <div className="relative w-full h-32 rounded-xl overflow-hidden border border-stone-200 bg-stone-100">
                    <img
                      src={sanitizeImageUrl(sPhoto) || ''}
                      alt={sNom || 'Photo produit stock'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setSPhoto('')}
                      className="absolute top-2 right-2 rounded-lg bg-black/65 hover:bg-black/80 px-2 py-1 text-[11px] font-bold text-white"
                    >
                      Retirer
                    </button>
                  </div>
                )}
              </div>
            </div>
            <button
              type="submit"
              disabled={sPhotoBusy}
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white disabled:opacity-50"
            >
              {editingStock ? 'Enregistrer les modifications' : 'Créer l’article en stock'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Approvisionnement */}
      {approStock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleConfirmAppro}
            className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Approvisionner · {approStock.nom}</h3>
              <button type="button" onClick={() => setApproStock(null)}>
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Quantité ajoutée ({approStock.unite})
              </label>
              <input
                type="number"
                step="0.1"
                min={0.1}
                required
                value={approQty}
                onChange={(e) => setApproQty(Number(e.target.value))}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Prix achat unitaire (F)</label>
              <input
                type="number"
                min={0}
                required
                value={approPrixUnit}
                onChange={(e) => setApproPrixUnit(Number(e.target.value))}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Fournisseur</label>
              <input
                type="text"
                value={approFournisseur}
                onChange={(e) => setApproFournisseur(e.target.value)}
                placeholder="Ex : Marché d’Adawlato / BB Lomé"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white"
            >
              Valider (+{approQty} {approStock.unite})
            </button>
          </form>
        </div>
      )}

    </div>
  );
};
