import React, {useMemo, useState} from 'react';
import {CheckCircle2, ChefHat, Clock, Flame, History} from 'lucide-react';
import {
  formatDateTime,
  type Commande,
  type RoleType,
  type SexeType,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';

interface CuisineBarViewProps {
  commandes: Commande[];
  operatorName?: string;
  operatorRole?: RoleType;
  operatorSexe?: SexeType | null;
  readOnly: boolean;
  onUpdateKitchenStatus: (
    commande: Commande,
    status: 'EN_PREPARATION' | 'PRET' | 'SERVI'
  ) => Promise<{ok: boolean; error?: string}>;
}

export const CuisineBarView: React.FC<CuisineBarViewProps> = ({
  commandes,
  operatorName,
  operatorRole = 'cuisinier',
  operatorSexe,
  readOnly,
  onUpdateKitchenStatus,
}) => {
  const {t, roleLabel} = useI18n();
  const [zone, setZone] = useState<'all' | 'cuisine' | 'bar' | 'historique'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const kitchenOrders = useMemo(() => {
    if (zone === 'historique') return [];
    return commandes.filter((c) => {
      const validCaisse = ['VALIDEE', 'ENCAISSEE', 'CREDIT', 'SUR_CHAMBRE'].includes(c.statut_caisse);
      if (!validCaisse || c.statut_cuisine === 'SERVI') return false;
      if (zone === 'cuisine') {
        return c.items.some((it) => it.categorie === 'plat' || it.categorie === 'grillade');
      }
      if (zone === 'bar') {
        return c.items.some((it) => it.categorie === 'boisson');
      }
      return true;
    });
  }, [commandes, zone]);

  const history24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return commandes.filter((c) => {
      if (new Date(c.created_at).getTime() < cutoff) return false;
      if (c.statut_cuisine === 'EN_ATTENTE') return false;
      if (operatorRole === 'barman') {
        return c.items.some((it) => it.categorie === 'boisson');
      }
      if (operatorRole === 'cuisinier') {
        return c.items.some((it) => it.categorie === 'plat' || it.categorie === 'grillade');
      }
      return true;
    });
  }, [commandes, operatorRole]);

  const handleStep = async (cmd: Commande, next: 'EN_PREPARATION' | 'PRET' | 'SERVI') => {
    if (readOnly) return;
    setErrorMsg(null);
    setBusyId(cmd.id);
    const res = await onUpdateKitchenStatus(cmd, next);
    setBusyId(null);
    if (!res.ok) {
      setErrorMsg(res.error || 'Erreur lors de la mise à jour du statut.');
    }
  };

  const renderOriginBadge = (cmd: Commande) => {
    if (cmd.type_service === 'Chambre') {
      return (
        <span className="inline-flex items-center rounded-lg border border-blue-300 bg-blue-50 px-2 py-0.5 text-[11px] font-extrabold text-blue-900">
          [HOTEL - {cmd.cible}]
        </span>
      );
    }
    if (cmd.type_service === 'Livraison') {
      return (
        <span className="inline-flex items-center rounded-lg border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-extrabold text-amber-900">
          [LIVRAISON - {cmd.cible}]
        </span>
      );
    }
    return (
      <span className="inline-flex items-center rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-extrabold text-emerald-900">
        [RESTO - {cmd.cible}]
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">{t('kitchenBarTitle')}</h1>
          <p className="text-xs text-stone-500">
            {operatorName ? `${roleLabel(operatorRole, operatorSexe)} : ${operatorName} · ` : ''}
            Commandes validées par la caisse à préparer en temps réel ({kitchenOrders.length} active(s)).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
          {[
            {id: 'all', label: t('viewAll')},
            {id: 'cuisine', label: t('kitchenZone')},
            {id: 'bar', label: t('barZone')},
            {id: 'historique', label: `${t('tabHistory24h')} (${history24h.length})`},
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setZone(tab.id as typeof zone)}
              className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap min-h-[48px] ${
                zone === tab.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              {tab.id === 'historique' && <History className="w-3.5 h-3.5" />}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-800 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="underline">
            {t('close')}
          </button>
        </div>
      )}

      {zone === 'historique' ? (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-stone-200 flex items-center justify-between">
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Actions Cuisine & Bar (24 dernières heures)
              </h2>
              <p className="text-xs text-stone-500">
                Préparations lancées, prêtes ou remises sur les dernières 24h.
              </p>
            </div>
            <span className="font-mono text-xs font-bold text-stone-600">{history24h.length} bon(s)</span>
          </div>

          {history24h.length === 0 ? (
            <p className="p-10 text-center text-xs text-stone-500">
              Aucune préparation enregistrée sur les dernières 24 heures.
            </p>
          ) : (
            <div className="divide-y divide-stone-100">
              {history24h.map((cmd) => (
                <div key={cmd.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderOriginBadge(cmd)}
                      <span className="font-mono text-xs font-bold text-stone-500">{cmd.numero_bon}</span>
                      <span className="font-display font-bold text-sm text-[#161614]">{cmd.cible}</span>
                      <span
                        className={`text-xs font-bold ${
                          cmd.statut_cuisine === 'SERVI'
                            ? 'text-stone-600'
                            : cmd.statut_cuisine === 'PRET'
                            ? 'text-emerald-800'
                            : 'text-amber-700'
                        }`}
                      >
                        {cmd.statut_cuisine === 'EN_PREPARATION'
                          ? 'En préparation'
                          : cmd.statut_cuisine === 'PRET'
                          ? 'Prêt'
                          : 'Remis / Servi'}
                      </span>
                    </div>
                    <p className="text-xs text-stone-600">
                      {cmd.items.map((it) => `${it.quantite}× ${it.nom}`).join(', ')}
                    </p>
                    <p className="text-[11px] text-stone-400 font-mono">
                      Serveur : {cmd.serveur_nom} · {formatDateTime(cmd.validated_at || cmd.created_at)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : kitchenOrders.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center">
          <ChefHat className="w-8 h-8 text-stone-400 mx-auto" />
          <p className="mt-3 font-display text-base font-bold text-[#161614]">
            {t('noKitchenOrders')}
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Dès que le caissier valide une commande, le bon s’affiche automatiquement ici.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {kitchenOrders.map((cmd) => {
            const visibleItems =
              zone === 'cuisine'
                ? cmd.items.filter((it) => it.categorie !== 'boisson')
                : zone === 'bar'
                ? cmd.items.filter((it) => it.categorie === 'boisson')
                : cmd.items;

            return (
              <div
                key={cmd.id}
                className="rounded-2xl border border-stone-200 bg-white p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {renderOriginBadge(cmd)}
                        <span className="font-mono text-xs font-bold text-stone-500">{cmd.numero_bon}</span>
                      </div>
                      <h3 className="font-display text-lg font-bold text-[#161614]">{cmd.cible}</h3>
                      <p className="text-xs text-stone-500">
                        Serveur : {cmd.serveur_nom} · {formatDateTime(cmd.validated_at || cmd.created_at)}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-bold ${
                        cmd.statut_cuisine === 'PRET'
                          ? 'text-emerald-800'
                          : cmd.statut_cuisine === 'EN_PREPARATION'
                          ? 'text-amber-700'
                          : 'text-stone-600'
                      }`}
                    >
                      {cmd.statut_cuisine === 'EN_ATTENTE'
                        ? 'À préparer'
                        : cmd.statut_cuisine === 'EN_PREPARATION'
                        ? 'En préparation'
                        : 'Prêt à servir'}
                    </span>
                  </div>

                  <ul className="space-y-2 text-sm">
                    {visibleItems.map((it, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#161614]">
                          <strong className="font-mono text-base text-[#0E8A55] tabular-nums mr-1.5">
                            {it.quantite}×
                          </strong>
                          {it.nom}
                        </span>
                        <span className="text-xs text-stone-400 capitalize">{it.categorie}</span>
                      </li>
                    ))}
                  </ul>

                  {cmd.note && (
                    <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs font-medium text-amber-900">
                      Instruction : {cmd.note}
                    </p>
                  )}
                </div>

                <div className="pt-2 border-t border-stone-100">
                  {cmd.statut_cuisine === 'EN_ATTENTE' && (
                    <button
                      type="button"
                      disabled={busyId === cmd.id || readOnly}
                      onClick={() => handleStep(cmd, 'EN_PREPARATION')}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 py-3.5 text-sm font-bold text-white hover:bg-amber-700 min-h-[48px] disabled:opacity-60"
                    >
                      <Flame className="w-4 h-4" />
                      {busyId === cmd.id ? 'Mise à jour...' : t('startPrep')}
                    </button>
                  )}
                  {cmd.statut_cuisine === 'EN_PREPARATION' && (
                    <button
                      type="button"
                      disabled={busyId === cmd.id || readOnly}
                      onClick={() => handleStep(cmd, 'PRET')}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px] disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      {busyId === cmd.id ? 'Mise à jour...' : t('markReady')}
                    </button>
                  )}
                  {cmd.statut_cuisine === 'PRET' && (
                    <button
                      type="button"
                      disabled={busyId === cmd.id || readOnly}
                      onClick={() => handleStep(cmd, 'SERVI')}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#161614] py-3.5 text-sm font-bold text-white hover:bg-stone-800 min-h-[48px] disabled:opacity-60"
                    >
                      <Clock className="w-4 h-4" />
                      {busyId === cmd.id ? 'Mise à jour...' : t('markServed')}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
