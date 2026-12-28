import React, {useEffect, useState} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  ExternalLink,
  KeyRound,
  MessageCircle,
  Search,
  UserCheck,
  Users,
} from 'lucide-react';
import {supabase} from '../lib/supabase';
import {
  DEFAULT_FORMULES,
  formatFCFA,
  formatFormuleName,
  getWhatsAppFormuleUrl,
  type Formule,
  type FormuleId,
  type RoleType,
  type SexeType,
} from '../types/efa';
import {LanguageSwitcher, useI18n, type AppLang} from '../i18n/I18nContext';
import {PWAInstallBanner, PWAInstallButton, PWAInstallHeroButton} from './PWAComponents';
import {
  checkRateLimit,
  EmployeePinSchema,
  PatronLoginSchema,
  PatronRegisterSchema,
  resetRateLimit,
  sanitizeText,
  validateWithSchema,
} from '../lib/security';

export interface EmployeeLoginCandidate {
  id: string;
  nom: string;
  role: Exclude<RoleType, 'super_admin' | 'patron'>;
  sexe?: SexeType | null;
}

interface AuthScreenProps {
  formules: Formule[];
  pendingUserEmail?: string | null;
  pendingUserId?: string | null;
  onAuthComplete: () => Promise<void>;
  onEmployeePinLogin: (params: {
    codeEtab: string;
    employeId?: string | null;
    pin: string;
  }) => Promise<{ok: boolean; error?: string}>;
  onSignOut?: () => Promise<void>;
}

type AuthTab = 'login' | 'patron' | 'employe';

const LAST_CODE_KEY = 'efa_last_etab_code';

