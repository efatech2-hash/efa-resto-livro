import React, {useMemo, useRef, useState} from 'react';
import {
  BarChart3,
  BedDouble,
  Download,
  FileText,
  History,
  MinusCircle,
  ShoppingBasket,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  formatPaymentMode,
  type Chambre,
  type ClientWhatsApp,
  type Commande,
  type Depense,
  type DepenseType,
  type Etablissement,
  type Livraison,
  type MenageTask,
  type MenuItem,
  type Paiement,
  type Reservation,
  type RoleType,
  type Sejour,
} from '../types/efa';
import {computeComptaSummary, downloadFiscalBonsPdf, isHotelPaiement, type ComptaScope} from '../utils/ticketPdf';
import {isMovementToday} from '../utils/stockUtils';
import {useI18n} from '../i18n/I18nContext';
import {WhatsAppClientsPanel} from './WhatsAppClientsPanel';

interface StatistiquesViewProps {
  etab: Etablissement;
  commandes: Commande[];
  paiements: Paiement[];
  menus?: MenuItem[];
  chambres: Chambre[];
  sejours: Sejour[];
  reservations?: Reservation[];
  livraisons?: Livraison[];
  menageTasks?: MenageTask[];
  clientsWhatsApp?: ClientWhatsApp[];
  depenses?: Depense[];
  operatorRole?: RoleType;
  readOnly?: boolean;
  onCreateDepense?: (params: {
    type_depense: DepenseType;
    montant: number;
    motif?: string | null;
    client_request_id: string;
  }) => Promise<{ok: boolean; duplicate?: boolean; error?: string}>;
  onUpsertClientWhatsApp?: (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
  }) => Promise<{ok: boolean; error?: string}>;
  onDeleteClientWhatsApp?: (id: string) => Promise<{ok: boolean; error?: string}>;
}

function generateRequestUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export const StatistiquesView: React.FC<StatistiquesViewProps> = ({
  etab,
  commandes,
  paiements,
  menus = [],
  chambres,
  sejours,
  reservations = [],
  livraisons = [],
  menageTasks = [],
  clientsWhatsApp = [],
  depenses = [],
  operatorRole,
  readOnly = false,
  onCreateDepense,
  onUpsertClientWhatsApp,
  onDeleteClientWhatsApp,
}) => {
  const {t} = useI18n();
  const [period, setPeriod] = useState<'day' | 'week' | 'month' | 'all'>('week');
  const [comptaScope, setComptaScope] = useState<ComptaScope>('all');
  const [historyFilter, setHistoryFilter] = useState<'commandes' | 'paiements' | 'livraisons' | 'hotel'>('commandes');
  const isPremium = etab.formule === 'premium';
  const canRecordDepense =
    !readOnly &&
    Boolean(onCreateDepense) &&
    (operatorRole === 'patron' || operatorRole === 'gerant');

  // Modal Dépense / Achat de marchandises (anti double soumission)
  const [depenseModalType, setDepenseModalType] = useState<DepenseType | null>(null);
  const [depenseMontant, setDepenseMontant] = useState('');
  const [depenseMotif, setDepenseMotif] = useState('');
  const [depenseRequestId, setDepenseRequestId] = useState('');
  const [depenseSubmitting, setDepenseSubmitting] = useState(false);
  const [depenseFeedback, setDepenseFeedback] = useState<{ok: boolean; text: string} | null>(null);
  const [depenseError, setDepenseError] = useState<string | null>(null);
  const depenseInFlightRef = useRef(false);

  const openDepenseModal = (type: DepenseType) => {
    setDepenseModalType(type);
    setDepenseMontant('');
    setDepenseMotif('');
    setDepenseError(null);
    setDepenseRequestId(generateRequestUuid());
  };

  const closeDepenseModal = () => {
    if (depenseInFlightRef.current) return;
    setDepenseModalType(null);
    setDepenseError(null);
  };

  const handleSubmitDepense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!depenseModalType || !onCreateDepense || depenseInFlightRef.current) return;
    const montantInt = Math.round(Number(depenseMontant.replace(/\s+/g, '').replace(',', '.')));
    if (!Number.isFinite(montantInt) || montantInt <= 0) {
      setDepenseError('Veuillez saisir un montant valide supérieur à 0.');
      return;
    }
    const cleanMotif = depenseMotif.trim();
    if (depenseModalType === 'depense' && !cleanMotif) {
      setDepenseError('Le motif est obligatoire pour une dépense.');
      return;
    }

    depenseInFlightRef.current = true;
    setDepenseSubmitting(true);
    setDepenseError(null);
    try {
      const reqId = depenseRequestId || generateRequestUuid();
      const res = await onCreateDepense({
        type_depense: depenseModalType,
        montant: montantInt,
        motif: cleanMotif || null,
        client_request_id: reqId,
      });
      if (!res.ok) {
        setDepenseError(res.error || 'Impossible d’enregistrer cette opération.');
        return;
      }
      setDepenseModalType(null);
      setDepenseMontant('');
      setDepenseMotif('');
      setDepenseFeedback({
        ok: true,
        text: res.duplicate
          ? 'Cette opération était déjà enregistrée (aucune double soustraction).'
          : depenseModalType === 'achat_marchandise'
          ? `Achat de marchandises de ${formatFCFA(montantInt)} enregistré et déduit de la caisse.`
          : `Dépense de ${formatFCFA(montantInt)} enregistrée et déduite de la caisse.`,
      });
    } finally {
      depenseInFlightRef.current = false;
      setDepenseSubmitting(false);
    }
  };

  const cutoffMs = useMemo(() => {
    const now = new Date();
    if (period === 'day') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (period === 'week') return now.getTime() - 7 * 24 * 60 * 60 * 1000;
    if (period === 'month') return now.getTime() - 30 * 24 * 60 * 60 * 1000;
    return 0;
  }, [period]);

  const effectiveScope: ComptaScope = isPremium ? comptaScope : 'all';

  const compta = useMemo(
    () => computeComptaSummary(paiements, commandes, period, effectiveScope),
    [paiements, commandes, period, effectiveScope]
  );

  const cmdById = useMemo(() => new Map(commandes.map((c) => [c.id, c])), [commandes]);

  const filteredCommandes = useMemo(
    () =>
      commandes.filter(
        (c) =>
          c.statut_caisse !== 'ANNULEE' &&
          c.statut_caisse !== 'EN_ATTENTE' &&
          new Date(c.created_at).getTime() >= cutoffMs
      ),
    [commandes, cutoffMs]
  );

  const filteredPaiements = useMemo(
    () =>
      paiements.filter((p) => {
        if (p.mode_paiement.toLowerCase() === 'credit' || new Date(p.created_at).getTime() < cutoffMs) {
          return false;
        }
        if (effectiveScope === 'all') return true;
        const hotel = isHotelPaiement(p, cmdById);
        return effectiveScope === 'hotel' ? hotel : !hotel;
      }),
    [paiements, cutoffMs, effectiveScope, cmdById]
  );

  const totalSales = useMemo(
    () => filteredPaiements.reduce((s, p) => s + (p.montant || 0), 0),
    [filteredPaiements]
  );

  const daysSpan = useMemo(() => {
    if (period === 'day') return 1;
    if (period === 'week') return 7;
    if (period === 'month') return 30;
    if (filteredPaiements.length === 0) return 1;
    const minTs = Math.min(...filteredPaiements.map((p) => new Date(p.created_at).getTime()));
    return Math.max(1, Math.ceil((Date.now() - minTs) / (1000 * 60 * 60 * 24)));
  }, [period, filteredPaiements]);

  const avgPerDay = totalSales / daysSpan;
  const avgPerWeek = avgPerDay * 7;
  const avgPerMonth = avgPerDay * 30;

  const periodCommandesAll = useMemo(
    () => commandes.filter((c) => new Date(c.created_at).getTime() >= cutoffMs),
    [commandes, cutoffMs]
  );
  const periodPaiementsAll = useMemo(
    () => paiements.filter((p) => new Date(p.created_at).getTime() >= cutoffMs),
    [paiements, cutoffMs]
  );
  const periodLivraisonsAll = useMemo(
    () => livraisons.filter((l) => new Date(l.created_at).getTime() >= cutoffMs),
    [livraisons, cutoffMs]
  );
  const periodSejoursAll = useMemo(
    () => sejours.filter((s) => new Date(s.heure_arrivee).getTime() >= cutoffMs),
    [sejours, cutoffMs]
  );
  const periodMenageAll = useMemo(
    () => menageTasks.filter((m) => new Date(m.created_at).getTime() >= cutoffMs),
    [menageTasks, cutoffMs]
  );

  // Product breakdown
  const productStats = useMemo(() => {
    const map = new Map<
      string,
      {nom: string; categorie: string; qty: number; revenue: number; profit: number}
    >();
    for (const cmd of filteredCommandes) {
      for (const it of cmd.items || []) {
        const cur = map.get(it.nom) || {
          nom: it.nom,
          categorie: it.categorie,
          qty: 0,
          revenue: 0,
          profit: 0,
        };
        cur.qty += it.quantite;
        cur.revenue += it.prix * it.quantite;
        cur.profit += (it.prix - (it.cout_revient || 0)) * it.quantite;
        map.set(it.nom, cur);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.qty - a.qty);
  }, [filteredCommandes]);

  const avgQtyPerProduct = useMemo(() => {
    if (productStats.length === 0) return 0;
    const sum = productStats.reduce((s, p) => s + p.qty, 0);
    return sum / productStats.length;
  }, [productStats]);

  const mostProfitableProduct = useMemo(() => {
    if (productStats.length === 0) return null;
    return [...productStats].sort((a, b) => b.profit - a.profit)[0];
  }, [productStats]);

  // Sales by server
  const serverStats = useMemo(() => {
    const map = new Map<string, {nom: string; count: number; total: number}>();
    for (const cmd of filteredCommandes) {
      const key = cmd.serveur_nom || 'Inconnu';
      const cur = map.get(key) || {nom: key, count: 0, total: 0};
      cur.count += 1;
      cur.total += cmd.montant_total || 0;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filteredCommandes]);

  // Sales by payment mode
  const paymentModeStats = useMemo(() => {
    const map = new Map<string, {mode: string; count: number; total: number}>();
    for (const p of filteredPaiements) {
      const normalized = formatPaymentMode(p.mode_paiement);
      const cur = map.get(normalized) || {mode: normalized, count: 0, total: 0};
      cur.count += 1;
      cur.total += p.montant || 0;
      map.set(normalized, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filteredPaiements]);

  // Hotel analytics (PREMIUM)
  const hotelStats = useMemo(() => {
    const filteredSejours = sejours.filter((s) => new Date(s.heure_arrivee).getTime() >= cutoffMs);
    const totalRooms = Math.max(1, chambres.length);
    const occupiedNow = chambres.filter((c) => c.statut === 'OCCUPEE').length;
    const currentOccupancyPct = Math.round((occupiedNow / totalRooms) * 100);

    const revChambres = filteredSejours.reduce(
      (s, x) => s + (x.montant_chambre || 0) + (x.supplement_prolongation || 0),
      0
    );
    const revResto = productStats
      .filter((p) => p.categorie === 'plat' || p.categorie === 'grillade')
      .reduce((s, p) => s + p.revenue, 0);
    const revBar = productStats
      .filter((p) => p.categorie === 'boisson')
      .reduce((s, p) => s + p.revenue, 0);

    const completedStays = filteredSejours.filter((s) => s.heure_depart_reelle);
    const avgDurationHours =
      completedStays.length > 0
        ? completedStays.reduce(
            (s, x) =>
              s +
              Math.max(
                1,
                (new Date(x.heure_depart_reelle!).getTime() - new Date(x.heure_arrivee).getTime()) /
                  (1000 * 60 * 60)
              ),
            0
          ) / completedStays.length
        : 0;

    const byRoom = new Map<string, {numero: string; count: number; rev: number}>();
    for (const s of filteredSejours) {
      const cur = byRoom.get(s.chambre_numero) || {numero: s.chambre_numero, count: 0, rev: 0};
      cur.count += 1;
      cur.rev += (s.montant_chambre || 0) + (s.supplement_prolongation || 0);
      byRoom.set(s.chambre_numero, cur);
    }
    const topRooms = Array.from(byRoom.values()).sort((a, b) => b.count - a.count);

    return {
      currentOccupancyPct,
      revChambres,
      revResto,
      revBar,
      avgDurationHours,
      avgRevenuePerRoom: revChambres / totalRooms,
      topRooms,
    };
  }, [sejours, chambres, productStats, cutoffMs]);

  const maxProductQty = Math.max(1, ...productStats.map((p) => p.qty));

  // Synthèse claire du jour : Chiffre d'affaires, Marge brute, Bénéfice net, Caisse nette, Dépenses & Achats
  const menuById = useMemo(() => new Map(menus.map((m) => [m.id, m])), [menus]);

  const todayDepenses = useMemo(
    () => depenses.filter((d) => isMovementToday(d.created_at)),
    [depenses]
  );
  const depensesDuJour = useMemo(
    () =>
      todayDepenses
        .filter((d) => d.type_depense === 'depense')
        .reduce((sum, d) => sum + (Number(d.montant) || 0), 0),
    [todayDepenses]
  );
  const achatsDuJour = useMemo(
    () =>
      todayDepenses
        .filter((d) => d.type_depense === 'achat_marchandise')
        .reduce((sum, d) => sum + (Number(d.montant) || 0), 0),
    [todayDepenses]
  );

  const encaissementsDuJour = compta.totalJour;

  const dailyMarginStats = useMemo(() => {
    const paidCommandeIds = new Set<string>();
    for (const p of paiements) {
      if (p.mode_paiement.toLowerCase() === 'credit' || p.est_regle === false) continue;
      if (!isMovementToday(p.created_at)) continue;
      if (effectiveScope !== 'all') {
        const hotel = isHotelPaiement(p, cmdById);
        if (effectiveScope === 'hotel' ? !hotel : hotel) continue;
      }
      if (p.commande_id) {
        paidCommandeIds.add(p.commande_id);
      }
    }
    for (const c of commandes) {
      if (c.statut_caisse !== 'ENCAISSEE') continue;
      if (!isMovementToday(c.paid_at || c.created_at)) continue;
      if (effectiveScope !== 'all') {
        const isHotelCmd = c.type_service === 'Chambre' || Boolean(c.chambre_id || c.sejour_id);
        if (effectiveScope === 'hotel' ? !isHotelCmd : isHotelCmd) continue;
      }
      paidCommandeIds.add(c.id);
    }

    let margeBrute = 0;
    let totalItemsQty = 0;
    let fallbackMenuCostCount = 0;
    const missingCostNames = new Set<string>();
    let missingCostQty = 0;

    for (const cmdId of paidCommandeIds) {
      const cmd = cmdById.get(cmdId);
      if (!cmd) continue;
      for (const it of cmd.items || []) {
        const qty = Number(it.quantite) || 0;
        if (qty <= 0) continue;
        totalItemsQty += qty;
        const menuRef = it.menu_id ? menuById.get(it.menu_id) : undefined;
        const rawPrix = Number(it.prix);
        const salePrice = Number.isFinite(rawPrix) && rawPrix >= 0
          ? rawPrix
          : menuRef && Number.isFinite(Number(menuRef.prix))
          ? Number(menuRef.prix)
          : 0;

        // Priorité au coût de revient stocké sur la ligne de vente ; sinon repli sur le menu actuel ; jamais inventé.
        const lineCostNum =
          it.cout_revient !== null && it.cout_revient !== undefined ? Number(it.cout_revient) : NaN;
        const menuCostNum =
          menuRef && menuRef.cout_revient !== null && menuRef.cout_revient !== undefined
            ? Number(menuRef.cout_revient)
            : NaN;

        let unitCost = 0;
        if (Number.isFinite(lineCostNum) && lineCostNum > 0) {
          unitCost = lineCostNum;
        } else if (Number.isFinite(menuCostNum) && menuCostNum > 0) {
          unitCost = menuCostNum;
          fallbackMenuCostCount += qty;
        } else {
          unitCost = 0;
          missingCostQty += qty;
          missingCostNames.add(it.nom || menuRef?.nom || 'Article');
        }

        margeBrute += (salePrice - unitCost) * qty;
      }
    }

    return {
      margeBrute,
      totalItemsQty,
      fallbackMenuCostCount,
      missingCostQty,
      missingCostNames: Array.from(missingCostNames),
    };
  }, [paiements, commandes, cmdById, menuById, effectiveScope]);

  const margeBruteDuJour = dailyMarginStats.margeBrute;
  const beneficeNetDuJour = margeBruteDuJour - depensesDuJour - achatsDuJour;
  const caisseNetteDuJour = encaissementsDuJour - depensesDuJour - achatsDuJour;

  const totalDepensesAllPeriod = useMemo(
    () =>
      depenses
        .filter((d) => new Date(d.created_at).getTime() >= cutoffMs && d.type_depense === 'depense')
        .reduce((sum, d) => sum + (Number(d.montant) || 0), 0),
    [depenses, cutoffMs]
  );
  const totalAchatsAllPeriod = useMemo(
    () =>
      depenses
        .filter((d) => new Date(d.created_at).getTime() >= cutoffMs && d.type_depense === 'achat_marchandise')
        .reduce((sum, d) => sum + (Number(d.montant) || 0), 0),
    [depenses, cutoffMs]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">
            {t('statsTitle')}
          </h1>
          <p className="text-xs text-stone-500">
            Recettes Jour / Semaine / Mois, ventilation par mode, bons payés pour impôts et historique complet.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
          {[
            {id: 'day', label: t('periodDay')},
            {id: 'week', label: t('periodWeek')},
            {id: 'month', label: t('periodMonth')},
            {id: 'all', label: t('periodAll')},
          ].map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id as typeof period)}
              className={`flex-1 sm:flex-initial rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[48px] ${
                period === p.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {depenseFeedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-2 ${
            depenseFeedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <span>{depenseFeedback.text}</span>
          <button
            type="button"
            onClick={() => setDepenseFeedback(null)}
            className="underline shrink-0"
          >
            {t('close')}
          </button>
        </div>
      )}

      {/* Synthèse claire du jour pour le Patron (4 cases principales + Dépenses & Achats) */}
      <section className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-4 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-[#161614]">
              Résumé du jour · Bilan & Caisse
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Bénéfice calculé à partir des marges réelles (jamais du simple chiffre d’affaires).
            </p>
          </div>
          {canRecordDepense && (
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => openDepenseModal('depense')}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-900 hover:bg-red-100 transition-colors min-h-[46px]"
              >
                <MinusCircle className="w-4 h-4 shrink-0" />
                Enregistrer une dépense
              </button>
              <button
                type="button"
                onClick={() => openDepenseModal('achat_marchandise')}
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-950 hover:bg-amber-100 transition-colors min-h-[46px]"
              >
                <ShoppingBasket className="w-4 h-4 shrink-0" />
                Achat de marchandises
              </button>
            </div>
          )}
        </div>

        {/* 4 cases principales en haut du Bilan */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
            <span className="text-xs font-semibold text-stone-700 block">
              Chiffre d’affaires du jour
            </span>
            <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
              {formatFCFA(encaissementsDuJour)}
            </p>
            <span className="text-[11px] text-stone-500 block mt-1.5 leading-snug">
              Total payé par les clients sur les ventes encaissées du jour
            </span>
          </div>

          <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-4">
            <span className="text-xs font-semibold text-sky-950 block">
              Marge brute du jour
            </span>
            <p
              className={`mt-1 font-mono text-2xl font-extrabold tabular-nums ${
                margeBruteDuJour >= 0 ? 'text-sky-900' : 'text-red-700'
              }`}
            >
              {formatFCFA(margeBruteDuJour)}
            </p>
            <span className="text-[11px] text-sky-900/80 block mt-1.5 leading-snug">
              Total des (prix de vente - coût de revient) des articles vendus
            </span>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
            <span className="text-xs font-semibold text-emerald-950 block">
              Bénéfice net du jour
            </span>
            <p
              className={`mt-1 font-mono text-2xl font-extrabold tabular-nums ${
                beneficeNetDuJour >= 0 ? 'text-[#0E8A55]' : 'text-red-700'
              }`}
            >
              {formatFCFA(beneficeNetDuJour)}
            </p>
            <span className="text-[11px] text-emerald-900/80 block mt-1.5 leading-snug">
              Marge brute - dépenses - achats de marchandises
            </span>
          </div>

          <div className="rounded-xl border border-stone-900 bg-[#161614] p-4 text-white">
            <span className="text-xs font-semibold text-stone-300 block">
              Caisse nette
            </span>
            <p
              className={`mt-1 font-mono text-2xl font-extrabold tabular-nums ${
                caisseNetteDuJour >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {formatFCFA(caisseNetteDuJour)}
            </p>
            <span className="text-[11px] text-stone-400 block mt-1.5 leading-snug">
              Encaissements - dépenses - achats de marchandises
            </span>
          </div>
        </div>

        {/* Alerte discrète si des articles vendus n'ont pas de coût de revient renseigné */}
        {dailyMarginStats.missingCostNames.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-[11px] text-amber-950 leading-relaxed">
            <strong>Attention :</strong> {dailyMarginStats.missingCostNames.length} article(s) vendu(s) aujourd’hui ({dailyMarginStats.missingCostQty} unité(s)) n’ont pas de coût de revient renseigné — marge comptée égale au prix de vente (coût = 0 F) :{' '}
            <span className="font-semibold">
              {dailyMarginStats.missingCostNames.slice(0, 6).join(', ')}
              {dailyMarginStats.missingCostNames.length > 6 ? '…' : ''}
            </span>
            .
          </div>
        )}

        {/* Dépenses & Achats de marchandises du jour */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-xl border border-red-200 bg-red-50/60 p-3.5 flex items-center justify-between gap-3">
            <div>
              <span className="text-xs font-semibold text-red-900 block">Dépenses du jour</span>
              <span className="text-[11px] text-red-800/80 block mt-0.5">
                {todayDepenses.filter((d) => d.type_depense === 'depense').length} dépense(s) · Période : {formatFCFA(totalDepensesAllPeriod)}
              </span>
            </div>
            <p className="font-mono text-xl font-extrabold text-red-700 tabular-nums shrink-0">
              {depensesDuJour > 0 ? `-${formatFCFA(depensesDuJour)}` : formatFCFA(0)}
            </p>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 flex items-center justify-between gap-3">
            <div>
              <span className="text-xs font-semibold text-amber-950 block">Achats de marchandises</span>
              <span className="text-[11px] text-amber-900/80 block mt-0.5">
                {todayDepenses.filter((d) => d.type_depense === 'achat_marchandise').length} achat(s) · Période : {formatFCFA(totalAchatsAllPeriod)}
              </span>
            </div>
            <p className="font-mono text-xl font-extrabold text-amber-800 tabular-nums shrink-0">
              {achatsDuJour > 0 ? `-${formatFCFA(achatsDuJour)}` : formatFCFA(0)}
            </p>
          </div>
        </div>

        {/* Calculs détaillés transparents */}
        <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] px-4 py-2.5 text-xs text-stone-700 space-y-1.5 font-mono">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-sans font-semibold text-stone-600">Bénéfice net :</span>
            <span className="text-sky-900">{formatFCFA(margeBruteDuJour)} (marge brute)</span>
            <span className="text-stone-400">−</span>
            <span className="text-red-700">{formatFCFA(depensesDuJour)} (dépenses)</span>
            <span className="text-stone-400">−</span>
            <span className="text-amber-800">{formatFCFA(achatsDuJour)} (marchandises)</span>
            <span className="text-stone-400">=</span>
            <strong className={beneficeNetDuJour >= 0 ? 'text-[#0E8A55]' : 'text-red-700'}>
              {formatFCFA(beneficeNetDuJour)}
            </strong>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-sans font-semibold text-stone-600">Caisse nette :</span>
            <span>{formatFCFA(encaissementsDuJour)} (encaissements)</span>
            <span className="text-stone-400">−</span>
            <span className="text-red-700">{formatFCFA(depensesDuJour)} (dépenses)</span>
            <span className="text-stone-400">−</span>
            <span className="text-amber-800">{formatFCFA(achatsDuJour)} (marchandises)</span>
            <span className="text-stone-400">=</span>
            <strong className={caisseNetteDuJour >= 0 ? 'text-[#0E8A55]' : 'text-red-700'}>
              {formatFCFA(caisseNetteDuJour)}
            </strong>
          </div>
        </div>

        {/* Historique des dépenses et achats de marchandises du jour */}
        <div className="border-t border-stone-100 pt-3 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-stone-700">
              Dépenses & achats de marchandises du jour ({todayDepenses.length})
            </h3>
          </div>
          {todayDepenses.length === 0 ? (
            <p className="text-xs text-stone-500 py-2">
              Aucune dépense ni aucun achat de marchandises enregistré aujourd’hui.
            </p>
          ) : (
            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 overflow-hidden max-h-60 overflow-y-auto">
              {todayDepenses.map((d) => {
                const isAchat = d.type_depense === 'achat_marchandise';
                return (
                  <div
                    key={d.id}
                    className="px-3.5 py-2.5 bg-white flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`font-bold ${
                            isAchat ? 'text-amber-900' : 'text-red-800'
                          }`}
                        >
                          {isAchat ? 'Achat marchandises' : 'Dépense'}
                        </span>
                        <span className="text-stone-400">·</span>
                        <span className="text-stone-700 truncate">
                          {d.motif || (isAchat ? 'Achats marché' : '—')}
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-400 font-mono mt-0.5">
                        {formatDateTime(d.created_at)}
                        {d.cree_par ? ` · ${d.cree_par}` : ''}
                      </p>
                    </div>
                    <span
                      className={`font-mono font-extrabold tabular-nums shrink-0 ${
                        isAchat ? 'text-amber-800' : 'text-red-700'
                      }`}
                    >
                      -{formatFCFA(d.montant)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Section Compta (Bilan / Caisse) */}
      <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-3">
          <div className="flex items-center gap-2">
            <Wallet className="w-5 h-5 text-[#0E8A55]" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                {t('comptaSectionTitle')}
              </h2>
              <p className="text-xs text-stone-500">
                Total vendu et ventilation exacte par mode de paiement.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isPremium && (
              <div className="flex items-center gap-1 rounded-xl bg-stone-100 p-1">
                {[
                  {id: 'hotel', label: 'Hôtel seul'},
                  {id: 'resto', label: 'Bar-Resto seul'},
                  {id: 'all', label: 'Total Patron'},
                ].map((sc) => (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => setComptaScope(sc.id as ComptaScope)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold min-h-[38px] ${
                      comptaScope === sc.id ? 'bg-[#0E8A55] text-white shadow-xs' : 'text-stone-600'
                    }`}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              disabled={compta.paidBons.length === 0}
              onClick={() =>
                downloadFiscalBonsPdf({
                  etab,
                  periodLabel: `${
                    period === 'day'
                      ? t('periodDay')
                      : period === 'week'
                      ? t('periodWeek')
                      : period === 'month'
                      ? t('periodMonth')
                      : t('periodAll')
                  }${
                    effectiveScope === 'hotel'
                      ? ' (Hôtel seul)'
                      : effectiveScope === 'resto'
                      ? ' (Bar-Resto seul)'
                      : ''
                  }`,
                  paidBons: compta.paidBons,
                  totalsByMode: compta.modeList,
                  grandTotal: compta.periodTotal,
                })
              }
              className="inline-flex items-center gap-2 rounded-xl bg-[#161614] px-4 py-2.5 text-xs font-bold text-white hover:bg-stone-800 disabled:opacity-40 min-h-[44px]"
            >
              <Download className="w-4 h-4" />
              {t('exportTaxPdfBtn')} ({compta.paidBons.length})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
            <span className="text-xs text-stone-500">{t('totalDay')}</span>
            <p className="mt-1 font-mono text-2xl font-extrabold text-[#0E8A55] tabular-nums">
              {formatFCFA(compta.totalJour)}
            </p>
          </div>
          <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
            <span className="text-xs text-stone-500">{t('totalWeek')}</span>
            <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
              {formatFCFA(compta.totalSemaine)}
            </p>
          </div>
          <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
            <span className="text-xs text-stone-500">{t('totalMonth')}</span>
            <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
              {formatFCFA(compta.totalMois)}
            </p>
          </div>
        </div>

        <div>
          <p className="text-xs font-semibold text-stone-600 mb-2">
            Total par mode sur la période sélectionnée :
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {compta.modeList.map((m) => (
              <div key={m.label} className="rounded-xl border border-stone-200 bg-white p-3.5">
                <span className="text-xs font-semibold text-stone-600 block">{m.label}</span>
                <span className="mt-1 block font-mono text-lg font-extrabold text-[#161614] tabular-nums">
                  {formatFCFA(m.total)}
                </span>
                <span className="text-[11px] text-stone-500 font-mono">
                  {m.count} bon(s) payé(s)
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-stone-200 overflow-hidden">
          <div className="bg-[#FAF9F6] px-4 py-3 border-b border-stone-200 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#161614] flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-[#0E8A55]" />
              Liste des bons payés pour impôts ({compta.paidBons.length})
            </span>
            <span className="font-mono text-xs font-bold text-[#0E8A55] tabular-nums">
              Total : {formatFCFA(compta.periodTotal)}
            </span>
          </div>
          {compta.paidBons.length === 0 ? (
            <p className="p-6 text-center text-xs text-stone-500">Aucun bon payé sur cette période.</p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-stone-100">
              {compta.paidBons.map((b) => (
                <div key={b.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-[#161614] mr-2">{b.numero}</span>
                    <span className="text-stone-600">{b.service}{b.client ? ` (${b.client})` : ''}</span>
                    <span className="text-stone-400 ml-2">· {b.date} · {b.mode} · {b.caissier}</span>
                  </div>
                  <span className="font-mono font-bold text-emerald-800 tabular-nums shrink-0">
                    {formatFCFA(b.montant)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Averages KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <span className="text-xs text-stone-500">Chiffre d’affaires période</span>
          <p className="mt-1 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
            {formatFCFA(totalSales)}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <span className="text-xs text-stone-500">Moyenne / jour</span>
          <p className="mt-1 font-mono text-xl font-extrabold text-[#0E8A55] tabular-nums">
            {formatFCFA(avgPerDay)}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <span className="text-xs text-stone-500">Moyenne / semaine</span>
          <p className="mt-1 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
            {formatFCFA(avgPerWeek)}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <span className="text-xs text-stone-500">Moyenne / mois</span>
          <p className="mt-1 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
            {formatFCFA(avgPerMonth)}
          </p>
        </div>
        <div className="rounded-xl border border-stone-200 bg-white p-4">
          <span className="text-xs text-stone-500">Produit le + rentable</span>
          <p className="mt-1 font-display text-base font-bold text-[#161614] truncate">
            {mostProfitableProduct ? mostProfitableProduct.nom : '—'}
          </p>
          <p className="text-xs font-mono text-emerald-800 tabular-nums">
            {mostProfitableProduct ? `Marge ${formatFCFA(mostProfitableProduct.profit)}` : 'Aucune donnée'}
          </p>
        </div>
      </div>

      {/* Charts + Tables: Top Products & Payment Modes */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-[#0E8A55]" />
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Produits les plus vendus
              </h2>
            </div>
            <span className="text-xs font-mono text-stone-500 tabular-nums">
              Moy. {avgQtyPerProduct.toFixed(1)} unités / produit
            </span>
          </div>

          {productStats.length === 0 ? (
            <p className="py-10 text-center text-xs text-stone-500">
              Aucune vente validée sur cette période.
            </p>
          ) : (
            <div className="space-y-3">
              {productStats.slice(0, 8).map((p) => {
                const widthPct = Math.max(4, Math.round((p.qty / maxProductQty) * 100));
                return (
                  <div key={p.nom} className="space-y-1">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 text-xs">
                      <span className="font-semibold text-[#161614]">{p.nom}</span>
                      <span className="font-mono text-stone-600 tabular-nums">
                        {p.qty} vendu(s) · {formatFCFA(p.revenue)} · Marge {formatFCFA(p.profit)}
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-stone-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#0E8A55]"
                        style={{width: `${widthPct}%`}}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-[#0E8A55]" />
            <h2 className="font-display text-lg font-bold text-[#161614]">
              Ventes par mode de paiement
            </h2>
          </div>

          {paymentModeStats.length === 0 ? (
            <p className="py-10 text-center text-xs text-stone-500">Aucun paiement enregistré.</p>
          ) : (
            <div className="space-y-3">
              {paymentModeStats.map((m) => {
                const pct = totalSales > 0 ? Math.round((m.total / totalSales) * 100) : 0;
                return (
                  <div key={m.mode} className="rounded-xl border border-stone-100 bg-[#FAF9F6] p-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-semibold text-[#161614]">
                        {formatPaymentMode(m.mode)}
                      </span>
                      <span className="font-mono font-bold text-[#161614] tabular-nums">
                        {formatFCFA(m.total)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between text-xs text-stone-500 font-mono tabular-nums">
                      <span>{m.count} transaction(s)</span>
                      <span>{pct}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Sales by Server */}
      <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
        <div className="p-5 border-b border-stone-200">
          <h2 className="font-display text-lg font-bold text-[#161614]">Ventes par serveur</h2>
        </div>

        {/* Mobile Cards (< md) */}
        <div className="md:hidden divide-y divide-stone-100">
          {serverStats.length === 0 ? (
            <p className="p-8 text-center text-xs text-stone-500">
              Aucune vente par serveur sur cette période.
            </p>
          ) : (
            serverStats.map((s) => (
              <div key={s.nom} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-sm text-[#161614]">{s.nom}</p>
                  <p className="text-xs text-stone-500 font-mono tabular-nums">{s.count} commande(s)</p>
                </div>
                <span className="font-mono font-bold text-base text-[#0E8A55] tabular-nums">
                  {formatFCFA(s.total)}
                </span>
              </div>
            ))
          )}
        </div>

        {/* Tablet/Desktop Table (md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
              <tr>
                <th className="px-4 py-3">Serveur</th>
                <th className="px-4 py-3 text-right">Commandes</th>
                <th className="px-4 py-3 text-right">Volume des ventes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {serverStats.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-8 text-center text-xs text-stone-500">
                    Aucune vente par serveur sur cette période.
                  </td>
                </tr>
              ) : (
                serverStats.map((s) => (
                  <tr key={s.nom}>
                    <td className="px-4 py-3 font-semibold text-[#161614]">{s.nom}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{s.count}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-[#0E8A55] tabular-nums">
                      {formatFCFA(s.total)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* PREMIUM Hotel Stats */}
      {isPremium && (
        <section className="rounded-2xl border border-stone-200 bg-white p-5 space-y-5">
          <div className="flex items-center gap-2 border-b border-stone-100 pb-3">
            <BedDouble className="w-5 h-5 text-[#0E8A55]" />
            <h2 className="font-display text-lg font-bold text-[#161614]">
              Statistiques Hôtel (Formules PREMIUM)
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
              <span className="text-xs text-stone-500">Taux d’occupation actuel</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
                {hotelStats.currentOccupancyPct}%
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
              <span className="text-xs text-stone-500">Revenu Chambres</span>
              <p className="mt-1 font-mono text-xl font-extrabold text-[#0E8A55] tabular-nums">
                {formatFCFA(hotelStats.revChambres)}
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
              <span className="text-xs text-stone-500">Revenu Resto vs Bar</span>
              <p className="mt-1 font-mono text-sm font-bold text-[#161614] tabular-nums">
                Resto : {formatFCFA(hotelStats.revResto)}
              </p>
              <p className="font-mono text-sm font-bold text-amber-700 tabular-nums">
                Bar : {formatFCFA(hotelStats.revBar)}
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
              <span className="text-xs text-stone-500">Durée moyenne séjour</span>
              <p className="mt-1 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
                {hotelStats.avgDurationHours.toFixed(1)} h
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4">
              <span className="text-xs text-stone-500">Revenu moyen / chambre</span>
              <p className="mt-1 font-mono text-xl font-extrabold text-[#161614] tabular-nums">
                {formatFCFA(hotelStats.avgRevenuePerRoom)}
              </p>
            </div>
          </div>

          {hotelStats.topRooms.length > 0 && (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden divide-y divide-stone-100 rounded-xl border border-stone-200 overflow-hidden">
                {hotelStats.topRooms.slice(0, 6).map((r) => (
                  <div key={r.numero} className="p-3.5 flex items-center justify-between gap-2 bg-white">
                    <div>
                      <p className="font-bold text-sm text-[#161614]">Chambre {r.numero}</p>
                      <p className="text-xs text-stone-500 font-mono tabular-nums">{r.count} séjour(s)</p>
                    </div>
                    <span className="font-mono font-bold text-sm text-[#0E8A55] tabular-nums">
                      {formatFCFA(r.rev)}
                    </span>
                  </div>
                ))}
              </div>

              {/* Tablet/Desktop Table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                    <tr>
                      <th className="px-4 py-2.5">Chambre la plus louée</th>
                      <th className="px-4 py-2.5 text-right">Séjours</th>
                      <th className="px-4 py-2.5 text-right">Revenu généré</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {hotelStats.topRooms.slice(0, 6).map((r) => (
                      <tr key={r.numero}>
                        <td className="px-4 py-2.5 font-bold">Chambre {r.numero}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{r.count}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0E8A55] tabular-nums">
                          {formatFCFA(r.rev)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* Historique Longue Durée (Patron / Gérant) */}
      <section className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
        <div className="p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-[#0E8A55]" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Historique complet longue durée (Patron & Gérant)
              </h2>
              <p className="text-xs text-stone-500">
                Filtré selon la période sélectionnée en haut (Jour / Semaine / Mois / Tout).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1">
            {[
              {id: 'commandes', label: `Commandes (${periodCommandesAll.length})`},
              {id: 'paiements', label: `Paiements (${periodPaiementsAll.length})`},
              ...(etab.formule !== 'bar'
                ? [{id: 'livraisons', label: `Livraisons (${periodLivraisonsAll.length})`}]
                : []),
              ...(isPremium
                ? [{id: 'hotel', label: `Hôtel / Ménage (${periodSejoursAll.length + periodMenageAll.length})`}]
                : []),
            ].map((hf) => (
              <button
                key={hf.id}
                type="button"
                onClick={() => setHistoryFilter(hf.id as typeof historyFilter)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[38px] ${
                  historyFilter === hf.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {hf.label}
              </button>
            ))}
          </div>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-stone-100">
          {historyFilter === 'commandes' && (
            periodCommandesAll.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">Aucune commande sur cette période.</p>
            ) : (
              periodCommandesAll.map((c) => (
                <div key={c.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-bold text-[#161614] mr-2">{c.numero_bon}</span>
                    <span className="font-semibold text-stone-700">{c.cible}</span>
                    <span className="text-stone-500 ml-2">
                      · {c.serveur_nom} · {formatDateTime(c.created_at)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="rounded bg-stone-100 px-2 py-0.5 font-semibold text-stone-700">
                      {c.statut_caisse}
                    </span>
                    <span className="rounded bg-stone-100 px-2 py-0.5 font-semibold text-stone-700">
                      {c.statut_cuisine}
                    </span>
                    <span className="font-mono font-bold text-[#0E8A55] tabular-nums">
                      {formatFCFA(c.montant_total)}
                    </span>
                  </div>
                </div>
              ))
            )
          )}

          {historyFilter === 'paiements' && (
            periodPaiementsAll.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">Aucun paiement sur cette période.</p>
            ) : (
              periodPaiementsAll.map((p) => (
                <div key={p.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-semibold text-[#161614] mr-2">
                      {formatPaymentMode(p.mode_paiement)}
                    </span>
                    <span className="text-stone-600">{p.client_nom || 'Comptoir'}</span>
                    <span className="text-stone-400 ml-2">
                      · {p.caissier_nom} · {formatDateTime(p.created_at)}
                    </span>
                  </div>
                  <span className="font-mono font-bold text-emerald-800 tabular-nums shrink-0">
                    {formatFCFA(p.montant)}
                  </span>
                </div>
              ))
            )
          )}

          {historyFilter === 'livraisons' && (
            periodLivraisonsAll.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">Aucune livraison sur cette période.</p>
            ) : (
              periodLivraisonsAll.map((l) => (
                <div key={l.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-bold text-[#161614] mr-2">{l.client_nom}</span>
                    <span className="text-stone-600">{l.quartier}</span>
                    <span className="text-stone-400 ml-2">
                      · {l.livreur_nom || 'Non assigné'} · {formatDateTime(l.delivered_at || l.created_at)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="rounded bg-stone-100 px-2 py-0.5 font-semibold text-stone-700">
                      {l.statut}
                    </span>
                    <span className="font-mono font-bold text-emerald-800 tabular-nums">
                      {formatFCFA(l.montant_a_encaisser)}
                    </span>
                  </div>
                </div>
              ))
            )
          )}

          {historyFilter === 'hotel' && (
            periodSejoursAll.length === 0 && periodMenageAll.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">Aucune activité hôtel sur cette période.</p>
            ) : (
              <>
                {periodSejoursAll.map((s) => (
                  <div key={s.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-[#161614] mr-2">Séjour Ch. {s.chambre_numero}</span>
                      <span className="text-stone-600">{s.client_nom} ({s.type_sejour})</span>
                      <span className="text-stone-400 ml-2">· {formatDateTime(s.heure_arrivee)}</span>
                    </div>
                    <span className="font-mono font-bold text-emerald-800 tabular-nums">
                      {formatFCFA((s.montant_chambre || 0) + (s.supplement_prolongation || 0))}
                    </span>
                  </div>
                ))}
                {periodMenageAll.map((m) => (
                  <div key={m.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-[#161614] mr-2">Ménage Ch. {m.chambre_numero}</span>
                      <span className="text-stone-600">Agent : {m.agent_nom || '—'}</span>
                      <span className="text-stone-400 ml-2">· {formatDateTime(m.completed_at || m.created_at)}</span>
                    </div>
                    <span className="rounded bg-stone-100 px-2 py-0.5 font-semibold text-stone-700">
                      {m.statut}
                    </span>
                  </div>
                ))}
              </>
            )
          )}
        </div>
      </section>

      {/* Liste Clients WhatsApp (Patron & Gérant) */}
      <WhatsAppClientsPanel
        etab={etab}
        clientsWhatsApp={clientsWhatsApp}
        commandes={commandes}
        livraisons={livraisons}
        paiements={paiements}
        sejours={sejours}
        reservations={reservations}
        onUpsertClientWhatsApp={onUpsertClientWhatsApp}
        onDeleteClientWhatsApp={onDeleteClientWhatsApp}
      />

      {/* Modal Dépense / Achat de marchandises */}
      {depenseModalType && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => void handleSubmitDepense(e)}
            className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-bold text-[#161614]">
                {depenseModalType === 'achat_marchandise'
                  ? 'Achat de marchandises'
                  : 'Enregistrer une dépense'}
              </h3>
              <button
                type="button"
                disabled={depenseSubmitting}
                onClick={closeDepenseModal}
                className="p-1.5 rounded-lg hover:bg-stone-100 disabled:opacity-40"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            <p className="text-xs text-stone-500">
              {depenseModalType === 'achat_marchandise'
                ? 'Somme prise dans la caisse pour acheter des ingrédients au marché. Sera déduite de la caisse nette.'
                : 'Sortie d’argent de la caisse (facture, transport, gaz, etc.). Sera déduite de la caisse nette.'}
            </p>

            {depenseError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
                {depenseError}
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Montant (FCFA) *
              </label>
              <input
                type="number"
                required
                min={1}
                step={1}
                autoFocus
                disabled={depenseSubmitting}
                value={depenseMontant}
                onChange={(e) => setDepenseMontant(e.target.value)}
                placeholder="Ex : 15000"
                className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[46px]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                {depenseModalType === 'achat_marchandise'
                  ? 'Motif / Détail (facultatif)'
                  : 'Motif *'}
              </label>
              <input
                type="text"
                required={depenseModalType === 'depense'}
                maxLength={300}
                disabled={depenseSubmitting}
                value={depenseMotif}
                onChange={(e) => setDepenseMotif(e.target.value)}
                placeholder={
                  depenseModalType === 'achat_marchandise'
                    ? 'Ex : Tomates, oignons, charbon...'
                    : 'Ex : Recharge gaz, transport, électricité...'
                }
                className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm min-h-[46px]"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={depenseSubmitting}
                onClick={closeDepenseModal}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold text-stone-700 min-h-[46px] disabled:opacity-40"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={depenseSubmitting}
                className={`flex-1 rounded-xl py-2.5 px-4 text-sm font-bold text-white min-h-[46px] disabled:opacity-50 ${
                  depenseModalType === 'achat_marchandise'
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-red-700 hover:bg-red-800'
                }`}
              >
                {depenseSubmitting
                  ? 'Enregistrement...'
                  : depenseModalType === 'achat_marchandise'
                  ? 'Valider l’achat'
                  : 'Valider la dépense'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
