import React, {useMemo, useState} from 'react';
import {Download, MessageCircle, Plus, Search, Trash2, Users} from 'lucide-react';
import {
  formatDateTime,
  formatFCFA,
  type ClientWhatsApp,
  type Commande,
  type Etablissement,
  type Livraison,
  type Paiement,
  type Reservation,
  type Sejour,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';
import {
  buildWhatsAppDirectUrl,
  mergeSupabaseAndOrderClients,
  openWhatsAppUrl,
  type WhatsAppClientRecord,
} from '../utils/whatsappClients';

interface WhatsAppClientsPanelProps {
  etab: Etablissement;
  clientsWhatsApp?: ClientWhatsApp[];
  commandes?: Commande[];
  livraisons?: Livraison[];
  paiements?: Paiement[];
  sejours?: Sejour[];
  reservations?: Reservation[];
  readOnly?: boolean;
  onUpsertClientWhatsApp?: (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
  }) => Promise<{ok: boolean; error?: string}>;
  onDeleteClientWhatsApp?: (id: string) => Promise<{ok: boolean; error?: string}>;
}

export const WhatsAppClientsPanel: React.FC<WhatsAppClientsPanelProps> = ({
  etab,
  clientsWhatsApp = [],
  commandes = [],
  livraisons = [],
  paiements = [],
  sejours = [],
  reservations = [],
  readOnly = false,
  onUpsertClientWhatsApp,
  onDeleteClientWhatsApp,
}) => {
  const {t, lang} = useI18n();
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [newNom, setNewNom] = useState('');
  const [newTel, setNewTel] = useState('');
  const [saving, setSaving] = useState(false);
  const [customMsg, setCustomMsg] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const clients: WhatsAppClientRecord[] = useMemo(() => {
    return mergeSupabaseAndOrderClients({
      etabId: etab.id,
      dbClients: clientsWhatsApp,
      commandes,
      livraisons,
      paiements,
      sejours,
      reservations,
    });
  }, [etab.id, clientsWhatsApp, commandes, livraisons, paiements, sejours, reservations]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter(
      (c) =>
        c.nom.toLowerCase().includes(q) ||
        c.telephone.toLowerCase().includes(q) ||
        c.normalized_phone.includes(q) ||
        c.source.toLowerCase().includes(q)
    );
  }, [clients, search]);

  const handleAddClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTel.trim() || !onUpsertClientWhatsApp) return;
    setSaving(true);
    const res = await onUpsertClientWhatsApp({
      nom: newNom.trim() || 'Client',
      numero: newTel.trim(),
      type: 'manuel',
    });
    setSaving(false);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur enregistrement client');
      return;
    }
    setNewNom('');
    setNewTel('');
    setShowAdd(false);
    setFeedback(
      lang === 'en'
        ? 'Client saved to Supabase WhatsApp list.'
        : lang === 'ar'
        ? 'تم حفظ العميل في قاعدة البيانات.'
        : 'Client enregistré dans Supabase (Clients WhatsApp).'
    );
  };

  const handleDelete = async (c: WhatsAppClientRecord) => {
    if (!c.fromDb || !onDeleteClientWhatsApp) return;
    const res = await onDeleteClientWhatsApp(c.id);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur suppression');
    }
  };

  const handleRelance = (c: WhatsAppClientRecord) => {
    const defaultMsg =
      lang === 'en'
        ? `Hello ${c.nom}, welcome back to ${etab.nom}! Ask for today’s Menu of the Day!`
        : lang === 'ar'
        ? `مرحباً ${c.nom}، يسعدنا تواصلكم مع ${etab.nom}! تفضلوا بطلب قائمة اليوم.`
        : `Bonjour ${c.nom}, toute l’équipe de ${etab.nom} vous souhaite la bienvenue ! Découvrez notre Menu du Jour et passez commande.`;
    const text = customMsg.trim() ? customMsg.trim() : defaultMsg;
    openWhatsAppUrl(buildWhatsAppDirectUrl(c.normalized_phone, text));
  };

  const handleExportCsv = () => {
    const header = ['Nom', 'Telephone WhatsApp', 'Type', 'Dernier Bon', 'Montant', 'Date'].join(',');
    const rows = filtered.map((c) =>
      [
        `"${(c.nom || '').replace(/"/g, '""')}"`,
        `"${c.telephone || `+${c.normalized_phone}`}"`,
        `"${c.source}"`,
        `"${c.dernier_bon || ''}"`,
        `${c.dernier_montant || 0}`,
        `"${c.updated_at}"`,
      ].join(',')
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Clients_WhatsApp_${etab.code_etablissement}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const renderTypeBadge = (source: WhatsAppClientRecord['source']) => {
    const label =
      source === 'hotel'
        ? t('typeHotelLabel')
        : source === 'livraison'
        ? 'Livraison'
        : source === 'manuel'
        ? 'Manuel'
        : t('typeRestoLabel');
    const color =
      source === 'hotel'
        ? 'bg-blue-50 text-blue-800 border-blue-200'
        : source === 'livraison'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-emerald-50 text-emerald-800 border-emerald-200';
    return (
      <span className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${color}`}>
        {label}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold text-[#161614] flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-[#25D366]" />
              <span>{t('waClientsTitle')} ({clients.length})</span>
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">{t('waClientsDesc')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {clients.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
              >
                <Download className="w-4 h-4" />
                <span>{t('waExportCsvBtn')}</span>
              </button>
            )}
            {!readOnly && onUpsertClientWhatsApp && (
              <button
                type="button"
                onClick={() => setShowAdd((v) => !v)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] px-4 py-2 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[44px]"
              >
                <Plus className="w-4 h-4" />
                <span>{t('waAddClientBtn')}</span>
              </button>
            )}
          </div>
        </div>

        {feedback && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
            <span>{feedback}</span>
            <button type="button" onClick={() => setFeedback(null)} className="underline">
              {t('close')}
            </button>
          </div>
        )}

        {showAdd && !readOnly && (
          <form
            onSubmit={handleAddClient}
            className="rounded-xl border border-emerald-200 bg-[#FAF9F6] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
          >
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                {t('whatsappClientNameLabel')}
              </label>
              <input
                type="text"
                value={newNom}
                onChange={(e) => setNewNom(e.target.value)}
                placeholder="Ex : Kodjo Mensah"
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                {t('whatsappClientNumberLabel')} *
              </label>
              <input
                type="tel"
                dir="ltr"
                required
                value={newTel}
                onChange={(e) => setNewTel(e.target.value)}
                placeholder="+228 90 00 00 00"
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-mono min-h-[44px]"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={saving}
                className="flex-1 rounded-xl bg-[#0E8A55] px-4 py-2 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[44px]"
              >
                {saving ? '...' : t('save')}
              </button>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-700 min-h-[44px]"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`${t('search')}...`}
              className="w-full rounded-xl border border-stone-300 bg-white pl-9 pr-3 py-2 text-xs sm:text-sm min-h-[44px]"
            />
          </div>
          <input
            type="text"
            value={customMsg}
            onChange={(e) => setCustomMsg(e.target.value)}
            placeholder={
              lang === 'en'
                ? 'Optional promo/message for WhatsApp follow-up...'
                : lang === 'ar'
                ? 'رسالة ترويجية اختيارية لإعادة التواصل عبر واتساب...'
                : 'Message promo optionnel pour relancer sur WhatsApp...'
            }
            className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs sm:text-sm min-h-[44px]"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center">
          <Users className="w-8 h-8 text-stone-400 mx-auto" />
          <p className="mt-3 text-sm font-semibold text-[#161614]">{t('waNoClients')}</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-stone-100">
            {filtered.map((c) => (
              <div key={c.id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-bold text-sm text-[#161614] truncate">{c.nom}</p>
                      {renderTypeBadge(c.source)}
                    </div>
                    <p dir="ltr" className="font-mono text-xs text-emerald-800 font-semibold">
                      +{c.normalized_phone}
                    </p>
                    <p className="text-[11px] text-stone-500">
                      {c.dernier_bon ? `${c.dernier_bon} · ` : ''}
                      {c.dernier_montant ? `${formatFCFA(c.dernier_montant)} · ` : ''}
                      {formatDateTime(c.updated_at)}
                    </p>
                  </div>
                  {c.fromDb && !readOnly && onDeleteClientWhatsApp && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(c)}
                      className="p-2 rounded-lg text-stone-400 hover:text-red-600 hover:bg-red-50"
                      aria-label={t('delete')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleRelance(c)}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[44px]"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>{t('waRelanceBtn')}</span>
                </button>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-4 py-3">Client</th>
                  <th className="px-4 py-3">WhatsApp</th>
                  <th className="px-4 py-3">Type / Dernier Bon</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {filtered.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-semibold text-[#161614]">{c.nom}</td>
                    <td className="px-4 py-3 font-mono text-xs font-bold text-emerald-800">
                      <span dir="ltr">+{c.normalized_phone}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-stone-600">
                      <div className="flex items-center gap-2 flex-wrap">
                        {renderTypeBadge(c.source)}
                        <span>
                          {c.dernier_bon ? c.dernier_bon : ''}
                          {c.dernier_montant ? ` · ${formatFCFA(c.dernier_montant)}` : ''}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-stone-500">
                      {formatDateTime(c.updated_at)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2 justify-end">
                        <button
                          type="button"
                          onClick={() => handleRelance(c)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#25D366] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#1EB954] min-h-[40px]"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>{t('waRelanceBtn')}</span>
                        </button>
                        {c.fromDb && !readOnly && onDeleteClientWhatsApp && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(c)}
                            className="p-2 rounded-xl border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 min-h-[40px]"
                            aria-label={t('delete')}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
