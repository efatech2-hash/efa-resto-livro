import React, {useMemo, useState} from 'react';
import {
  AlertTriangle,
  BedDouble,
  Bike,
  CheckCircle2,
  CreditCard,
  Download,
  FileText,
  History,
  MessageCircle,
  Printer,
  Receipt,
  TrendingUp,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  formatPaymentMode,
  TOGO_PAYMENT_MODES,
  type Chambre,
  type Commande,
  type Etablissement,
  type Livraison,
  type MenuItem,
  type ModePaiement,
  type Paiement,
  type RoleType,
  type Sejour,
  type SexeType,
  type StockItem,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';
import {
  computeComptaSummary,
  downloadFiscalBonsPdf,
  downloadTicketPdf,
  printTicketElementOnly,
} from '../utils/ticketPdf';
import {
  buildReceiptWhatsAppText,
  buildWhatsAppDirectUrl,
  openWhatsAppUrl,
} from '../utils/whatsappClients';
import {formatQty, getInsufficientStockWarnings} from '../utils/stockUtils';
import {RoomChargeVerificationModal} from './RoomChargeVerificationModal';

interface CaissierViewProps {
  etab: Etablissement;
  commandes: Commande[];
  paiements: Paiement[];
  menus?: MenuItem[];
  stock?: StockItem[];
  livraisons?: Livraison[];
  chambres?: Chambre[];
  sejoursActifs?: Sejour[];
  operatorName: string;
  operatorRole?: RoleType;
  operatorSexe?: SexeType | null;
  readOnly: boolean;
  onValidateCommande: (commande: Commande, caissierNom: string) => Promise<{ok: boolean; error?: string}>;
  onEncaisserCommande: (params: {
    commande: Commande;
    mode: ModePaiement | 'SUR_CHAMBRE';
    caissierNom: string;
    clientNom?: string;
    clientTel?: string;
    reference?: string;
    chambreId?: string;
    sejourId?: string;
    cible?: string;
    typeService?: Commande['type_service'];
  }) => Promise<{ok: boolean; error?: string}>;
  onSettleCredit: (paiement: Paiement, mode: Exclude<ModePaiement, 'credit'>, caissierNom: string) => Promise<{ok: boolean; error?: string}>;
  onUpsertClientWhatsApp?: (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
  }) => Promise<{ok: boolean; error?: string}>;
}

