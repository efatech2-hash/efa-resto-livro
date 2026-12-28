import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  KeyRound,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  TrendingUp,
} from 'lucide-react';
import QRCode from 'qrcode';
import {supabase} from '../lib/supabase';
import {
  formatDateTime,
  formatFCFA,
  formatFormuleName,
  formatPaymentMode,
  TOGO_PAYMENT_MODES,
  type Abonnement,
  type CycleAbonnement,
  type Etablissement,
  type Formule,
  type FormuleId,
  type ModePaiement,
} from '../types/efa';
import {
  beginSuperAdminTotpEnroll,
  buildRecoveryCodesText,
  confirmSuperAdminTotpEnroll,
  fetchRecoveryCodesStatus,
  fetchSuperAdminSecurityLogs,
  formatSaAuditDuration,
  formatSaAuditIp,
  generateSuperAdminRecoveryCodes,
  getSaAuditActionLabel,
  readStoredSaMfaToken,
  type SaSecurityLogRow,
} from '../utils/superAdminAuth';

interface SuperAdminDashboardProps {
  formules: Formule[];
  onRefreshFormules: () => Promise<void>;
}

export const SuperAdminDashboard: React.FC<SuperAdminDashboardProps> = ({
  formules,
  onRefreshFormules,
}) => {
  const [etabs, setEtabs] = useState<Etablissement[]>([]);
  const [abonnements, setAbonnements] = useState<Abonnement[]>([]);
  const [securityLogs, setSecurityLogs] = useState<SaSecurityLogRow[]>([]);
  const [logsMigrationMissing, setLogsMigrationMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'actif' | 'essai' | 'impaye'>('all');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [priceDrafts, setPriceDrafts] = useState<Record<string, {mensuel: number; annuel: number}>>({});
  const [savingPriceId, setSavingPriceId] = useState<string | null>(null);

  const [payEtab, setPayEtab] = useState<Etablissement | null>(null);
  const [payFormule, setPayFormule] = useState<FormuleId>('resto');
  const [payCycle, setPayCycle] = useState<CycleAbonnement>('mensuel');
  const [payMode, setPayMode] = useState<Exclude<ModePaiement, 'credit'>>('mix by yas');
  const [payRef, setPayRef] = useState('');
  const [submittingPay, setSubmittingPay] = useState(false);

  // Étape 2 bis : codes de secours Super-Admin (jamais affichés après fermeture du modal)
  const [recoveryStatus, setRecoveryStatus] = useState<{
    remaining: number;
    total: number;
    hasEverGenerated: boolean;
    migrationMissing: boolean;
    loaded: boolean;
  }>({
    remaining: 0,
    total: 8,
    hasEverGenerated: false,
    migrationMissing: false,
    loaded: false,
  });
  const [generatedCodes, setGeneratedCodes] = useState<string[] | null>(null);
  const [codesAcknowledged, setCodesAcknowledged] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [generatingCodes, setGeneratingCodes] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  // Réinitialisation Google Authenticator (uniquement après 2FA vérifiée)
  const [confirmTotpReset, setConfirmTotpReset] = useState(false);
  const [totpResetModal, setTotpResetModal] = useState<{
    qrDataUrl: string;
    secretBase32: string;
  } | null>(null);
  const [totpResetLoading, setTotpResetLoading] = useState(false);
  const [totpResetCode, setTotpResetCode] = useState('');
  const [totpResetConfirming, setTotpResetConfirming] = useState(false);
  const [totpResetError, setTotpResetError] = useState<string | null>(null);
  const [totpResetShowManual, setTotpResetShowManual] = useState(false);
  const [totpResetCopiedKey, setTotpResetCopiedKey] = useState(false);

  const autoGenAttemptedRef = useRef(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const mfaToken = readStoredSaMfaToken();
      const [{data: eData}, {data: aData}, logsRes, recRes] = await Promise.all([
        supabase.from('etablissements').select('*').order('created_at', {ascending: false}),
        supabase.from('abonnements').select('*').order('created_at', {ascending: false}),
        fetchSuperAdminSecurityLogs(50),
        mfaToken ? fetchRecoveryCodesStatus(mfaToken) : Promise.resolve(null),
      ]);
      if (eData) setEtabs(eData as Etablissement[]);
      if (aData) setAbonnements(aData as Abonnement[]);
      setSecurityLogs(logsRes.rows);
      setLogsMigrationMissing(logsRes.migrationMissing);

      if (recRes) {
        if (recRes.migrationMissing) {
          setRecoveryStatus({
            remaining: 0,
            total: 8,
            hasEverGenerated: false,
            migrationMissing: true,
            loaded: true,
          });
        } else if (recRes.ok) {
          setRecoveryStatus({
            remaining: recRes.remaining,
            total: recRes.total,
            hasEverGenerated: recRes.hasEverGenerated,
            migrationMissing: false,
            loaded: true,
          });
          // Première activation 2FA : générer automatiquement 8 codes UNE SEULE FOIS si aucun n'existe encore
          if (!recRes.hasEverGenerated && mfaToken && !autoGenAttemptedRef.current) {
            autoGenAttemptedRef.current = true;
            setGeneratingCodes(true);
            setRecoveryError(null);
            const genRes = await generateSuperAdminRecoveryCodes(mfaToken, false);
            setGeneratingCodes(false);
            if (genRes.ok && genRes.codes) {
              setCopiedCodes(false);
              setCodesAcknowledged(false);
              setGeneratedCodes(genRes.codes);
              setRecoveryStatus({
                remaining: 8,
                total: 8,
                hasEverGenerated: true,
                migrationMissing: false,
                loaded: true,
              });
              const updatedLogs = await fetchSuperAdminSecurityLogs(50);
              setSecurityLogs(updatedLogs.rows);
            } else if (genRes.reason !== 'already_exists' && genRes.error) {
              setRecoveryError(genRes.error);
            }
          }
        } else if (recRes.error) {
          setRecoveryError(recRes.error);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const drafts: Record<string, {mensuel: number; annuel: number}> = {};
    for (const f of formules) {
      drafts[f.id] = {mensuel: f.prix_mensuel, annuel: f.prix_annuel};
    }
    setPriceDrafts(drafts);
  }, [formules]);

  const totalRevenueSaaS = useMemo(
    () =>
      abonnements
        .filter((a) => a.statut === 'PAYE')
        .reduce((sum, a) => sum + (a.montant || 0), 0),
    [abonnements]
  );

  const latestPaymentByEtab = useMemo(() => {
    const map = new Map<string, Abonnement>();
    for (const ab of abonnements) {
      if (!map.has(ab.etablissement_id) && ab.montant > 0) {
        map.set(ab.etablissement_id, ab);
      }
    }
    return map;
  }, [abonnements]);

  const isUnpaidOrExpired = (e: Etablissement) => {
    if (e.est_bloque || e.statut_abonnement === 'bloque' || e.statut_abonnement === 'expire') return true;
    const now = Date.now();
    if (e.statut_abonnement === 'essai') return new Date(e.essai_fin).getTime() < now;
    if (e.statut_abonnement === 'actif' && e.abonnement_fin) return new Date(e.abonnement_fin).getTime() < now;
    return false;
  };

  const filteredEtabs = useMemo(() => {
    return etabs.filter((e) => {
      const matchesSearch =
        e.nom.toLowerCase().includes(search.toLowerCase()) ||
        e.code_etablissement.toLowerCase().includes(search.toLowerCase()) ||
        (e.ville || '').toLowerCase().includes(search.toLowerCase());
      if (!matchesSearch) return false;
      if (statusFilter === 'actif') return e.statut_abonnement === 'actif' && !isUnpaidOrExpired(e);
      if (statusFilter === 'essai') return e.statut_abonnement === 'essai' && !isUnpaidOrExpired(e);
      if (statusFilter === 'impaye') return isUnpaidOrExpired(e);
      return true;
    });
  }, [etabs, search, statusFilter]);

  const handleToggleBlock = async (etab: Etablissement) => {
    const nextBlock = !etab.est_bloque;
    const nextStatus = nextBlock ? 'bloque' : etab.abonnement_fin ? 'actif' : 'essai';

    const {error} = await supabase
      .from('etablissements')
      .update({est_bloque: nextBlock, statut_abonnement: nextStatus})
      .eq('id', etab.id);

    if (error) {
      setFeedback(`Erreur : ${error.message}`);
      return;
    }
    setFeedback(`${etab.nom} est maintenant ${nextBlock ? 'bloqué (lecture seule)' : 'activé'}.`);
    await loadAll();
  };

  const handleSaveFormulePrice = async (f: Formule) => {
    const draft = priceDrafts[f.id];
    if (!draft) return;
    setSavingPriceId(f.id);
    const {error} = await supabase
      .from('formules')
      .update({
        prix_mensuel: Math.max(0, Number(draft.mensuel)),
        prix_annuel: Math.max(0, Number(draft.annuel)),
        updated_at: new Date().toISOString(),
      })
      .eq('id', f.id);
    setSavingPriceId(null);
    if (error) {
      setFeedback(`Erreur tarif : ${error.message}`);
      return;
    }
    setFeedback(`Tarifs de ${formatFormuleName(f.nom)} mis à jour avec succès.`);
    await onRefreshFormules();
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payEtab) return;
    setSubmittingPay(true);
    const fObj = formules.find((f) => f.id === payFormule);
    const montant = payCycle === 'mensuel' ? fObj?.prix_mensuel || 0 : fObj?.prix_annuel || 0;
    const start = new Date();
    const end = new Date(start);
    end.setDate(end.getDate() + (payCycle === 'mensuel' ? 30 : 365));

    const {error} = await supabase.from('abonnements').insert({
      etablissement_id: payEtab.id,
      formule: payFormule,
      cycle: payCycle,
      montant,
      mode_paiement: payMode,
      reference_transaction: payRef.trim() || `SA-${Date.now().toString().slice(-6)}`,
      statut: 'PAYE',
      periode_debut: start.toISOString(),
      periode_fin: end.toISOString(),
    });
    setSubmittingPay(false);
    if (error) {
      setFeedback(`Erreur paiement : ${error.message}`);
      return;
    }
    setFeedback(`Paiement enregistré et ${payEtab.nom} activé sur les Formules ${payFormule.toUpperCase()}.`);
    setPayEtab(null);
    setPayRef('');
    await loadAll();
  };

  const handleGenerateRecoveryCodes = async (isRegeneration: boolean) => {
    const mfaToken = readStoredSaMfaToken();
    if (!mfaToken) {
      setRecoveryError('Session 2FA expirée. Veuillez vous reconnecter.');
      return;
    }
    setGeneratingCodes(true);
    setRecoveryError(null);
    try {
      const res = await generateSuperAdminRecoveryCodes(mfaToken, isRegeneration);
      if (!res.ok || !res.codes) {
        setRecoveryError(res.error || 'Impossible de générer les codes de secours.');
        return;
      }
      setConfirmRegen(false);
      setCopiedCodes(false);
      setCodesAcknowledged(false);
      setGeneratedCodes(res.codes);
      setRecoveryStatus({
        remaining: 8,
        total: 8,
        hasEverGenerated: true,
        migrationMissing: false,
        loaded: true,
      });
      const updatedLogs = await fetchSuperAdminSecurityLogs(50);
      setSecurityLogs(updatedLogs.rows);
    } finally {
      setGeneratingCodes(false);
    }
  };

  const handleCopyCodes = async () => {
    if (!generatedCodes) return;
    const text = buildRecoveryCodesText(generatedCodes);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCodes(true);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedCodes(true);
    }
    window.setTimeout(() => setCopiedCodes(false), 2500);
  };

  const handleDownloadCodes = () => {
    if (!generatedCodes) return;
    const text = buildRecoveryCodesText(generatedCodes);
    const blob = new Blob([text], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'efa-codes-secours-super-admin.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrintCodes = () => {
    if (!generatedCodes) return;
    let printRoot = document.getElementById('efa-print-root');
    if (!printRoot) {
      printRoot = document.createElement('div');
      printRoot.id = 'efa-print-root';
      document.body.appendChild(printRoot);
    }
    while (printRoot.firstChild) {
      printRoot.removeChild(printRoot.firstChild);
    }
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.fontFamily = '"JetBrains Mono", ui-monospace, monospace';
    pre.style.fontSize = '12px';
    pre.style.lineHeight = '1.6';
    pre.textContent = buildRecoveryCodesText(generatedCodes);
    printRoot.appendChild(pre);

    const cleanup = () => {
      document.body.classList.remove('printing-ticket');
      if (printRoot) {
        while (printRoot.firstChild) {
          printRoot.removeChild(printRoot.firstChild);
        }
      }
      window.removeEventListener('afterprint', cleanup);
    };

    document.body.classList.add('printing-ticket');
    window.addEventListener('afterprint', cleanup);
    window.print();
    window.setTimeout(cleanup, 1500);
  };

  const handleCloseCodesModal = async () => {
    if (!codesAcknowledged) return;
    // Effacer immédiatement les codes en clair de la mémoire UI
    setGeneratedCodes(null);
    setCodesAcknowledged(false);
    setCopiedCodes(false);
    const mfaToken = readStoredSaMfaToken();
    if (mfaToken) {
      const recRes = await fetchRecoveryCodesStatus(mfaToken);
      if (recRes.ok) {
        setRecoveryStatus({
          remaining: recRes.remaining,
          total: recRes.total,
          hasEverGenerated: recRes.hasEverGenerated,
          migrationMissing: false,
          loaded: true,
        });
      }
    }
  };

  const renderStatusLabel = (etab: Etablissement, unpaid: boolean) => {
    if (etab.est_bloque) return <span className="text-red-700 font-bold">Bloqué (Lecture seule)</span>;
    if (unpaid) return <span className="text-amber-700 font-bold">Expiré / Non payé</span>;
    if (etab.statut_abonnement === 'actif') return <span className="text-emerald-800 font-bold">Payé · Actif</span>;
    return <span className="text-blue-700 font-bold">Essai gratuit 7j</span>;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <img
            src="/pwa-192x192.png"
            alt="Logo EFA RESTO-LIVRO"
            className="w-12 h-12 rounded-full object-contain border border-stone-200 bg-white shrink-0"
          />
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-[#161614]">
              Console Super-Admin EFA RESTO-LIVRO
            </h1>
            <p className="text-xs sm:text-sm text-stone-500">
              Supervision de tous les établissements, abonnements, blocages et tarification SaaS.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[48px]"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Actualiser
        </button>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900 flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-xs underline shrink-0 min-h-[40px] px-2">
            Fermer
          </button>
        </div>
      )}

      {/* KPI Row: 1 col phone, 2 cols tablet, 4 cols desktop */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>Revenu Total SaaS</span>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-[#161614] tabular-nums">
            {formatFCFA(totalRevenueSaaS)}
          </p>
          <p className="mt-1 text-xs text-stone-500 tabular-nums">
            {abonnements.filter((a) => a.montant > 0 && a.statut === 'PAYE').length} encaissement(s) validé(s)
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>Établissements inscrits</span>
            <Building2 className="w-4 h-4 text-stone-700" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-[#161614] tabular-nums">{etabs.length}</p>
          <p className="mt-1 text-xs text-stone-500 tabular-nums">
            {etabs.filter((e) => e.formule === 'premium').length} Premium ·{' '}
            {etabs.filter((e) => e.formule === 'resto').length} Resto ·{' '}
            {etabs.filter((e) => e.formule === 'bar').length} Bar
          </p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>Comptes à jour (Payés / Essai)</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-emerald-800 tabular-nums">
            {etabs.filter((e) => !isUnpaidOrExpired(e)).length}
          </p>
          <p className="mt-1 text-xs text-stone-500">Accès complet lecture & écriture</p>
        </div>

        <div className="rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs font-medium text-stone-500">
            <span>Impayés / Expirés / Bloqués</span>
            <ShieldCheck className="w-4 h-4 text-red-600" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-red-700 tabular-nums">
            {etabs.filter((e) => isUnpaidOrExpired(e)).length}
          </p>
          <p className="mt-1 text-xs text-stone-500">Restreints en lecture seule</p>
        </div>
      </div>

      {/* Pricing Editor: 1 col phone, 2 cols tablet, 3 cols desktop */}
      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="font-display text-lg font-bold text-[#161614]">
          Tarifs des Formules SaaS (modifiables en direct)
        </h2>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {formules.map((f) => {
            const draft = priceDrafts[f.id] || {mensuel: f.prix_mensuel, annuel: f.prix_annuel};
            return (
              <div key={f.id} className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-display font-bold text-sm text-[#161614]">{formatFormuleName(f.nom)}</span>
                  <span className="text-xs font-mono text-stone-500 uppercase">{f.id}</span>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-stone-600 mb-1">Prix Mensuel (F)</label>
                    <input
                      type="number"
                      value={draft.mensuel}
                      onChange={(e) =>
                        setPriceDrafts((prev) => ({
                          ...prev,
                          [f.id]: {...draft, mensuel: Number(e.target.value)},
                        }))
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums min-h-[44px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-stone-600 mb-1">Prix Annuel (F)</label>
                    <input
                      type="number"
                      value={draft.annuel}
                      onChange={(e) =>
                        setPriceDrafts((prev) => ({
                          ...prev,
                          [f.id]: {...draft, annuel: Number(e.target.value)},
                        }))
                      }
                      className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-mono text-sm tabular-nums min-h-[44px]"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSaveFormulePrice(f)}
                  disabled={savingPriceId === f.id}
                  className="w-full rounded-xl bg-[#161614] py-2.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-60 min-h-[48px]"
                >
                  {savingPriceId === f.id ? 'Enregistrement...' : 'Mettre à jour ce tarif'}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Establishments Section */}
      <section className="rounded-xl border border-stone-200 bg-white overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <h2 className="font-display text-lg font-bold text-[#161614]">
            Tous les établissements ({filteredEtabs.length})
          </h2>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="relative w-full sm:w-56">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Rechercher nom, code, ville..."
                className="w-full rounded-xl border border-stone-300 pl-9 pr-3 py-2.5 text-xs focus:border-emerald-700 focus:outline-none min-h-[44px]"
              />
            </div>
            <div className="grid grid-cols-2 sm:flex items-center gap-1 rounded-xl bg-stone-100 p-1">
              {(
                [
                  {id: 'all', label: 'Tous'},
                  {id: 'actif', label: 'Payés'},
                  {id: 'essai', label: 'Essai 7j'},
                  {id: 'impaye', label: 'Impayés'},
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setStatusFilter(item.id)}
                  className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap min-h-[40px] ${
                    statusFilter === item.id ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Mobile Cards View (< md) */}
        <div className="md:hidden divide-y divide-stone-100">
          {filteredEtabs.length === 0 ? (
            <div className="p-8 text-center text-sm text-stone-500">
              Aucun établissement trouvé pour ce filtre.
            </div>
          ) : (
            filteredEtabs.map((etab) => {
              const unpaid = isUnpaidOrExpired(etab);
              const lastPay = latestPaymentByEtab.get(etab.id);
              return (
                <div key={etab.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-bold text-base text-[#161614]">{etab.nom}</h3>
                      <p className="text-xs text-stone-500">
                        {etab.ville || '—'} · <span className="font-mono">{etab.code_etablissement}</span>
                      </p>
                    </div>
                    <div className="text-xs text-right">{renderStatusLabel(etab, unpaid)}</div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs bg-[#FAF9F6] rounded-xl p-3">
                    <div>
                      <span className="text-stone-500 block">Formules</span>
                      <strong className="uppercase">{etab.formule} · {etab.cycle_abonnement}</strong>
                    </div>
                    <div>
                      <span className="text-stone-500 block">Dernier paiement</span>
                      <strong className="font-mono tabular-nums">
                        {lastPay ? `${formatFCFA(lastPay.montant)}` : 'Essai gratuit'}
                      </strong>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPayEtab(etab);
                        setPayFormule(etab.formule);
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-stone-800 min-h-[48px]"
                    >
                      <CreditCard className="w-4 h-4" />
                      Encaisser
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleBlock(etab)}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-bold text-white min-h-[48px] ${
                        etab.est_bloque ? 'bg-[#0E8A55]' : 'bg-red-600'
                      }`}
                    >
                      {etab.est_bloque ? <CheckCircle2 className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
                      {etab.est_bloque ? 'Activer' : 'Bloquer'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Tablet & Desktop Table View (>= md) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
              <tr>
                <th className="px-4 py-3">Établissement</th>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Formules</th>
                <th className="px-4 py-3">Statut paiement</th>
                <th className="px-4 py-3">Échéance</th>
                <th className="px-4 py-3 text-right">Dernier paiement</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {filteredEtabs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-stone-500">
                    Aucun établissement trouvé pour ce filtre.
                  </td>
                </tr>
              ) : (
                filteredEtabs.map((etab) => {
                  const unpaid = isUnpaidOrExpired(etab);
                  const lastPay = latestPaymentByEtab.get(etab.id);
                  return (
                    <tr key={etab.id} className="hover:bg-stone-50/60">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#161614]">{etab.nom}</div>
                        <div className="text-xs text-stone-500">
                          {etab.ville || '—'} · {etab.telephone || 'Sans tél'}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-stone-700">
                        {etab.code_etablissement}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold uppercase text-stone-800">
                        {etab.formule} · {etab.cycle_abonnement}
                      </td>
                      <td className="px-4 py-3 text-xs">{renderStatusLabel(etab, unpaid)}</td>
                      <td className="px-4 py-3 font-mono text-xs text-stone-600 tabular-nums">
                        {etab.statut_abonnement === 'actif' && etab.abonnement_fin
                          ? formatDateTime(etab.abonnement_fin)
                          : formatDateTime(etab.essai_fin)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                        {lastPay ? `${formatFCFA(lastPay.montant)} (${formatPaymentMode(lastPay.mode_paiement)})` : 'Essai gratuit'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setPayEtab(etab);
                              setPayFormule(etab.formule);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            Encaisser
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleBlock(etab)}
                            className={`inline-flex items-center gap-1 rounded-lg px-3 py-2 text-xs font-semibold text-white min-h-[44px] ${
                              etab.est_bloque
                                ? 'bg-[#0E8A55] hover:bg-[#0B7145]'
                                : 'bg-red-600 hover:bg-red-700'
                            }`}
                          >
                            {etab.est_bloque ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Activer
                              </>
                            ) : (
                              <>
                                <Ban className="w-3.5 h-3.5" />
                                Bloquer
                              </>
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Google Authenticator & 8 Codes de secours Super-Admin */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Smartphone className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Google Authenticator & codes de secours
              </h2>
              <p className="text-xs text-stone-500 mt-0.5">
                Les 8 codes de secours sont utilisables une seule fois chacun si votre téléphone ou Google Authenticator est inaccessible.
              </p>
            </div>
          </div>

          {!recoveryStatus.migrationMissing && recoveryStatus.loaded && (
            <div className="text-left sm:text-right shrink-0">
              <p className="text-sm font-bold text-[#161614] tabular-nums">
                Codes de secours restants :{' '}
                <span
                  className={
                    recoveryStatus.hasEverGenerated && recoveryStatus.remaining <= 2
                      ? 'font-mono text-red-700'
                      : 'font-mono text-emerald-800'
                  }
                >
                  {recoveryStatus.remaining} / {recoveryStatus.total}
                </span>
              </p>
            </div>
          )}
        </div>

        {recoveryStatus.migrationMissing ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
            Migration SQL Google Authenticator & codes de secours en attente d’exécution dans Supabase (aucun impact sur les établissements clients).
          </div>
        ) : (
          <>
            {recoveryStatus.loaded &&
              recoveryStatus.hasEverGenerated &&
              recoveryStatus.remaining <= 2 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Attention : il ne vous reste que {recoveryStatus.remaining} code
                    {recoveryStatus.remaining > 1 ? 's' : ''} de secours. Régénérez 8 nouveaux codes dès maintenant pour ne pas perdre l’accès.
                  </span>
                </div>
              )}

            {recoveryError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
                {recoveryError}
              </div>
            )}

            {confirmRegen ? (
              <div className="rounded-xl border border-red-200 bg-red-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs font-semibold text-red-900">
                  Les anciens codes non utilisés seront immédiatement annulés. Confirmez-vous la génération de 8 nouveaux codes ?
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={generatingCodes}
                    onClick={() => handleGenerateRecoveryCodes(true)}
                    className="rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[42px]"
                  >
                    {generatingCodes ? 'Génération...' : 'Confirmer'}
                  </button>
                  <button
                    type="button"
                    disabled={generatingCodes}
                    onClick={() => setConfirmRegen(false)}
                    className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[42px]"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            ) : confirmTotpReset ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs font-semibold text-amber-900">
                  Un nouveau QR code sera affiché. L’ancien Google Authenticator et les anciens codes de secours ne seront annulés <strong>qu’après confirmation</strong> du nouveau code 6 chiffres.
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={totpResetLoading}
                    onClick={async () => {
                      const mfaToken = readStoredSaMfaToken();
                      if (!mfaToken) {
                        setRecoveryError('Session 2FA expirée. Veuillez vous reconnecter.');
                        setConfirmTotpReset(false);
                        return;
                      }
                      setTotpResetLoading(true);
                      setTotpResetError(null);
                      try {
                        const res = await beginSuperAdminTotpEnroll(mfaToken);
                        if (!res.ok || !res.otpauthUri || !res.secretBase32) {
                          setRecoveryError(res.error || 'Impossible de réinitialiser Google Authenticator.');
                          return;
                        }
                        const qrDataUrl = await QRCode.toDataURL(res.otpauthUri, {
                          width: 220,
                          margin: 2,
                          color: {dark: '#161614', light: '#FFFFFF'},
                        });
                        setTotpResetCode('');
                        setTotpResetShowManual(false);
                        setTotpResetCopiedKey(false);
                        setConfirmTotpReset(false);
                        setTotpResetModal({qrDataUrl, secretBase32: res.secretBase32});
                      } catch {
                        setRecoveryError('Impossible de générer le nouveau QR code.');
                      } finally {
                        setTotpResetLoading(false);
                      }
                    }}
                    className="rounded-xl bg-[#161614] px-4 py-2 text-xs font-bold text-white hover:bg-stone-800 disabled:opacity-60 min-h-[42px]"
                  >
                    {totpResetLoading ? 'Préparation...' : 'Afficher le nouveau QR'}
                  </button>
                  <button
                    type="button"
                    disabled={totpResetLoading}
                    onClick={() => setConfirmTotpReset(false)}
                    className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[42px]"
                  >
                    Annuler
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-stone-500">
                  Pour votre sécurité, le secret TOTP et les codes existants ne sont jamais réaffichés.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={totpResetLoading || !recoveryStatus.loaded}
                    onClick={() => {
                      setRecoveryError(null);
                      setConfirmTotpReset(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-bold text-[#161614] hover:bg-stone-50 disabled:opacity-60 min-h-[44px]"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    Réinitialiser Google Authenticator
                  </button>
                  <button
                    type="button"
                    disabled={generatingCodes || !recoveryStatus.loaded}
                    onClick={() => {
                      setRecoveryError(null);
                      if (recoveryStatus.hasEverGenerated) {
                        setConfirmRegen(true);
                      } else {
                        handleGenerateRecoveryCodes(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-bold text-[#161614] hover:bg-stone-50 disabled:opacity-60 min-h-[44px]"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${generatingCodes ? 'animate-spin' : ''}`} />
                    {generatingCodes
                      ? 'Génération...'
                      : recoveryStatus.hasEverGenerated
                      ? 'Régénérer 8 nouveaux codes'
                      : 'Générer 8 codes de secours'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* Journal de sécurité Super-Admin (visible uniquement par Super-Admin) */}
      <section className="rounded-xl border border-stone-200 bg-white overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0" />
            <div>
              <h2 className="font-display text-lg font-bold text-[#161614]">
                Journal de sécurité Super-Admin
              </h2>
              <p className="text-xs text-stone-500">
                Tentatives échouées, blocages temporaires et connexions réussies (aucun mot de passe enregistré).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[40px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualiser
          </button>
        </div>

        {logsMigrationMissing ? (
          <div className="p-5 text-xs text-amber-800 bg-amber-50">
            Migration SQL de sécurité en attente d’exécution dans Supabase (aucun impact sur les établissements clients).
          </div>
        ) : securityLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-stone-500">
            Aucun événement de connexion Super-Admin enregistré pour le moment.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-4 py-3">Date / Heure</th>
                  <th className="px-4 py-3">Événement</th>
                  <th className="px-4 py-3">Identifiant</th>
                  <th className="px-4 py-3">Adresse IP</th>
                  <th className="px-4 py-3 text-right">Durée</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {securityLogs.map((row) => {
                  const meta = getSaAuditActionLabel(row.action);
                  const toneClass =
                    meta.tone === 'success'
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : meta.tone === 'danger'
                      ? 'bg-red-50 text-red-800 border-red-200'
                      : meta.tone === 'warn'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-stone-50 text-stone-700 border-stone-200';
                  return (
                    <tr key={row.id} className="hover:bg-stone-50/60">
                      <td className="px-4 py-3 font-mono text-xs text-stone-600 whitespace-nowrap tabular-nums">
                        {formatDateTime(row.created_at)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-block rounded-lg border px-2 py-0.5 text-xs font-semibold ${toneClass}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-stone-700 max-w-[200px] truncate">
                        {row.actor}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-stone-600 whitespace-nowrap">
                        {formatSaAuditIp(row)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-stone-700 whitespace-nowrap tabular-nums">
                        {formatSaAuditDuration(row)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Modal Enregistrer Paiement Abonnement */}
      {payEtab && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 space-y-4 shadow-xl"
          >
            <h3 className="font-display text-lg font-bold text-[#161614]">
              Activer / Encaisser · {payEtab.nom}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Formules</label>
                <select
                  value={payFormule}
                  onChange={(e) => setPayFormule(e.target.value as FormuleId)}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm min-h-[48px]"
                >
                  {formules.map((f) => (
                    <option key={f.id} value={f.id}>
                      {formatFormuleName(f.nom)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Cycle</label>
                <select
                  value={payCycle}
                  onChange={(e) => setPayCycle(e.target.value as CycleAbonnement)}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm min-h-[48px]"
                >
                  <option value="mensuel">Mensuel (30j)</option>
                  <option value="annuel">Annuel (365j · 2 mois offerts)</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Mode de paiement</label>
                <select
                  value={payMode}
                  onChange={(e) => setPayMode(e.target.value as typeof payMode)}
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm min-h-[48px]"
                >
                  {TOGO_PAYMENT_MODES.map((m) => (
                    <option key={m} value={m}>
                      {formatPaymentMode(m)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Référence</label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="ID Transaction"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm font-mono min-h-[48px]"
                />
              </div>
            </div>
            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3.5 flex items-center justify-between text-sm">
              <span className="text-stone-600">Montant à encaisser :</span>
              <span className="font-mono font-bold text-lg text-[#0E8A55] tabular-nums">
                {formatFCFA(
                  payCycle === 'mensuel'
                    ? formules.find((f) => f.id === payFormule)?.prix_mensuel || 0
                    : formules.find((f) => f.id === payFormule)?.prix_annuel || 0
                )}
              </span>
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setPayEtab(null)}
                className="rounded-xl border border-stone-300 px-4 py-2.5 text-sm font-semibold text-stone-700 min-h-[48px]"
              >
                Annuler
              </button>
              <button
                type="submit"
                disabled={submittingPay}
                className="rounded-xl bg-[#0E8A55] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
              >
                {submittingPay ? 'Validation...' : 'Valider et Activer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Affichage UNIQUE des 8 Codes de Secours */}
      {generatedCodes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5 shadow-2xl my-auto">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-emerald-800">
                <KeyRound className="w-5 h-5 shrink-0" />
                <h3 className="font-display text-lg font-bold text-[#161614]">
                  Vos 8 codes de secours Super-Admin
                </h3>
              </div>
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs font-medium text-amber-900 leading-relaxed">
                <strong>Important :</strong> notez-les, téléchargez-les ou imprimez-les et gardez-les en lieu sûr.
                Chaque code ne sert qu’une seule fois. <strong>Ils ne seront plus jamais affichés</strong> après fermeture de cette fenêtre.
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {generatedCodes.map((code, idx) => (
                <div
                  key={`${code}-${idx}`}
                  className="rounded-xl border border-stone-200 bg-[#FAF9F6] px-3.5 py-2.5 flex items-center justify-between gap-2"
                >
                  <span className="text-xs font-semibold text-stone-400 tabular-nums">
                    {idx + 1}.
                  </span>
                  <span className="font-mono text-base font-bold tracking-wider text-[#161614] select-all">
                    {code}
                  </span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleCopyCodes}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-[#161614] hover:bg-stone-50 min-h-[44px]"
              >
                {copiedCodes ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-700" />
                    Copiés
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" />
                    Copier
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadCodes}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-[#161614] hover:bg-stone-50 min-h-[44px]"
              >
                <Download className="w-4 h-4" />
                Télécharger (.txt)
              </button>
              <button
                type="button"
                onClick={handlePrintCodes}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold text-[#161614] hover:bg-stone-50 min-h-[44px]"
              >
                <Printer className="w-4 h-4" />
                Imprimer
              </button>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-stone-50 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={codesAcknowledged}
                onChange={(e) => setCodesAcknowledged(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-stone-300 accent-[#0E8A55]"
              />
              <span className="text-xs font-semibold text-[#161614]">
                Je les ai notés et enregistrés dans un endroit sûr.
              </span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={!codesAcknowledged}
                onClick={handleCloseCodesModal}
                className="w-full sm:w-auto rounded-xl bg-[#0E8A55] px-6 py-3 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 disabled:cursor-not-allowed min-h-[48px]"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Réinitialisation Google Authenticator (uniquement après 2FA vérifiée) */}
      {totpResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-5 shadow-2xl my-auto">
            <div className="space-y-1.5 text-center">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 uppercase tracking-wider">
                <QrCode className="w-4 h-4" />
                Nouveau Google Authenticator
              </div>
              <h3 className="font-display text-lg font-bold text-[#161614]">
                Scannez ce nouveau QR code
              </h3>
              <p className="text-xs text-stone-600 leading-relaxed">
                Nom du compte : <strong>Efa-Resto-Livro Super Admin</strong>. L’ancien Authenticator et les anciens codes de secours seront annulés après validation.
              </p>
            </div>

            {totpResetError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
                {totpResetError}
              </div>
            )}

            <div className="flex flex-col items-center gap-3">
              <img
                src={totpResetModal.qrDataUrl}
                alt="Nouveau QR Code Google Authenticator"
                className="w-[210px] h-[210px] rounded-xl border border-stone-200 bg-white p-2"
              />
              <button
                type="button"
                onClick={() => setTotpResetShowManual((v) => !v)}
                className="text-xs font-medium text-stone-500 hover:text-[#161614] underline underline-offset-2"
              >
                {totpResetShowManual ? 'Masquer la clé manuelle' : 'Afficher la clé manuelle'}
              </button>
              {totpResetShowManual && (
                <div className="w-full rounded-xl border border-stone-200 bg-[#FAF9F6] p-3 flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold tracking-wider text-[#161614] break-all select-all">
                    {totpResetModal.secretBase32}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(totpResetModal.secretBase32);
                        setTotpResetCopiedKey(true);
                        window.setTimeout(() => setTotpResetCopiedKey(false), 2000);
                      } catch {
                        // Ignore clipboard failure
                      }
                    }}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-stone-700"
                  >
                    {totpResetCopiedKey ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    {totpResetCopiedKey ? 'Copiée' : 'Copier'}
                  </button>
                </div>
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const mfaToken = readStoredSaMfaToken();
                if (!mfaToken) {
                  setTotpResetError('Session 2FA expirée.');
                  return;
                }
                setTotpResetConfirming(true);
                setTotpResetError(null);
                try {
                  const res = await confirmSuperAdminTotpEnroll(totpResetCode, mfaToken);
                  if (!res.ok || !res.recoveryCodes || res.recoveryCodes.length !== 8) {
                    setTotpResetError(res.error || 'Code incorrect.');
                    return;
                  }
                  setTotpResetModal(null);
                  setTotpResetCode('');
                  setCopiedCodes(false);
                  setCodesAcknowledged(false);
                  setGeneratedCodes(res.recoveryCodes);
                  setRecoveryStatus({
                    remaining: 8,
                    total: 8,
                    hasEverGenerated: true,
                    migrationMissing: false,
                    loaded: true,
                  });
                  setFeedback('Google Authenticator réinitialisé. Notez vos 8 nouveaux codes de secours.');
                  const updatedLogs = await fetchSuperAdminSecurityLogs(50);
                  setSecurityLogs(updatedLogs.rows);
                } finally {
                  setTotpResetConfirming(false);
                }
              }}
              className="space-y-4"
            >
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                  Code à 6 chiffres du nouveau Authenticator
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={totpResetCode}
                  onChange={(e) => {
                    setTotpResetError(null);
                    setTotpResetCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                  }}
                  placeholder="000000"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-3 text-center font-mono text-2xl font-bold tracking-[0.4em] focus:border-emerald-700 focus:outline-none min-h-[52px]"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={totpResetConfirming}
                  onClick={() => {
                    setTotpResetModal(null);
                    setTotpResetCode('');
                    setTotpResetError(null);
                  }}
                  className="rounded-xl border border-stone-300 bg-white px-4 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[44px]"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={totpResetConfirming || totpResetCode.length !== 6}
                  className="rounded-xl bg-[#0E8A55] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-60 min-h-[44px]"
                >
                  {totpResetConfirming ? 'Validation...' : 'Confirmer et activer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
