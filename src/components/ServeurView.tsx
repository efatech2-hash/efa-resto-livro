import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  BedDouble,
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  ChefHat,
  Clock,
  Download,
  Flame,
  History,
  Image as ImageIcon,
  MessageCircle,
  Minus,
  Plus,
  Send,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  type Chambre,
  type Commande,
  type CommandeItem,
  type Etablissement,
  type MenuItem,
  type ReservationTable,
  type RoleType,
  type Sejour,
  type SexeType,
  type StockItem,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';
import {playSoftNotificationTone} from '../utils/ticketPdf';
import {
  buildMenuDuJourWhatsAppText,
  buildWhatsAppDirectUrl,
  downloadMenuDuJourImage,
  openWhatsAppUrl,
} from '../utils/whatsappClients';
import {
  estimateRemainingServings,
  formatQty,
  getInsufficientStockWarnings,
} from '../utils/stockUtils';
import {RoomChargeVerificationModal} from './RoomChargeVerificationModal';
import {
  checkRateLimit,
  sanitizeImageUrl,
  sanitizeMultilineText,
  sanitizeText,
} from '../lib/security';

interface ServeurViewProps {
  etab: Etablissement;
  menus: MenuItem[];
  stock?: StockItem[];
  chambres: Chambre[];
  sejoursActifs: Sejour[];
  commandes: Commande[];
  reservationsTables?: ReservationTable[];
  operatorName: string;
  operatorId: string | null;
  operatorRole?: RoleType;
  operatorSexe?: SexeType | null;
  readOnly: boolean;
  onCreateCommande: (
    payload: Omit<Commande, 'id' | 'created_at' | 'validated_at' | 'paid_at'> & {
      validated_at?: string | null;
    }
  ) => Promise<{ok: boolean; error?: string; numeroBon?: string}>;
  onUpdateKitchenStatus?: (
    commande: Commande,
    status: 'EN_PREPARATION' | 'PRET' | 'SERVI'
  ) => Promise<{ok: boolean; error?: string}>;
  onOpenTableReservations?: () => void;
}