export const CaissierView: React.FC<CaissierViewProps> = ({
  etab,
  commandes,
  paiements,
  menus = [],
  stock = [],
  livraisons = [],
  chambres = [],
  sejoursActifs = [],
  operatorName,
  operatorRole = 'caissier',
  operatorSexe,
  readOnly,
  onValidateCommande,
  onEncaisserCommande,
  onSettleCredit,
  onUpsertClientWhatsApp,
}) => {
  const {t, lang, roleLabel} = useI18n();
  const isBarOnly = etab.formule === 'bar';
  const isPremium = etab.formule === 'premium';
  const [tab, setTab] = useState<'queue' | 'historique' | 'compta' | 'credit'>('queue');
  const [comptaPeriod, setComptaPeriod] = useState<'day' | 'week' | 'month' | 'all'>('day');
  const [bonModal, setBonModal] = useState<Commande | null>(null);
  const [payModal, setPayModal] = useState<Commande | null>(null);
  const [showRoomVerifyModal, setShowRoomVerifyModal] = useState(false);
  const [ticketModal, setTicketModal] = useState<{
    commande: Commande;
    mode: string;
    client?: string;
    dateIso?: string;
    caissierNom?: string;
  } | null>(null);

  const [payMode, setPayMode] = useState<ModePaiement | 'SUR_CHAMBRE'>('espèces');
  const [creditNom, setCreditNom] = useState('');
  const [creditTel, setCreditTel] = useState('');
  const [payRef, setPayRef] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // WhatsApp Client receipt sending state (bonModal & ticketModal)
  const [showWaForm, setShowWaForm] = useState(false);
  const [waPhone, setWaPhone] = useState('');
  const [waClientName, setWaClientName] = useState('');
  const [waModalNote, setWaModalNote] = useState<string | null>(null);

  const [settleTarget, setSettleTarget] = useState<Paiement | null>(null);
  const [settleMode, setSettleMode] = useState<Exclude<ModePaiement, 'credit'>>('espèces');

  const activeQueue = useMemo(
    () => commandes.filter((c) => c.statut_caisse === 'EN_ATTENTE' || c.statut_caisse === 'VALIDEE'),
    [commandes]
  );

  const paidToday = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    return paiements.filter(
      (p) => p.created_at.slice(0, 10) === todayStr && p.mode_paiement.toLowerCase() !== 'credit'
    );
  }, [paiements]);

  const totalToday = useMemo(
    () => paidToday.reduce((sum, p) => sum + (p.montant || 0), 0),
    [paidToday]
  );

  const payModalWarnings = useMemo(
    () => (payModal ? getInsufficientStockWarnings(payModal.items, stock, menus) : []),
    [payModal, stock, menus]
  );

  // Actions Caissier des dernières 24h (encaissements + validations)
  const history24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const isManagerOrPatron = operatorRole === 'patron' || operatorRole === 'gerant';
    const cmdById = new Map(commandes.map((c) => [c.id, c]));
    const items: Array<{
      id: string;
      date: string;
      action: string;
      detail: string;
      caissier: string;
      montant: number;
      receipt?: {
        commande: Commande;
        modePaiement: string;
        caissierNom: string;
        clientNom?: string;
        dateIso: string;
      };
    }> = [];

    for (const p of paiements) {
      if (new Date(p.created_at).getTime() < cutoff) continue;
      if (!isManagerOrPatron && p.caissier_nom !== operatorName) continue;
      const isPaid = p.mode_paiement.toLowerCase() !== 'credit';
      const linkedCmd = p.commande_id ? cmdById.get(p.commande_id) : undefined;
      items.push({
        id: `pay-${p.id}`,
        date: p.created_at,
        action:
          p.mode_paiement.toLowerCase() === 'credit'
            ? 'Mise en crédit'
            : `Encaissement · ${formatPaymentMode(p.mode_paiement)}`,
        detail: `${p.client_nom || 'Comptoir'}${p.reference ? ` · ${p.reference}` : ''}`,
        caissier: p.caissier_nom,
        montant: p.montant || 0,
        receipt:
          isPaid && linkedCmd
            ? {
                commande: linkedCmd,
                modePaiement: p.mode_paiement,
                caissierNom: p.caissier_nom || operatorName,
                clientNom: p.client_nom || linkedCmd.client_nom || undefined,
                dateIso: p.created_at,
              }
            : undefined,
      });
    }

    for (const c of commandes) {
      if (!c.validated_at || new Date(c.validated_at).getTime() < cutoff) continue;
      if (c.statut_caisse !== 'VALIDEE') continue;
      if (!isManagerOrPatron && c.caissier_nom && c.caissier_nom !== operatorName) continue;
      items.push({
        id: `val-${c.id}`,
        date: c.validated_at,
        action: `Bon validé · ${c.numero_bon}`,
        detail: `${c.cible} · En attente de paiement`,
        caissier: c.caissier_nom || operatorName,
        montant: c.montant_total || 0,
      });
    }

    return items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [paiements, commandes, operatorRole, operatorName]);

  const compta = useMemo(
    () => computeComptaSummary(paiements, commandes, comptaPeriod),
    [paiements, commandes, comptaPeriod]
  );

  const livraisonByCommandeId = useMemo(
    () => new Map(livraisons.map((l) => [l.commande_id, l])),
    [livraisons]
  );

  const openCredits = useMemo(
    () => paiements.filter((p) => p.mode_paiement.toLowerCase() === 'credit' && !p.est_regle),
    [paiements]
  );

  const handleValidate = async (cmd: Commande) => {
    if (readOnly) return;
    setBusyId(cmd.id);
    const res = await onValidateCommande(cmd, operatorName);
    setBusyId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur validation');
      return;
    }
    setBonModal({...cmd, statut_caisse: 'VALIDEE', caissier_nom: operatorName});
  };

  const openPaymentModal = (cmd: Commande) => {
    setPayModal(cmd);
    setPayMode('espèces');
    setCreditNom(cmd.client_nom || '');
    setCreditTel(cmd.client_tel || '');
    setPayRef('');
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payModal || readOnly) return;
    if (payMode === 'SUR_CHAMBRE') {
      setShowRoomVerifyModal(true);
      return;
    }
    if (payMode === 'credit' && !creditNom.trim()) {
      setFeedback('Veuillez saisir le nom du client pour la mise en crédit.');
      return;
    }
    setBusyId(payModal.id);
    const res = await onEncaisserCommande({
      commande: payModal,
      mode: payMode,
      caissierNom: operatorName,
      clientNom: creditNom.trim() || payModal.client_nom || undefined,
      clientTel: creditTel.trim() || payModal.client_tel || undefined,
      reference: payRef.trim() || undefined,
    });
    setBusyId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur encaissement');
      return;
    }
    const doneCmd = payModal;
    const doneMode = payMode;
    setPayModal(null);
    setTicketModal({commande: doneCmd, mode: doneMode, client: creditNom.trim() || doneCmd.client_nom || undefined});
  };

  const handleVerifiedRoomCharge = async ({chambre, sejour}: {chambre: Chambre; sejour: Sejour}) => {
    if (!payModal || readOnly) return;
    setBusyId(payModal.id);
    const res = await onEncaisserCommande({
      commande: payModal,
      mode: 'SUR_CHAMBRE',
      caissierNom: operatorName,
      clientNom: sejour.client_nom,
      clientTel: sejour.client_tel || undefined,
      chambreId: chambre.id,
      sejourId: sejour.id,
      cible: `Chambre ${chambre.numero}`,
      typeService: 'Chambre',
    });
    setBusyId(null);
    setShowRoomVerifyModal(false);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur imputation sur chambre');
      return;
    }
    const doneCmd: Commande = {
      ...payModal,
      cible: `Chambre ${chambre.numero}`,
      type_service: 'Chambre',
      chambre_id: chambre.id,
      sejour_id: sejour.id,
      client_nom: sejour.client_nom,
      client_tel: sejour.client_tel,
    };
    setPayModal(null);
    setTicketModal({
      commande: doneCmd,
      mode: `Facture Chambre ${chambre.numero} (Vérifié)`,
      client: sejour.client_nom,
    });
  };

  const handleConfirmSettle = async () => {
    if (!settleTarget || readOnly) return;
    setBusyId(settleTarget.id);
    const res = await onSettleCredit(settleTarget, settleMode, operatorName);
    setBusyId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur règlement crédit');
      return;
    }
    setFeedback(`Crédit de ${settleTarget.client_nom} réglé (${formatFCFA(settleTarget.montant)} en ${settleMode}).`);
    setSettleTarget(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#161614]">{t('caisseTitle')}</h1>
          <p className="text-xs sm:text-sm text-stone-500">
            {roleLabel(operatorRole, operatorSexe)} : <strong className="text-[#161614]">{operatorName}</strong> · {t('todayReceipts')} :{' '}
            <strong className="font-mono text-emerald-800 tabular-nums">{formatFCFA(totalToday)}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1">
          <button
            type="button"
            onClick={() => setTab('queue')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              tab === 'queue' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            {t('tabToProcess')} ({activeQueue.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('historique')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              tab === 'historique' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            {t('tabHistory24h')} ({history24h.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('compta')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
              tab === 'compta' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            {t('tabCompta')}
          </button>
          {!isBarOnly && (
            <button
              type="button"
              onClick={() => setTab('credit')}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[44px] ${
                tab === 'credit' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              {t('tabCredit')} ({openCredits.length})
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900 flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline min-h-[40px] px-2 shrink-0">
            Fermer
          </button>
        </div>
      )}

      {tab === 'queue' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {activeQueue.length === 0 ? (
            <div className="md:col-span-2 xl:col-span-3 rounded-2xl border border-stone-200 bg-white p-12 text-center">
              <Receipt className="w-8 h-8 text-stone-400 mx-auto" />
              <p className="mt-3 font-display text-base font-bold text-[#161614]">
                Aucune commande en attente
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Les commandes envoyées par les serveurs apparaissent ici en temps réel.
              </p>
            </div>
          ) : (
            activeQueue.map((cmd) => {
              const liv = cmd.type_service === 'Livraison' ? livraisonByCommandeId.get(cmd.id) : undefined;
              return (
              <div
                key={cmd.id}
                className="rounded-2xl border border-stone-200 bg-white p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
                    <div>
                      <span className="font-mono text-xs font-bold text-stone-500">{cmd.numero_bon}</span>
                      <h3 className="font-display text-lg font-bold text-[#161614]">{cmd.cible}</h3>
                      <p className="text-xs text-stone-500">
                        Serveur : <strong className="text-stone-700">{cmd.serveur_nom}</strong> · {formatDateTime(cmd.created_at)}
                      </p>
                      {(cmd.client_nom || cmd.client_tel || liv?.client_tel) && (
                        <p className="text-xs text-emerald-800 font-medium mt-0.5">
                          {t('clientLabel')} : {cmd.client_nom || liv?.client_nom || 'Client'}
                          {(cmd.client_tel || liv?.client_tel) && (
                            <span dir="ltr" className="font-mono ml-1.5">
                              ({cmd.client_tel || liv?.client_tel})
                            </span>
                          )}
                        </p>
                      )}
                    </div>
                    <span
                      className={`text-xs font-bold shrink-0 ${
                        cmd.statut_caisse === 'EN_ATTENTE' ? 'text-amber-700' : 'text-emerald-800'
                      }`}
                    >
                      {cmd.statut_caisse === 'EN_ATTENTE' ? 'Nouvelle' : 'En attente paiement'}
                    </span>
                  </div>

                  {liv && (
                    <div
                      className={`rounded-xl px-3 py-2 text-xs font-semibold flex items-center gap-2 border ${
                        liv.statut === 'LIVRE'
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                          : liv.statut === 'EN_COURS'
                          ? 'bg-blue-50 border-blue-200 text-blue-900'
                          : 'bg-stone-50 border-stone-200 text-stone-700'
                      }`}
                    >
                      <Bike className="w-4 h-4 shrink-0" />
                      <span>
                        {liv.statut === 'LIVRE'
                          ? `Livré par ${liv.livreur_nom || 'Livreur'} · Ramener argent & Encaisser`
                          : liv.statut === 'EN_COURS'
                          ? `Livraison en cours (${liv.livreur_nom || 'Livreur'})`
                          : `Livraison en attente de départ`}
                      </span>
                    </div>
                  )}

                  <ul className="space-y-1.5 text-sm">
                    {cmd.items.map((it, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-2">
                        <span className="text-stone-700">
                          <strong className="font-mono tabular-nums">{it.quantite}×</strong> {it.nom}
                        </span>
                        <span className="font-mono text-xs text-stone-600 tabular-nums shrink-0">
                          {formatFCFA(it.prix * it.quantite)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {cmd.note && (
                    <p className="text-xs text-amber-800 bg-amber-50 rounded-lg px-2.5 py-1.5">
                      Note : {cmd.note}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-stone-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-stone-500">Total à encaisser</span>
                    <span className="font-mono text-xl font-extrabold text-[#161614] tabular-nums">
                      {formatFCFA(cmd.montant_total)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {cmd.statut_caisse === 'EN_ATTENTE' ? (
                      <button
                        type="button"
                        disabled={busyId === cmd.id || readOnly}
                        onClick={() => handleValidate(cmd)}
                        className="col-span-2 inline-flex items-center justify-center gap-2 rounded-xl bg-[#161614] py-3 text-sm font-bold text-white hover:bg-stone-800 disabled:opacity-50 min-h-[48px]"
                      >
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>{t('validateAndBon')}</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setShowWaForm(false);
                            setWaModalNote(null);
                            setBonModal(cmd);
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white py-3 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[48px]"
                        >
                          <Printer className="w-4 h-4 shrink-0" />
                          <span>{t('viewBon')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === cmd.id || readOnly}
                          onClick={() => openPaymentModal(cmd)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] py-3 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px]"
                        >
                          <Wallet className="w-4 h-4 shrink-0" />
                          <span>{t('collectBtn')}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'historique' && (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#161614]">
                Historique Caisse · 24 dernières heures
              </h2>
              <p className="text-xs text-stone-500">
                Validations et encaissements effectués au cours des dernières 24h.
              </p>
            </div>
            <span className="font-mono text-sm font-bold text-emerald-800 tabular-nums">
              {history24h.length} action(s)
            </span>
          </div>

          {/* Mobile Cards (< md) */}
          <div className="md:hidden divide-y divide-stone-100">
            {history24h.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">
                Aucune action enregistrée sur les dernières 24 heures.
              </p>
            ) : (
              history24h.map((item) => (
                <div key={item.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-[#161614]">{item.action}</p>
                    <p className="text-xs text-stone-500 truncate">
                      {item.caissier} · {item.detail}
                    </p>
                    <p className="font-mono text-[11px] text-stone-400 mt-0.5">{formatDateTime(item.date)}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-base font-extrabold text-emerald-800 tabular-nums">
                      {formatFCFA(item.montant)}
                    </span>
                    {item.receipt && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            const r = item.receipt!;
                            downloadTicketPdf({
                              kind: 'TICKET',
                              etab,
                              commande: r.commande,
                              caissierNom: r.caissierNom,
                              modePaiement: r.modePaiement,
                              clientNom: r.clientNom,
                              dateIso: r.dateIso,
                            });
                          }}
                          title="Télécharger le reçu PDF"
                          aria-label={`Télécharger le reçu ${item.receipt.commande.numero_bon}`}
                          className="p-2 rounded-lg border border-stone-200 bg-white text-stone-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-300 transition-colors min-h-[40px] min-w-[40px] inline-flex items-center justify-center"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const r = item.receipt!;
                            setWaModalNote(null);
                            setShowWaForm(false);
                            setTicketModal({
                              commande: r.commande,
                              mode: r.modePaiement,
                              client: r.clientNom,
                              dateIso: r.dateIso,
                              caissierNom: r.caissierNom,
                            });
                          }}
                          title="Voir / Réimprimer le reçu"
                          aria-label={`Réimprimer le reçu ${item.receipt.commande.numero_bon}`}
                          className="p-2 rounded-lg border border-stone-200 bg-white text-stone-700 hover:bg-stone-100 transition-colors min-h-[40px] min-w-[40px] inline-flex items-center justify-center"
                        >
                          <Printer className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Tablet & Desktop Table (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-4 py-3">Heure</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Caissier</th>
                  <th className="px-4 py-3">Détail</th>
                  <th className="px-4 py-3 text-right">Montant</th>
                  <th className="px-4 py-3 text-right">Reçu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {history24h.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-xs text-stone-500">
                      Aucune action enregistrée sur les dernières 24 heures.
                    </td>
                  </tr>
                ) : (
                  history24h.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-3 font-mono text-xs text-stone-600 tabular-nums">
                        {formatDateTime(item.date)}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-[#161614]">{item.action}</td>
                      <td className="px-4 py-3 text-xs text-stone-600">{item.caissier}</td>
                      <td className="px-4 py-3 text-xs text-stone-500">{item.detail}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-800 tabular-nums">
                        {formatFCFA(item.montant)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {item.receipt ? (
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const r = item.receipt!;
                                downloadTicketPdf({
                                  kind: 'TICKET',
                                  etab,
                                  commande: r.commande,
                                  caissierNom: r.caissierNom,
                                  modePaiement: r.modePaiement,
                                  clientNom: r.clientNom,
                                  dateIso: r.dateIso,
                                });
                              }}
                              title="Télécharger le reçu PDF (identique à l'original)"
                              aria-label={`Télécharger le reçu ${item.receipt.commande.numero_bon}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-300 transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" />
                              PDF
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const r = item.receipt!;
                                setWaModalNote(null);
                                setShowWaForm(false);
                                setTicketModal({
                                  commande: r.commande,
                                  mode: r.modePaiement,
                                  client: r.clientNom,
                                  dateIso: r.dateIso,
                                  caissierNom: r.caissierNom,
                                });
                              }}
                              title="Voir / Réimprimer le reçu"
                              aria-label={`Réimprimer le reçu ${item.receipt.commande.numero_bon}`}
                              className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-700 hover:bg-stone-100 transition-colors inline-flex items-center justify-center"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-stone-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'compta' && (
        <div className="space-y-5">
          {/* Totals Jour / Semaine / Mois */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs font-medium text-stone-500">Total vendu · Jour</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#0E8A55] tabular-nums">
                {formatFCFA(compta.totalJour)}
              </p>
            </div>
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs font-medium text-stone-500">Total vendu · Semaine (7j)</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
                {formatFCFA(compta.totalSemaine)}
              </p>
            </div>
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs font-medium text-stone-500">Total vendu · Mois (30j)</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
                {formatFCFA(compta.totalMois)}
              </p>
            </div>
          </div>

          {/* Period filter + Total par mode */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-[#161614]">
                  Total par mode de paiement
                </h2>
                <p className="text-xs text-stone-500">
                  Espèces, Flooz, T-Money, Mixx, Carte · Total période :{' '}
                  <strong className="font-mono text-[#0E8A55]">{formatFCFA(compta.periodTotal)}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1">
                {[
                  {id: 'day', label: 'Jour'},
                  {id: 'week', label: 'Semaine'},
                  {id: 'month', label: 'Mois'},
                  {id: 'all', label: 'Tout'},
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setComptaPeriod(opt.id as typeof comptaPeriod)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold min-h-[38px] ${
                      comptaPeriod === opt.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {compta.modeList.map((m) => (
                <div key={m.label} className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-3.5">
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

          {/* Liste des bons payés pour impôts */}
          <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base sm:text-lg font-bold text-[#161614] flex items-center gap-2">
                  <FileText className="w-5 h-5 text-[#0E8A55]" />
                  Liste des bons payés (Déclaration Impôts)
                </h2>
                <p className="text-xs text-stone-500">
                  {compta.paidBons.length} bon(s) réglé(s) · Total {formatFCFA(compta.periodTotal)}
                </p>
              </div>
              <button
                type="button"
                disabled={compta.paidBons.length === 0}
                onClick={() =>
                  downloadFiscalBonsPdf({
                    etab,
                    periodLabel:
                      comptaPeriod === 'day'
                        ? "Aujourd'hui"
                        : comptaPeriod === 'week'
                        ? '7 derniers jours'
                        : comptaPeriod === 'month'
                        ? '30 derniers jours'
                        : 'Historique complet',
                    paidBons: compta.paidBons,
                    totalsByMode: compta.modeList,
                    grandTotal: compta.periodTotal,
                  })
                }
                className="inline-flex items-center gap-2 rounded-xl bg-[#161614] px-4 py-2.5 text-xs font-bold text-white hover:bg-stone-800 disabled:opacity-40 min-h-[44px]"
              >
                <Download className="w-4 h-4" />
                Télécharger PDF Impôts
              </button>
            </div>

            <div className="md:hidden divide-y divide-stone-100">
              {compta.paidBons.length === 0 ? (
                <p className="p-8 text-center text-xs text-stone-500">Aucun bon payé sur cette période.</p>
              ) : (
                compta.paidBons.map((b) => (
                  <div key={b.id} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-mono text-xs font-bold text-[#161614]">{b.numero}</p>
                      <p className="text-xs text-stone-600 truncate">
                        {b.service} · {b.mode}
                      </p>
                      <p className="text-[11px] text-stone-400">
                        {b.date} · {b.caissier}
                      </p>
                    </div>
                    <span className="font-mono font-bold text-sm text-emerald-800 tabular-nums shrink-0">
                      {formatFCFA(b.montant)}
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                  <tr>
                    <th className="px-4 py-3">Date / Heure</th>
                    <th className="px-4 py-3">N° Bon</th>
                    <th className="px-4 py-3">Service / Client</th>
                    <th className="px-4 py-3">Mode</th>
                    <th className="px-4 py-3">Caissier</th>
                    <th className="px-4 py-3 text-right">Montant</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {compta.paidBons.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-xs text-stone-500">
                        Aucun bon payé sur cette période.
                      </td>
                    </tr>
                  ) : (
                    compta.paidBons.map((b) => (
                      <tr key={b.id}>
                        <td className="px-4 py-3 font-mono text-xs text-stone-600">{b.date}</td>
                        <td className="px-4 py-3 font-mono text-xs font-bold text-[#161614]">{b.numero}</td>
                        <td className="px-4 py-3 text-xs text-stone-700">
                          {b.service}
                          {b.client ? ` (${b.client})` : ''}
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold text-[#161614]">{b.mode}</td>
                        <td className="px-4 py-3 text-xs text-stone-600">{b.caissier}</td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-800 tabular-nums">
                          {formatFCFA(b.montant)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'credit' && !isBarOnly && (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">Crédits Clients à recouvrer</h2>
              <p className="text-xs text-stone-500">Règlement fin du mois par Espèces ou Mobile Money.</p>
            </div>
            <span className="font-mono text-base sm:text-lg font-bold text-amber-700 tabular-nums">
              Total dû : {formatFCFA(openCredits.reduce((s, c) => s + c.montant, 0))}
            </span>
          </div>

          {/* Mobile Cards (< md) */}
          <div className="md:hidden divide-y divide-stone-100">
            {openCredits.length === 0 ? (
              <p className="p-8 text-center text-xs text-stone-500">Aucun crédit client en cours.</p>
            ) : (
              openCredits.map((c) => (
                <div key={c.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-base text-[#161614]">{c.client_nom || 'Client'}</p>
                      <p className="text-xs text-stone-500 font-mono">
                        {c.client_tel || 'Sans tél'} · {formatDateTime(c.created_at)}
                      </p>
                    </div>
                    <span className="font-mono text-base font-extrabold text-amber-800 tabular-nums">
                      {formatFCFA(c.montant)}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setSettleTarget(c)}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3 text-xs font-bold text-white min-h-[48px]"
                  >
                    <UserCheck className="w-4 h-4" />
                    Régler ce crédit
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Tablet & Desktop Table (>= md) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Client</th>
                  <th className="px-4 py-3">Téléphone</th>
                  <th className="px-4 py-3">Enregistré par</th>
                  <th className="px-4 py-3 text-right">Montant dû</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {openCredits.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-xs text-stone-500">
                      Aucun crédit client en cours.
                    </td>
                  </tr>
                ) : (
                  openCredits.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-3 font-mono text-xs text-stone-500 tabular-nums">
                        {formatDateTime(c.created_at)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-[#161614]">{c.client_nom || 'Client'}</td>
                      <td className="px-4 py-3 font-mono text-xs text-stone-600">{c.client_tel || '—'}</td>
                      <td className="px-4 py-3 text-xs text-stone-600">{c.caissier_nom}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-amber-800 tabular-nums">
                        {formatFCFA(c.montant)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => setSettleTarget(c)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#0E8A55] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0B7145] min-h-[44px]"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          Régler
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal Bon de Commande généré à la validation (avec Logo officiel en haut) */}
      {bonModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-[95vw] sm:max-w-sm max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between border-b border-stone-200 pb-2.5 no-print">
              <span className="text-xs font-semibold text-amber-800">{t('bonPendingStatus')}</span>
              <button
                type="button"
                onClick={() => {
                  setShowWaForm(false);
                  setWaModalNote(null);
                  setBonModal(null);
                }}
                aria-label={t('close')}
                className="text-stone-400 hover:text-stone-700 min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="printable-ticket-area font-mono text-xs space-y-2 border border-dashed border-stone-300 rounded-xl p-3 sm:p-4 bg-[#FAF9F6]">
              <div className="text-center border-b border-dashed border-stone-300 pb-2.5 flex flex-col items-center">
                <img
                  src="/pwa-192x192.png"
                  alt="Logo EFA RESTO-LIVRO"
                  className="w-16 h-auto object-contain mb-1.5"
                />
                <p className="font-bold text-sm text-[#161614] break-words">{etab.nom}</p>
                <p>BON DE COMMANDE N° {bonModal.numero_bon}</p>
                <p>{formatDateTime(bonModal.created_at)}</p>
              </div>
              <p className="break-words"><strong>Destination :</strong> {bonModal.cible}</p>
              <p className="break-words"><strong>Serveur :</strong> {bonModal.serveur_nom}</p>
              {(bonModal.client_nom || bonModal.client_tel) && (
                <p className="break-words">
                  <strong>{t('clientLabel')} :</strong> {bonModal.client_nom || 'Client'}
                  {bonModal.client_tel && (
                    <span dir="ltr" className="ml-1.5 text-emerald-800 font-bold">
                      · {bonModal.client_tel}
                    </span>
                  )}
                </p>
              )}
              <div className="border-t border-b border-dashed border-stone-300 py-2 space-y-1">
                {bonModal.items.map((it, idx) => (
                  <div key={idx} className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words">{it.quantite}x {it.nom}</span>
                    <span className="shrink-0 tabular-nums">{formatFCFA(it.prix * it.quantite)}</span>
                  </div>
                ))}
                {bonModal.frais_livraison > 0 && (
                  <div className="flex items-start justify-between gap-2">
                    <span>Frais livraison</span>
                    <span className="shrink-0 tabular-nums">{formatFCFA(bonModal.frais_livraison)}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 font-bold text-sm pt-1">
                <span>TOTAL À PAYER</span>
                <span className="shrink-0 tabular-nums">{formatFCFA(bonModal.montant_total)}</span>
              </div>
              <p className="text-center text-[11px] font-bold text-amber-800 pt-1">
                STATUT : EN ATTENTE DE PAIEMENT
              </p>
            </div>
            <p className="text-[11px] text-stone-500 text-center no-print">
              {t('bonKeepPendingNote')}
            </p>
            {waModalNote && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-900 no-print">
                {waModalNote}
              </div>
            )}
            {showWaForm && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!waPhone.trim()) return;
                  const cleanName = waClientName.trim() || bonModal.client_nom || 'Client';
                  const cleanPhone = waPhone.trim();
                  const clientType =
                    bonModal.type_service === 'Chambre'
                      ? 'hotel'
                      : bonModal.type_service === 'Livraison'
                      ? 'livraison'
                      : 'resto';
                  if (onUpsertClientWhatsApp) {
                    await onUpsertClientWhatsApp({
                      nom: cleanName,
                      numero: cleanPhone,
                      type: clientType,
                      dernierBon: bonModal.numero_bon,
                      dernierMontant: bonModal.montant_total,
                    });
                  }
                  setBonModal((prev) =>
                    prev ? {...prev, client_nom: cleanName, client_tel: cleanPhone} : prev
                  );
                  downloadTicketPdf({
                    kind: 'BON',
                    etab,
                    commande: bonModal,
                    caissierNom: operatorName,
                    clientNom: cleanName,
                  });
                  const msg = buildReceiptWhatsAppText({
                    etab,
                    clientNom: cleanName,
                    numeroBon: bonModal.numero_bon,
                    montant: bonModal.montant_total,
                    kind: 'BON',
                    lang,
                  });
                  openWhatsAppUrl(buildWhatsAppDirectUrl(cleanPhone, msg));
                  setShowWaForm(false);
                  setWaModalNote(t('whatsappSavedNote'));
                }}
                className="rounded-xl border border-emerald-200 bg-[#FAF9F6] p-3 space-y-2.5 no-print"
              >
                <p className="text-xs font-bold text-[#161614]">{t('whatsappClientTitle')}</p>
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    {t('whatsappClientNumberLabel')} *
                  </label>
                  <input
                    type="tel"
                    dir="ltr"
                    required
                    value={waPhone}
                    onChange={(e) => setWaPhone(e.target.value)}
                    placeholder="+228 90 00 00 00"
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-mono min-h-[42px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    {t('whatsappClientNameLabel')}
                  </label>
                  <input
                    type="text"
                    value={waClientName}
                    onChange={(e) => setWaClientName(e.target.value)}
                    placeholder="Client"
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs min-h-[42px]"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[42px]"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t('whatsappSendAndSaveBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowWaForm(false)}
                    className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-700 min-h-[42px]"
                  >
                    {t('cancel')}
                  </button>
                </div>
              </form>
            )}
            <div className="grid grid-cols-2 gap-2 no-print">
              <button
                type="button"
                onClick={() =>
                  printTicketElementOnly(
                    {
                      kind: 'BON',
                      etab,
                      commande: bonModal,
                      caissierNom: operatorName,
                      clientNom: bonModal.client_nom || undefined,
                    },
                    () => setWaModalNote(t('printFallbackPdfNote'))
                  )
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
              >
                <Printer className="w-4 h-4 shrink-0" />
                {t('printBtn')}
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTicketPdf({
                    kind: 'BON',
                    etab,
                    commande: bonModal,
                    caissierNom: operatorName,
                    clientNom: bonModal.client_nom || undefined,
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
              >
                <Download className="w-4 h-4 shrink-0" />
                {t('downloadPdfBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const livPhone =
                    bonModal.type_service === 'Livraison'
                      ? livraisonByCommandeId.get(bonModal.id)?.client_tel || ''
                      : '';
                  const existingPhone = (bonModal.client_tel || livPhone || '').trim();
                  const existingName = bonModal.client_nom || 'Client';
                  if (existingPhone) {
                    const clientType =
                      bonModal.type_service === 'Chambre'
                        ? 'hotel'
                        : bonModal.type_service === 'Livraison'
                        ? 'livraison'
                        : 'resto';
                    void onUpsertClientWhatsApp?.({
                      nom: existingName,
                      numero: existingPhone,
                      type: clientType,
                      dernierBon: bonModal.numero_bon,
                      dernierMontant: bonModal.montant_total,
                    });
                    downloadTicketPdf({
                      kind: 'BON',
                      etab,
                      commande: bonModal,
                      caissierNom: operatorName,
                      clientNom: existingName,
                    });
                    const msg = buildReceiptWhatsAppText({
                      etab,
                      clientNom: existingName,
                      numeroBon: bonModal.numero_bon,
                      montant: bonModal.montant_total,
                      kind: 'BON',
                      lang,
                    });
                    openWhatsAppUrl(buildWhatsAppDirectUrl(existingPhone, msg));
                    setShowWaForm(false);
                    setWaModalNote(t('waAutoSendHint'));
                    return;
                  }
                  setWaPhone('');
                  setWaClientName(bonModal.client_nom || '');
                  setWaModalNote(null);
                  setShowWaForm((v) => !v);
                }}
                className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] py-2.5 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[44px]"
              >
                <MessageCircle className="w-4 h-4 shrink-0" />
                {t('sendWhatsAppClientBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = bonModal;
                  setShowWaForm(false);
                  setWaModalNote(null);
                  setBonModal(null);
                  openPaymentModal(target);
                }}
                className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[44px]"
              >
                <Wallet className="w-4 h-4 shrink-0" />
                {t('collectBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Encaissement */}
      {payModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleConfirmPayment}
            className="w-full max-w-[95vw] sm:max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#161614]">
                Encaisser {payModal.numero_bon} · {payModal.cible}
              </h3>
              <button type="button" onClick={() => setPayModal(null)} className="min-h-[40px] min-w-[40px] flex items-center justify-center">
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-600">Montant total</span>
              <span className="font-mono text-2xl font-extrabold text-[#0E8A55] tabular-nums">
                {formatFCFA(payModal.montant_total)}
              </span>
            </div>

            {payModalWarnings.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <div className="flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
                  <span>Attention stock insuffisant (encaissement autorisé)</span>
                </div>
                <ul className="space-y-0.5 pl-5 list-disc">
                  {payModalWarnings.map((w) => (
                    <li key={w.stockId}>
                      <span className="font-semibold">{w.nom}</span> : dispo {formatQty(w.available)} {w.unite}, besoin {formatQty(w.needed)} {w.unite}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-2">
                {isPremium ? 'a) Payer à Caisse Resto ou b) Ajouter à Facture Chambre' : 'Mode de paiement'}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {isPremium && (
                  <button
                    type="button"
                    onClick={() => setShowRoomVerifyModal(true)}
                    className="col-span-2 rounded-xl border-2 border-blue-700 bg-blue-50 px-3 py-2.5 text-xs font-bold text-blue-900 hover:bg-blue-100 flex items-center justify-center gap-2 min-h-[48px]"
                  >
                    <BedDouble className="w-4 h-4 shrink-0" />
                    <span>b) Ajouter à Facture Chambre (Contrôle Pièce)</span>
                  </button>
                )}
                {TOGO_PAYMENT_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPayMode(m)}
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold min-h-[48px] ${
                      payMode === m
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-stone-200 text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    {formatPaymentMode(m)}
                  </button>
                ))}
                {!isBarOnly && (
                  <button
                    type="button"
                    onClick={() => setPayMode('credit')}
                    className={`rounded-xl border px-3 py-2.5 text-xs font-semibold min-h-[48px] ${
                      payMode === 'credit'
                        ? 'border-amber-700 bg-amber-50 text-amber-900'
                        : 'border-stone-200 text-stone-700 hover:bg-stone-50'
                    }`}
                  >
                    Crédit Client (Fin de mois)
                  </button>
                )}
              </div>
            </div>

            {payMode === 'credit' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">Nom du client *</label>
                  <input
                    type="text"
                    required
                    value={creditNom}
                    onChange={(e) => setCreditNom(e.target.value)}
                    placeholder="Nom complet"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm min-h-[48px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">Téléphone</label>
                  <input
                    type="tel"
                    value={creditTel}
                    onChange={(e) => setCreditTel(e.target.value)}
                    placeholder="+228..."
                    className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm min-h-[48px]"
                  />
                </div>
              </div>
            )}

            {payMode !== 'espèces' && payMode !== 'credit' && payMode !== 'SUR_CHAMBRE' && (
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Référence Mobile Money (optionnel)
                </label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="Ex : TXN 984512"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[48px]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={busyId === payModal.id}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[52px]"
            >
              <CreditCard className="w-4 h-4" />
              {payMode === 'SUR_CHAMBRE' ? 'Imputé sur la chambre' : 'Valider et Éditer Ticket'}
            </button>
          </form>
        </div>
      )}

      {/* Ticket de Caisse final (avec Logo officiel en haut) */}
      {ticketModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-[95vw] sm:max-w-sm max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-3 shadow-xl">
            <div className="flex items-center justify-between no-print">
              <span className="text-xs font-bold text-emerald-800">{t('ticketSavedTitle')}</span>
              <button
                type="button"
                onClick={() => {
                  setShowWaForm(false);
                  setWaModalNote(null);
                  setTicketModal(null);
                }}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            <div className="printable-ticket-area font-mono text-xs space-y-2 border border-dashed border-stone-300 rounded-xl p-3 sm:p-4 bg-[#FAF9F6]">
              <div className="text-center border-b border-dashed border-stone-300 pb-2.5 flex flex-col items-center">
                <img
                  src="/pwa-192x192.png"
                  alt="Logo EFA RESTO-LIVRO"
                  className="w-16 h-auto object-contain mb-1.5"
                />
                <p className="font-bold text-sm text-[#161614] break-words">{etab.nom}</p>
                <p>{etab.ville || ''} {etab.telephone ? `· ${etab.telephone}` : ''}</p>
                <p>TICKET CAISSE · {ticketModal.commande.numero_bon}</p>
                <p>{formatDateTime(ticketModal.dateIso || ticketModal.commande.paid_at || new Date().toISOString())}</p>
              </div>
              <p className="break-words"><strong>Service :</strong> {ticketModal.commande.cible}</p>
              <p className="break-words"><strong>Serveur :</strong> {ticketModal.commande.serveur_nom}</p>
              <p className="break-words"><strong>Caissier :</strong> {ticketModal.caissierNom || operatorName}</p>
              {(ticketModal.client || ticketModal.commande.client_nom || ticketModal.commande.client_tel) && (
                <p className="break-words">
                  <strong>{t('clientLabel')} :</strong>{' '}
                  {ticketModal.client || ticketModal.commande.client_nom || 'Client'}
                  {ticketModal.commande.client_tel && (
                    <span dir="ltr" className="ml-1.5 text-emerald-800 font-bold">
                      · {ticketModal.commande.client_tel}
                    </span>
                  )}
                </p>
              )}
              <div className="border-t border-b border-dashed border-stone-300 py-2 space-y-1">
                {ticketModal.commande.items.map((it, idx) => (
                  <div key={idx} className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words">{it.quantite}x {it.nom}</span>
                    <span className="shrink-0 tabular-nums">{formatFCFA(it.prix * it.quantite)}</span>
                  </div>
                ))}
                {ticketModal.commande.frais_livraison > 0 && (
                  <div className="flex items-start justify-between gap-2">
                    <span>Frais livraison</span>
                    <span className="shrink-0 tabular-nums">{formatFCFA(ticketModal.commande.frais_livraison)}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 font-bold text-sm">
                <span>TOTAL PAYÉ</span>
                <span className="shrink-0 tabular-nums">{formatFCFA(ticketModal.commande.montant_total)}</span>
              </div>
              <p className="break-words"><strong>Règlement :</strong> {formatPaymentMode(ticketModal.mode)}</p>
              <p className="text-center pt-1.5 text-stone-500">Merci de votre visite !</p>
            </div>
            {waModalNote && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-900 no-print">
                {waModalNote}
              </div>
            )}
            {showWaForm && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!waPhone.trim()) return;
                  const cleanName =
                    waClientName.trim() || ticketModal.client || ticketModal.commande.client_nom || 'Client';
                  const cleanPhone = waPhone.trim();
                  const clientType =
                    ticketModal.commande.type_service === 'Chambre'
                      ? 'hotel'
                      : ticketModal.commande.type_service === 'Livraison'
                      ? 'livraison'
                      : 'resto';
                  if (onUpsertClientWhatsApp) {
                    await onUpsertClientWhatsApp({
                      nom: cleanName,
                      numero: cleanPhone,
                      type: clientType,
                      dernierBon: ticketModal.commande.numero_bon,
                      dernierMontant: ticketModal.commande.montant_total,
                    });
                  }
                  setTicketModal((prev) =>
                    prev
                      ? {
                          ...prev,
                          client: cleanName,
                          commande: {...prev.commande, client_nom: cleanName, client_tel: cleanPhone},
                        }
                      : prev
                  );
                  downloadTicketPdf({
                    kind: 'TICKET',
                    etab,
                    commande: ticketModal.commande,
                    caissierNom: ticketModal.caissierNom || operatorName,
                    modePaiement: ticketModal.mode,
                    clientNom: cleanName,
                    dateIso: ticketModal.dateIso,
                  });
                  const msg = buildReceiptWhatsAppText({
                    etab,
                    clientNom: cleanName,
                    numeroBon: ticketModal.commande.numero_bon,
                    montant: ticketModal.commande.montant_total,
                    kind: 'TICKET',
                    lang,
                  });
                  openWhatsAppUrl(buildWhatsAppDirectUrl(cleanPhone, msg));
                  setShowWaForm(false);
                  setWaModalNote(t('whatsappSavedNote'));
                }}
                className="rounded-xl border border-emerald-200 bg-[#FAF9F6] p-3 space-y-2.5 no-print"
              >
                <p className="text-xs font-bold text-[#161614]">{t('whatsappClientTitle')}</p>
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    {t('whatsappClientNumberLabel')} *
                  </label>
                  <input
                    type="tel"
                    dir="ltr"
                    required
                    value={waPhone}
                    onChange={(e) => setWaPhone(e.target.value)}
                    placeholder="+228 90 00 00 00"
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-mono min-h-[42px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-stone-600 mb-1">
                    {t('whatsappClientNameLabel')}
                  </label>
                  <input
                    type="text"
                    value={waClientName}
                    onChange={(e) => setWaClientName(e.target.value)}
                    placeholder="Client"
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs min-h-[42px]"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[42px]"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t('whatsappSendAndSaveBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowWaForm(false)}
                    className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-700 min-h-[42px]"
                  >
                    {t('cancel')}
                  </button>
                </div>
              </form>
            )}
            <div className="grid grid-cols-2 gap-2 no-print">
              <button
                type="button"
                onClick={() =>
                  printTicketElementOnly(
                    {
                      kind: 'TICKET',
                      etab,
                      commande: ticketModal.commande,
                      caissierNom: ticketModal.caissierNom || operatorName,
                      modePaiement: ticketModal.mode,
                      clientNom: ticketModal.client,
                      dateIso: ticketModal.dateIso,
                    },
                    () => setWaModalNote(t('printFallbackPdfNote'))
                  )
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
              >
                <Printer className="w-4 h-4 shrink-0" />
                {t('printBtn')}
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadTicketPdf({
                    kind: 'TICKET',
                    etab,
                    commande: ticketModal.commande,
                    caissierNom: ticketModal.caissierNom || operatorName,
                    modePaiement: ticketModal.mode,
                    clientNom: ticketModal.client,
                    dateIso: ticketModal.dateIso,
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
              >
                <Download className="w-4 h-4 shrink-0" />
                {t('downloadPdfBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const livPhone =
                    ticketModal.commande.type_service === 'Livraison'
                      ? livraisonByCommandeId.get(ticketModal.commande.id)?.client_tel || ''
                      : '';
                  const existingPhone = (ticketModal.commande.client_tel || livPhone || '').trim();
                  const existingName =
                    ticketModal.client || ticketModal.commande.client_nom || 'Client';
                  if (existingPhone) {
                    const clientType =
                      ticketModal.commande.type_service === 'Chambre'
                        ? 'hotel'
                        : ticketModal.commande.type_service === 'Livraison'
                        ? 'livraison'
                        : 'resto';
                    void onUpsertClientWhatsApp?.({
                      nom: existingName,
                      numero: existingPhone,
                      type: clientType,
                      dernierBon: ticketModal.commande.numero_bon,
                      dernierMontant: ticketModal.commande.montant_total,
                    });
                    downloadTicketPdf({
                      kind: 'TICKET',
                      etab,
                      commande: ticketModal.commande,
                      caissierNom: ticketModal.caissierNom || operatorName,
                      modePaiement: ticketModal.mode,
                      clientNom: existingName,
                      dateIso: ticketModal.dateIso,
                    });
                    const msg = buildReceiptWhatsAppText({
                      etab,
                      clientNom: existingName,
                      numeroBon: ticketModal.commande.numero_bon,
                      montant: ticketModal.commande.montant_total,
                      kind: 'TICKET',
                      lang,
                    });
                    openWhatsAppUrl(buildWhatsAppDirectUrl(existingPhone, msg));
                    setShowWaForm(false);
                    setWaModalNote(t('waAutoSendHint'));
                    return;
                  }
                  setWaPhone('');
                  setWaClientName(ticketModal.client || ticketModal.commande.client_nom || '');
                  setWaModalNote(null);
                  setShowWaForm((v) => !v);
                }}
                className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] py-2.5 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[44px]"
              >
                <MessageCircle className="w-4 h-4 shrink-0" />
                {t('sendWhatsAppClientBtn')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowWaForm(false);
                  setWaModalNote(null);
                  setTicketModal(null);
                }}
                className="col-span-2 rounded-xl bg-[#161614] py-2.5 text-xs font-semibold text-white min-h-[44px]"
              >
                {t('done')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Régler Crédit */}
      {settleTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-[95vw] sm:max-w-sm max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-lg font-bold text-[#161614]">
              Règlement crédit · {settleTarget.client_nom}
            </h3>
            <p className="font-mono text-2xl font-bold text-[#0E8A55] tabular-nums">
              {formatFCFA(settleTarget.montant)}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {TOGO_PAYMENT_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSettleMode(m)}
                  className={`rounded-xl border px-3 py-2.5 text-xs font-semibold min-h-[48px] ${
                    settleMode === m ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-stone-200'
                  }`}
                >
                  {formatPaymentMode(m)}
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSettleTarget(null)}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold min-h-[48px]"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleConfirmSettle}
                disabled={busyId === settleTarget.id}
                className="rounded-xl bg-[#0E8A55] px-4 py-2.5 text-xs font-bold text-white min-h-[48px]"
              >
                Confirmer règlement
              </button>
            </div>
          </div>
        </div>
      )}
      {isPremium && payModal && (
        <RoomChargeVerificationModal
          isOpen={showRoomVerifyModal}
          title={`Facture Chambre · Bon ${payModal.numero_bon}`}
          montant={payModal.montant_total}
          chambres={chambres}
          sejoursActifs={sejoursActifs}
          initialChambreNumero={
            payModal.chambre_id
              ? chambres.find((c) => c.id === payModal.chambre_id)?.numero || ''
              : ''
          }
          onClose={() => setShowRoomVerifyModal(false)}
          onVerified={handleVerifiedRoomCharge}
        />
      )}
    </div>
  );
};
