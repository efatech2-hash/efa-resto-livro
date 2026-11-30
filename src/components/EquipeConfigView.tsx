import React, {useEffect, useMemo, useState} from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  EMPLOYE_CREABLE_ROLES,
  formatFCFA,
  generateUniquePin,
  type Employe,
  type Etablissement,
  type Formule,
  type SexeType,
  type ZoneLivraison,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';

interface EquipeConfigViewProps {
  etab: Etablissement;
  formuleObj: Formule;
  employes: Employe[];
  readOnly: boolean;
  onCreateEmploye: (
    e: Omit<Employe, 'id' | 'created_at' | 'profil_id' | 'actif'>
  ) => Promise<{ok: boolean; error?: string}>;
  onUpdateEmployeRole: (emp: Employe, role: Employe['role']) => Promise<{ok: boolean; error?: string}>;
  onResetEmployePin: (emp: Employe, newPin: string) => Promise<{ok: boolean; error?: string}>;
  onToggleEmployeActif: (emp: Employe) => Promise<{ok: boolean; error?: string}>;
  onDeleteEmploye: (emp: Employe) => Promise<{ok: boolean; error?: string}>;
  onUpdateEtabConfig: (patch: Partial<Etablissement>) => Promise<{ok: boolean; error?: string}>;
}