export const ServeurView: React.FC<ServeurViewProps> = ({
  etab,
  menus,
  stock = [],
  chambres,
  sejoursActifs,
  commandes,
  reservationsTables = [],
  operatorName,
  operatorId,
  operatorRole = 'serveur',
  operatorSexe,
  readOnly,
  onCreateCommande,
  onUpdateKitchenStatus,
  onOpenTableReservations,
}) => {
  const {t, lang, roleLabel} = useI18n();
  const isBarOnly = etab.formule === 'bar';
  const isPremium = etab.formule === 'premium';
  const isManager = operatorRole === 'patron' || operatorRole === 'gerant';
  const [showRoomVerifyModal, setShowRoomVerifyModal] = useState(false);
  const [servingId, setServingId] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'commande' | 'etat' | 'historique'>('commande');
  const [catFilter, setCatFilter] = useState<'all' | 'jour' | 'boisson' | 'plat' | 'grillade'>('all');
  const [typeService, setTypeService] = useState<'Table' | 'Terrasse' | 'A Emporter' | 'Chambre'>('Table');
  const [tableNum, setTableNum] = useState('1');
  const [clientNom, setClientNom] = useState('');
  const [clientTel, setClientTel] = useState('');
  const [selectedSejourId, setSelectedSejourId] = useState('');
  const [note, setNote] = useState('');
  const [cart, setCart] = useState<CommandeItem[]>([]);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [readyAlerts, setReadyAlerts] = useState<{id: string; message: string; bon: string}[]>([]);
  const prevKitchenStatusRef = useRef<Map<string, Commande['statut_cuisine']>>(new Map());
  const initializedRef = useRef(false);

  const myCommandes = useMemo(() => {
    if (isManager) return commandes;
    const cleanName = operatorName.trim().toLowerCase();
    return commandes.filter(
      (c) =>
        c.type_service === 'Chambre' ||
        (operatorId && c.serveur_id === operatorId) ||
        c.serveur_nom.trim().toLowerCase() === cleanName
    );
  }, [commandes, isManager, operatorId, operatorName]);

  const todayTableReservations = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    return reservationsTables
      .filter((r) => r.date_reservation === todayStr && r.statut !== 'ANNULEE')
      .sort((a, b) => a.heure_reservation.localeCompare(b.heure_reservation));
  }, [reservationsTables]);

  const activeMyCommandes = useMemo(() => {
    const cutoff = Date.now() - 12 * 60 * 60 * 1000;
    return myCommandes.filter(
      (c) =>
        c.statut_caisse !== 'ANNULEE' &&
        (c.statut_cuisine !== 'SERVI' || new Date(c.created_at).getTime() >= cutoff)
    );
  }, [myCommandes]);

  const readyNowCount = useMemo(
    () => myCommandes.filter((c) => c.statut_caisse !== 'ANNULEE' && c.statut_cuisine === 'PRET').length,
    [myCommandes]
  );

  const history24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return myCommandes.filter((c) => new Date(c.created_at).getTime() >= cutoff);
  }, [myCommandes]);

  // Real-time detection of Cuisine/Bar marking orders PRET -> notification "Plat Table X prêt" / "Chambre X - Plat prêt - À servir"
  useEffect(() => {
    const prevMap = prevKitchenStatusRef.current;
    if (!initializedRef.current) {
      myCommandes.forEach((c) => prevMap.set(c.id, c.statut_cuisine));
      initializedRef.current = true;
      return;
    }

    const newlyReady: {id: string; message: string; bon: string}[] = [];
    for (const cmd of myCommandes) {
      const oldStatus = prevMap.get(cmd.id);
      if (oldStatus && oldStatus !== 'PRET' && cmd.statut_cuisine === 'PRET') {
        newlyReady.push({
          id: cmd.id,
          message:
            cmd.type_service === 'Chambre'
              ? `${cmd.cible} - Plat prêt - À servir`
              : `Plat ${cmd.cible} prêt`,
          bon: cmd.numero_bon,
        });
      }
      prevMap.set(cmd.id, cmd.statut_cuisine);
    }

    if (newlyReady.length > 0) {
      playSoftNotificationTone();
      setReadyAlerts((prev) => {
        const existingIds = new Set(prev.map((a) => a.id));
        const additions = newlyReady.filter((a) => !existingIds.has(a.id));
        return [...additions, ...prev].slice(0, 5);
      });
    }
  }, [myCommandes]);

  const visibleMenus = useMemo(() => {
    return menus.filter((m) => {
      if (!m.actif) return false;
      if (isBarOnly && m.categorie !== 'boisson') return false;
      if (catFilter === 'jour') return m.est_plat_du_jour;
      if (catFilter !== 'all') return m.categorie === catFilter;
      return true;
    });
  }, [menus, isBarOnly, catFilter]);

  const occupiedRooms = useMemo(
    () =>
      sejoursActifs.map((s) => ({
        sejour: s,
        chambre: chambres.find((c) => c.id === s.chambre_id),
      })),
    [sejoursActifs, chambres]
  );

  const addItem = (item: MenuItem) => {
    if (item.est_epuise || readOnly) return;
    setCart((prev) => {
      const existing = prev.find((c) => c.menu_id === item.id);
      if (existing) {
        return prev.map((c) => (c.menu_id === item.id ? {...c, quantite: c.quantite + 1} : c));
      }
      return [
        ...prev,
        {
          menu_id: item.id,
          nom: item.nom,
          categorie: item.categorie,
          prix: item.prix,
          cout_revient: item.cout_revient || 0,
          quantite: 1,
          recette: item.recette || [],
        },
      ];
    });
  };

  const updateQty = (menuId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.menu_id === menuId ? {...c, quantite: c.quantite + delta} : c))
        .filter((c) => c.quantite > 0)
    );
  };

  const totalAmount = useMemo(
    () => cart.reduce((sum, item) => sum + item.prix * item.quantite, 0),
    [cart]
  );

  const totalQty = useMemo(() => cart.reduce((sum, item) => sum + item.quantite, 0), [cart]);

  const cartStockWarnings = useMemo(
    () => getInsufficientStockWarnings(cart, stock, menus),
    [cart, stock, menus]
  );

  const handleSendToCashier = async () => {
    if (readOnly) {
      setToast({type: 'err', text: 'Établissement en lecture seule : abonnement requis.'});
      return;
    }
    if (cart.length === 0) {
      setToast({type: 'err', text: 'Ajoutez au moins un article à la commande.'});
      return;
    }
    const rl = checkRateLimit('create_cmd', 30, 60_000);
    if (!rl.allowed) {
      setToast({type: 'err', text: `Trop de commandes envoyées. Patientez ${rl.retryAfterSec}s.`});
      return;
    }

    let cible = '';
    let chambreId: string | null = null;
    let sejourId: string | null = null;
    let resolvedClient = sanitizeText(clientNom, 120) || null;
    let resolvedTel = sanitizeText(clientTel, 30) || null;

    if (typeService === 'Table') {
      cible = `Table ${tableNum}`;
    } else if (typeService === 'Terrasse') {
      cible = `Terrasse ${tableNum}`;
    } else if (typeService === 'A Emporter') {
      cible = resolvedClient ? `À Emporter · ${resolvedClient}` : 'À Emporter';
    } else if (typeService === 'Chambre') {
      const found = occupiedRooms.find((o) => o.sejour.id === selectedSejourId);
      if (!found) {
        setToast({type: 'err', text: 'Sélectionnez une chambre occupée.'});
        return;
      }
      chambreId = found.sejour.chambre_id;
      sejourId = found.sejour.id;
      cible = `Chambre ${found.sejour.chambre_numero}`;
      resolvedClient = resolvedClient || found.sejour.client_nom || null;
      resolvedTel = resolvedTel || found.sejour.client_tel || null;
    }

    setSending(true);
    const numeroBon = `BON-${new Date().getHours().toString().padStart(2, '0')}${new Date()
      .getMinutes()
      .toString()
      .padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`;

    const res = await onCreateCommande({
      etablissement_id: etab.id,
      numero_bon: numeroBon,
      type_service: typeService,
      cible,
      chambre_id: chambreId,
      sejour_id: sejourId,
      serveur_id: operatorId,
      serveur_nom: operatorName,
      items: cart,
      montant_items: totalAmount,
      frais_livraison: 0,
      montant_total: totalAmount,
      statut_caisse: 'EN_ATTENTE',
      statut_cuisine: 'EN_ATTENTE',
      stock_deduit: false,
      caissier_nom: null,
      client_nom: resolvedClient,
      client_tel: resolvedTel,
      note: sanitizeMultilineText(note, 400) || null,
    });
    setSending(false);

    if (!res.ok) {
      setToast({type: 'err', text: res.error || 'Erreur lors de l’envoi à la caisse'});
      return;
    }

    setCart([]);
    setNote('');
    setClientNom('');
    setClientTel('');
    setToast({
      type: 'ok',
      text: `Commande ${res.numeroBon || numeroBon} envoyée à la caisse (${cible}).`,
    });
    setTimeout(() => setToast(null), 4000);
  };

  const handleVerifiedRoomCharge = async ({chambre, sejour}: {chambre: Chambre; sejour: Sejour}) => {
    if (readOnly || cart.length === 0) return;
    const rl = checkRateLimit('create_cmd', 30, 60_000);
    if (!rl.allowed) {
      setToast({type: 'err', text: `Trop de commandes envoyées. Patientez ${rl.retryAfterSec}s.`});
      return;
    }
    setSending(true);
    const numeroBon = `CH-${new Date().getHours().toString().padStart(2, '0')}${new Date()
      .getMinutes()
      .toString()
      .padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`;

    const res = await onCreateCommande({
      etablissement_id: etab.id,
      numero_bon: numeroBon,
      type_service: 'Chambre',
      cible: `Chambre ${chambre.numero}`,
      chambre_id: chambre.id,
      sejour_id: sejour.id,
      serveur_id: operatorId,
      serveur_nom: operatorName,
      items: cart,
      montant_items: totalAmount,
      frais_livraison: 0,
      montant_total: totalAmount,
      statut_caisse: 'SUR_CHAMBRE',
      statut_cuisine: 'EN_ATTENTE',
      stock_deduit: false,
      caissier_nom: operatorName,
      client_nom: sejour.client_nom,
      client_tel: sejour.client_tel || null,
      note: sanitizeMultilineText(note, 400) || null,
      validated_at: new Date().toISOString(),
    });
    setSending(false);
    setShowRoomVerifyModal(false);

    if (!res.ok) {
      setToast({type: 'err', text: res.error || 'Erreur lors de l’imputation sur chambre'});
      return;
    }

    setCart([]);
    setNote('');
    setClientNom('');
    setClientTel('');
    setToast({
      type: 'ok',
      text: `Identité vérifiée : commande ${res.numeroBon || numeroBon} envoyée en Cuisine & ajoutée à Facture Chambre ${chambre.numero}.`,
    });
    setTimeout(() => setToast(null), 5000);
  };

  const handleMarkServed = async (cmd: Commande) => {
    if (!onUpdateKitchenStatus || readOnly) return;
    setServingId(cmd.id);
    const res = await onUpdateKitchenStatus(cmd, 'SERVI');
    setServingId(null);
    if (res.ok) {
      setReadyAlerts((prev) => prev.filter((a) => a.id !== cmd.id));
      setToast({type: 'ok', text: `${cmd.cible} (${cmd.numero_bon}) marqué SERVI.`});
      setTimeout(() => setToast(null), 3500);
    }
  };

  const tablesArray = Array.from({length: Math.max(1, etab.nb_tables || 10)}, (_, i) => String(i + 1));

  const renderKitchenStatusBadge = (status: Commande['statut_cuisine']) => {
    if (status === 'PRET') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-100 border border-emerald-300 px-2.5 py-1 text-xs font-extrabold text-emerald-900">
          <CheckCircle2 className="w-3.5 h-3.5" />
          PRÊT À SERVIR
        </span>
      );
    }
    if (status === 'EN_PREPARATION') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 border border-amber-300 px-2.5 py-1 text-xs font-bold text-amber-900">
          <Flame className="w-3.5 h-3.5" />
          En préparation
        </span>
      );
    }
    if (status === 'SERVI') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-stone-100 border border-stone-200 px-2.5 py-1 text-xs font-semibold text-stone-700">
          <Check className="w-3.5 h-3.5" />
          Servi
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-lg bg-stone-100 border border-stone-200 px-2.5 py-1 text-xs font-semibold text-stone-600">
        <Clock className="w-3.5 h-3.5" />
        En attente
      </span>
    );
  };

  const renderCaisseStatusLabel = (status: Commande['statut_caisse']) => {
    if (status === 'EN_ATTENTE') return 'Attente validation Caisse';
    if (status === 'VALIDEE') return 'Validée Caisse';
    if (status === 'ENCAISSEE') return 'Payée';
    if (status === 'CREDIT') return 'Crédit';
    if (status === 'SUR_CHAMBRE') return 'Sur chambre';
    return 'Annulée';
  };

  return (
    <div className="space-y-5">
      {/* Real-time Notification Banner when Kitchen/Bar sets order PRET */}
      {readyAlerts.length > 0 && (
        <div className="space-y-2">
          {readyAlerts.map((alert) => (
            <div
              key={alert.id}
              className="rounded-xl border-2 border-emerald-500 bg-emerald-50 px-4 py-3 flex items-center justify-between gap-3 shadow-sm"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Bell className="w-5 h-5 text-[#0E8A55] shrink-0 animate-bounce" />
                <p className="text-sm font-extrabold text-emerald-950 truncate">
                  {alert.message} · <span className="font-mono text-xs font-bold">{alert.bon}</span>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('etat')}
                  className="rounded-lg bg-[#0E8A55] px-3 py-1.5 text-xs font-bold text-white"
                >
                  Voir
                </button>
                <button
                  type="button"
                  onClick={() => setReadyAlerts((prev) => prev.filter((a) => a.id !== alert.id))}
                  className="rounded-lg p-1.5 text-emerald-800 hover:bg-emerald-100"
                  aria-label="Fermer notification"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Top Navigation Switcher: Prise de commande | État de mes commandes | Historique */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#161614]">
            {viewMode === 'commande'
              ? t('orderTakingTitle')
              : viewMode === 'etat'
              ? t('orderStatusTitle')
              : t('history24Title')}
          </h1>
          <p className="text-xs sm:text-sm text-stone-500">
            {roleLabel(operatorRole, operatorSexe)} :{' '}
            <strong className="text-[#161614]">{operatorName}</strong>
            {readyNowCount > 0 && viewMode !== 'etat' && (
              <span className="ml-2 font-bold text-[#0E8A55]">
                · {readyNowCount} plat(s) prêt(s) à servir !
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setViewMode('commande')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              viewMode === 'commande' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            <UtensilsCrossed className="w-3.5 h-3.5" />
            <span>{t('tabOrder')}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('etat')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              viewMode === 'etat' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            <ChefHat className="w-3.5 h-3.5" />
            <span>{t('tabOrderStatus')} ({activeMyCommandes.length})</span>
            {readyNowCount > 0 && (
              <span className="inline-flex items-center justify-center rounded-full bg-[#0E8A55] px-1.5 py-0.5 text-[10px] font-bold text-white">
                {readyNowCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('historique')}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              viewMode === 'historique' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>{t('tabHistory')} ({history24h.length})</span>
          </button>
        </div>
      </div>

      {/* Réservations Tables Jour J (Bar-Resto uniquement) */}
      {!isPremium && todayTableReservations.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/80 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarClock className="w-4 h-4 text-amber-800 shrink-0" />
            <div className="text-xs text-amber-950 truncate">
              <strong>Réservations Tables · Jour J ({todayTableReservations.length}) :</strong>{' '}
              {todayTableReservations
                .slice(0, 3)
                .map((r) => `Table ${r.numero_table} à ${r.heure_reservation} (${r.client_nom}, ${r.nb_personnes}p)`)
                .join(' · ')}
            </div>
          </div>
          {onOpenTableReservations && (
            <button
              type="button"
              onClick={onOpenTableReservations}
              className="rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-bold text-white shrink-0"
            >
              Voir Réservations Tables
            </button>
          )}
        </div>
      )}

      {/* VIEW 1: PRISE DE COMMANDE */}
      {viewMode === 'commande' && (
        <div className="grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-6 items-start">
          {/* Left: Menu visual grid */}
          <div className="md:col-span-7 lg:col-span-8 space-y-4">
            {/* Category Filter Tabs + Quick WhatsApp Menu du Jour when on Plat du Jour */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-stone-100 p-1 w-fit max-w-full">
                {[
                  {id: 'all', label: t('filterAll')},
                  ...(!isBarOnly ? [{id: 'jour', label: t('filterMenuDuJour')}] : []),
                  {id: 'boisson', label: t('filterDrinks')},
                  ...(!isBarOnly ? [{id: 'plat', label: t('filterDishes')}, {id: 'grillade', label: t('filterGrills')}] : []),
                ].map((tabItem) => (
                  <button
                    key={tabItem.id}
                    type="button"
                    onClick={() => setCatFilter(tabItem.id as typeof catFilter)}
                    className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors min-h-[44px] whitespace-nowrap ${
                      catFilter === tabItem.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600 hover:text-[#161614]'
                    }`}
                  >
                    {tabItem.label}
                  </button>
                ))}
              </div>

              {!isBarOnly && catFilter === 'jour' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openWhatsAppUrl(buildWhatsAppDirectUrl('', buildMenuDuJourWhatsAppText(etab, menus, lang)))}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[44px]"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t('whatsappMenuDuJour')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await downloadMenuDuJourImage(etab, menus, lang);
                      if (ok) {
                        setToast({type: 'ok', text: t('menuImgDownloaded')});
                        setTimeout(() => setToast(null), 3500);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-700 bg-white px-3.5 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-50 min-h-[44px]"
                  >
                    <ImageIcon className="w-4 h-4 shrink-0" />
                    <span>{t('downloadMenuImg')}</span>
                    <Download className="w-3.5 h-3.5 shrink-0 opacity-75" />
                  </button>
                </div>
              )}
            </div>

            {toast && (
              <div
                className={`rounded-xl border px-4 py-3 text-sm font-semibold flex items-center gap-2 ${
                  toast.type === 'ok'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                <Check className="w-4 h-4 shrink-0" />
                <span>{toast.text}</span>
              </div>
            )}

            {visibleMenus.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center">
                <UtensilsCrossed className="w-8 h-8 text-stone-400 mx-auto" />
                <p className="mt-3 font-display text-base font-bold text-[#161614]">
                  Aucun article dans cette catégorie
                </p>
                <p className="mt-1 text-xs text-stone-500">
                  Le Patron peut ajouter des {isBarOnly ? 'boissons' : 'plats, grillades et boissons'} dans « Menu & Stock ».
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
                {visibleMenus.map((item) => {
                  const inCart = cart.find((c) => c.menu_id === item.id);
                  const rem = estimateRemainingServings(item, stock);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={item.est_epuise || readOnly}
                      onClick={() => addItem(item)}
                      className={`group text-left rounded-2xl border bg-white overflow-hidden transition-all active:scale-[0.98] flex sm:flex-col justify-between min-h-[92px] ${
                        item.est_epuise
                          ? 'border-stone-200 opacity-55 cursor-not-allowed'
                          : inCart
                          ? 'border-emerald-700 ring-2 ring-emerald-700/20'
                          : 'border-stone-200 hover:border-stone-300'
                      }`}
                    >
                      <div className="w-28 sm:w-full sm:aspect-[4/3] bg-stone-100 relative overflow-hidden shrink-0">
                        {sanitizeImageUrl(item.photo_url) ? (
                          <img
                            src={sanitizeImageUrl(item.photo_url) || ''}
                            alt={item.nom}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-stone-100 to-stone-200 text-stone-500">
                            <UtensilsCrossed className="w-8 h-8" />
                          </div>
                        )}
                        {inCart && (
                          <span className="absolute top-2 right-2 rounded-lg bg-[#0E8A55] px-2.5 py-1 font-mono text-xs font-bold text-white shadow">
                            ×{inCart.quantite}
                          </span>
                        )}
                        {item.est_epuise && (
                          <div className="absolute inset-0 bg-black/55 flex items-center justify-center p-2 text-center">
                            <span className="font-display text-xs sm:text-sm font-bold text-white tracking-wide">
                              ÉPUISÉ
                            </span>
                          </div>
                        )}
                      </div>
                      <div className="p-3.5 space-y-1 flex-1 flex flex-col justify-center">
                        <div className="text-[11px] font-medium text-stone-500">
                          <span className="capitalize">{item.categorie}</span>
                          {item.est_plat_du_jour && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="font-semibold text-amber-700">Plat du Jour</span>
                            </>
                          )}
                        </div>
                        <h3 className="font-display text-base font-bold text-[#161614] leading-snug line-clamp-2">
                          {item.nom}
                        </h3>
                        <p className="font-mono text-base sm:text-lg font-extrabold text-[#0E8A55] tabular-nums pt-0.5">
                          {formatFCFA(item.prix)}
                        </p>
                        {rem !== null && (
                          <p
                            className={`text-[11px] font-semibold leading-tight ${
                              rem === 0
                                ? 'text-red-700'
                                : rem <= 3
                                ? 'text-amber-700'
                                : 'text-stone-500'
                            }`}
                          >
                            {rem === 0 ? 'Stock insuffisant (0)' : `Reste ~${rem}`}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Ticket builder & Send to Cashier */}
          <aside className="md:col-span-5 lg:col-span-4 rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-4 md:sticky md:top-4">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-5 h-5 text-[#0E8A55]" />
                <h2 className="font-display text-lg font-bold text-[#161614]">{t('cartTitle')}</h2>
              </div>
              <span className="font-mono text-xs font-semibold text-stone-600 tabular-nums">
                {totalQty}
              </span>
            </div>

            {/* Service Destination Selector */}
            <div className="space-y-2.5">
              <label className="block text-xs font-semibold text-stone-700">{t('serviceType')}</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    'Table',
                    'Terrasse',
                    'A Emporter',
                    ...(isPremium ? (['Chambre'] as const) : []),
                  ] as const
                ).map((dest) => (
                  <button
                    key={dest}
                    type="button"
                    onClick={() => setTypeService(dest)}
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors min-h-[48px] flex items-center justify-center gap-1.5 ${
                      typeService === dest
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    {dest === 'Chambre' && <BedDouble className="w-3.5 h-3.5" />}
                    {dest === 'Table'
                      ? t('tableLabel')
                      : dest === 'Terrasse'
                      ? t('terraceLabel')
                      : dest === 'A Emporter'
                      ? t('takeawayLabel')
                      : t('roomLabel')}
                  </button>
                ))}
              </div>

              {(typeService === 'Table' || typeService === 'Terrasse') && (
                <select
                  value={tableNum}
                  onChange={(e) => setTableNum(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm font-semibold min-h-[48px]"
                >
                  {tablesArray.map((n) => (
                    <option key={n} value={n}>
                      {typeService === 'Table' ? t('tableLabel') : t('terraceLabel')} N° {n}
                    </option>
                  ))}
                </select>
              )}

              {typeService === 'Chambre' && isPremium && (
                <select
                  value={selectedSejourId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedSejourId(nextId);
                    const found = occupiedRooms.find((o) => o.sejour.id === nextId);
                    if (found) {
                      setClientNom(found.sejour.client_nom || '');
                      setClientTel(found.sejour.client_tel || '');
                    }
                  }}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm font-semibold min-h-[48px]"
                >
                  <option value="">-- Choisir une chambre occupée --</option>
                  {occupiedRooms.map(({sejour}) => (
                    <option key={sejour.id} value={sejour.id}>
                      Chambre {sejour.chambre_numero} · {sejour.client_nom}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Cart Items */}
            <div className="divide-y divide-stone-100 max-h-72 overflow-y-auto">
              {cart.length === 0 ? (
                <p className="py-8 text-center text-xs text-stone-400">
                  Aucun article sélectionné pour le moment.
                </p>
              ) : (
                cart.map((item) => (
                  <div key={item.menu_id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#161614] truncate">{item.nom}</p>
                      <p className="font-mono text-xs text-stone-500 tabular-nums">
                        {formatFCFA(item.prix)} × {item.quantite}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateQty(item.menu_id, -1)}
                        className="w-11 h-11 rounded-xl border border-stone-200 flex items-center justify-center hover:bg-stone-100"
                        aria-label="Diminuer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="w-6 text-center font-mono text-sm font-bold tabular-nums">
                        {item.quantite}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateQty(item.menu_id, 1)}
                        className="w-11 h-11 rounded-xl border border-stone-200 flex items-center justify-center hover:bg-stone-100"
                        aria-label="Augmenter"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('notePlaceholder')}
              className="w-full rounded-xl border border-stone-200 bg-[#FAF9F6] px-3.5 py-2.5 text-xs min-h-[44px]"
            />

            {/* Collecte Client & WhatsApp (optionnel) dans Panier Serveur */}
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-3 space-y-2">
              <div className="grid grid-cols-1 gap-2">
                <input
                  type="text"
                  value={clientNom}
                  onChange={(e) => setClientNom(e.target.value)}
                  placeholder={t('clientNameOptLabel')}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs min-h-[42px]"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="tel"
                    dir="ltr"
                    value={clientTel}
                    onChange={(e) => setClientTel(e.target.value)}
                    placeholder={t('clientWaNumberOptLabel')}
                    className="flex-1 min-w-0 rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-mono min-h-[42px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const greeting = clientNom.trim() ? `Bonjour ${clientNom.trim()},` : 'Bonjour,';
                      const msg =
                        cart.length > 0
                          ? `${greeting} voici votre commande en cours chez ${etab.nom} :\n${cart
                              .map((it) => `• ${it.quantite}x ${it.nom} (${formatFCFA(it.prix * it.quantite)})`)
                              .join('\n')}\nTotal : ${formatFCFA(totalAmount)}`
                          : buildMenuDuJourWhatsAppText(etab, menus, lang);
                      openWhatsAppUrl(buildWhatsAppDirectUrl(clientTel.trim(), msg));
                    }}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:bg-[#1EB954] shrink-0 min-h-[42px]"
                    title={t('sendWhatsAppBtn')}
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t('sendWhatsAppBtn')}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="border-t border-stone-200 pt-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-stone-600">Total</span>
              <span className="font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
                {formatFCFA(totalAmount)}
              </span>
            </div>

            {cartStockWarnings.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                  <span>Attention stock insuffisant (non bloquant)</span>
                </div>
                <ul className="space-y-0.5 pl-5 list-disc">
                  {cartStockWarnings.map((w) => (
                    <li key={w.stockId}>
                      <span className="font-semibold">{w.nom}</span> : dispo {formatQty(w.available)} {w.unite}, besoin {formatQty(w.needed)} {w.unite}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    className="rounded-xl border border-stone-300 px-3.5 text-stone-600 hover:bg-stone-50 min-h-[52px] flex items-center justify-center"
                    aria-label={t('clearCart')}
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={sending || cart.length === 0 || readOnly}
                  onClick={handleSendToCashier}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-4 py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[52px]"
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>{sending ? t('sending') : isPremium ? 'a) Payer à Caisse Resto' : t('sendToCashier')}</span>
                </button>
              </div>
              {isPremium && (
                <button
                  type="button"
                  disabled={sending || cart.length === 0 || readOnly}
                  onClick={() => setShowRoomVerifyModal(true)}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl border-2 border-blue-700 bg-blue-50 px-4 py-3 text-xs font-bold text-blue-900 hover:bg-blue-100 disabled:opacity-50 min-h-[48px]"
                >
                  <BedDouble className="w-4 h-4 shrink-0" />
                  <span>b) Ajouter à Facture Chambre (Contrôle Pièce)</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* VIEW 2: ÉTAT DE MES COMMANDES EN TEMPS RÉEL */}
      {viewMode === 'etat' && (
        <div className="space-y-4">
          {activeMyCommandes.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center">
              <ChefHat className="w-8 h-8 text-stone-400 mx-auto" />
              <p className="mt-3 font-display text-base font-bold text-[#161614]">
                Aucune commande en cours
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Envoyez une commande depuis « Commander » pour suivre sa préparation en temps réel.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {activeMyCommandes.map((cmd) => (
                <div
                  key={cmd.id}
                  className={`rounded-2xl border bg-white p-5 flex flex-col justify-between space-y-4 ${
                    cmd.statut_cuisine === 'PRET'
                      ? 'border-2 border-emerald-500 ring-2 ring-emerald-500/15'
                      : 'border-stone-200'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
                      <div>
                        <span className="font-mono text-xs font-bold text-stone-500">
                          {cmd.numero_bon}
                        </span>
                        <h3 className="font-display text-lg font-bold text-[#161614]">{cmd.cible}</h3>
                        <p className="text-xs text-stone-500">
                          {formatDateTime(cmd.created_at)} · {renderCaisseStatusLabel(cmd.statut_caisse)}
                        </p>
                      </div>
                      {renderKitchenStatusBadge(cmd.statut_cuisine)}
                    </div>

                    <ul className="space-y-1.5 text-sm">
                      {cmd.items.map((it, idx) => (
                        <li key={idx} className="flex items-center justify-between gap-2">
                          <span className="text-stone-800">
                            <strong className="font-mono text-[#0E8A55] tabular-nums mr-1.5">
                              {it.quantite}×
                            </strong>
                            {it.nom}
                          </span>
                          <span className="font-mono text-xs text-stone-500 tabular-nums">
                            {formatFCFA(it.prix * it.quantite)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-3 border-t border-stone-100 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500">Total bon</span>
                      <span className="font-mono text-base font-extrabold text-[#161614] tabular-nums">
                        {formatFCFA(cmd.montant_total)}
                      </span>
                    </div>
                    {onUpdateKitchenStatus && (cmd.statut_cuisine === 'PRET' || cmd.statut_cuisine === 'EN_PREPARATION') && (
                      <button
                        type="button"
                        disabled={servingId === cmd.id || readOnly}
                        onClick={() => void handleMarkServed(cmd)}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[44px]"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{servingId === cmd.id ? 'Mise à jour...' : 'Marquer Servi'}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: HISTORIQUE 24H DE L'EMPLOYÉ */}
      {viewMode === 'historique' && (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Mes commandes des dernières 24 heures
              </h2>
              <p className="text-xs text-stone-500">
                Total pris en charge :{' '}
                <strong className="font-mono text-[#0E8A55]">
                  {formatFCFA(history24h.reduce((s, c) => s + (c.montant_total || 0), 0))}
                </strong>
              </p>
            </div>
            <span className="font-mono text-xs font-bold text-stone-600">
              {history24h.length} commande(s)
            </span>
          </div>

          {history24h.length === 0 ? (
            <p className="p-10 text-center text-xs text-stone-500">
              Aucune commande enregistrée sur les dernières 24 heures.
            </p>
          ) : (
            <div className="divide-y divide-stone-100">
              {history24h.map((cmd) => (
                <div key={cmd.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-stone-500">{cmd.numero_bon}</span>
                      <span className="font-display font-bold text-sm text-[#161614]">{cmd.cible}</span>
                      {renderKitchenStatusBadge(cmd.statut_cuisine)}
                    </div>
                    <p className="text-xs text-stone-500 truncate">
                      {cmd.items.map((it) => `${it.quantite}× ${it.nom}`).join(', ')}
                    </p>
                    <p className="text-[11px] text-stone-400 font-mono">
                      {formatDateTime(cmd.created_at)} · Caisse : {renderCaisseStatusLabel(cmd.statut_caisse)}
                    </p>
                  </div>
                  <span className="font-mono text-base font-extrabold text-[#161614] tabular-nums shrink-0">
                    {formatFCFA(cmd.montant_total)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {isPremium && (
        <RoomChargeVerificationModal
          isOpen={showRoomVerifyModal}
          title="Ajouter à Facture Chambre · Contrôle Identité"
          montant={totalAmount}
          chambres={chambres}
          sejoursActifs={sejoursActifs}
          initialChambreNumero={
            typeService === 'Chambre'
              ? occupiedRooms.find((o) => o.sejour.id === selectedSejourId)?.sejour.chambre_numero || ''
              : ''
          }
          onClose={() => setShowRoomVerifyModal(false)}
          onVerified={handleVerifiedRoomCharge}
        />
      )}
    </div>
  );
};
