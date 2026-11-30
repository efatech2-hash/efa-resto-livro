import React, {useMemo, useState} from 'react';
import {
  CalendarClock,
  CheckCircle2,
  MessageCircle,
  Plus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  type Etablissement,
  type ReservationTable,
  type RoleType,
  type SexeType,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';
import {buildWhatsAppDirectUrl, openWhatsAppUrl} from '../utils/whatsappClients';

interface TableReservationsViewProps {
  etab: Etablissement;
  reservationsTables: ReservationTable[];
  operatorName: string;
  operatorRole: RoleType;
  operatorSexe?: SexeType | null;
  readOnly: boolean;
  onCreateTableReservation: (
    payload: Omit<ReservationTable, 'id' | 'created_at' | 'statut'>
  ) => Promise<{ok: boolean; error?: string}>;
  onUpdateTableReservationStatut: (
    id: string,
    statut: 'VALIDEE' | 'ANNULEE'
  ) => Promise<{ok: boolean; error?: string}>;
}

export const TableReservationsView: React.FC<TableReservationsViewProps> = ({
  etab,
  reservationsTables,
  operatorName,
  operatorRole,
  operatorSexe,
  readOnly,
  onCreateTableReservation,
  onUpdateTableReservationStatut,
}) => {
  const {lang, roleLabel} = useI18n();
  const canManage = operatorRole === 'patron' || operatorRole === 'gerant';
  const todayStr = new Date().toISOString().slice(0, 10);

  const [filter, setFilter] = useState<'jour_j' | 'upcoming' | 'all'>('jour_j');
  const [showCreate, setShowCreate] = useState(false);
  const [clientNom, setClientNom] = useState('');
  const [clientTel, setClientTel] = useState('');
  const [dateRes, setDateRes] = useState(todayStr);
  const [heureRes, setHeureRes] = useState('19:30');
  const [nbPersonnes, setNbPersonnes] = useState(2);
  const [numeroTable, setNumeroTable] = useState('1');
  const [notes, setNotes] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const tablesArray = useMemo(
    () => Array.from({length: Math.max(1, etab.nb_tables || 10)}, (_, i) => String(i + 1)),
    [etab.nb_tables]
  );

  const filteredList = useMemo(() => {
    return reservationsTables
      .filter((r) => {
        if (filter === 'jour_j') return r.date_reservation === todayStr;
        if (filter === 'upcoming') return r.date_reservation >= todayStr && r.statut !== 'ANNULEE';
        return true;
      })
      .sort((a, b) => {
        const cmpDate = a.date_reservation.localeCompare(b.date_reservation);
        if (cmpDate !== 0) return cmpDate;
        return a.heure_reservation.localeCompare(b.heure_reservation);
      });
  }, [reservationsTables, filter, todayStr]);

  const jourJCount = useMemo(
    () =>
      reservationsTables.filter((r) => r.date_reservation === todayStr && r.statut !== 'ANNULEE')
        .length,
    [reservationsTables, todayStr]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || !clientNom.trim() || !clientTel.trim()) return;
    setSaving(true);
    const res = await onCreateTableReservation({
      etablissement_id: etab.id,
      client_nom: clientNom.trim(),
      client_tel: clientTel.trim(),
      date_reservation: dateRes,
      heure_reservation: heureRes,
      nb_personnes: Math.max(1, nbPersonnes),
      numero_table: numeroTable,
      cree_par: operatorName,
      notes: notes.trim() || null,
    });
    setSaving(false);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur lors de la création de la réservation.');
      return;
    }
    setShowCreate(false);
    setClientNom('');
    setClientTel('');
    setNotes('');
    setFeedback(`Réservation Table ${numeroTable} enregistrée pour le ${dateRes} à ${heureRes}.`);
  };

  const handleStatusChange = async (id: string, statut: 'VALIDEE' | 'ANNULEE') => {
    if (readOnly || !canManage) return;
    setBusyId(id);
    const res = await onUpdateTableReservationStatut(id, statut);
    setBusyId(null);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur lors de la mise à jour.');
    }
  };

  const handleSendWhatsApp = (r: ReservationTable) => {
    if (!r.client_tel) return;
    const text =
      lang === 'en'
        ? `Hello ${r.client_nom}, your table reservation (Table ${r.numero_table}, ${r.nb_personnes} guest(s)) at ${etab.nom} on ${r.date_reservation} at ${r.heure_reservation} is ${r.statut === 'VALIDEE' ? 'confirmed' : 'registered'}.`
        : lang === 'ar'
        ? `مرحباً ${r.client_nom}، تم تسجيل حجز الطاولة رقم ${r.numero_table} (${r.nb_personnes} أشخاص) في ${etab.nom} يوم ${r.date_reservation} الساعة ${r.heure_reservation}.`
        : `Bonjour ${r.client_nom}, votre réservation chez ${etab.nom} (Table N° ${r.numero_table}, ${r.nb_personnes} pers.) le ${r.date_reservation} à ${r.heure_reservation} est ${r.statut === 'VALIDEE' ? 'confirmée' : 'enregistrée'}.`;
    openWhatsAppUrl(buildWhatsAppDirectUrl(r.client_tel, text));
  };

  const renderStatutBadge = (statut: ReservationTable['statut']) => {
    if (statut === 'VALIDEE') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 border border-emerald-300 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
          <CheckCircle2 className="w-3.5 h-3.5" />
          VALIDÉE
        </span>
      );
    }
    if (statut === 'ANNULEE') {
      return (
        <span className="inline-flex items-center gap-1 rounded-lg bg-red-50 border border-red-200 px-2.5 py-1 text-[11px] font-bold text-red-700">
          <XCircle className="w-3.5 h-3.5" />
          ANNULÉE
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-1 text-[11px] font-bold text-amber-800">
        EN ATTENTE
      </span>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">
            Réservations Tables · Bar-Resto
          </h1>
          <p className="text-xs text-stone-500">
            {roleLabel(operatorRole, operatorSexe)} :{' '}
            <strong className="text-[#161614]">{operatorName}</strong> ·{' '}
            <strong className="text-[#0E8A55]">{jourJCount}</strong> réservation(s) prévue(s)
            aujourd’hui ({todayStr})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
          <div className="flex items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
            {[
              {id: 'jour_j', label: `Jour J (${jourJCount})`},
              {id: 'upcoming', label: 'À venir'},
              {id: 'all', label: `Toutes (${reservationsTables.length})`},
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id as typeof filter)}
                className={`flex-1 sm:flex-initial rounded-lg px-3.5 py-2 text-xs font-semibold min-h-[44px] ${
                  filter === item.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowCreate(true)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
            >
              <Plus className="w-4 h-4" />
              Nouvelle réservation table
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Fermer
          </button>
        </div>
      )}

      {filteredList.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center">
          <CalendarClock className="w-8 h-8 text-stone-400 mx-auto" />
          <p className="mt-3 font-display text-base font-bold text-[#161614]">
            Aucune réservation de table
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Les serveurs, le gérant et le patron peuvent enregistrer des réservations de tables ici.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards (< md) */}
          <div className="md:hidden space-y-3">
            {filteredList.map((r) => (
              <div key={r.id} className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-display text-base font-extrabold text-[#161614]">
                      Table {r.numero_table} · {r.heure_reservation}
                    </span>
                    <p className="text-xs font-mono text-stone-500">{r.date_reservation}</p>
                    <p className="text-sm font-bold text-[#161614] mt-1">{r.client_nom}</p>
                    <p className="text-xs font-mono text-emerald-800" dir="ltr">
                      {r.client_tel}
                    </p>
                  </div>
                  {renderStatutBadge(r.statut)}
                </div>

                <div className="flex items-center justify-between text-xs text-stone-600 bg-[#FAF9F6] rounded-xl px-3 py-2">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Users className="w-3.5 h-3.5" />
                    {r.nb_personnes} personne(s)
                  </span>
                  {r.cree_par && <span>Par {r.cree_par}</span>}
                </div>

                {r.notes && (
                  <p className="text-xs text-stone-600 bg-amber-50 rounded-lg px-2.5 py-1.5">
                    {r.notes}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  {r.client_tel && (
                    <button
                      type="button"
                      onClick={() => handleSendWhatsApp(r)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white min-h-[44px]"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp
                    </button>
                  )}
                  {canManage && r.statut === 'EN_ATTENTE' && !readOnly && (
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => handleStatusChange(r.id, 'VALIDEE')}
                      className="flex-1 rounded-xl bg-[#0E8A55] px-3 py-2 text-xs font-bold text-white min-h-[44px]"
                    >
                      Valider
                    </button>
                  )}
                  {canManage && r.statut !== 'ANNULEE' && !readOnly && (
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => handleStatusChange(r.id, 'ANNULEE')}
                      className="rounded-xl border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-700 min-h-[44px]"
                    >
                      Annuler
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Tablet/Desktop Table (md+) */}
          <div className="hidden md:block rounded-2xl border border-stone-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                  <tr>
                    <th className="px-4 py-3">Date & Heure</th>
                    <th className="px-4 py-3">Table</th>
                    <th className="px-4 py-3">Client / WhatsApp</th>
                    <th className="px-4 py-3 text-center">Personnes</th>
                    <th className="px-4 py-3">Statut</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredList.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">
                        <div className="font-bold text-[#161614]">{r.date_reservation}</div>
                        <div className="text-emerald-800 font-bold">{r.heure_reservation}</div>
                      </td>
                      <td className="px-4 py-3 font-bold text-[#161614]">
                        Table {r.numero_table}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#161614]">{r.client_nom}</div>
                        <div className="text-xs font-mono text-stone-500" dir="ltr">
                          {r.client_tel}
                        </div>
                        {r.notes && <div className="text-[11px] text-amber-800 mt-0.5">{r.notes}</div>}
                      </td>
                      <td className="px-4 py-3 text-center font-mono font-bold tabular-nums">
                        {r.nb_personnes}
                      </td>
                      <td className="px-4 py-3">{renderStatutBadge(r.statut)}</td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-2">
                          {r.client_tel && (
                            <button
                              type="button"
                              onClick={() => handleSendWhatsApp(r)}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#25D366] px-2.5 py-2 text-xs font-bold text-white min-h-[40px]"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              WhatsApp
                            </button>
                          )}
                          {canManage && r.statut === 'EN_ATTENTE' && !readOnly && (
                            <button
                              type="button"
                              disabled={busyId === r.id}
                              onClick={() => handleStatusChange(r.id, 'VALIDEE')}
                              className="rounded-lg bg-[#0E8A55] px-3 py-2 text-xs font-bold text-white min-h-[40px]"
                            >
                              Valider
                            </button>
                          )}
                          {canManage && r.statut !== 'ANNULEE' && !readOnly && (
                            <button
                              type="button"
                              disabled={busyId === r.id}
                              onClick={() => handleStatusChange(r.id, 'ANNULEE')}
                              className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-700 min-h-[40px]"
                            >
                              Annuler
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
        </>
      )}

      {/* Modal Nouvelle Réservation Table */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleSubmit}
            className="w-full max-w-[95vw] sm:max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#161614]">
                Nouvelle Réservation Table
              </h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom Client *</label>
                <input
                  type="text"
                  required
                  value={clientNom}
                  onChange={(e) => setClientNom(e.target.value)}
                  placeholder="Ex : Komi Mensah"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Numéro WhatsApp *
                </label>
                <input
                  type="tel"
                  dir="ltr"
                  required
                  value={clientTel}
                  onChange={(e) => setClientTel(e.target.value)}
                  placeholder="+228 90 00 00 00"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Date *</label>
                <input
                  type="date"
                  required
                  value={dateRes}
                  onChange={(e) => setDateRes(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Heure *</label>
                <input
                  type="time"
                  required
                  value={heureRes}
                  onChange={(e) => setHeureRes(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Nombre Personnes *
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={nbPersonnes}
                  onChange={(e) => setNbPersonnes(Number(e.target.value))}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Numéro Table *
                </label>
                <select
                  value={numeroTable}
                  onChange={(e) => setNumeroTable(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-semibold min-h-[44px]"
                >
                  {tablesArray.map((n) => (
                    <option key={n} value={n}>
                      Table N° {n}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Notes (optionnel)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ex : Anniversaire, coin calme..."
                className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm min-h-[44px]"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px]"
            >
              {saving ? 'Enregistrement...' : 'Enregistrer la réservation'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