export const AuthScreen: React.FC<AuthScreenProps> = ({
  formules,
  pendingUserEmail,
  pendingUserId,
  onAuthComplete,
  onEmployeePinLogin,
  onSignOut,
}) => {
  const {t, lang, setLang, roleLabel} = useI18n();
  const activeFormules = formules.length > 0 ? formules : DEFAULT_FORMULES;
  const [tab, setTab] = useState<AuthTab>(pendingUserId ? 'patron' : 'login');

  // Patron Email + Password state
  const [email, setEmail] = useState(pendingUserEmail || '');
  const [password, setPassword] = useState('');
  const [nom, setNom] = useState('');
  const [sexe, setSexe] = useState<SexeType>('homme');
  const [telephone, setTelephone] = useState('');
  const [nomEtab, setNomEtab] = useState('');
  const [ville, setVille] = useState('Lomé');
  const [selectedFormule, setSelectedFormule] = useState<FormuleId>('resto');

  // Employee Code + Name List + 4-digit PIN state (NO email)
  const [codeEtab, setCodeEtab] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_CODE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [etabPreviewNom, setEtabPreviewNom] = useState<string | null>(null);
  const [empCandidates, setEmpCandidates] = useState<EmployeeLoginCandidate[]>([]);
  const [selectedEmp, setSelectedEmp] = useState<EmployeeLoginCandidate | null>(null);
  const [pinCode, setPinCode] = useState('');

  const [loading, setLoading] = useState(false);
  const [loadingEmps, setLoadingEmps] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const fetchEmployeesForCode = async (rawCode: string) => {
    const cleanCode = rawCode.trim().toUpperCase();
    if (!cleanCode) {
      setError('Veuillez saisir le code de votre établissement.');
      return;
    }
    setLoadingEmps(true);
    setError(null);
    setInfo(null);
    setSelectedEmp(null);
    setPinCode('');

    try {
      const {data, error: rpcErr} = await supabase.rpc('get_active_employees_for_login', {
        p_code_etab: cleanCode,
      });
      if (rpcErr) throw rpcErr;

      const rawParsed = Array.isArray(data) ? data[0] : data;
      const parsed = (rawParsed && typeof rawParsed === 'object' ? rawParsed : {}) as {
        etablissement?: {id?: string; nom?: string; code_etablissement?: string};
        employes?: EmployeeLoginCandidate[];
      };

      const list = (Array.isArray(parsed?.employes) ? parsed.employes : []).filter(
        (emp): emp is EmployeeLoginCandidate => Boolean(emp && emp.id)
      );
      setEtabPreviewNom(parsed?.etablissement?.nom || cleanCode);
      setEmpCandidates(list);
      try {
        localStorage.setItem(LAST_CODE_KEY, cleanCode);
        localStorage.setItem(
          `efa_emp_candidates_${cleanCode}`,
          JSON.stringify({etabNom: parsed?.etablissement?.nom || cleanCode, employes: list})
        );
      } catch {
        // Ignore storage quota issues
      }
      if (list.length === 0) {
        setInfo('Aucun employé actif trouvé. Demandez au Patron d’ajouter votre nom et votre code PIN.');
      }
    } catch (err: unknown) {
      // Offline fallback from cached candidate list if network fails
      if (!navigator.onLine) {
        try {
          const raw = localStorage.getItem(`efa_emp_candidates_${cleanCode}`);
          if (raw) {
            const cached = JSON.parse(raw) as {etabNom: string; employes: EmployeeLoginCandidate[]};
            setEtabPreviewNom(cached.etabNom);
            setEmpCandidates(cached.employes || []);
            setLoadingEmps(false);
            return;
          }
        } catch {
          // Ignore cache error
        }
      }
      setEtabPreviewNom(null);
      setEmpCandidates([]);
      setError(err instanceof Error ? err.message : 'Code établissement introuvable');
    } finally {
      setLoadingEmps(false);
    }
  };

  useEffect(() => {
    if (tab === 'employe' && codeEtab.trim().length >= 5 && !etabPreviewNom && empCandidates.length === 0) {
      void fetchEmployeesForCode(codeEtab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const handlePatronLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    const rl = checkRateLimit('patron_login', 5, 300_000);
    if (!rl.allowed) {
      setError(`Trop de tentatives. Réessayez dans ${Math.ceil(rl.retryAfterSec / 60)} min (${rl.retryAfterSec}s).`);
      return;
    }

    const valid = validateWithSchema(PatronLoginSchema, {
      email: email.trim(),
      password,
    });
    if (!valid.ok) {
      setError(valid.error);
      return;
    }

    setLoading(true);
    try {
      const {error: authErr} = await supabase.auth.signInWithPassword({
        email: valid.data.email,
        password: valid.data.password,
      });
      if (authErr) throw authErr;
      resetRateLimit('patron_login');
      await onAuthComplete();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erreur de connexion');
    } finally {
      setLoading(false);
    }
  };

  const handlePatronPasswordReset = async () => {
    setError(null);
    setInfo(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Veuillez saisir votre adresse e-mail Patron pour recevoir le lien de réinitialisation.');
      return;
    }

    const rl = checkRateLimit('patron_password_reset', 3, 900_000);
    if (!rl.allowed) {
      setError(`Trop de demandes de réinitialisation. Réessayez dans ${Math.ceil(rl.retryAfterSec / 60)} min.`);
      return;
    }

    setResetLoading(true);
    try {
      await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      });
    } catch {
      // Réponse volontairement générique pour éviter l'énumération d'e-mails
    } finally {
      setResetLoading(false);
      setInfo(
        'Si un compte Patron correspond à cet e-mail, un lien de réinitialisation vient d’être envoyé.'
      );
    }
  };
  const handlePatronRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    const rl = checkRateLimit('patron_register', 3, 300_000);
    if (!rl.allowed) {
      setError(`Trop de tentatives d’inscription. Patientez ${rl.retryAfterSec}s.`);
      return;
    }

    const valid = validateWithSchema(PatronRegisterSchema, {
      email: (email || pendingUserEmail || '').trim(),
      password: pendingUserId ? 'ValidAuth1!' : password,
      nom_etab: sanitizeText(nomEtab, 120),
      nom_patron: sanitizeText(nom, 120),
      telephone: sanitizeText(telephone, 30),
      ville: sanitizeText(ville, 80),
      formule: selectedFormule,
      sexe,
    });
    if (!valid.ok) {
      setError(valid.error);
      return;
    }

    setLoading(true);
    try {
      let uid = pendingUserId;
      if (!uid) {
        const {data, error: signUpErr} = await supabase.auth.signUp({
          email: valid.data.email,
          password: valid.data.password,
        });
        if (signUpErr) throw signUpErr;
        if (!data.session) {
          setInfo(
            'Compte créé ! Veuillez confirmer votre e-mail puis vous connecter pour finaliser la création de votre établissement.'
          );
          setLoading(false);
          return;
        }
        uid = data.user?.id ?? null;
      }

      const baseParams = {
        p_nom_etab: valid.data.nom_etab,
        p_nom_patron: valid.data.nom_patron,
        p_telephone: valid.data.telephone,
        p_ville: valid.data.ville,
        p_formule: valid.data.formule,
      };
      let {error: rpcErr} = await supabase.rpc('register_patron_establishment', {
        ...baseParams,
        p_sexe: valid.data.sexe,
      });
      if (rpcErr && /p_sexe|function|signature|could not find/i.test(rpcErr.message || '')) {
        const retry = await supabase.rpc('register_patron_establishment', baseParams);
        rpcErr = retry.error;
      }
      if (rpcErr) throw rpcErr;
      try {
        if (uid) localStorage.setItem(`efa_user_sexe_${uid}`, valid.data.sexe);
      } catch {
        // Ignore
      }
      resetRateLimit('patron_register');
      await onAuthComplete();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création de l’établissement');
    } finally {
      setLoading(false);
    }
  };

  const handleEmployeePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = codeEtab.trim().toUpperCase();
    const valid = validateWithSchema(EmployeePinSchema, {
      codeEtab: cleanCode,
      employeId: selectedEmp?.id || null,
      pin: pinCode.trim(),
    });
    if (!valid.ok) {
      setError(valid.error);
      return;
    }

    const rlKey = `emp_pin_${cleanCode}`;
    const rl = checkRateLimit(rlKey, 5, 300_000);
    if (!rl.allowed) {
      setError(`Trop de tentatives PIN erronées. Compte verrouillé pour ${rl.retryAfterSec}s.`);
      setPinCode('');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await onEmployeePinLogin({
        codeEtab: valid.data.codeEtab,
        employeId: valid.data.employeId || null,
        pin: valid.data.pin,
      });
      if (!res || !res.ok) {
        setError(res?.error || 'PIN ou identifiant incorrect');
        setPinCode('');
      } else {
        resetRateLimit(rlKey);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'PIN ou identifiant incorrect');
      setPinCode('');
    } finally {
      setLoading(false);
    }
  };

  const appendPinDigit = (d: string) => {
    setError(null);
    setPinCode((prev) => (prev.length < 4 ? prev + d : prev));
  };

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#161614] flex flex-col overflow-x-hidden">
      <PWAInstallBanner />

      <header className="border-b border-stone-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4 sm:gap-8">
          <div className="flex items-center gap-2.5 min-w-0 shrink-0">
            <img
              src="/pwa-192x192.png"
              alt="Logo EFA RESTO-LIVRO"
              className="w-9 h-9 rounded-full object-contain shrink-0 border border-stone-100"
            />
            <span className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[#161614] whitespace-nowrap">
              EFA RESTO-LIVRO
            </span>
          </div>
          <nav className="hidden lg:flex items-center gap-6 text-sm font-medium text-stone-600">
            <a href="#formules" className="hover:text-[#161614] transition-colors whitespace-nowrap shrink-0">
              {t('saasPlans')}
            </a>
            <button
              type="button"
              onClick={() => setTab('patron')}
              className="hover:text-[#161614] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              {t('trial7Days')}
            </button>
            <button
              type="button"
              onClick={() => setTab('employe')}
              className="hover:text-[#161614] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              {t('empPinNav')}
            </button>
          </nav>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <LanguageSwitcher />
            <PWAInstallButton />
            {pendingUserId && onSignOut ? (
              <button
                type="button"
                onClick={onSignOut}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 whitespace-nowrap shrink-0 min-h-[44px]"
              >
                {t('signOut')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setTab('patron')}
                className="hidden sm:inline-flex items-center rounded-xl bg-[#161614] px-4 py-2 text-xs font-semibold text-white hover:bg-stone-800 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
              >
                {t('startTrial')}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl w-full flex-1 px-4 sm:px-6 py-6 sm:py-10 grid grid-cols-1 md:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Auth Card first on Smartphone for fast POS access, right column on Tablet/Desktop */}
        <section className="md:col-span-6 lg:col-span-5 md:order-2 rounded-2xl border border-stone-200 bg-white p-5 sm:p-7 shadow-sm">
          {/* Official Logo Centered at Top of Login / Register */}
          <div className="flex flex-col items-center pb-5 mb-5 border-b border-stone-100">
            <img
              src="/pwa-192x192.png"
              alt="EFA RESTO-LIVRO Officiel"
              className="w-40 sm:w-44 h-auto object-contain"
            />
          </div>

          {pendingUserId && (
            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
              Connecté en tant que <strong>{pendingUserEmail}</strong>. Finalisez votre profil ci-dessous pour accéder à votre espace.
            </div>
          )}

          {/* 2 Types Login Tabs: Patron (Connexion / Créer Etab.) + Employés (PIN sans e-mail) */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-stone-100 p-1">
            {!pendingUserId && (
              <button
                type="button"
                onClick={() => {
                  setTab('login');
                  setError(null);
                  setInfo(null);
                }}
                className={`rounded-lg px-2 py-2.5 text-xs font-semibold transition-colors min-h-[44px] ${
                  tab === 'login' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600 hover:text-[#161614]'
                }`}
              >
                {t('tabPatron')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setTab('employe');
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg px-2 py-2.5 text-xs font-semibold transition-colors min-h-[44px] ${
                tab === 'employe' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600 hover:text-[#161614]'
              }`}
            >
              {t('tabEmployes')}
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('patron');
                setError(null);
                setInfo(null);
              }}
              className={`rounded-lg px-2 py-2.5 text-xs font-semibold transition-colors min-h-[44px] ${
                tab === 'patron' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600 hover:text-[#161614]'
              }`}
            >
              {t('tabCreateEtab')}
            </button>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
              {error}
            </div>
          )}
          {info && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
              {info}
            </div>
          )}

          {/* TYPE 1: PATRON (Email + Mot de passe seulement) */}
          {tab === 'login' && !pendingUserId && (
            <form onSubmit={handlePatronLogin} className="mt-5 space-y-4">
              <div>
                <h2 className="font-display text-xl font-bold text-[#161614]">{t('patronLoginTitle')}</h2>
                <p className="text-xs text-stone-500 mt-0.5">{t('patronLoginSub')}</p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">{t('emailLabel')}</label>
                <input
                  type="email"
                  dir="ltr"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="patron@restaurant.com"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-3 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">{t('passwordLabel')}</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-3 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-5 py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-60 min-h-[52px]"
              >
                <KeyRound className="w-4 h-4" />
                {loading ? t('connecting') : t('loginPatronBtn')}
              </button>
              <div className="pt-1 text-center">
                <button
                  type="button"
                  disabled={resetLoading}
                  onClick={() => void handlePatronPasswordReset()}
                  className="text-xs font-medium text-stone-500 hover:text-[#0E8A55] underline underline-offset-2 disabled:opacity-50"
                >
                  {resetLoading ? 'Envoi en cours...' : 'Mot de passe oublié ? (Patron uniquement)'}
                </button>
              </div>
            </form>
          )}

          {/* CRÉER ÉTABLISSEMENT (Patron) */}
          {tab === 'patron' && (
            <form onSubmit={handlePatronRegister} className="mt-5 space-y-3.5">
              <div>
                <h2 className="font-display text-xl font-bold text-[#161614]">{t('createEtabTitle')}</h2>
                <p className="text-xs text-stone-500 mt-0.5">{t('createEtabSub')}</p>
              </div>
              {!pendingUserId && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">{t('emailPatronLabel')}</label>
                    <input
                      type="email"
                      dir="ltr"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="vous@etablissement.com"
                      className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-stone-700 mb-1">{t('passwordLabel')}</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="6+"
                      className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                    />
                  </div>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">{t('etabNameLabel')}</label>
                <input
                  type="text"
                  required
                  value={nomEtab}
                  onChange={(e) => setNomEtab(e.target.value)}
                  placeholder="Ex : Maquis Le Savane / Hôtel Azur"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{t('patronNameLabel')}</label>
                  <input
                    type="text"
                    required
                    value={nom}
                    onChange={(e) => setNom(e.target.value)}
                    placeholder="Kossi Mensah"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{t('phoneLabel')}</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={telephone}
                    onChange={(e) => setTelephone(e.target.value)}
                    placeholder="+228 90 00 00 00"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{t('cityLabel')}</label>
                  <input
                    type="text"
                    value={ville}
                    onChange={(e) => setVille(e.target.value)}
                    placeholder="Lomé"
                    className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{t('planLabel')}</label>
                  <select
                    value={selectedFormule}
                    onChange={(e) => setSelectedFormule(e.target.value as FormuleId)}
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                  >
                    {activeFormules.map((f) => (
                      <option key={f.id} value={f.id}>
                        {formatFormuleName(f.nom)} ({formatFCFA(f.prix_mensuel)}/mois)
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[#FAF9F6] px-3.5 py-2.5">
                <span className="text-xs font-semibold text-stone-700">{t('languagePrefLabel')}</span>
                <div dir="ltr" className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      {id: 'fr', label: 'Français'},
                      {id: 'en', label: 'English'},
                      {id: 'ar', label: 'العربية'},
                    ] as Array<{id: AppLang; label: string}>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLang(opt.id)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-bold border transition-colors min-h-[36px] ${
                        lang === opt.id
                          ? 'border-[#0E8A55] bg-[#0E8A55] text-white'
                          : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-[#FAF9F6] px-3.5 py-2.5">
                <span className="text-xs font-semibold text-stone-700">{t('genderLabel')}</span>
                <div className="flex items-center gap-4">
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161614] cursor-pointer">
                    <input
                      type="radio"
                      name="patron-sexe"
                      value="homme"
                      checked={sexe === 'homme'}
                      onChange={() => setSexe('homme')}
                      className="accent-[#0E8A55]"
                    />
                    <span>{t('maleLabel')} ({roleLabel('patron', 'homme')})</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#161614] cursor-pointer">
                    <input
                      type="radio"
                      name="patron-sexe"
                      value="femme"
                      checked={sexe === 'femme'}
                      onChange={() => setSexe('femme')}
                      className="accent-[#0E8A55]"
                    />
                    <span>{t('femaleLabel')} ({roleLabel('patron', 'femme')})</span>
                  </label>
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-5 py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-60 min-h-[52px]"
              >
                <Building2 className="w-4 h-4" />
                {loading ? t('creatingEtab') : t('createAndActivateBtn')}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}

          {/* TYPE 2: EMPLOYÉS (PAS d'e-mail -> Code Établissement + Code PIN 4 chiffres ou clic sur son nom) */}
          {tab === 'employe' && (
            <div className="mt-5 space-y-4">
              <div>
                <h2 className="font-display text-xl font-bold text-[#161614]">{t('empLoginTitle')}</h2>
                <p className="text-xs text-stone-500 mt-0.5">{t('empLoginSub')}</p>
              </div>

              {/* Étape 1 : Code établissement */}
              <div className="flex gap-2">
                <input
                  type="text"
                  dir="ltr"
                  value={codeEtab}
                  onChange={(e) => setCodeEtab(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void fetchEmployeesForCode(codeEtab);
                    }
                  }}
                  placeholder="Code EFA-XXXXXX"
                  className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm font-mono uppercase focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
                <button
                  type="button"
                  disabled={loadingEmps}
                  onClick={() => fetchEmployeesForCode(codeEtab)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#161614] px-4 py-2.5 text-xs font-bold text-white hover:bg-stone-800 disabled:opacity-60 min-h-[48px] shrink-0"
                >
                  <Search className="w-4 h-4" />
                  {loadingEmps ? '...' : t('showListBtn')}
                </button>
              </div>

              {/* Étape 2 : Liste optionnelle des noms d'employés actifs */}
              {etabPreviewNom && !selectedEmp && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-emerald-800">{etabPreviewNom}</span>
                    <span className="text-stone-500">{empCandidates.length} employé(s) actif(s)</span>
                  </div>
                  {empCandidates.length === 0 ? (
                    <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4 text-center text-xs text-stone-500">
                      <Users className="w-6 h-6 text-stone-400 mx-auto mb-1.5" />
                      Aucun employé actif pour ce code. Le Patron doit vous ajouter dans Configuration / Mon Équipe.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-0.5">
                      {empCandidates.map((emp) => (
                        <button
                          key={emp.id}
                          type="button"
                          onClick={() => {
                            setSelectedEmp(emp);
                            setPinCode('');
                            setError(null);
                          }}
                          className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-[#FAF9F6] hover:border-emerald-600 hover:bg-emerald-50/60 px-3.5 py-3 text-left transition-colors min-h-[52px]"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-sm text-[#161614] truncate">{emp.nom}</p>
                            <p className="text-[11px] text-stone-500 truncate">
                              {roleLabel(emp.role, emp.sexe)}
                            </p>
                          </div>
                          <ArrowRight className="w-4 h-4 text-emerald-700 shrink-0" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Étape 3 : Code PIN 4 chiffres -> Entrée (directement ou après sélection du nom) */}
              <form onSubmit={handleEmployeePinSubmit} className="space-y-4 rounded-xl border border-emerald-200 bg-[#FAF9F6] p-4">
                {selectedEmp ? (
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-emerald-800">{etabPreviewNom}</p>
                      <h3 className="font-display text-lg font-bold text-[#161614]">{selectedEmp.nom}</h3>
                      <p className="text-xs text-stone-500">
                        {roleLabel(selectedEmp.role, selectedEmp.sexe)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedEmp(null);
                        setPinCode('');
                        setError(null);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs font-semibold text-stone-700 min-h-[40px]"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      {t('back')}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-stone-700">{t('directPinTitle')}</p>
                    {etabPreviewNom && (
                      <span className="text-[11px] font-bold text-emerald-800 truncate">{etabPreviewNom}</span>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1.5">{t('pinLabel')}</label>
                  <input
                    type="password"
                    dir="ltr"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={pinCode}
                    onChange={(e) => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    className="w-full rounded-xl border border-stone-300 bg-white px-4 py-3 text-center font-mono text-2xl tracking-[0.6em] focus:border-emerald-700 focus:outline-none min-h-[52px]"
                  />
                </div>

                {/* Clavier numérique tactile pour smartphone / tablette */}
                <div dir="ltr" className="grid grid-cols-3 gap-2">
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => appendPinDigit(digit)}
                      className="rounded-xl border border-stone-200 bg-white py-2.5 font-mono text-lg font-bold text-[#161614] hover:bg-stone-100 active:scale-95 min-h-[48px]"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setPinCode('')}
                    className="rounded-xl border border-stone-200 bg-stone-100 py-2.5 text-xs font-bold text-stone-700 min-h-[48px]"
                  >
                    {t('clearPin')}
                  </button>
                  <button
                    type="button"
                    onClick={() => appendPinDigit('0')}
                    className="rounded-xl border border-stone-200 bg-white py-2.5 font-mono text-lg font-bold text-[#161614] hover:bg-stone-100 active:scale-95 min-h-[48px]"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={() => setPinCode((p) => p.slice(0, -1))}
                    className="rounded-xl border border-stone-200 bg-stone-100 py-2.5 text-xs font-bold text-stone-700 min-h-[48px]"
                  >
                    ←
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={loading || !codeEtab.trim() || pinCode.length < 4}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-5 py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[52px]"
                >
                  <UserCheck className="w-4 h-4" />
                  {loading ? t('verifying') : t('enterBtn')}
                </button>
              </form>
            </div>
          )}
        </section>

        {/* Left column on Tablet/Desktop: Value prop + Big Install Button + 3 Formules */}
        <section id="formules" className="md:col-span-6 lg:col-span-7 md:order-1 space-y-6">
          <div className="space-y-4">
            <p className="text-xs font-semibold tracking-wide text-emerald-800">{t('heroBadge')}</p>
            <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-[#161614] [text-wrap:balance]">
              {t('heroTitle')}
            </h1>
            <p className="text-sm sm:text-base text-stone-600 max-w-2xl leading-relaxed">{t('heroDesc')}</p>
            <div className="pt-1 flex flex-wrap items-center gap-3">
              <PWAInstallHeroButton />
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {activeFormules.map((f) => {
              const isSelected = selectedFormule === f.id && tab === 'patron';
              const displayNom = formatFormuleName(f.nom);
              return (
                <div
                  key={f.id}
                  onClick={() => {
                    setSelectedFormule(f.id);
                    if (tab !== 'patron') setTab('patron');
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setSelectedFormule(f.id);
                      setTab('patron');
                    }
                  }}
                  className={`cursor-pointer rounded-xl border p-5 transition-colors flex flex-col justify-between gap-4 ${
                    isSelected
                      ? 'border-emerald-700 bg-white ring-2 ring-emerald-700/20'
                      : 'border-stone-200 bg-white hover:border-stone-300'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-base font-bold text-[#161614]">{displayNom}</h3>
                      {f.id === 'premium' && (
                        <span className="text-xs font-semibold text-amber-700">Complet</span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-stone-500 leading-relaxed">{f.description}</p>
                    <div className="mt-4 pt-3 border-t border-stone-100">
                      <div className="font-mono text-2xl font-bold text-[#161614] tabular-nums">
                        {formatFCFA(f.prix_mensuel)}
                        <span className="text-xs font-sans font-normal text-stone-500"> / mois</span>
                      </div>
                      <p className="mt-0.5 text-xs font-mono text-emerald-800 tabular-nums">
                        ou {formatFCFA(f.prix_annuel)} / an (2 mois offerts)
                      </p>
                    </div>
                    <ul className="mt-4 space-y-1.5 text-xs text-stone-700">
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span className="tabular-nums">{f.max_employes} employés max</span>
                      </li>
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span className="tabular-nums">{f.max_appareils} appareils max</span>
                      </li>
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span className="tabular-nums">
                          {f.max_tables ? `${f.max_tables} tables max` : 'Tables illimitées'}
                        </span>
                      </li>
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span className="tabular-nums">
                          {f.max_produits ? `${f.max_produits} produits max` : 'Produits illimités'}
                        </span>
                      </li>
                      {f.max_chambres > 0 && (
                        <li className="flex items-center gap-1.5 font-semibold text-emerald-900">
                          <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          <span className="tabular-nums">Hôtel · {f.max_chambres} chambres max</span>
                        </li>
                      )}
                    </ul>
                  </div>

                  <a
                    href={getWhatsAppFormuleUrl(f.nom)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] transition-colors min-h-[46px]"
                  >
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t('payBtn')}</span>
                    <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                  </a>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
};
