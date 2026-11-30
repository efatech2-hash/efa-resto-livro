import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  Bell,
  Bike,
  CheckCircle2,
  History,
  MapPin,
  Navigation,
  Phone,
  Plus,
  X,
} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  type Commande,
  type CommandeItem,
  type Employe,
  type Etablissement,
  type Livraison,
  type MenuItem,
  type RoleType,
  type SexeType,
} from '../types/efa';
import {playSoftNotificationTone} from '../utils/ticketPdf';
import {useI18n} from '../i18n/I18nContext';

interface LivraisonViewProps {
  etab: Etablissement;
  menus: MenuItem[];
  livraisons: Livraison[];
  commandes: Commande[];
  employes: Employe[];
  operatorName: string;
  operatorId?: string | null;
  operatorRole?: RoleType;
  operatorSexe?: SexeType | null;
  isLivreurOnly?: boolean;
  readOnly: boolean;
  onCreateDeliveryOrder: (params: {
    clientNom: string;
    clientTel: string;
    quartier: string;
    adresseDetail: string;
    fraisLivraison: number;
    items: CommandeItem[];
    livreurId: string | null;
    livreurNom: string | null;
    operateurNom: string;
  }) => Promise<{ok: boolean; error?: string}>;
  onUpdateDeliveryStatus: (
    livraison: Livraison,
    statut: 'EN_COURS' | 'LIVRE',
    livreurNom: string
  ) => Promise<{ok: boolean; error?: string}>;
}