export const EquipeConfigView: React.FC<EquipeConfigViewProps> = ({
  etab,
  formuleObj,
  employes,
  readOnly,
  onCreateEmploye,
  onUpdateEmployeRole,
  onResetEmployePin,
  onToggleEmployeActif,
  onDeleteEmploye,
  onUpdateEtabConfig,
}) => {
  const {t, roleLabel} = useI18n();
  const [copiedCode, setCopiedCode] = useState(false);
  const [feedback, setFeedback] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [lastCreatedEmp, setLastCreatedEmp] = useState<{
    nom: string;
    role: Employe['role'];
    sexe: SexeType;
    pin: string;
  } | null>(null);

  // New Employee Form
  const existingPins = useMemo(() => employes.map((e) => e.pin_code), [employes]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [nom, setNom] = useState('');
  const [telephone, setTelephone] = useState('');
  const [sexe, setSexe] = useState<SexeType>('homme');
  const [role, setRole] = useState<Employe['role']>('serveur');
  const [draftPin, setDraftPin] = useState(() => generateUniquePin(employes.map((e) => e.pin_code)));
  const [creating, setCreating] = useState(false);

  // Row Actions
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Tables & Delivery zones config
  const [nbTablesDraft, setNbTablesDraft] = useState(etab.nb_tables);
  const [zonesDraft, setZonesDraft] = useState<ZoneLivraison[]>(etab.zones_livraison || []);
  const [newQuartier, setNewQuartier] = useState('');
  const [newFrais, setNewFrais] = useState(500);
  const [savingZones, setSavingZones] = useState(false);

  useEffect(() => {
    setNbTablesDraft(etab.nb_tables);
  }, [etab.nb_tables]);

  useEffect(() => {
    setZonesDraft(etab.zones_livraison || []);
  }, [etab.zones_livraison]);

  const activeCount = employes.filter((e) => e.actif).length;
  const teamMembers = useMemo(() => employes.filter((e) => e.role !== 'patron'), [employes]);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(etab.code_etablissement);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = etab.code_etablissement;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2200);
  };

  const openCreateModal = () => {
    setDraftPin(generateUniquePin(existingPins));
    setNom('');
    setTelephone('');
    setSexe('homme');
    setRole('serveur');
    setShowCreateForm(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (!nom.trim()) {
      setFeedback({type: 'err', text: 'Veuillez saisir le nom complet de l’employé.'});
      return;
    }
    const autoPin = /^\d{4}$/.test(draftPin) ? draftPin : generateUniquePin(existingPins);
    setCreating(true);
    const res = await onCreateEmploye({
      etablissement_id: etab.id,
      nom: nom.trim(),
      telephone: telephone.trim() || null,
      email: null,
      role,
      sexe,
      pin_code: autoPin,
    });
    setCreating(false);

    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Erreur lors de la création de l’employé'});
      return;
    }

    setLastCreatedEmp({nom: nom.trim(), role, sexe, pin: autoPin});
    setFeedback({
      type: 'ok',
      text: `Employé « ${nom.trim()} » créé (${roleLabel(role, sexe)}) · Code PIN : ${autoPin}`,
    });
    setShowCreateForm(false);
    setNom('');
    setTelephone('');
    setDraftPin(generateUniquePin([...existingPins, autoPin]));
  };

  const handleRoleChange = async (emp: Employe, nextRole: Employe['role']) => {
    if (readOnly || emp.role === nextRole) return;
    setBusyId(emp.id);
    const res = await onUpdateEmployeRole(emp, nextRole);
    setBusyId(null);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Impossible de modifier le rôle'});
      return;
    }
    setFeedback({
      type: 'ok',
      text: `Rôle de ${emp.nom} modifié : ${roleLabel(nextRole, emp.sexe)}.`,
    });
  };

  const handleResetPin = async (emp: Employe) => {
    if (readOnly) return;
    const newPin = generateUniquePin(existingPins.filter((p) => p !== emp.pin_code));
    setBusyId(emp.id);
    const res = await onResetEmployePin(emp, newPin);
    setBusyId(null);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Impossible de réinitialiser le PIN'});
      return;
    }
    setFeedback({
      type: 'ok',
      text: `Nouveau PIN pour ${emp.nom} : ${newPin} (opérationnel immédiatement).`,
    });
  };

  const handleToggleActif = async (emp: Employe) => {
    if (readOnly) return;
    setBusyId(emp.id);
    const res = await onToggleEmployeActif(emp);
    setBusyId(null);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Impossible de modifier le statut'});
      return;
    }
    setFeedback({
      type: 'ok',
      text: `${emp.nom} est maintenant ${emp.actif ? 'désactivé(e)' : 'réactivé(e)'}.`,
    });
  };

  const handleDelete = async (emp: Employe) => {
    if (readOnly) return;
    setBusyId(emp.id);
    const res = await onDeleteEmploye(emp);
    setBusyId(null);
    setConfirmDeleteId(null);
    if (!res.ok) {
      setFeedback({type: 'err', text: res.error || 'Impossible de supprimer l’employé'});
      return;
    }
    setFeedback({type: 'ok', text: `Employé « ${emp.nom} » supprimé.`});
  };

  return (
    <div className="space-y-6 w-full max-w-full min-w-0">
      {/* Haut de page responsive : 1 ligne sur ordinateur, colonne sur téléphone */}
      <div className="rounded-2xl border border-stone-200 bg-white p-4 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[#161614]">
              {t('teamConfigTitle')}
            </h1>
            <p className="text-xs sm:text-sm text-stone-500 mt-0.5">
              Gérez vos employés, leurs rôles, leurs codes PIN à 4 chiffres et les paramètres de{' '}
              <strong>{etab.nom}</strong>.
            </p>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center gap-3 shrink-0 w-full lg:w-auto">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 w-full lg:w-auto">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-emerald-900 uppercase tracking-wide">
                  {t('etabCodeLabel')}
                </p>
                <p dir="ltr" className="font-mono text-base sm:text-lg font-extrabold text-[#0E8A55] tracking-wider">
                  {etab.code_etablissement}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCopyCode}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white border border-emerald-300 px-4 py-2.5 text-xs sm:text-sm font-bold text-emerald-900 hover:bg-emerald-100 min-h-[44px] shrink-0"
              >
                {copiedCode ? <Check className="w-4 h-4 text-[#0E8A55]" /> : <Copy className="w-4 h-4" />}
                <span>{copiedCode ? t('copiedBtn') : t('copyBtn')}</span>
              </button>
            </div>

            {!readOnly && (
              <button
                type="button"
                disabled={activeCount >= formuleObj.max_employes}
                onClick={openCreateModal}
                className="w-full lg:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-5 py-3 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px] shrink-0 whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4 shrink-0" />
                <span>{t('createEmployeeBtn')}</span>
              </button>
            )}
          </div>
        </div>

        <p className="text-xs text-stone-600 bg-[#FAF9F6] border border-stone-200 rounded-xl px-4 py-2.5 leading-relaxed">
          Connexion employé (sans e-mail) : donnez le code{' '}
          <strong className="font-mono text-[#161614]">{etab.code_etablissement}</strong> et le{' '}
          <strong>code PIN à 4 chiffres</strong> généré ci-dessous à chaque membre de votre équipe.
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          <span className="min-w-0 break-words">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="underline shrink-0 min-h-[36px] px-2"
          >
            Fermer
          </button>
        </div>
      )}

      {lastCreatedEmp && (
        <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-900">
              Nouvel employé prêt à se connecter
            </p>
            <p className="text-sm font-bold text-[#161614] break-words">
              {lastCreatedEmp.nom} · {roleLabel(lastCreatedEmp.role, lastCreatedEmp.sexe)}
            </p>
            <p className="text-xs text-stone-700">
              Code Établissement :{' '}
              <strong className="font-mono text-[#0E8A55]">{etab.code_etablissement}</strong> · Code PIN :{' '}
              <strong className="font-mono text-base text-[#0E8A55]">{lastCreatedEmp.pin}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setLastCreatedEmp(null)}
            className="w-full sm:w-auto rounded-xl border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 min-h-[44px] shrink-0"
          >
            OK
          </button>
        </div>
      )}

      {/* Liste des employés — Pleine largeur : Cartes sur téléphone/tablette, Table complète sans scroll horizontal sur ordinateur */}
      <section className="space-y-3 w-full min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-[#161614] flex items-center gap-2">
            <Users className="w-5 h-5 text-[#0E8A55] shrink-0" />
            <span>
              Liste des employés ({activeCount} actifs / {formuleObj.max_employes} max)
            </span>
          </h2>
        </div>

        {teamMembers.length === 0 ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center space-y-3">
            <Users className="w-8 h-8 text-stone-400 mx-auto" />
            <p className="font-display text-base font-bold text-[#161614]">
              Aucun employé enregistré pour l’instant
            </p>
            <p className="text-xs text-stone-500">
              Cliquez sur « Créer un employé » pour générer automatiquement son code PIN à 4 chiffres.
            </p>
            {!readOnly && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-5 py-3 text-sm font-bold text-white min-h-[48px]"
              >
                <UserPlus className="w-4 h-4" />
                Créer mon premier employé
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Vue Cartes (Téléphone & Tablette < lg) */}
            <div className="lg:hidden space-y-3">
              {teamMembers.map((emp) => {
                const isConfirmDelete = confirmDeleteId === emp.id;
                const isBusy = busyId === emp.id;
                return (
                  <div
                    key={emp.id}
                    className={`rounded-2xl border border-stone-200 bg-white p-4 space-y-3.5 ${
                      !emp.actif ? 'bg-red-50/40 border-red-200' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p
                          className={`font-display font-bold text-base break-words ${
                            emp.actif ? 'text-[#161614]' : 'text-stone-400 line-through'
                          }`}
                        >
                          {emp.nom}
                        </p>
                        <p className="text-xs text-stone-500 mt-0.5 break-words">
                          {emp.telephone || 'Sans téléphone'}
                        </p>
                      </div>
                      <span
                        className={`rounded-md px-2.5 py-1 text-xs font-bold shrink-0 ${
                          emp.actif
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {emp.actif ? 'Actif' : 'Désactivé'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-[#FAF9F6] border border-stone-200 p-3">
                      <div>
                        <p className="text-[11px] font-semibold text-stone-500 mb-1">Rôle</p>
                        {!readOnly ? (
                          <select
                            disabled={isBusy}
                            value={emp.role}
                            onChange={(e) => handleRoleChange(emp, e.target.value as Employe['role'])}
                            aria-label={`Modifier le rôle de ${emp.nom}`}
                            className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-[#161614] min-h-[44px]"
                          >
                            {EMPLOYE_CREABLE_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {roleLabel(r, emp.sexe)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <p className="text-xs font-bold text-[#161614]">{roleLabel(emp.role, emp.sexe)}</p>
                        )}
                      </div>

                      <div className="flex flex-col justify-center">
                        <p className="text-[11px] font-semibold text-stone-500 mb-1">Code PIN</p>
                        <div className="inline-flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 min-h-[44px]">
                          <KeyRound className="w-4 h-4 text-[#0E8A55] shrink-0" />
                          <span className="font-mono text-sm font-extrabold text-[#161614] tracking-wider">
                            {emp.pin_code}
                          </span>
                        </div>
                      </div>
                    </div>

                    {!readOnly && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleResetPin(emp)}
                          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isBusy ? 'animate-spin' : ''}`} />
                          <span>Réinitialiser PIN</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleToggleActif(emp)}
                          className={`w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold min-h-[44px] ${
                            emp.actif
                              ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                              : 'bg-[#0E8A55] text-white hover:bg-[#0B7145]'
                          }`}
                        >
                          {emp.actif ? (
                            <>
                              <Ban className="w-3.5 h-3.5 shrink-0" />
                              <span>Désactiver</span>
                            </>
                          ) : (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>Réactiver</span>
                            </>
                          )}
                        </button>

                        {isConfirmDelete ? (
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDelete(emp)}
                              className="rounded-xl bg-red-600 px-3 py-2.5 text-xs font-bold text-white min-h-[44px]"
                            >
                              Confirmer
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-stone-700 min-h-[44px]"
                            >
                              Annuler
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(emp.id)}
                            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700 hover:bg-red-100 min-h-[44px]"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Supprimer</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Vue Table Pleine Largeur sur Ordinateur (lg+, zéro défilement horizontal) */}
            <div className="hidden lg:block rounded-2xl border border-stone-200 bg-white w-full">
              <table className="w-full table-auto text-left text-sm">
                <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                  <tr>
                    <th className="px-4 py-3.5">Nom</th>
                    <th className="px-3 py-3.5">Téléphone</th>
                    <th className="px-3 py-3.5">Rôle</th>
                    <th className="px-3 py-3.5">PIN</th>
                    <th className="px-3 py-3.5">Statut</th>
                    <th className="px-4 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {teamMembers.map((emp) => {
                    const isConfirmDelete = confirmDeleteId === emp.id;
                    const isBusy = busyId === emp.id;
                    return (
                      <tr key={emp.id} className={!emp.actif ? 'bg-red-50/40' : 'hover:bg-stone-50/60'}>
                        <td className="px-4 py-3.5 align-middle">
                          <span
                            className={`font-semibold text-sm ${
                              emp.actif ? 'text-[#161614]' : 'text-stone-400 line-through'
                            }`}
                          >
                            {emp.nom}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 align-middle text-xs text-stone-600 whitespace-nowrap">
                          {emp.telephone || '—'}
                        </td>
                        <td className="px-3 py-3.5 align-middle">
                          {!readOnly ? (
                            <select
                              disabled={isBusy}
                              value={emp.role}
                              onChange={(e) => handleRoleChange(emp, e.target.value as Employe['role'])}
                              aria-label={`Modifier le rôle de ${emp.nom}`}
                              className="w-full max-w-[170px] rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs font-semibold text-[#161614] min-h-[40px]"
                            >
                              {EMPLOYE_CREABLE_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {roleLabel(r, emp.sexe)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-xs font-semibold text-stone-700">
                              {roleLabel(emp.role, emp.sexe)}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3.5 align-middle whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-[#FAF9F6] px-2.5 py-1.5 font-mono text-xs font-extrabold text-[#161614]">
                            <KeyRound className="w-3.5 h-3.5 text-[#0E8A55]" />
                            {emp.pin_code}
                          </span>
                        </td>
                        <td className="px-3 py-3.5 align-middle whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-md px-2.5 py-1 text-xs font-bold ${
                              emp.actif
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {emp.actif ? 'Actif' : 'Désactivé'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 align-middle">
                          {!readOnly && (
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleResetPin(emp)}
                                className="inline-flex items-center gap-1 rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[40px] whitespace-nowrap"
                              >
                                <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                                <span>Réinitialiser PIN</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleActif(emp)}
                                className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-2 text-xs font-semibold min-h-[40px] whitespace-nowrap ${
                                  emp.actif
                                    ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                    : 'bg-[#0E8A55] text-white hover:bg-[#0B7145]'
                                }`}
                              >
                                {emp.actif ? (
                                  <>
                                    <Ban className="w-3.5 h-3.5" />
                                    <span>Désactiver</span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Réactiver</span>
                                  </>
                                )}
                              </button>

                              {isConfirmDelete ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleDelete(emp)}
                                    className="rounded-xl bg-red-600 px-2.5 py-2 text-xs font-bold text-white min-h-[40px] whitespace-nowrap"
                                  >
                                    Confirmer
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded-xl border border-stone-300 bg-white px-2.5 py-2 text-xs font-semibold text-stone-700 min-h-[40px] whitespace-nowrap"
                                  >
                                    Annuler
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(emp.id)}
                                  className="inline-flex items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100 min-h-[40px] whitespace-nowrap"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Supprimer</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Paramètres Tables & Zones de livraison en dessous (2 colonnes sur tablette/ordi, 1 sur mobile) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
          <h3 className="font-display text-base font-bold text-[#161614]">
            Nombre de Tables ({formuleObj.max_tables ? `max ${formuleObj.max_tables}` : 'Illimité'})
          </h3>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="number"
              min={1}
              max={formuleObj.max_tables || 200}
              value={nbTablesDraft}
              onChange={(e) => setNbTablesDraft(Number(e.target.value))}
              className="flex-1 rounded-xl border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
            />
            <button
              type="button"
              disabled={readOnly}
              onClick={async () => {
                const res = await onUpdateEtabConfig({nb_tables: nbTablesDraft});
                setFeedback({
                  type: res.ok ? 'ok' : 'err',
                  text: res.ok ? 'Nombre de tables mis à jour.' : res.error || 'Erreur',
                });
              }}
              className="rounded-xl bg-[#161614] px-4 py-2 text-xs font-semibold text-white min-h-[44px]"
            >
              Enregistrer
            </button>
          </div>
        </div>

        {etab.formule !== 'bar' && (
          <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
            <h3 className="font-display text-base font-bold text-[#161614]">
              Frais de livraison par quartier
            </h3>
            <div className="space-y-1.5 text-xs">
              {zonesDraft.map((z, idx) => (
                <div
                  key={`${z.quartier}-${idx}`}
                  className="flex items-center justify-between gap-2 bg-[#FAF9F6] rounded-lg px-3 py-2"
                >
                  <span className="font-medium break-words min-w-0">{z.quartier}</span>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono font-bold tabular-nums">{formatFCFA(z.frais)}</span>
                    <button
                      type="button"
                      disabled={readOnly || savingZones}
                      onClick={async () => {
                        const nextZones = zonesDraft.filter((_, i) => i !== idx);
                        setZonesDraft(nextZones);
                        setSavingZones(true);
                        const res = await onUpdateEtabConfig({zones_livraison: nextZones});
                        setSavingZones(false);
                        setFeedback({
                          type: res.ok ? 'ok' : 'err',
                          text: res.ok ? `Quartier « ${z.quartier} » supprimé.` : res.error || 'Erreur',
                        });
                      }}
                      className="text-red-600 hover:underline min-h-[32px] disabled:opacity-50"
                    >
                      Suppr.
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              <input
                type="text"
                value={newQuartier}
                onChange={(e) => setNewQuartier(e.target.value)}
                placeholder="Quartier"
                className="sm:col-span-3 rounded-xl border border-stone-300 px-3 py-2 text-xs min-h-[44px]"
              />
              <input
                type="number"
                value={newFrais}
                onChange={(e) => setNewFrais(Number(e.target.value))}
                placeholder="Frais"
                className="sm:col-span-2 rounded-xl border border-stone-300 px-3 py-2 text-xs font-mono min-h-[44px]"
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                disabled={readOnly || savingZones}
                onClick={async () => {
                  const cleanQ = newQuartier.trim();
                  if (!cleanQ) return;
                  const cleanFrais = Math.max(0, Number(newFrais) || 0);
                  const existsIdx = zonesDraft.findIndex(
                    (z) => z.quartier.trim().toLowerCase() === cleanQ.toLowerCase()
                  );
                  const nextZones =
                    existsIdx >= 0
                      ? zonesDraft.map((z, i) => (i === existsIdx ? {quartier: cleanQ, frais: cleanFrais} : z))
                      : [...zonesDraft, {quartier: cleanQ, frais: cleanFrais}];
                  setZonesDraft(nextZones);
                  setNewQuartier('');
                  setSavingZones(true);
                  const res = await onUpdateEtabConfig({zones_livraison: nextZones});
                  setSavingZones(false);
                  setFeedback({
                    type: res.ok ? 'ok' : 'err',
                    text: res.ok
                      ? `Quartier « ${cleanQ} » enregistré et ajouté à Livraisons.`
                      : res.error || 'Erreur enregistrement quartier',
                  });
                }}
                className="flex-1 rounded-xl border border-stone-300 py-2 px-3 text-xs font-semibold min-h-[44px] disabled:opacity-50"
              >
                + Ajouter quartier
              </button>
              <button
                type="button"
                disabled={readOnly || savingZones}
                onClick={async () => {
                  const cleanQ = newQuartier.trim();
                  let nextZones = zonesDraft;
                  if (cleanQ) {
                    const cleanFrais = Math.max(0, Number(newFrais) || 0);
                    const existsIdx = zonesDraft.findIndex(
                      (z) => z.quartier.trim().toLowerCase() === cleanQ.toLowerCase()
                    );
                    nextZones =
                      existsIdx >= 0
                        ? zonesDraft.map((z, i) => (i === existsIdx ? {quartier: cleanQ, frais: cleanFrais} : z))
                        : [...zonesDraft, {quartier: cleanQ, frais: cleanFrais}];
                    setZonesDraft(nextZones);
                    setNewQuartier('');
                  }
                  setSavingZones(true);
                  const res = await onUpdateEtabConfig({zones_livraison: nextZones});
                  setSavingZones(false);
                  setFeedback({
                    type: res.ok ? 'ok' : 'err',
                    text: res.ok ? 'Zones de livraison enregistrées.' : res.error || 'Erreur',
                  });
                }}
                className="rounded-xl bg-[#0E8A55] px-4 py-2 text-xs font-bold text-white min-h-[44px] disabled:opacity-50"
              >
                Sauver
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal Création Employé responsive : 2 colonnes sur ordinateur (md+), 1 colonne sur téléphone */}
      {showCreateForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-2xl rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5 shadow-xl my-8"
          >
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <h3 className="font-display text-lg font-bold text-[#161614]">Créer un employé</h3>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-stone-100"
                aria-label="Fermer"
              >
                <X className="w-5 h-5 text-stone-500" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom complet *</label>
                <input
                  type="text"
                  required
                  value={nom}
                  onChange={(e) => setNom(e.target.value)}
                  placeholder="Ex : Akossiwa Togo"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm min-h-[48px]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Téléphone</label>
                <input
                  type="tel"
                  value={telephone}
                  onChange={(e) => setTelephone(e.target.value)}
                  placeholder="+228 90 00 00 00"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm min-h-[48px]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Sexe (accord automatique)</label>
                <div className="flex items-center gap-4 rounded-xl border border-stone-300 bg-[#FAF9F6] px-3.5 min-h-[48px]">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#161614] cursor-pointer">
                    <input
                      type="radio"
                      name="emp-sexe"
                      value="homme"
                      checked={sexe === 'homme'}
                      onChange={() => setSexe('homme')}
                      className="accent-[#0E8A55]"
                    />
                    <span>Homme</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#161614] cursor-pointer">
                    <input
                      type="radio"
                      name="emp-sexe"
                      value="femme"
                      checked={sexe === 'femme'}
                      onChange={() => setSexe('femme')}
                      className="accent-[#0E8A55]"
                    />
                    <span>Femme</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Rôle *</label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as Employe['role'])}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm min-h-[48px]"
                >
                  {EMPLOYE_CREABLE_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r, sexe)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-emerald-900">
                    Code PIN auto (4 chiffres)
                  </p>
                  <p className="font-mono text-xl font-extrabold text-[#0E8A55] tracking-[0.25em] mt-0.5">
                    {draftPin}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDraftPin(generateUniquePin(existingPins))}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 min-h-[44px] shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Nouveau PIN</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="w-full sm:w-auto rounded-xl border border-stone-300 px-5 py-3 text-sm font-semibold text-stone-700 hover:bg-stone-50 min-h-[48px]"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={creating}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-6 py-3 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-60 min-h-[48px]"
              >
                <UserPlus className="w-4 h-4" />
                <span>{creating ? 'Création en cours...' : 'Créer l’employé et activer son PIN'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
