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
} from '../types/efa';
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

interface MenuStockViewProps {
  etab: Etablissement;
  formuleObj: Formule;
  formules: Formule[];
  menus: MenuItem[];
  stock: StockItem[];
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
  onToggleMenuFlag: (id: string, field: 'est_plat_du_jour' | 'est_epuise', val: boolean) => Promise<void>;
  onDeleteMenu: (id: string) => Promise<{ok: boolean; error?: string}>;
  onCreateStock: (s: Omit<StockItem, 'id' | 'updated_at'>) => Promise<{ok: boolean; error?: string}>;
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
  onToggleMenuFlag,
  onDeleteMenu,
  onCreateStock,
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

  // Menu form
  const [showNewMenu, setShowNewMenu] = useState(false);
  const [mNom, setMNom] = useState('');
  const [mCat, setMCat] = useState<'boisson' | 'plat' | 'grillade'>('boisson');
  const [mPrix, setMPrix] = useState(1500);
  const [mCout, setMCout] = useState(700);
  const [mPhoto, setMPhoto] = useState('');
  const [mRecette, setMRecette] = useState<RecetteIngredient[]>([]);

  // Internet dish photo search (clean & empty on open, no default suggested dishes)
  const [photoQuery, setPhotoQuery] = useState('');
  const [photoSearchCustom, setPhotoSearchCustom] = useState(false);
  const [photoResults, setPhotoResults] = useState<DishImageResult[]>([]);
  const [photoSearching, setPhotoSearching] = useState(false);
  const [photoSearchedOnce, setPhotoSearchedOnce] = useState(false);
  const searchAbortRef = useRef<AbortController | null>(null);

  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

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
    setMNom('');
    setMPhoto('');
    setMRecette([]);
    setPhotoQuery('');
    setPhotoSearchCustom(false);
    setPhotoResults([]);
    setPhotoSearching(false);
    setPhotoSearchedOnce(false);
    setShowNewMenu(true);
  };

  const handleLocalPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const rl = checkRateLimit('upload_photo', 20, 60_000);
    if (!rl.allowed) {
      setFeedback(`Trop d’imports d’images. Patientez ${rl.retryAfterSec}s.`);
      return;
    }

    const check = await validateImageUploadFile(file);
    if (!check.ok) {
      setFeedback(check.error);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      const safeRaw = sanitizeImageUrl(rawDataUrl);
      if (!safeRaw) {
        setFeedback('Format image non autorisé.');
        return;
      }
      const img = new Image();
      img.onerror = () => setFeedback('Impossible de décoder cette image.');
      img.onload = () => {
        try {
          const maxDim = 640;
          let {width, height} = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            setMPhoto(safeRaw);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', 0.8);
          setMPhoto(sanitizeImageUrl(compressed) || safeRaw);
        } catch {
          setMPhoto(safeRaw);
        }
      };
      img.src = safeRaw;
    };
    reader.readAsDataURL(file);
  };

  // Stock form
  const [showNewStock, setShowNewStock] = useState(false);
  const [sNom, setSNom] = useState('');
  const [sCat, setSCat] = useState<StockItem['categorie']>(isBarOnly ? 'boisson' : 'cuisine');
  const [sUnite, setSUnite] = useState('bouteille');
  const [sQty, setSQty] = useState(24);
  const [sSeuil, setSSeuil] = useState(5);
  const [sPrixAchat, setSPrixAchat] = useState(500);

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

  const lowStockItems = useMemo(
    () => stock.filter((s) => Number(s.quantite) <= Number(s.seuil_alerte)),
    [stock]
  );

  const handleAddMenu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const candidate = {
      etablissement_id: etab.id,
      nom: sanitizeText(mNom, 120),
      categorie: isBarOnly ? ('boisson' as const) : mCat,
      prix: Math.round(Number(mPrix)),
      cout_revient: Math.round(Number(mCout)),
      photo_url: sanitizeImageUrl(mPhoto),
      est_plat_du_jour: false,
      est_epuise: false,
      recette: mRecette,
    };
    const valid = validateWithSchema(MenuSchema, candidate);
    if (!valid.ok) {
      setFeedback(valid.error);
      return;
    }
    const res = await onCreateMenu({
      ...valid.data,
      photo_url: valid.data.photo_url ?? null,
    });
    if (!res.ok) {
      setFeedback(res.error || 'Erreur ajout produit');
      return;
    }
    setShowNewMenu(false);
    setMNom('');
    setMPhoto('');
    setMRecette([]);
    setPhotoQuery('');
    setPhotoSearchCustom(false);
    setPhotoResults([]);
    setPhotoSearching(false);
    setPhotoSearchedOnce(false);
    setFeedback(`Produit « ${valid.data.nom} » ajouté au menu.`);
  };

  const handleAddStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const candidate = {
      etablissement_id: etab.id,
      nom: sanitizeText(sNom, 120),
      categorie: sCat,
      unite: sanitizeText(sUnite, 40),
      quantite: Number(sQty),
      seuil_alerte: Number(sSeuil),
      prix_achat_unitaire: Math.round(Number(sPrixAchat)),
    };
    const valid = validateWithSchema(StockSchema, candidate);
    if (!valid.ok) {
      setFeedback(valid.error);
      return;
    }
    const res = await onCreateStock(valid.data);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur ajout stock');
      return;
    }
    setShowNewStock(false);
    setSNom('');
    setFeedback(`Article de stock « ${valid.data.nom} » enregistré.`);
  };

  const handleConfirmAppro = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approStock || readOnly) return;
    const candidate = {
      etablissement_id: etab.id,
      stock_id: approStock.id,
      quantite: Number(approQty),
      prix_achat_unitaire: Math.round(Number(approPrixUnit)),
      montant_total: Math.round(Number(approQty) * Number(approPrixUnit)),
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
    setFeedback(`Approvisionnement +${valid.data.quantite} ${approStock.unite} de ${approStock.nom} enregistré.`);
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
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteMenuId(isConfirmDelete ? null : m.id)}
                            title="Supprimer ce menu"
                            aria-label={`Supprimer ${m.nom}`}
                            className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-xs tabular-nums">
                        <span className="font-bold text-[#0E8A55]">{formatFCFA(m.prix)}</span>
                        <span className="text-stone-400">Coût : {formatFCFA(m.cout_revient)}</span>
                      </div>
                      {m.recette?.length > 0 && (
                        <p className="mt-1 text-[11px] text-stone-500 truncate">
                          Recette : {m.recette.map((r) => `${r.quantite} ${r.nom}`).join(', ')}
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
          {lowStockItems.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  Alerte stock bas ({lowStockItems.length}) :{' '}
                  {lowStockItems.map((s) => `${s.nom} (${s.quantite} ${s.unite})`).join(', ')}
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-lg font-bold text-[#161614]">Inventaire Stock en direct</h2>
            {!readOnly && (
              <button
                type="button"
                onClick={() => setShowNewStock(true)}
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
                const isLow = Number(s.quantite) <= Number(s.seuil_alerte);
                const isConfirmDelete = confirmDeleteStockId === s.id;
                const isBusyDelete = deletingId === s.id;
                return (
                  <div key={s.id} className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-display text-base font-bold text-[#161614] truncate">{s.nom}</p>
                        <p className="text-xs capitalize text-stone-500">{s.categorie}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`font-mono text-sm font-extrabold tabular-nums ${
                            isLow ? 'text-red-700' : 'text-emerald-800'
                          }`}
                        >
                          {s.quantite} {s.unite} {isLow && '· BAS'}
                        </span>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteStockId(isConfirmDelete ? null : s.id)}
                            title="Supprimer cet ingrédient"
                            aria-label={`Supprimer ${s.nom}`}
                            className="p-1.5 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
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
                      <span>Seuil : {s.seuil_alerte} {s.unite}</span>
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
                      const isLow = Number(s.quantite) <= Number(s.seuil_alerte);
                      const isConfirmDelete = confirmDeleteStockId === s.id;
                      const isBusyDelete = deletingId === s.id;
                      return (
                        <tr key={s.id}>
                          <td className="px-4 py-3 font-semibold text-[#161614]">{s.nom}</td>
                          <td className="px-4 py-3 text-xs capitalize text-stone-500">{s.categorie}</td>
                          <td
                            className={`px-4 py-3 text-right font-mono font-bold tabular-nums ${
                              isLow ? 'text-red-700' : 'text-emerald-800'
                            }`}
                          >
                            {s.quantite} {s.unite} {isLow && '· BAS'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs text-stone-500 tabular-nums">
                            {s.seuil_alerte} {s.unite}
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
                        <strong>{st?.nom || 'Article'}</strong> (+{a.quantite} {st?.unite || ''}) ·{' '}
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
              <h3 className="font-display text-lg font-bold text-[#161614]">Ajouter un produit au menu</h3>
              <button
                type="button"
                onClick={() => setShowNewMenu(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-stone-100"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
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
                <label className="block text-xs font-semibold text-stone-700 mb-1">Prix de vente (F)</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={mPrix}
                  onChange={(e) => setMPrix(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Coût revient (F)</label>
                <input
                  type="number"
                  min={0}
                  value={mCout}
                  onChange={(e) => setMCout(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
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
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={(e) => void handleLocalPhotoSelect(e)}
                className="hidden"
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleLocalPhotoSelect(e)}
                className="hidden"
              />

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-50 px-3 py-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 transition-colors min-h-[46px]"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span>Caméra</span>
                </button>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-bold text-stone-700 hover:bg-stone-50 transition-colors min-h-[46px]"
                >
                  <ImagePlus className="w-4 h-4 shrink-0" />
                  <span>Importer</span>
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

            {stock.length > 0 && (
              <div className="space-y-2 border-t border-stone-100 pt-3">
                <label className="block text-xs font-semibold text-stone-700">
                  Recette (déduction automatique du stock lors de la validation)
                </label>
                <div className="max-h-32 overflow-y-auto space-y-1.5">
                  {stock.map((s) => {
                    const existing = mRecette.find((r) => r.stock_id === s.id);
                    return (
                      <div key={s.id} className="flex items-center justify-between text-xs">
                        <span>
                          {s.nom} ({s.unite})
                        </span>
                        <input
                          type="number"
                          step="0.1"
                          min={0}
                          value={existing?.quantite || 0}
                          onChange={(e) => {
                            const qty = Number(e.target.value);
                            setMRecette((prev) => {
                              const filtered = prev.filter((r) => r.stock_id !== s.id);
                              if (qty > 0) return [...filtered, {stock_id: s.id, nom: s.nom, quantite: qty}];
                              return filtered;
                            });
                          }}
                          className="w-20 rounded border border-stone-300 px-2 py-1 text-right font-mono"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowNewMenu(false)}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold text-stone-700 min-h-[46px]"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="flex-1 rounded-xl bg-[#0E8A55] py-2.5 px-4 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[46px]"
              >
                Enregistrer dans le Menu
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Nouveau Stock */}
      {showNewStock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleAddStock}
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Nouvel article de stock</h3>
              <button type="button" onClick={() => setShowNewStock(false)}>
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom *</label>
                <input
                  type="text"
                  required
                  value={sNom}
                  onChange={(e) => setSNom(e.target.value)}
                  placeholder="Ex : Riz parfumé, Poulet, Castel..."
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
                  placeholder="kg, L, bouteille, unité"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Quantité initiale</label>
                <input
                  type="number"
                  step="0.1"
                  value={sQty}
                  onChange={(e) => setSQty(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Seuil alerte</label>
                <input
                  type="number"
                  step="0.1"
                  value={sSeuil}
                  onChange={(e) => setSSeuil(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="block text-xs font-semibold text-stone-700 mb-1">Prix d’achat unitaire (F)</label>
                <input
                  type="number"
                  value={sPrixAchat}
                  onChange={(e) => setSPrixAchat(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white"
            >
              Créer l’article en stock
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