export const LivraisonView: React.FC<LivraisonViewProps> = ({
  etab,
  menus,
  livraisons,
  commandes,
  employes,
  operatorName,
  operatorId,
  operatorRole = 'livreur',
  operatorSexe,
  isLivreurOnly = false,
  readOnly,
  onCreateDeliveryOrder,
  onUpdateDeliveryStatus,
}) => {
  const {t, roleLabel} = useI18n();
  const [filter, setFilter] = useState<'all' | 'EN_ATTENTE' | 'EN_COURS' | 'LIVRE' | 'historique'>('all');
  const [showNew, setShowNew] = useState(false);
  const [clientNom, setClientNom] = useState('');
  const [clientTel, setClientTel] = useState('');
  const zones = useMemo(
    () =>
      etab.zones_livraison?.length
        ? etab.zones_livraison
        : [{quartier: 'Centre-ville', frais: 500}],
    [etab.zones_livraison]
  );
  const [quartier, setQuartier] = useState(zones[0].quartier);
  const [adresseDetail, setAdresseDetail] = useState('');

  useEffect(() => {
    if (zones.length === 0) return;
    if (!zones.some((z) => z.quartier === quartier)) {
      setQuartier(zones[0].quartier);
    }
  }, [zones, quartier]);
  const [livreurId, setLivreurId] = useState('');
  const [items, setItems] = useState<CommandeItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [busyLivId, setBusyLivId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [newDeliveryAlerts, setNewDeliveryAlerts] = useState<{id: string; text: string}[]>([]);

  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  const livreurs = useMemo(
    () => employes.filter((e) => e.role === 'livreur' && e.actif),
    [employes]
  );

  const commandeById = useMemo(() => {
    const map = new Map<string, Commande>();
    for (const c of commandes) map.set(c.id, c);
    return map;
  }, [commandes]);

  const selectedZone = zones.find((z) => z.quartier === quartier) || zones[0];
  const fraisLivraison = selectedZone ? selectedZone.frais : 0;

  const scopedDeliveries = useMemo(() => {
    if (!isLivreurOnly) return livraisons;
    const normOp = operatorName.trim().toLowerCase();
    return livraisons.filter(
      (l) =>
        (operatorId && l.livreur_id === operatorId) ||
        (l.livreur_nom && l.livreur_nom.trim().toLowerCase() === normOp) ||
        (!l.livreur_id && !l.livreur_nom)
    );
  }, [livraisons, isLivreurOnly, operatorId, operatorName]);

  // Real-time new delivery alert for Livreur
  useEffect(() => {
    const seen = seenIdsRef.current;
    if (!initializedRef.current) {
      scopedDeliveries.forEach((l) => seen.add(l.id));
      initializedRef.current = true;
      return;
    }

    const fresh: {id: string; text: string}[] = [];
    for (const l of scopedDeliveries) {
      if (!seen.has(l.id) && l.statut === 'EN_ATTENTE') {
        fresh.push({
          id: l.id,
          text: `Nouvelle livraison : ${l.client_nom} · ${l.quartier} (${formatFCFA(l.montant_a_encaisser)})`,
        });
      }
      seen.add(l.id);
    }

    if (fresh.length > 0) {
      playSoftNotificationTone();
      setNewDeliveryAlerts((prev) => [...fresh, ...prev].slice(0, 4));
    }
  }, [scopedDeliveries]);

  const history24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return scopedDeliveries.filter(
      (l) =>
        (l.statut === 'EN_COURS' || l.statut === 'LIVRE') &&
        new Date(l.delivered_at || l.created_at).getTime() >= cutoff
    );
  }, [scopedDeliveries]);

  const visibleDeliveries = useMemo(() => {
    if (filter === 'historique') return history24h;
    if (filter === 'all') return scopedDeliveries;
    return scopedDeliveries.filter((l) => l.statut === filter);
  }, [scopedDeliveries, history24h, filter]);

  const addMenuToDelivery = (m: MenuItem) => {
    if (m.est_epuise) return;
    setItems((prev) => {
      const ex = prev.find((i) => i.menu_id === m.id);
      if (ex) return prev.map((i) => (i.menu_id === m.id ? {...i, quantite: i.quantite + 1} : i));
      return [
        ...prev,
        {
          menu_id: m.id,
          nom: m.nom,
          categorie: m.categorie,
          prix: m.prix,
          cout_revient: m.cout_revient || 0,
          quantite: 1,
          recette: m.recette || [],
        },
      ];
    });
  };

  const subtotal = items.reduce((s, i) => s + i.prix * i.quantite, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (items.length === 0) {
      setFeedback({type: 'err', text: 'Sélectionnez au moins un plat ou une boisson.'});
      return;
    }
    setBusy(true);
    const chosenDriver = livreurs.find((l) => l.id === livreurId);
    const res = await onCreateDeliveryOrder({
      clientNom: clientNom.trim(),
      clientTel: clientTel.trim(),
      quartier,
      adresseDetail: adresseDetail.trim(),
      fraisLivraison,
      items,
      livreurId: chosenDriver?.id || null,
      livreurNom: chosenDriver?.nom || null,
      operateurNom: operatorName,
    });
    setBusy(false);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Erreur création livraison'});
      return;
    }
    setShowNew(false);
    setClientNom('');
    setClientTel('');
    setAdresseDetail('');
    setItems([]);
    setFeedback({
      type: 'ok',
      text: 'Livraison créée : envoyée à la Caisse pour validation avant préparation cuisine.',
    });
  };

  const handleStatusClick = async (liv: Livraison, nextStatut: 'EN_COURS' | 'LIVRE') => {
    if (readOnly) return;
    setBusyLivId(liv.id);
    setFeedback(null);
    const targetDriverName = isLivreurOnly ? operatorName : liv.livreur_nom || operatorName;
    const res = await onUpdateDeliveryStatus(liv, nextStatut, targetDriverName);
    setBusyLivId(null);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Impossible de mettre à jour la livraison.'});
      return;
    }
    setFeedback({
      type: 'ok',
      text:
        nextStatut === 'EN_COURS'
          ? `Livraison ${liv.client_nom} démarrée (En cours).`
          : `Livraison ${liv.client_nom} marquée LIVRÉE. Ramenez ${formatFCFA(liv.montant_a_encaisser)} à la Caisse pour encaissement.`,
    });
  };

  const getCircuitInfo = (liv: Livraison) => {
    const cmd = commandeById.get(liv.commande_id);
    if (!cmd) {
      return {
        caissePending: false,
        stepLabel: liv.statut === 'LIVRE' ? 'Livré' : liv.statut === 'EN_COURS' ? 'En cours' : 'Prêt à livrer',
        caisseDone: false,
      };
    }
    const caissePending = cmd.statut_caisse === 'EN_ATTENTE';
    const caisseDone = cmd.statut_caisse === 'ENCAISSEE';
    let stepLabel = '';
    if (caissePending) {
      stepLabel = '1. Attente validation Caisse';
    } else if (liv.statut === 'LIVRE') {
      stepLabel = caisseDone
        ? '6. Livré & Encaissé en Caisse'
        : '5. Livré · Ramener argent en Caisse';
    } else if (liv.statut === 'EN_COURS') {
      stepLabel = '4. Livreur en route (En cours)';
    } else if (cmd.statut_cuisine === 'PRET' || cmd.statut_cuisine === 'SERVI') {
      stepLabel = '3. Cuisine prête · À démarrer';
    } else if (cmd.statut_cuisine === 'EN_PREPARATION') {
      stepLabel = '3. Cuisine en préparation';
    } else {
      stepLabel = '2. Validée Caisse · Attente Cuisine';
    }
    return {caissePending, stepLabel, caisseDone, cmd};
  };

  return (
    <div className="space-y-6">
      {newDeliveryAlerts.length > 0 && (
        <div className="space-y-2">
          {newDeliveryAlerts.map((alert) => (
            <div
              key={alert.id}
              className="rounded-xl border-2 border-blue-500 bg-blue-50 px-4 py-3 flex items-center justify-between gap-3 shadow-sm"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Bell className="w-5 h-5 text-blue-700 shrink-0 animate-bounce" />
                <p className="text-sm font-extrabold text-blue-950 truncate">{alert.text}</p>
              </div>
              <button
                type="button"
                onClick={() => setNewDeliveryAlerts((prev) => prev.filter((a) => a.id !== alert.id))}
                className="rounded-lg p-1.5 text-blue-800 hover:bg-blue-100 shrink-0"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">
            {isLivreurOnly ? t('myDeliveriesTitle') : t('deliveriesTitle')}
          </h1>
          <p className="text-xs text-stone-500">
            {roleLabel(operatorRole, operatorSexe)} : <strong>{operatorName}</strong> · Circuit :
            Création → Caisse valide → Cuisine → Livreur → Caisse encaisse.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
            {[
              {id: 'all', label: t('filterAllDel')},
              {id: 'EN_ATTENTE', label: t('filterToDeliver')},
              {id: 'EN_COURS', label: t('filterInProgress')},
              {id: 'LIVRE', label: t('filterDelivered')},
              {id: 'historique', label: `${t('tabHistory24h')} (${history24h.length})`},
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id as typeof filter)}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[48px] ${
                  filter === tab.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {tab.id === 'historique' && <History className="w-3.5 h-3.5" />}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          {!readOnly && !isLivreurOnly && (
            <button
              type="button"
              onClick={() => {
                if (!zones.some((z) => z.quartier === quartier)) {
                  setQuartier(zones[0]?.quartier || 'Centre-ville');
                }
                setShowNew(true);
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
            >
              <Plus className="w-4 h-4" />
              {t('newDeliveryBtn')}
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline shrink-0">
            {t('close')}
          </button>
        </div>
      )}

      {visibleDeliveries.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center">
          <Bike className="w-8 h-8 text-stone-400 mx-auto" />
          <p className="mt-3 font-display text-base font-bold text-[#161614]">
            {filter === 'historique' ? 'Aucune livraison sur les dernières 24h' : 'Aucune livraison dans cette vue'}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Les livraisons créées par le Gérant ou Patron apparaissent ici en direct.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleDeliveries.map((liv) => {
            const circuit = getCircuitInfo(liv);
            const isBusy = busyLivId === liv.id;

            return (
              <div
                key={liv.id}
                className="rounded-2xl border border-stone-200 bg-white p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
                    <div>
                      <h3 className="font-display text-lg font-bold text-[#161614]">{liv.client_nom}</h3>
                      <p className="font-mono text-xs text-stone-600 flex items-center gap-1 mt-0.5">
                        <Phone className="w-3.5 h-3.5" />
                        {liv.client_tel}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-bold shrink-0 ${
                        liv.statut === 'LIVRE'
                          ? 'text-emerald-800'
                          : liv.statut === 'EN_COURS'
                          ? 'text-blue-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {liv.statut === 'EN_ATTENTE'
                        ? 'À livrer'
                        : liv.statut === 'EN_COURS'
                        ? 'EN COURS'
                        : 'LIVRÉ'}
                    </span>
                  </div>

                  {/* Step Indicator */}
                  <div
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      circuit.caissePending
                        ? 'bg-amber-50 border border-amber-200 text-amber-900'
                        : liv.statut === 'LIVRE' && !circuit.caisseDone
                        ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                        : 'bg-stone-100 text-stone-700'
                    }`}
                  >
                    {circuit.stepLabel}
                  </div>

                  <div className="text-xs text-stone-700 space-y-1">
                    <p className="flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-stone-500 shrink-0 mt-0.5" />
                      <span>
                        <strong>{liv.quartier}</strong> · {liv.adresse_detail}
                      </span>
                    </p>
                    <p className="text-stone-500">
                      Livreur : <strong>{liv.livreur_nom || 'Non assigné'}</strong> ·{' '}
                      {formatDateTime(liv.delivered_at || liv.created_at)}
                    </p>
                  </div>

                  <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="text-stone-500">Frais livraison ({liv.quartier})</p>
                      <p className="font-mono font-semibold text-stone-700 tabular-nums">
                        {formatFCFA(liv.frais_livraison)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-stone-500">Total à encaisser</p>
                      <p className="font-mono text-base font-extrabold text-[#161614] tabular-nums">
                        {formatFCFA(liv.montant_a_encaisser)}
                      </p>
                    </div>
                  </div>
                </div>

                {liv.statut !== 'LIVRE' && (
                  <div className="pt-2 border-t border-stone-100">
                    {liv.statut === 'EN_ATTENTE' ? (
                      <button
                        type="button"
                        disabled={readOnly || isBusy || circuit.caissePending}
                        onClick={() => handleStatusClick(liv, 'EN_COURS')}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 py-3.5 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50 min-h-[48px]"
                      >
                        <Navigation className="w-4 h-4" />
                        {isBusy
                          ? 'Démarrage...'
                          : circuit.caissePending
                          ? 'Attente validation Caisse'
                          : t('startDeliveryBtn')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={readOnly || isBusy}
                        onClick={() => handleStatusClick(liv, 'LIVRE')}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px]"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        {isBusy ? 'Validation...' : t('markDeliveredBtn')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Nouvelle Livraison */}
      {showNew && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmit}
            className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <h3 className="font-display text-lg font-bold text-[#161614]">Créer une commande Livraison</h3>
              <button type="button" onClick={() => setShowNew(false)}>
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom du client *</label>
                <input
                  type="text"
                  required
                  value={clientNom}
                  onChange={(e) => setClientNom(e.target.value)}
                  placeholder="Ex : Kodjo Amah"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Téléphone *</label>
                <input
                  type="tel"
                  required
                  value={clientTel}
                  onChange={(e) => setClientTel(e.target.value)}
                  placeholder="+228 90 11 22 33"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Quartier (Tarif auto)</label>
                <select
                  value={quartier}
                  onChange={(e) => setQuartier(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                >
                  {zones.map((z, idx) => (
                    <option key={`${z.quartier}-${idx}`} value={z.quartier}>
                      {z.quartier} (+{formatFCFA(z.frais)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Livreur assigné</label>
                <select
                  value={livreurId}
                  onChange={(e) => setLivreurId(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">-- À attribuer --</option>
                  {livreurs.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.nom}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Adresse / Repère *</label>
              <input
                type="text"
                required
                value={adresseDetail}
                onChange={(e) => setAdresseDetail(e.target.value)}
                placeholder="Ex : Rue pavée derrière pharmacie, portail bleu"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5">Articles commandés</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 max-h-44 overflow-y-auto p-1">
                {menus
                  .filter((m) => m.actif && !m.est_epuise)
                  .map((m) => {
                    const count = items.find((i) => i.menu_id === m.id)?.quantite || 0;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => addMenuToDelivery(m)}
                        className={`rounded-xl border p-2.5 text-left text-xs transition-colors min-h-[48px] ${
                          count > 0 ? 'border-emerald-700 bg-emerald-50' : 'border-stone-200 hover:bg-stone-50'
                        }`}
                      >
                        <div className="font-semibold text-[#161614] truncate">{m.nom}</div>
                        <div className="font-mono text-emerald-800 mt-0.5 tabular-nums">
                          {formatFCFA(m.prix)} {count > 0 ? `· ×${count}` : ''}
                        </div>
                      </button>
                    );
                  })}
              </div>
            </div>

            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3.5 flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="text-xs text-stone-600">
                Articles : <strong className="font-mono">{formatFCFA(subtotal)}</strong> + Livraison :{' '}
                <strong className="font-mono">{formatFCFA(fraisLivraison)}</strong>
              </div>
              <div className="font-mono text-xl font-extrabold text-[#0E8A55] tabular-nums">
                {formatFCFA(subtotal + fraisLivraison)}
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNew(false)}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold min-h-[48px]"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-xl bg-[#0E8A55] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
              >
                {busy ? 'Enregistrement...' : 'Créer & Envoyer à la Caisse'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
