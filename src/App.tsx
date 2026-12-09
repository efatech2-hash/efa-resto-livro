import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BarChart3,
  BedDouble,
  Bell,
  Bike,
  CalendarClock,
  ChefHat,
  CreditCard,
  KeyRound,
  LogOut,
  Package,
  Receipt,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {RealtimeChannel, Session} from '@supabase/supabase-js';
import {AuthScreen} from './components/AuthScreen';
import {CaissierView} from './components/CaissierView';
import {CuisineBarView} from './components/CuisineBarView';
import {EquipeConfigView} from './components/EquipeConfigView';
import {
  computeRoomOvertime,
  HotelView,
  type CheckInPayload,
  type CreateReservationPayload,
} from './components/HotelView';
import {LivraisonView} from './components/LivraisonView';
import {MenuStockView} from './components/MenuStockView';
import {
  OfflineSyncBar,
  PWAInstallBanner,
  PWAInstallButton,
  SplashScreen,
} from './components/PWAComponents';
import {ServeurView} from './components/ServeurView';
import {StatistiquesView} from './components/StatistiquesView';
import {SuperAdminDashboard} from './components/SuperAdminDashboard';
import {TableReservationsView} from './components/TableReservationsView';
import {
  enqueueOfflineOp,
  flushOfflineQueue,
  getOfflineQueue,
  loadCachedWorkspace,
  saveCachedWorkspace,
  useOnlineStatus,
} from './lib/offlineSync';
import {checkDatabaseInitialized, supabase} from './lib/supabase';
import {LanguageSwitcher, useI18n} from './i18n/I18nContext';
import {normalizeWhatsAppPhone} from './utils/whatsappClients';
import {
  ApprovisionnementSchema,
  canAccessTab,
  ChambreSchema,
  CheckInSchema,
  checkRateLimit,
  clearAllSensitiveClientStorage,
  CreateCommandeSchema,
  DeliveryOrderSchema,
  EmployeCreateSchema,
  isValidPaymentMode,
  MenuSchema,
  PatronLoginSchema,
  ReservationSchema,
  resetRateLimit,
  sanitizeImageUrl,
  sanitizeMultilineText,
  sanitizeText,
  StockSchema,
  TableReservationSchema,
  validateWithSchema,
} from './lib/security';
import {
  DEFAULT_FORMULES,
  formatFCFA,
  getRoleLabel,
  isEtabReadOnly,
  type Approvisionnement,
  type Chambre,
  type ChambreStatut,
  type ClientWhatsApp,
  type Commande,
  type CommandeItem,
  type Employe,
  type Etablissement,
  type Formule,
  type Livraison,
  type MenageTask,
  type MenuItem,
  type ModePaiement,
  type Paiement,
  type Profil,
  type Reservation,
  type ReservationTable,
  type RoleType,
  type Sejour,
  type SexeType,
  type StockItem,
} from './types/efa';

type NavTab =
  | 'serveur'
  | 'reservations_tables'
  | 'caissier'
  | 'cuisine'
  | 'livraison'
  | 'hotel'
  | 'config'
  | 'admin'
  | 'stats';

interface CachedWorkspace {
  etab: Etablissement;
  employes: Employe[];
  menus: MenuItem[];
  stock: StockItem[];
  approvisionnements: Approvisionnement[];
  commandes: Commande[];
  paiements: Paiement[];
  livraisons: Livraison[];
  chambres: Chambre[];
  reservations: Reservation[];
  sejours: Sejour[];
  menageTasks: MenageTask[];
  clientsWhatsApp?: ClientWhatsApp[];
  reservationsTables?: ReservationTable[];
}

interface EmployeeSession {
  etabId: string;
  codeEtab: string;
  employeId: string;
  nom: string;
  role: Exclude<RoleType, 'super_admin' | 'patron'>;
  sexe?: SexeType | null;
  sessionToken: string;
}

const EMPLOYEE_SESSION_KEY = 'efa_employee_session_v1';
const EMP_SEXE_CACHE_KEY = 'efa_emp_sexe_v1';

function readLocalEmpSexeMap(): Record<string, SexeType> {
  try {
    const raw = localStorage.getItem(EMP_SEXE_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, SexeType>) : {};
  } catch {
    return {};
  }
}

function saveLocalEmpSexe(employeId: string, sexe?: SexeType | null) {
  if (!employeId || !sexe) return;
  try {
    const map = readLocalEmpSexeMap();
    map[employeId] = sexe;
    localStorage.setItem(EMP_SEXE_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}
const SUPER_ADMIN_EMAIL_ENV = ((import.meta.env.VITE_SUPER_ADMIN_EMAIL as string | undefined) || '')
  .trim()
  .toLowerCase();

function checkIsSuperAdminRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const cleanHash = window.location.hash.replace(/\/+$/, '').toLowerCase();
  return cleanHash === '#/super-admin';
}

function isAuthorizedSuperAdminEmail(email?: string | null): boolean {
  if (!SUPER_ADMIN_EMAIL_ENV || !email) return false;
  return email.trim().toLowerCase() === SUPER_ADMIN_EMAIL_ENV;
}

function getDefaultTabForRole(role: RoleType): NavTab {
  if (role === 'caissier') return 'caissier';
  if (role === 'cuisinier' || role === 'barman') return 'cuisine';
  if (role === 'livreur') return 'livraison';
  if (role === 'receptionniste' || role === 'menage') return 'hotel';
  return 'serveur';
}

const ProtectedRoute: React.FC<{
  allowed: boolean;
  children: React.ReactNode;
  fallback?: React.ReactNode;
}> = ({allowed, children, fallback}) => {
  if (!allowed) {
    return (
      <>
        {fallback || (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center text-sm font-semibold text-red-800">
            Accès non autorisé à cet écran.
          </div>
        )}
      </>
    );
  }
  return <>{children}</>;
};

export default function App() {
  const {t, lang, roleLabel} = useI18n();
  const isOnline = useOnlineStatus();
  const [dbReady, setDbReady] = useState<boolean | null>(null);
  const [isSuperAdminRoute, setIsSuperAdminRoute] = useState<boolean>(() => checkIsSuperAdminRoute());

  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [profil, setProfil] = useState<Profil | null>(null);
  const [formules, setFormules] = useState<Formule[]>(DEFAULT_FORMULES);

  // Employee no-email session (opaque session token persisted, never plaintext PIN)
  const [employeeSession, setEmployeeSession] = useState<EmployeeSession | null>(() => {
    try {
      const raw = localStorage.getItem(EMPLOYEE_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<EmployeeSession> & {pin?: string};
      const tok = typeof parsed.sessionToken === 'string' && parsed.sessionToken
        ? parsed.sessionToken
        : typeof parsed.pin === 'string' && parsed.pin
        ? parsed.pin
        : '';
      if (!parsed.etabId || !parsed.employeId || !tok) return null;
      return {
        etabId: parsed.etabId,
        codeEtab: parsed.codeEtab || '',
        employeId: parsed.employeId,
        nom: parsed.nom || 'Employé',
        role: (parsed.role || 'serveur') as Exclude<RoleType, 'super_admin' | 'patron'>,
        sexe: parsed.sexe || 'homme',
        sessionToken: tok,
      };
    } catch {
      return null;
    }
  });
  const [employeeBlockedNotice, setEmployeeBlockedNotice] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  // Hidden Super-Admin login form state
  const [saEmail, setSaEmail] = useState('');
  const [saPassword, setSaPassword] = useState('');
  const [saLoading, setSaLoading] = useState(false);
  const [saError, setSaError] = useState<string | null>(null);

  // Establishment workspace state
  const [etab, setEtab] = useState<Etablissement | null>(null);
  const [employes, setEmployes] = useState<Employe[]>([]);
  const [menus, setMenus] = useState<MenuItem[]>([]);
  const [stock, setStock] = useState<StockItem[]>([]);
  const [approvisionnements, setApprovisionnements] = useState<Approvisionnement[]>([]);
  const [commandes, setCommandes] = useState<Commande[]>([]);
  const [paiements, setPaiements] = useState<Paiement[]>([]);
  const [livraisons, setLivraisons] = useState<Livraison[]>([]);
  const [chambres, setChambres] = useState<Chambre[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [sejours, setSejours] = useState<Sejour[]>([]);
  const [menageTasks, setMenageTasks] = useState<MenageTask[]>([]);
  const [clientsWhatsApp, setClientsWhatsApp] = useState<ClientWhatsApp[]>([]);
  const [reservationsTables, setReservationsTables] = useState<ReservationTable[]>([]);

  // Active operator (can switch on shared POS via PIN)
  const [activeOperator, setActiveOperator] = useState<{
    id: string | null;
    nom: string;
    role: RoleType;
    sexe?: SexeType | null;
  } | null>(null);
  const [showPinSwitch, setShowPinSwitch] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [selectedEmpId, setSelectedEmpId] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('serveur');
  const [pendingOps, setPendingOps] = useState<number>(() => getOfflineQueue().length);
  const [syncing, setSyncing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFeedback, setRefreshFeedback] = useState<{ok: boolean; text: string} | null>(null);
  const [bootSplash, setBootSplash] = useState(true);
  const [appNowMs, setAppNowMs] = useState<number>(() => Date.now());
  const broadcastChannelRef = useRef<RealtimeChannel | null>(null);
  const loadedEtabIdRef = useRef<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setAppNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setBootSplash(false), 600);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const onHash = () => setIsSuperAdminRoute(checkIsSuperAdminRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const broadcastWorkspaceChange = useCallback((reason: string) => {
    const ch = broadcastChannelRef.current;
    if (!ch) return;
    void ch.send({
      type: 'broadcast',
      event: 'workspace_changed',
      payload: {reason, at: Date.now()},
    });
  }, []);

  const clearEmployeeSession = useCallback((notice?: string) => {
    setEmployeeSession(null);
    setActiveOperator(null);
    setEtab(null);
    loadedEtabIdRef.current = null;
    try {
      localStorage.removeItem(EMPLOYEE_SESSION_KEY);
    } catch {
      // Ignore
    }
    if (notice) setEmployeeBlockedNotice(notice);
  }, []);

  const verifyDatabase = useCallback(async () => {
    const res = await checkDatabaseInitialized();
    setDbReady(res.initialized);
  }, []);

  const loadFormules = useCallback(async () => {
    const {data, error} = await supabase.from('formules').select('*');
    if (!error && data && data.length > 0) {
      const order: Record<string, number> = {bar: 1, resto: 2, premium: 3};
      setFormules(
        (data as Formule[]).sort((a, b) => (order[a.id] || 9) - (order[b.id] || 9))
      );
    }
  }, []);

  useEffect(() => {
    verifyDatabase();
  }, [verifyDatabase]);

  useEffect(() => {
    if (dbReady) {
      loadFormules();
    }
  }, [dbReady, loadFormules]);

  // Auth listener (Patron & Super-Admin)
  useEffect(() => {
    let mounted = true;
    supabase.auth.getSession().then(({data}) => {
      if (mounted) {
        setSession(data.session);
        setAuthLoading(false);
      }
    });
    const {
      data: {subscription},
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (mounted) {
        setSession(nextSession);
        setAuthLoading(false);
      }
    });
    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const applyWorkspaceSnapshot = useCallback((etabId: string, snap: CachedWorkspace, save = true) => {
    loadedEtabIdRef.current = etabId;
    setEtab(snap.etab);
    setEmployes(snap.employes);
    setMenus(snap.menus);
    setStock(snap.stock);
    setApprovisionnements(snap.approvisionnements);
    setCommandes(snap.commandes);
    setPaiements(snap.paiements);
    setLivraisons(snap.livraisons);
    setChambres(snap.chambres);
    setReservations(snap.reservations);
    setSejours(snap.sejours);
    setMenageTasks(snap.menageTasks);
    setClientsWhatsApp(snap.clientsWhatsApp || []);
    setReservationsTables(snap.reservationsTables || []);
    if (save) {
      saveCachedWorkspace<CachedWorkspace>(etabId, snap);
    }
  }, []);

  const loadWorkspace = useCallback(
    async (etabId: string): Promise<{ok: boolean; error?: string}> => {
      const localSexeMap = readLocalEmpSexeMap();
      const mergeEmpSexe = (list: Employe[]) =>
        list.map((emp) => ({
          ...emp,
          sexe: emp.sexe || localSexeMap[emp.id] || 'homme',
        }));

      if (!isOnline) {
        const cached = loadCachedWorkspace<CachedWorkspace>(etabId);
        if (cached) {
          applyWorkspaceSnapshot(etabId, {...cached, employes: mergeEmpSexe(cached.employes || [])}, false);
        }
        return {ok: false, error: 'Mode hors-ligne : données locales affichées.'};
      }

      // Employee no-email RPC workspace loader (never overwrite already-loaded live state with local cache while online)
      if (employeeSession && !session) {
        setWorkspaceError(null);
        const isColdBoot = loadedEtabIdRef.current !== etabId;
        const cached = isColdBoot ? loadCachedWorkspace<CachedWorkspace>(etabId) : null;
        if (isColdBoot && cached && cached.etab?.id) {
          applyWorkspaceSnapshot(etabId, {...cached, employes: mergeEmpSexe(cached.employes || [])}, false);
        }
        try {
          const {data, error} = await supabase.rpc('employee_get_workspace', {
            p_etab_id: employeeSession.etabId,
            p_employe_id: employeeSession.employeId,
            p_pin: employeeSession.sessionToken,
          });
          if (error) {
            const msg = (error.message || '').toLowerCase();
            if (
              msg.includes('bloqué') ||
              msg.includes('refusé') ||
              msg.includes('supprimé') ||
              msg.includes('désactivé')
            ) {
              clearEmployeeSession('Votre accès employé a été désactivé ou supprimé par le Patron.');
            } else if (!cached?.etab?.id) {
              setWorkspaceError(error.message || 'Impossible de charger les données de l’établissement.');
            }
            return {ok: false, error: error.message};
          }
          if (!data) {
            if (!cached?.etab?.id) {
              setWorkspaceError('Aucune donnée reçue pour cet établissement.');
            }
            return {ok: false, error: 'Aucune donnée reçue.'};
          }
          const raw = data as {
            etab?: Etablissement | null;
            employes?: Employe[];
            menus?: MenuItem[];
            stock?: StockItem[];
            approvisionnements?: Approvisionnement[];
            commandes?: Commande[];
            paiements?: Paiement[];
            livraisons?: Livraison[];
            chambres?: Chambre[];
            reservations?: Reservation[];
            sejours?: Sejour[];
            menage?: MenageTask[];
            clients_whatsapp?: ClientWhatsApp[];
            reservations_tables?: ReservationTable[];
          };
          if (raw?.etab?.id) {
            applyWorkspaceSnapshot(etabId, {
              etab: raw.etab,
              employes: mergeEmpSexe(raw.employes || []),
              menus: raw.menus || [],
              stock: raw.stock || [],
              approvisionnements: raw.approvisionnements || [],
              commandes: raw.commandes || [],
              paiements: raw.paiements || [],
              livraisons: raw.livraisons || [],
              chambres: raw.chambres || [],
              reservations: raw.reservations || [],
              sejours: raw.sejours || [],
              menageTasks: raw.menage || [],
              clientsWhatsApp: raw.clients_whatsapp || [],
              reservationsTables: raw.reservations_tables || [],
            });
            return {ok: true};
          } else if (!cached?.etab?.id) {
            setWorkspaceError('Établissement introuvable pour cet employé.');
          }
          return {ok: false, error: 'Établissement introuvable.'};
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : 'Erreur réseau lors du chargement.';
          if (!cached?.etab?.id) {
            setWorkspaceError(errMsg);
          }
          return {ok: false, error: errMsg};
        }
      }

      try {
        const [
          etabRes,
          empRes,
          menuRes,
          stockRes,
          approRes,
          cmdRes,
          payRes,
          livRes,
          chRes,
          resRes,
          sejRes,
          menRes,
          clientsRes,
          resTablesRes,
        ] = await Promise.all([
          supabase.from('etablissements').select('*').eq('id', etabId).single(),
          supabase.from('employes').select('*').eq('etablissement_id', etabId).order('created_at'),
          supabase.from('menus').select('*').eq('etablissement_id', etabId).order('created_at'),
          supabase.from('stock').select('*').eq('etablissement_id', etabId).order('nom'),
          supabase
            .from('approvisionnements')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('created_at', {ascending: false})
            .limit(100),
          supabase
            .from('commandes')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('created_at', {ascending: false})
            .limit(500),
          supabase
            .from('paiements')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('created_at', {ascending: false})
            .limit(500),
          supabase
            .from('livraisons')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('created_at', {ascending: false})
            .limit(200),
          supabase.from('chambres').select('*').eq('etablissement_id', etabId).order('numero'),
          supabase
            .from('reservations')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('date_arrivee', {ascending: false}),
          supabase
            .from('sejours')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('heure_arrivee', {ascending: false})
            .limit(200),
          supabase
            .from('menage')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('created_at', {ascending: false})
            .limit(150),
          supabase
            .from('clients_whatsapp')
            .select('*')
            .eq('workspace_id', etabId)
            .order('date_creation', {ascending: false})
            .limit(500),
          supabase
            .from('reservations_tables')
            .select('*')
            .eq('etablissement_id', etabId)
            .order('date_reservation', {ascending: true})
            .order('heure_reservation', {ascending: true})
            .limit(300),
        ]);

        if (etabRes.error) {
          return {ok: false, error: etabRes.error.message};
        }

        if (etabRes.data) {
          const nextEmp = mergeEmpSexe((empRes.data || []) as Employe[]);
          applyWorkspaceSnapshot(etabId, {
            etab: etabRes.data as Etablissement,
            employes: nextEmp,
            menus: (menuRes.data || []) as MenuItem[],
            stock: (stockRes.data || []) as StockItem[],
            approvisionnements: (approRes.data || []) as Approvisionnement[],
            commandes: (cmdRes.data || []) as Commande[],
            paiements: (payRes.data || []) as Paiement[],
            livraisons: (livRes.data || []) as Livraison[],
            chambres: (chRes.data || []) as Chambre[],
            reservations: (resRes.data || []) as Reservation[],
            sejours: (sejRes.data || []) as Sejour[],
            menageTasks: (menRes.data || []) as MenageTask[],
            clientsWhatsApp: clientsRes.error ? [] : ((clientsRes.data || []) as ClientWhatsApp[]),
            reservationsTables: resTablesRes.error ? [] : ((resTablesRes.data || []) as ReservationTable[]),
          });
          return {ok: true};
        }
        return {ok: false, error: 'Établissement introuvable.'};
      } catch (err: unknown) {
        return {ok: false, error: err instanceof Error ? err.message : 'Erreur d’actualisation'};
      }
    },
    [isOnline, employeeSession, session, applyWorkspaceSnapshot, clearEmployeeSession]
  );

  // Enforce active employee check if activeOperator gets blocked/deleted on shared POS
  useEffect(() => {
    if (!activeOperator?.id || employes.length === 0) return;
    const match = employes.find((e) => e.id === activeOperator.id);
    if (!match || !match.actif) {
      if (employeeSession && !session) {
        clearEmployeeSession('Votre compte employé a été bloqué ou supprimé par le Patron.');
      } else if (profil) {
        setActiveOperator({id: null, nom: profil.nom, role: profil.role, sexe: profil.sexe || 'homme'});
      }
    }
  }, [employes, activeOperator?.id, employeeSession, session, profil, clearEmployeeSession]);

  const loadProfilAndData = useCallback(async () => {
    if (!dbReady) return;

    // 1. Standalone Employee PIN Session (No Supabase Auth user)
    if (!session?.user?.id) {
      setProfil(null);
      if (employeeSession?.employeId && employeeSession?.etabId) {
        const localSexe = readLocalEmpSexeMap()[employeeSession.employeId];
        setActiveOperator({
          id: employeeSession.employeId,
          nom: employeeSession.nom,
          role: employeeSession.role,
          sexe: employeeSession.sexe || localSexe || 'homme',
        });
        setActiveTab(getDefaultTabForRole(employeeSession.role));
        await loadWorkspace(employeeSession.etabId);
      } else {
        setEtab(null);
      }
      return;
    }

    let authUser = session.user;
    if (isOnline) {
      const {data: verifiedUser, error: verifyErr} = await supabase.auth.getUser();
      if (verifyErr || !verifiedUser?.user?.id) {
        await supabase.auth.signOut();
        setProfil(null);
        clearEmployeeSession();
        clearAllSensitiveClientStorage();
        return;
      }
      authUser = verifiedUser.user;
    }

    // 2. Supabase Auth Session (Patron or Super-Admin)
    let {data: prof} = await supabase
      .from('profils')
      .select('*')
      .eq('id', authUser.id)
      .maybeSingle();

    // Auto-bind Super-Admin profile on /#/super-admin if email matches VITE_SUPER_ADMIN_EMAIL (no email confirmation)
    if (
      isSuperAdminRoute &&
      isAuthorizedSuperAdminEmail(authUser.email) &&
      (!prof || (prof as Profil).role !== 'super_admin')
    ) {
      await supabase.rpc('bootstrap_super_admin', {p_nom: 'Super-Admin EFA'});
      const refreshed = await supabase
        .from('profils')
        .select('*')
        .eq('id', authUser.id)
        .maybeSingle();
      prof = refreshed.data;
    }

    if (!prof || typeof prof !== 'object' || !(prof as Profil).id) {
      setProfil(null);
      setEtab(null);
      return;
    }

    const rawProf = prof as Profil;
    let storedUserSexe: SexeType | null = null;
    try {
      const s = localStorage.getItem(`efa_user_sexe_${authUser.id}`);
      if (s === 'homme' || s === 'femme') storedUserSexe = s;
    } catch {
      // Ignore
    }
    const typedProf: Profil = {
      ...rawProf,
      sexe: rawProf.sexe || storedUserSexe || 'homme',
    };
    setProfil(typedProf);

    if (typedProf.role !== 'super_admin') {
      setActiveOperator((prev) =>
        prev || {
          id: null,
          nom: typedProf.nom,
          role: typedProf.role,
          sexe: typedProf.sexe || 'homme',
        }
      );
      setActiveTab(getDefaultTabForRole(typedProf.role));
      if (typedProf.etablissement_id) {
        await loadWorkspace(typedProf.etablissement_id);
      }
    }
  }, [dbReady, session, employeeSession, isSuperAdminRoute, loadWorkspace]);

  useEffect(() => {
    loadProfilAndData();
  }, [loadProfilAndData]);

  // Realtime subscription (postgres_changes + cross-device Broadcast for PIN employees) + 5s fallback sync
  useEffect(() => {
    const etabId = etab?.id;
    if (!dbReady || !etabId || !isOnline || isSuperAdminRoute) return;

    const channelName = `efa-sync-${etabId}`;
    const channel = supabase
      .channel(channelName, {
        config: {
          broadcast: {self: false},
        },
      })
      .on('broadcast', {event: 'workspace_changed'}, () => {
        void loadWorkspace(etabId);
      })
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'commandes', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'paiements', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'livraisons', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'chambres', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'sejours', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'reservations', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'stock', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'menage', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'employes', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'menus', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'etablissements', filter: `id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'clients_whatsapp', filter: `workspace_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .on(
        'postgres_changes',
        {event: '*', schema: 'public', table: 'reservations_tables', filter: `etablissement_id=eq.${etabId}`},
        () => {
          void loadWorkspace(etabId);
        }
      )
      .subscribe();

    broadcastChannelRef.current = channel;

    const intervalId = window.setInterval(() => {
      void loadWorkspace(etabId);
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
      if (broadcastChannelRef.current === channel) {
        broadcastChannelRef.current = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [dbReady, etab?.id, isOnline, isSuperAdminRoute, loadWorkspace]);

  // Manual Actualiser everywhere
  const handleRefreshWorkspace = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshFeedback(null);
    try {
      await loadFormules();
      const targetId = etab?.id || employeeSession?.etabId || profil?.etablissement_id;
      if (targetId) {
        const res = await loadWorkspace(targetId);
        if (!res.ok) {
          setRefreshFeedback({ok: false, text: res.error || 'Actualisation impossible.'});
        } else {
          setRefreshFeedback({ok: true, text: 'Données actualisées en temps réel.'});
        }
      } else {
        await loadProfilAndData();
        setRefreshFeedback({ok: true, text: 'Session actualisée.'});
      }
    } catch (err: unknown) {
      setRefreshFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Erreur d’actualisation.',
      });
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, loadFormules, etab?.id, employeeSession?.etabId, profil?.etablissement_id, loadWorkspace, loadProfilAndData]);

  useEffect(() => {
    if (!refreshFeedback) return;
    const t = setTimeout(() => setRefreshFeedback(null), 2600);
    return () => clearTimeout(t);
  }, [refreshFeedback]);

  // Offline auto-sync when connectivity returns
  const handleSyncNow = useCallback(async () => {
    if (!isOnline || getOfflineQueue().length === 0) return;
    setSyncing(true);
    const result = await flushOfflineQueue(supabase);
    setPendingOps(result.remaining);
    setSyncing(false);
    if (etab?.id) {
      await loadWorkspace(etab.id);
    }
  }, [isOnline, etab?.id, loadWorkspace]);

  useEffect(() => {
    if (isOnline && pendingOps > 0) {
      void handleSyncNow();
    }
  }, [isOnline, pendingOps, handleSyncNow]);

  const currentFormule = useMemo(
    () => formules.find((f) => f.id === etab?.formule) || DEFAULT_FORMULES[0],
    [formules, etab?.formule]
  );

  const readOnlyState = useMemo(() => isEtabReadOnly(etab), [etab]);

  const activeEmployes = useMemo(() => employes.filter((e) => e.actif), [employes]);

  const operatorRole = activeOperator?.role || profil?.role || employeeSession?.role || 'serveur';
  const operatorName = activeOperator?.nom || profil?.nom || employeeSession?.nom || 'Opérateur';
  const operatorSexe: SexeType =
    activeOperator?.sexe ||
    (activeOperator?.id ? employes.find((e) => e.id === activeOperator.id)?.sexe : null) ||
    employeeSession?.sexe ||
    profil?.sexe ||
    'homme';
  const isPatron = operatorRole === 'patron';
  const isEmployeeMode = Boolean(employeeSession && !session);

  const navItems = useMemo(() => {
    if (!etab) return [];
    const f = etab.formule;
    const all: {id: NavTab; label: string; icon: React.ReactNode; visible: boolean}[] = [
      {
        id: 'serveur',
        label: roleLabel('serveur', operatorRole === 'serveur' ? operatorSexe : 'homme'),
        icon: <UtensilsCrossed className="w-4 h-4" />,
        visible: isPatron || operatorRole === 'serveur' || operatorRole === 'gerant',
      },
      {
        id: 'reservations_tables',
        label: t('navTableReservations'),
        icon: <CalendarClock className="w-4 h-4" />,
        visible: f !== 'premium' && (isPatron || operatorRole === 'gerant' || operatorRole === 'serveur'),
      },
      {
        id: 'caissier',
        label: t('navCaisse'),
        icon: <Receipt className="w-4 h-4" />,
        visible: isPatron || operatorRole === 'caissier' || operatorRole === 'gerant',
      },
      {
        id: 'cuisine',
        label: f === 'bar' ? t('navBar') : t('navCuisineBar'),
        icon: <ChefHat className="w-4 h-4" />,
        visible:
          isPatron || operatorRole === 'gerant'
            ? f !== 'bar'
            : operatorRole === 'cuisinier' || operatorRole === 'barman',
      },
      {
        id: 'livraison',
        label: operatorRole === 'livreur' ? t('navMesLivraisons') : t('navLivraisons'),
        icon: <Bike className="w-4 h-4" />,
        visible:
          isPatron || operatorRole === 'gerant'
            ? f === 'resto' || f === 'premium'
            : operatorRole === 'livreur',
      },
      {
        id: 'hotel',
        label: operatorRole === 'menage' ? t('navMesTaches') : t('navHotel'),
        icon: <BedDouble className="w-4 h-4" />,
        visible:
          isPatron || operatorRole === 'gerant'
            ? f === 'premium'
            : operatorRole === 'receptionniste' || operatorRole === 'menage',
      },
      {
        id: 'config',
        label: t('navConfigEquipe'),
        icon: <Users className="w-4 h-4" />,
        visible: isPatron,
      },
      {
        id: 'admin',
        label: t('navStockMenu'),
        icon: <Package className="w-4 h-4" />,
        visible: isPatron || operatorRole === 'gerant',
      },
      {
        id: 'stats',
        label: t('navBilanCompta'),
        icon: <BarChart3 className="w-4 h-4" />,
        visible: isPatron || operatorRole === 'gerant',
      },
    ];
    return all.filter((item) => item.visible);
  }, [etab, isPatron, operatorRole, operatorSexe, roleLabel, t]);

  useEffect(() => {
    if (navItems.length > 0 && !navItems.some((n) => n.id === activeTab)) {
      setActiveTab(navItems[0].id);
    }
  }, [navItems, activeTab]);

  // --------------------------------------------------------------------------
  // EMPLOYEE LOGIN (Code + 4-digit PIN, optional name selection, zero email)
  // --------------------------------------------------------------------------
  const handleEmployeePinLogin = async ({
    codeEtab,
    employeId,
    pin,
  }: {
    codeEtab: string;
    employeId?: string | null;
    pin: string;
  }): Promise<{ok: boolean; error?: string}> => {
    setEmployeeBlockedNotice(null);
    setWorkspaceError(null);
    const cleanCode = codeEtab.trim().toUpperCase();
    const cleanPin = pin.trim();

    if (!isOnline) {
      // Offline verification against cached workspace
      const cached = Object.keys(localStorage)
        .filter((k) => k.startsWith('efa_workspace_cache_v1_'))
        .map((k) => {
          try {
            return JSON.parse(localStorage.getItem(k) || '') as CachedWorkspace;
          } catch {
            return null;
          }
        })
        .find((ws) => ws && ws.etab?.id && ws.etab?.code_etablissement?.toUpperCase() === cleanCode);

      if (!cached || !cached.etab?.id) {
        return {ok: false, error: 'Mode hors-ligne : cet établissement doit d’abord être chargé en ligne.'};
      }
      const cachedEmps = Array.isArray(cached.employes) ? cached.employes : [];
      const emp = employeId
        ? cachedEmps.find((x) => x?.id === employeId)
        : cachedEmps.find((x) => x && x.role !== 'patron' && x.actif && x.pin_code === cleanPin);

      if (!emp || !emp.id || !emp.actif) {
        return {ok: false, error: 'PIN ou identifiant incorrect'};
      }
      const pinMatches =
        emp.pin_code === cleanPin ||
        (emp.pin_code === '****' &&
          employeeSession?.employeId === emp.id &&
          employeeSession?.sessionToken === cleanPin);
      if (!pinMatches) {
        return {ok: false, error: 'PIN ou identifiant incorrect'};
      }
      const resolvedSexe: SexeType =
        emp.sexe === 'femme' || readLocalEmpSexeMap()[emp.id] === 'femme' ? 'femme' : 'homme';
      const nextSess: EmployeeSession = {
        etabId: cached.etab.id,
        codeEtab: cleanCode,
        employeId: emp.id,
        nom: emp.nom,
        role: emp.role as Exclude<RoleType, 'super_admin' | 'patron'>,
        sexe: resolvedSexe,
        sessionToken: `offline:${emp.id}`,
      };
      setEmployeeSession(nextSess);
      try {
        localStorage.setItem(EMPLOYEE_SESSION_KEY, JSON.stringify(nextSess));
      } catch {
        // Ignore
      }
      setActiveOperator({id: emp.id, nom: emp.nom, role: emp.role, sexe: resolvedSexe});
      setActiveTab(getDefaultTabForRole(emp.role));
      applyWorkspaceSnapshot(cached.etab.id, cached, false);
      return {ok: true};
    }

    try {
      const {data, error} = await supabase.rpc('verify_employee_pin_login', {
        p_code_etab: cleanCode,
        p_employe_id: employeId || null,
        p_pin: cleanPin,
      });

      if (error || !data) {
        return {ok: false, error: error?.message || 'PIN ou identifiant incorrect'};
      }

      // Gère les 2 formes possibles : data.employe et data directement (ou tableau)
      const rawPayload = Array.isArray(data) ? data[0] : data;
      const res = (rawPayload && typeof rawPayload === 'object' ? rawPayload : null) as
        | {
            success?: boolean;
            ok?: boolean;
            error?: string;
            message?: string;
            session_token?: string;
            etablissement?: Partial<Etablissement> | null;
            employe?: {
              id?: string;
              etablissement_id?: string;
              nom?: string;
              role?: string;
              sexe?: string | null;
              pin_code?: string;
              actif?: boolean;
            } | null;
            id?: string;
            etablissement_id?: string;
            nom?: string;
            role?: string;
            sexe?: string | null;
            pin_code?: string;
            actif?: boolean;
          }
        | null;

      if (!res || res.success === false || res.ok === false) {
        return {
          ok: false,
          error: res?.error || res?.message || 'PIN ou identifiant incorrect',
        };
      }

      const empObj = res.employe && typeof res.employe === 'object' ? res.employe : res;

      if (!empObj || !empObj.id || !empObj.etablissement_id) {
        return {
          ok: false,
          error: res.error || res.message || 'PIN ou identifiant incorrect',
        };
      }

      if (empObj.actif === false) {
        return {
          ok: false,
          error: 'Accès désactivé par le Patron. Contactez votre responsable.',
        };
      }

      const resolvedEtabId = res.etablissement?.id || empObj.etablissement_id;
      const resolvedRole = (empObj.role || 'serveur') as Exclude<RoleType, 'super_admin' | 'patron'>;
      const resolvedNom = empObj.nom || 'Employé';
      const resolvedSexe: SexeType =
        empObj.sexe === 'femme' || readLocalEmpSexeMap()[empObj.id] === 'femme' ? 'femme' : 'homme';
      saveLocalEmpSexe(empObj.id, resolvedSexe);

      const issuedToken =
        typeof res.session_token === 'string' && res.session_token.length >= 16
          ? res.session_token
          : cleanPin;

      const nextSess: EmployeeSession = {
        etabId: resolvedEtabId,
        codeEtab: cleanCode,
        employeId: empObj.id,
        nom: resolvedNom,
        role: resolvedRole,
        sexe: resolvedSexe,
        sessionToken: issuedToken,
      };

      // Hydratation immédiate depuis le cache local si disponible, sinon depuis res.etablissement
      const cachedWs = loadCachedWorkspace<CachedWorkspace>(resolvedEtabId);
      if (cachedWs && cachedWs.etab?.id) {
        applyWorkspaceSnapshot(resolvedEtabId, cachedWs, false);
      } else if (res.etablissement?.id) {
        setEtab(res.etablissement as Etablissement);
      }

      setEmployeeSession(nextSess);
      try {
        localStorage.setItem(EMPLOYEE_SESSION_KEY, JSON.stringify(nextSess));
      } catch {
        // Ignore
      }
      setActiveOperator({id: empObj.id, nom: resolvedNom, role: resolvedRole, sexe: resolvedSexe});
      setActiveTab(getDefaultTabForRole(resolvedRole));
      return {ok: true};
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'PIN ou identifiant incorrect',
      };
    }
  };

  // Helper to run employee RPC mutations cleanly
  const runEmployeeMutation = async (
    action: string,
    payload: Record<string, unknown>,
    offlineDescription: string
  ): Promise<{ok: boolean; error?: string; data?: unknown}> => {
    if (!employeeSession) return {ok: false, error: 'Session employé manquante'};
    const params = {
      p_etab_id: employeeSession.etabId,
      p_employe_id: employeeSession.employeId,
      p_pin: employeeSession.sessionToken,
      p_action: action,
      p_payload: payload,
    };

    if (!isOnline) {
      const next = enqueueOfflineOp({
        type: 'rpc',
        fn: 'employee_mutate_workspace',
        params,
        description: offlineDescription,
      });
      setPendingOps(next.length);
      return {ok: true};
    }

    const {data, error} = await supabase.rpc('employee_mutate_workspace', params);
    if (error) {
      const lowerMsg = error.message.toLowerCase();
      if (lowerMsg.includes('bloqué') || lowerMsg.includes('refusé') || lowerMsg.includes('expirée')) {
        clearEmployeeSession('Votre accès employé a été désactivé, expiré ou supprimé.');
      }
      return {ok: false, error: error.message};
    }
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange(action);
    return {ok: true, data};
  };

  // --------------------------------------------------------------------------
  // CLIENTS WHATSAPP (Supabase deduplicated table)
  // --------------------------------------------------------------------------
  const handleUpsertClientWhatsApp = async (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
    pieceType?: string | null;
    pieceNumero?: string | null;
  }): Promise<{ok: boolean; error?: string}> => {
    const etabId = etab?.id || employeeSession?.etabId;
    if (!etabId) return {ok: false, error: 'Établissement manquant'};
    const norm = normalizeWhatsAppPhone(params.numero);
    if (!norm || norm.length < 6) {
      return {ok: false, error: 'Numéro WhatsApp invalide'};
    }
    const cleanNom = sanitizeText(params.nom, 120) || 'Client';
    const nowIso = new Date().toISOString();

    // Mise à jour optimiste dédupliquée par numéro normalisé
    setClientsWhatsApp((prev) => {
      const idx = prev.findIndex((c) => normalizeWhatsAppPhone(c.numero) === norm);
      const nextItem: ClientWhatsApp = {
        id: idx >= 0 ? prev[idx].id : `local-wa-${norm}`,
        workspace_id: etabId,
        nom: cleanNom !== 'Client' ? cleanNom : idx >= 0 ? prev[idx].nom : 'Client',
        numero: norm,
        type: params.type,
        dernier_bon: params.dernierBon ?? (idx >= 0 ? prev[idx].dernier_bon : null),
        dernier_montant: params.dernierMontant ?? (idx >= 0 ? prev[idx].dernier_montant : null),
        piece_type: params.pieceType ?? (idx >= 0 ? prev[idx].piece_type : null),
        piece_numero: params.pieceNumero ?? (idx >= 0 ? prev[idx].piece_numero : null),
        date_creation: nowIso,
      };
      const updated = idx >= 0 ? prev.map((c, i) => (i === idx ? nextItem : c)) : [nextItem, ...prev];
      return updated;
    });

    if (!isOnline) {
      return {ok: true};
    }

    if (isEmployeeMode && employeeSession) {
      try {
        const {error} = await supabase.rpc('employee_mutate_workspace', {
          p_etab_id: employeeSession.etabId,
          p_employe_id: employeeSession.employeId,
          p_pin: employeeSession.sessionToken,
          p_action: 'upsert_client_whatsapp',
          p_payload: {
            nom: cleanNom,
            numero: norm,
            type: params.type,
            dernier_bon: params.dernierBon || '',
            dernier_montant: params.dernierMontant ?? null,
            piece_type: params.pieceType || '',
            piece_numero: params.pieceNumero || '',
          },
        });
        if (!error) {
          void loadWorkspace(etabId);
        }
      } catch {
        // Ignore if schema migration not yet applied
      }
      return {ok: true};
    }

    try {
      const upsertRow: Record<string, unknown> = {
        workspace_id: etabId,
        nom: cleanNom,
        numero: norm,
        type: params.type,
        dernier_bon: params.dernierBon ?? null,
        dernier_montant: params.dernierMontant ?? null,
        date_creation: nowIso,
      };
      if (params.pieceType) upsertRow.piece_type = params.pieceType;
      if (params.pieceNumero) upsertRow.piece_numero = params.pieceNumero;

      let {error} = await supabase
        .from('clients_whatsapp')
        .upsert(upsertRow, {onConflict: 'workspace_id,numero'});
      if (error && error.message.toLowerCase().includes('piece_')) {
        delete upsertRow.piece_type;
        delete upsertRow.piece_numero;
        const retry = await supabase
          .from('clients_whatsapp')
          .upsert(upsertRow, {onConflict: 'workspace_id,numero'});
        error = retry.error;
      }
      if (!error) {
        void loadWorkspace(etabId);
      }
    } catch {
      // Ignore if table not yet migrated in Supabase
    }
    return {ok: true};
  };

  const handleDeleteClientWhatsApp = async (id: string): Promise<{ok: boolean; error?: string}> => {
    setClientsWhatsApp((prev) => prev.filter((c) => c.id !== id));
    if (id.startsWith('local-wa-') || id.startsWith('cmd-') || id.startsWith('liv-') || id.startsWith('pay-') || id.startsWith('sej-') || id.startsWith('res-')) {
      return {ok: true};
    }
    if (isEmployeeMode) {
      return runEmployeeMutation('delete_client_whatsapp', {id}, 'Suppression client WhatsApp');
    }
    const {error} = await supabase.from('clients_whatsapp').delete().eq('id', id);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  // --------------------------------------------------------------------------
  // MUTATIONS (Patron Supabase direct OR Employee PIN RPC + Offline Queue)
  // --------------------------------------------------------------------------
  const handleCreateCommande = async (
    payload: Omit<Commande, 'id' | 'created_at' | 'validated_at' | 'paid_at'> & {
      validated_at?: string | null;
    }
  ) => {
    const validCmd = validateWithSchema(CreateCommandeSchema, {
      ...payload,
      cible: sanitizeText(payload.cible, 120),
      serveur_nom: sanitizeText(payload.serveur_nom, 120),
      client_nom: payload.client_nom ? sanitizeText(payload.client_nom, 120) : null,
      client_tel: payload.client_tel ? sanitizeText(payload.client_tel, 30) : null,
      note: payload.note ? sanitizeMultilineText(payload.note, 400) : null,
    });
    if (!validCmd.ok) {
      return {ok: false, error: validCmd.error};
    }
    const syncClientWa = () => {
      if (payload.client_tel && normalizeWhatsAppPhone(payload.client_tel).length >= 6) {
        void handleUpsertClientWhatsApp({
          nom: payload.client_nom,
          numero: payload.client_tel,
          type:
            payload.type_service === 'Chambre'
              ? 'hotel'
              : payload.type_service === 'Livraison'
              ? 'livraison'
              : 'resto',
          dernierBon: payload.numero_bon,
          dernierMontant: payload.montant_total,
        });
      }
    };

    if (isEmployeeMode) {
      if (!isOnline) {
        const localCmd: Commande = {
          ...payload,
          id: `offline-${Date.now()}`,
          created_at: new Date().toISOString(),
          validated_at: payload.validated_at ?? null,
          paid_at: null,
        };
        setCommandes((prev) => [localCmd, ...prev]);
      }
      const res = await runEmployeeMutation(
        'create_commande',
        payload as unknown as Record<string, unknown>,
        `Commande ${payload.numero_bon}`
      );
      if (res.ok) syncClientWa();
      return {ok: res.ok, error: res.error, numeroBon: payload.numero_bon};
    }

    if (!isOnline) {
      const localCmd: Commande = {
        ...payload,
        id: `offline-${Date.now()}`,
        created_at: new Date().toISOString(),
        validated_at: payload.validated_at ?? null,
        paid_at: null,
      };
      setCommandes((prev) => [localCmd, ...prev]);
      const next = enqueueOfflineOp({
        type: 'insert',
        table: 'commandes',
        payload,
        description: `Commande ${payload.numero_bon}`,
      });
      setPendingOps(next.length);
      syncClientWa();
      return {ok: true, numeroBon: payload.numero_bon};
    }

    const insertPayload: Record<string, unknown> = {...payload};
    if (payload.validated_at === undefined) {
      delete insertPayload.validated_at;
    }
    const {data, error} = await supabase.from('commandes').insert(insertPayload).select().single();
    if (error) return {ok: false, error: error.message};
    if (data) setCommandes((prev) => [data as Commande, ...prev]);
    syncClientWa();
    broadcastWorkspaceChange('create_commande');
    return {ok: true, numeroBon: payload.numero_bon};
  };

  const handleValidateCommande = async (commande: Commande, caissierNom: string) => {
    const patch = {
      statut_caisse: 'VALIDEE' as const,
      caissier_nom: caissierNom,
      validated_at: new Date().toISOString(),
    };

    if (isEmployeeMode) {
      if (!isOnline) {
        setCommandes((prev) => prev.map((c) => (c.id === commande.id ? {...c, ...patch} : c)));
      }
      return runEmployeeMutation(
        'validate_commande',
        {id: commande.id, caissier_nom: caissierNom},
        `Validation ${commande.numero_bon}`
      );
    }

    if (!isOnline || commande.id.startsWith('offline-')) {
      setCommandes((prev) => prev.map((c) => (c.id === commande.id ? {...c, ...patch} : c)));
      const next = enqueueOfflineOp({
        type: 'update',
        table: 'commandes',
        match: {numero_bon: commande.numero_bon, etablissement_id: commande.etablissement_id},
        payload: patch,
        description: `Validation ${commande.numero_bon}`,
      });
      setPendingOps(next.length);
      return {ok: true};
    }

    const {error} = await supabase.from('commandes').update(patch).eq('id', commande.id);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('validate_commande');
    return {ok: true};
  };

  const handleEncaisserCommande = async ({
    commande,
    mode,
    caissierNom,
    clientNom,
    clientTel,
    reference,
    chambreId,
    sejourId,
    cible,
    typeService,
  }: {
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
  }) => {
    if (!etab) return {ok: false, error: 'Établissement introuvable'};
    if (mode !== 'SUR_CHAMBRE' && !isValidPaymentMode(mode)) {
      return {ok: false, error: 'Mode de paiement invalide'};
    }
    const nextStatus: Commande['statut_caisse'] =
      mode === 'SUR_CHAMBRE' ? 'SUR_CHAMBRE' : mode === 'credit' ? 'CREDIT' : 'ENCAISSEE';
    const resolvedSejourId = sejourId || commande.sejour_id;
    const cmdPatch: Record<string, unknown> = {
      statut_caisse: nextStatus,
      caissier_nom: caissierNom,
      paid_at: mode === 'SUR_CHAMBRE' ? null : new Date().toISOString(),
    };
    if (chambreId) cmdPatch.chambre_id = chambreId;
    if (resolvedSejourId) cmdPatch.sejour_id = resolvedSejourId;
    if (cible) cmdPatch.cible = cible;
    if (typeService) cmdPatch.type_service = typeService;
    if (mode === 'SUR_CHAMBRE' && !commande.validated_at) {
      cmdPatch.validated_at = new Date().toISOString();
    }

    if (isEmployeeMode) {
      if (!isOnline) {
        setCommandes((prev) =>
          prev.map((c) => (c.id === commande.id ? {...c, ...(cmdPatch as Partial<Commande>)} : c))
        );
      }
      return runEmployeeMutation(
        'encaisser_commande',
        {
          commande_id: commande.id,
          chambre_id: chambreId || '',
          sejour_id: resolvedSejourId || '',
          cible: cible || '',
          type_service: typeService || '',
          statut_caisse: nextStatus,
          mode_paiement: mode,
          montant: commande.montant_total,
          client_nom: clientNom || '',
          client_tel: clientTel || '',
          est_regle: mode !== 'credit',
          caissier_nom: caissierNom,
          reference: reference || '',
        },
        `Encaissement ${commande.numero_bon}`
      );
    }

    if (!isOnline) {
      setCommandes((prev) =>
        prev.map((c) => (c.id === commande.id ? {...c, ...(cmdPatch as Partial<Commande>)} : c))
      );
      enqueueOfflineOp({
        type: 'update',
        table: 'commandes',
        match: {numero_bon: commande.numero_bon, etablissement_id: etab.id},
        payload: cmdPatch,
        description: `Encaissement ${commande.numero_bon}`,
      });
      if (mode !== 'SUR_CHAMBRE') {
        const payPayload = {
          etablissement_id: etab.id,
          commande_id: commande.id.startsWith('offline-') ? null : commande.id,
          sejour_id: resolvedSejourId,
          type_paiement: 'commande',
          mode_paiement: mode,
          montant: commande.montant_total,
          client_nom: clientNom || null,
          client_tel: clientTel || null,
          est_regle: mode !== 'credit',
          caissier_nom: caissierNom,
          reference: reference || null,
        };
        const next = enqueueOfflineOp({
          type: 'insert',
          table: 'paiements',
          payload: payPayload,
          description: `Paiement ${commande.numero_bon}`,
        });
        setPendingOps(next.length);
      }
      return {ok: true};
    }

    const {error: cmdErr} = await supabase.from('commandes').update(cmdPatch).eq('id', commande.id);
    if (cmdErr) return {ok: false, error: cmdErr.message};

    if (mode !== 'SUR_CHAMBRE') {
      const {error: payErr} = await supabase.from('paiements').insert({
        etablissement_id: etab.id,
        commande_id: commande.id,
        sejour_id: resolvedSejourId,
        type_paiement: 'commande',
        mode_paiement: mode,
        montant: commande.montant_total,
        client_nom: clientNom || null,
        client_tel: clientTel || null,
        est_regle: mode !== 'credit',
        caissier_nom: caissierNom,
        reference: reference || null,
      });
      if (payErr) return {ok: false, error: payErr.message};
    }

    await loadWorkspace(etab.id);
    broadcastWorkspaceChange('encaisser_commande');
    return {ok: true};
  };

  const handleSettleCredit = async (
    paiement: Paiement,
    mode: Exclude<ModePaiement, 'credit'>,
    caissierNom: string
  ) => {
    if (!etab) return {ok: false, error: 'Établissement introuvable'};
    if (isEmployeeMode) {
      return runEmployeeMutation(
        'settle_credit',
        {
          paiement_id: paiement.id,
          commande_id: paiement.commande_id || '',
          mode_paiement: mode,
          montant: paiement.montant,
          client_nom: paiement.client_nom || '',
          client_tel: paiement.client_tel || '',
          caissier_nom: caissierNom,
          reference: `REG-${paiement.id.slice(0, 6)}`,
        },
        `Règlement crédit ${paiement.client_nom || ''}`
      );
    }

    const {error: updErr} = await supabase
      .from('paiements')
      .update({est_regle: true})
      .eq('id', paiement.id);
    if (updErr) return {ok: false, error: updErr.message};

    const {error: insErr} = await supabase.from('paiements').insert({
      etablissement_id: etab.id,
      commande_id: paiement.commande_id,
      type_paiement: 'reglement_credit',
      mode_paiement: mode,
      montant: paiement.montant,
      client_nom: paiement.client_nom,
      client_tel: paiement.client_tel,
      est_regle: true,
      caissier_nom: caissierNom,
      reference: `REG-${paiement.id.slice(0, 6)}`,
    });
    if (insErr) return {ok: false, error: insErr.message};

    await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleUpdateKitchenStatus = async (
    commande: Commande,
    status: 'EN_PREPARATION' | 'PRET' | 'SERVI'
  ) => {
    if (isEmployeeMode) {
      setCommandes((prev) =>
        prev.map((c) => (c.id === commande.id ? {...c, statut_cuisine: status} : c))
      );
      return runEmployeeMutation(
        'update_kitchen_status',
        {id: commande.id, statut_cuisine: status},
        `Cuisine ${commande.numero_bon} -> ${status}`
      );
    }

    if (!isOnline) {
      setCommandes((prev) =>
        prev.map((c) => (c.id === commande.id ? {...c, statut_cuisine: status} : c))
      );
      const next = enqueueOfflineOp({
        type: 'update',
        table: 'commandes',
        match: {numero_bon: commande.numero_bon, etablissement_id: commande.etablissement_id},
        payload: {statut_cuisine: status},
        description: `Cuisine ${commande.numero_bon} -> ${status}`,
      });
      setPendingOps(next.length);
      return {ok: true};
    }

    const {error} = await supabase
      .from('commandes')
      .update({statut_cuisine: status})
      .eq('id', commande.id);
    if (error) return {ok: false, error: error.message};
    setCommandes((prev) =>
      prev.map((c) => (c.id === commande.id ? {...c, statut_cuisine: status} : c))
    );
    broadcastWorkspaceChange('update_kitchen_status');
    return {ok: true};
  };

  const handleCreateDeliveryOrder = async (params: {
    clientNom: string;
    clientTel: string;
    quartier: string;
    adresseDetail: string;
    fraisLivraison: number;
    items: CommandeItem[];
    livreurId: string | null;
    livreurNom: string | null;
    operateurNom: string;
  }) => {
    if (!etab) return {ok: false, error: 'Établissement introuvable'};
    const validDel = validateWithSchema(DeliveryOrderSchema, {
      clientNom: sanitizeText(params.clientNom, 120),
      clientTel: sanitizeText(params.clientTel, 30),
      quartier: sanitizeText(params.quartier, 80),
      adresseDetail: sanitizeText(params.adresseDetail, 250),
      fraisLivraison: Math.round(Number(params.fraisLivraison)),
      items: params.items,
    });
    if (!validDel.ok) {
      return {ok: false, error: validDel.error};
    }
    const montantItems = validDel.data.items.reduce((s, i) => s + i.prix * i.quantite, 0);
    const total = montantItems + validDel.data.fraisLivraison;
    const numeroBon = `LIV-${Math.floor(1000 + Math.random() * 9000)}`;

    if (isEmployeeMode) {
      const res = await runEmployeeMutation(
        'create_delivery',
        {
          numero_bon: numeroBon,
          cible: `Livraison · ${params.quartier}`,
          operateur_nom: params.operateurNom,
          items: params.items,
          montant_items: montantItems,
          frais_livraison: params.fraisLivraison,
          montant_total: total,
          client_nom: params.clientNom,
          client_tel: params.clientTel,
          quartier: params.quartier,
          adresse_detail: params.adresseDetail,
          livreur_id: params.livreurId || '',
          livreur_nom: params.livreurNom || '',
        },
        `Livraison ${numeroBon}`
      );
      if (res.ok && params.clientTel) {
        void handleUpsertClientWhatsApp({
          nom: params.clientNom,
          numero: params.clientTel,
          type: 'livraison',
          dernierBon: numeroBon,
          dernierMontant: total,
        });
      }
      return res;
    }

    // Circuit strict : Gérant crée (EN_ATTENTE) -> Caisse valide -> Cuisine prépare -> Livreur Démarre -> Livré -> ramène argent -> Caisse Encaisse
    const {data: cmdData, error: cmdErr} = await supabase
      .from('commandes')
      .insert({
        etablissement_id: etab.id,
        numero_bon: numeroBon,
        type_service: 'Livraison',
        cible: `Livraison · ${params.quartier}`,
        serveur_id: activeOperator?.id || null,
        serveur_nom: params.operateurNom,
        items: params.items,
        montant_items: montantItems,
        frais_livraison: params.fraisLivraison,
        montant_total: total,
        statut_caisse: 'EN_ATTENTE',
        statut_cuisine: 'EN_ATTENTE',
        client_nom: params.clientNom,
        client_tel: params.clientTel,
        validated_at: null,
      })
      .select()
      .single();

    if (cmdErr || !cmdData) return {ok: false, error: cmdErr?.message || 'Erreur commande livraison'};

    const {error: livErr} = await supabase.from('livraisons').insert({
      etablissement_id: etab.id,
      commande_id: (cmdData as Commande).id,
      client_nom: params.clientNom,
      client_tel: params.clientTel,
      quartier: params.quartier,
      adresse_detail: params.adresseDetail,
      frais_livraison: params.fraisLivraison,
      montant_a_encaisser: total,
      livreur_id: params.livreurId,
      livreur_nom: params.livreurNom,
      statut: 'EN_ATTENTE',
    });

    if (livErr) return {ok: false, error: livErr.message};
    if (params.clientTel) {
      void handleUpsertClientWhatsApp({
        nom: params.clientNom,
        numero: params.clientTel,
        type: 'livraison',
        dernierBon: numeroBon,
        dernierMontant: total,
      });
    }
    await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleUpdateDeliveryStatus = async (
    livraison: Livraison,
    statut: 'EN_COURS' | 'LIVRE',
    livreurNom: string
  ) => {
    if (!etab) return {ok: false, error: 'Établissement introuvable'};
    const nowIso = new Date().toISOString();
    const nextLivreurId = activeOperator?.id || livraison.livreur_id || null;

    if (isEmployeeMode) {
      setLivraisons((prev) =>
        prev.map((l) =>
          l.id === livraison.id
            ? {
                ...l,
                statut,
                livreur_nom: livreurNom,
                livreur_id: nextLivreurId,
                ...(statut === 'LIVRE' ? {delivered_at: nowIso} : {}),
              }
            : l
        )
      );
      return runEmployeeMutation(
        'update_delivery_status',
        {
          livraison_id: livraison.id,
          commande_id: livraison.commande_id,
          statut,
          livreur_nom: livreurNom,
          montant: livraison.montant_a_encaisser,
          client_nom: livraison.client_nom,
          client_tel: livraison.client_tel,
        },
        `Livraison ${livraison.client_nom} -> ${statut}`
      );
    }

    const patch = {
      statut,
      livreur_nom: livreurNom,
      ...(nextLivreurId ? {livreur_id: nextLivreurId} : {}),
      ...(statut === 'LIVRE' ? {delivered_at: nowIso} : {}),
    };
    const {error} = await supabase.from('livraisons').update(patch).eq('id', livraison.id);
    if (error) return {ok: false, error: error.message};

    setLivraisons((prev) =>
      prev.map((l) => (l.id === livraison.id ? {...l, ...patch} : l))
    );
    await loadWorkspace(etab.id);
    return {ok: true};
  };

  // Hotel mutations
  const handleCreateChambre = async (c: Omit<Chambre, 'id' | 'created_at'>) => {
    const validCh = validateWithSchema(ChambreSchema, {
      ...c,
      numero: sanitizeText(c.numero, 20),
      photo_url: sanitizeImageUrl(c.photo_url),
    });
    if (!validCh.ok) return {ok: false, error: validCh.error};
    const {error} = await supabase.from('chambres').insert({
      ...validCh.data,
      photo_url: validCh.data.photo_url ?? null,
    });
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('create_chambre');
    return {ok: true};
  };

  const handleUpdateChambreStatut = async (chambreId: string, statut: ChambreStatut) => {
    setChambres((prev) => prev.map((c) => (c.id === chambreId ? {...c, statut} : c)));
    if (statut === 'LIBRE') {
      setMenageTasks((prev) =>
        prev.map((m) =>
          m.chambre_id === chambreId && m.statut !== 'NETTOYEE'
            ? {...m, statut: 'NETTOYEE', agent_nom: operatorName, completed_at: new Date().toISOString()}
            : m
        )
      );
    }
    if (isEmployeeMode) {
      return runEmployeeMutation('update_chambre_statut', {chambre_id: chambreId, statut}, `Chambre -> ${statut}`);
    }
    const {error} = await supabase.from('chambres').update({statut}).eq('id', chambreId);
    if (error) return {ok: false, error: error.message};

    if (statut === 'LIBRE') {
      await supabase
        .from('menage')
        .update({statut: 'NETTOYEE', agent_nom: operatorName, completed_at: new Date().toISOString()})
        .eq('chambre_id', chambreId)
        .neq('statut', 'NETTOYEE');
    } else if (statut === 'EN_NETTOYAGE' && etab?.id) {
      const {data: existingPending} = await supabase
        .from('menage')
        .select('id')
        .eq('chambre_id', chambreId)
        .neq('statut', 'NETTOYEE')
        .limit(1);
      if (!existingPending || existingPending.length === 0) {
        const roomNum = chambres.find((c) => c.id === chambreId)?.numero || '';
        if (roomNum) {
          await supabase.from('menage').insert({
            etablissement_id: etab.id,
            chambre_id: chambreId,
            chambre_numero: roomNum,
            statut: 'A_NETTOYER',
          });
        }
      }
    }

    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('update_chambre_statut');
    return {ok: true};
  };

  const handleCheckIn = async (payload: CheckInPayload) => {
    const validCi = validateWithSchema(CheckInSchema, payload);
    if (!validCi.ok) return {ok: false, error: validCi.error};
    const syncHotelClient = () => {
      if (payload.client_tel) {
        void handleUpsertClientWhatsApp({
          nom: payload.client_nom,
          numero: payload.client_tel,
          type: 'hotel',
          dernierBon: `CH-${payload.chambre_numero}`,
          dernierMontant: payload.montant_chambre,
          pieceType: payload.piece_type || null,
          pieceNumero: payload.piece_numero || payload.piece_identite || null,
        });
      }
    };

    if (isEmployeeMode) {
      const res = await runEmployeeMutation(
        'check_in',
        payload as unknown as Record<string, unknown>,
        `Check-in ${payload.chambre_numero}`
      );
      if (res.ok) syncHotelClient();
      return res;
    }

    const {reservation_id, paiement_immediat_mode, ...sejourCols} = payload;
    let sejInsert = await supabase
      .from('sejours')
      .insert({...sejourCols, statut: 'EN_COURS'})
      .select('id')
      .single();

    if (sejInsert.error && sejInsert.error.message.toLowerCase().includes('piece_')) {
      const {piece_type: _pt, piece_numero: _pn, ...fallbackCols} = sejourCols;
      sejInsert = await supabase
        .from('sejours')
        .insert({...fallbackCols, statut: 'EN_COURS'})
        .select('id')
        .single();
    }

    if (sejInsert.error) return {ok: false, error: sejInsert.error.message};

    await supabase.from('chambres').update({statut: 'OCCUPEE'}).eq('id', sejourCols.chambre_id);

    if (reservation_id) {
      await supabase.from('reservations').update({statut: 'HONOREE'}).eq('id', reservation_id);
    }

    if (paiement_immediat_mode && !reservation_id && sejourCols.montant_chambre > 0) {
      await supabase.from('paiements').insert({
        etablissement_id: sejourCols.etablissement_id,
        sejour_id: sejInsert.data?.id || null,
        type_paiement: 'sejour_checkout',
        mode_paiement: paiement_immediat_mode,
        montant: sejourCols.montant_chambre,
        client_nom: sejourCols.client_nom,
        client_tel: sejourCols.client_tel,
        est_regle: true,
        caissier_nom: sejourCols.receptionniste_nom,
        reference: `CHECKIN-CH-${sejourCols.chambre_numero}`,
      });
    }

    syncHotelClient();
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('check_in');
    return {ok: true};
  };

  const handleCheckOut = async ({
    sejour,
    supplementProlongation,
    montantTotalFacture,
    modePaiement,
    caissierNom,
  }: {
    sejour: Sejour;
    supplementProlongation: number;
    montantTotalFacture: number;
    modePaiement: Exclude<ModePaiement, 'credit'>;
    caissierNom: string;
  }) => {
    if (!etab) return {ok: false, error: 'Établissement introuvable'};
    setChambres((prev) =>
      prev.map((c) => (c.id === sejour.chambre_id ? {...c, statut: 'EN_NETTOYAGE'} : c))
    );

    if (isEmployeeMode) {
      return runEmployeeMutation(
        'check_out',
        {
          sejour_id: sejour.id,
          supplement_prolongation: supplementProlongation,
          montant: montantTotalFacture,
          mode_paiement: modePaiement,
          client_nom: sejour.client_nom,
          client_tel: sejour.client_tel,
          caissier_nom: caissierNom,
          reference: `CH-${sejour.chambre_numero}`,
        },
        `Check-out Ch. ${sejour.chambre_numero}`
      );
    }

    const nowIso = new Date().toISOString();

    const {error: sejErr} = await supabase
      .from('sejours')
      .update({
        supplement_prolongation: supplementProlongation,
        heure_depart_reelle: nowIso,
        statut: 'TERMINE',
      })
      .eq('id', sejour.id);
    if (sejErr) return {ok: false, error: sejErr.message};

    await supabase
      .from('chambres')
      .update({statut: 'EN_NETTOYAGE'})
      .eq('id', sejour.chambre_id);

    const {data: existingClean} = await supabase
      .from('menage')
      .select('id')
      .eq('chambre_id', sejour.chambre_id)
      .neq('statut', 'NETTOYEE')
      .limit(1);
    if (!existingClean || existingClean.length === 0) {
      await supabase.from('menage').insert({
        etablissement_id: etab.id,
        chambre_id: sejour.chambre_id,
        chambre_numero: sejour.chambre_numero,
        sejour_id: sejour.id,
        statut: 'A_NETTOYER',
      });
    }

    await supabase
      .from('commandes')
      .update({statut_caisse: 'ENCAISSEE', paid_at: nowIso})
      .eq('sejour_id', sejour.id)
      .eq('statut_caisse', 'SUR_CHAMBRE');

    if (montantTotalFacture > 0) {
      const {error: payErr} = await supabase.from('paiements').insert({
        etablissement_id: etab.id,
        sejour_id: sejour.id,
        type_paiement: 'sejour_checkout',
        mode_paiement: modePaiement,
        montant: montantTotalFacture,
        client_nom: sejour.client_nom,
        client_tel: sejour.client_tel,
        est_regle: true,
        caissier_nom: caissierNom,
        reference: `CH-${sejour.chambre_numero}`,
      });
      if (payErr) return {ok: false, error: payErr.message};
    }

    await loadWorkspace(etab.id);
    broadcastWorkspaceChange('check_out');
    return {ok: true};
  };

  const handleCreateReservation = async (payload: CreateReservationPayload) => {
    const validRes = validateWithSchema(ReservationSchema, payload);
    if (!validRes.ok) return {ok: false, error: validRes.error};
    const syncResClient = () => {
      if (payload.client_tel) {
        void handleUpsertClientWhatsApp({
          nom: payload.client_nom,
          numero: payload.client_tel,
          type: 'hotel',
          dernierBon: 'RES',
          dernierMontant: payload.acompte,
        });
      }
    };

    if (isEmployeeMode) {
      const res = await runEmployeeMutation(
        'create_reservation',
        {...payload, caissier_nom: operatorName} as unknown as Record<string, unknown>,
        'Nouvelle réservation'
      );
      if (res.ok) syncResClient();
      return res;
    }

    const {mode_paiement, ...resCols} = payload;
    const {error} = await supabase.from('reservations').insert({...resCols, statut: 'CONFIRMEE'});
    if (error) return {ok: false, error: error.message};
    const {data: chRow} = await supabase
      .from('chambres')
      .update({statut: 'RESERVEE'})
      .eq('id', resCols.chambre_id)
      .select('numero')
      .maybeSingle();

    if (resCols.acompte > 0) {
      await supabase.from('paiements').insert({
        etablissement_id: resCols.etablissement_id,
        type_paiement: 'acompte_reservation',
        mode_paiement: mode_paiement || 'espèces',
        montant: resCols.acompte,
        client_nom: resCols.client_nom,
        client_tel: resCols.client_tel,
        est_regle: true,
        caissier_nom: operatorName,
        reference: `RES-CH-${(chRow as {numero?: string} | null)?.numero || ''}`,
      });
    }

    syncResClient();
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('create_reservation');
    return {ok: true};
  };

  const handleUpdateReservationStatut = async (
    resId: string,
    chambreId: string,
    statut: 'HONOREE' | 'ANNULEE'
  ) => {
    if (isEmployeeMode) {
      await runEmployeeMutation(
        'update_reservation_statut',
        {reservation_id: resId, chambre_id: chambreId, statut},
        `Réservation -> ${statut}`
      );
      return;
    }
    await supabase.from('reservations').update({statut}).eq('id', resId);
    if (statut === 'ANNULEE') {
      await supabase.from('chambres').update({statut: 'LIBRE'}).eq('id', chambreId);
    }
    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('update_reservation_statut');
  };

  const handleCreateTableReservation = async (
    payload: Omit<ReservationTable, 'id' | 'created_at' | 'statut'>
  ): Promise<{ok: boolean; error?: string}> => {
    const validTr = validateWithSchema(TableReservationSchema, payload);
    if (!validTr.ok) return {ok: false, error: validTr.error};
    const syncTableClient = () => {
      if (payload.client_tel) {
        void handleUpsertClientWhatsApp({
          nom: payload.client_nom,
          numero: payload.client_tel,
          type: 'resto',
          dernierBon: `RES-TABLE-${payload.numero_table}`,
        });
      }
    };

    if (isEmployeeMode) {
      const res = await runEmployeeMutation(
        'create_table_reservation',
        {...payload, statut: 'EN_ATTENTE'} as unknown as Record<string, unknown>,
        `Réservation Table ${payload.numero_table}`
      );
      if (res.ok) syncTableClient();
      return res;
    }

    const {error} = await supabase.from('reservations_tables').insert({...payload, statut: 'EN_ATTENTE'});
    if (error) return {ok: false, error: error.message};
    syncTableClient();
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleUpdateTableReservationStatut = async (
    id: string,
    statut: 'VALIDEE' | 'ANNULEE'
  ): Promise<{ok: boolean; error?: string}> => {
    if (isEmployeeMode) {
      return runEmployeeMutation(
        'update_table_reservation_statut',
        {id, statut},
        `Réservation table -> ${statut}`
      );
    }
    const {error} = await supabase.from('reservations_tables').update({statut}).eq('id', id);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleCleanRoom = async (task: MenageTask, agentNom: string) => {
    const nowIso = new Date().toISOString();
    setMenageTasks((prev) =>
      prev.map((m) =>
        m.id === task.id || m.chambre_id === task.chambre_id
          ? {...m, statut: 'NETTOYEE', agent_nom: agentNom, completed_at: nowIso}
          : m
      )
    );
    setChambres((prev) =>
      prev.map((c) => (c.id === task.chambre_id ? {...c, statut: 'LIBRE'} : c))
    );

    if (isEmployeeMode) {
      return runEmployeeMutation(
        'clean_room',
        {task_id: task.id, chambre_id: task.chambre_id, agent_nom: agentNom},
        `Ménage Ch. ${task.chambre_numero}`
      );
    }
    if (!task.id.startsWith('virtual-')) {
      const {error: mErr} = await supabase
        .from('menage')
        .update({statut: 'NETTOYEE', agent_nom: agentNom, completed_at: nowIso})
        .eq('id', task.id);
      if (mErr) return {ok: false, error: mErr.message};
    }
    await supabase
      .from('menage')
      .update({statut: 'NETTOYEE', agent_nom: agentNom, completed_at: nowIso})
      .eq('chambre_id', task.chambre_id)
      .neq('statut', 'NETTOYEE');

    const {error: chErr} = await supabase
      .from('chambres')
      .update({statut: 'LIBRE'})
      .eq('id', task.chambre_id);
    if (chErr) return {ok: false, error: chErr.message};

    if (etab?.id) await loadWorkspace(etab.id);
    broadcastWorkspaceChange('clean_room');
    return {ok: true};
  };

  // Menu & Stock mutations (Patron Supabase direct OR Gérant via Employee PIN RPC)
  const handleCreateMenu = async (m: Omit<MenuItem, 'id' | 'created_at' | 'actif'>) => {
    const validMenu = validateWithSchema(MenuSchema, {
      ...m,
      nom: sanitizeText(m.nom, 120),
      photo_url: sanitizeImageUrl(m.photo_url),
    });
    if (!validMenu.ok) return {ok: false, error: validMenu.error};
    const cleanMenu = {...validMenu.data, photo_url: validMenu.data.photo_url ?? null};
    if (isEmployeeMode) {
      return runEmployeeMutation(
        'create_menu',
        cleanMenu as unknown as Record<string, unknown>,
        `Ajout menu ${cleanMenu.nom}`
      );
    }
    const {error} = await supabase.from('menus').insert({...cleanMenu, actif: true});
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleToggleMenuFlag = async (
    id: string,
    field: 'est_plat_du_jour' | 'est_epuise',
    val: boolean
  ) => {
    setMenus((prev) => prev.map((m) => (m.id === id ? {...m, [field]: val} : m)));
    if (isEmployeeMode) {
      await runEmployeeMutation('toggle_menu_flag', {id, field, val}, `Mise à jour menu`);
      return;
    }
    await supabase.from('menus').update({[field]: val}).eq('id', id);
    if (etab?.id) await loadWorkspace(etab.id);
  };

  const handleDeleteMenu = async (id: string): Promise<{ok: boolean; error?: string}> => {
    if (isEmployeeMode) {
      const res = await runEmployeeMutation('delete_menu', {id}, 'Suppression menu');
      if (res.ok) {
        setMenus((prev) => prev.filter((m) => m.id !== id));
      }
      return res;
    }
    const {error} = await supabase.from('menus').delete().eq('id', id);
    if (error) return {ok: false, error: error.message};
    setMenus((prev) => prev.filter((m) => m.id !== id));
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleCreateStock = async (s: Omit<StockItem, 'id' | 'updated_at'>) => {
    const validStock = validateWithSchema(StockSchema, {
      ...s,
      nom: sanitizeText(s.nom, 120),
      unite: sanitizeText(s.unite, 40),
    });
    if (!validStock.ok) return {ok: false, error: validStock.error};
    if (isEmployeeMode) {
      return runEmployeeMutation(
        'create_stock',
        validStock.data as unknown as Record<string, unknown>,
        `Ajout stock ${validStock.data.nom}`
      );
    }
    const {error} = await supabase.from('stock').insert(validStock.data);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleDeleteStock = async (id: string): Promise<{ok: boolean; error?: string}> => {
    if (isEmployeeMode) {
      const res = await runEmployeeMutation('delete_stock', {id}, 'Suppression stock');
      if (res.ok) {
        setStock((prev) => prev.filter((s) => s.id !== id));
      }
      return res;
    }
    const {error} = await supabase.from('stock').delete().eq('id', id);
    if (error) return {ok: false, error: error.message};
    setStock((prev) => prev.filter((s) => s.id !== id));
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleApprovisionner = async (a: Omit<Approvisionnement, 'id' | 'created_at'>) => {
    const validAppro = validateWithSchema(ApprovisionnementSchema, a);
    if (!validAppro.ok) return {ok: false, error: validAppro.error};
    if (isEmployeeMode) {
      return runEmployeeMutation(
        'approvisionner',
        validAppro.data as unknown as Record<string, unknown>,
        'Approvisionnement stock'
      );
    }
    const {error} = await supabase.from('approvisionnements').insert(validAppro.data);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleCreateEmploye = async (
    e: Omit<Employe, 'id' | 'created_at' | 'profil_id' | 'actif'>
  ) => {
    const desiredSexe: SexeType = e.sexe === 'femme' ? 'femme' : 'homme';
    const validEmp = validateWithSchema(EmployeCreateSchema, {
      ...e,
      nom: sanitizeText(e.nom, 120),
      sexe: desiredSexe,
    });
    if (!validEmp.ok) return {ok: false, error: validEmp.error};

    let insertRes = await supabase
      .from('employes')
      .insert({...validEmp.data, actif: true})
      .select('id')
      .single();

    if (insertRes.error && insertRes.error.message.toLowerCase().includes('sexe')) {
      const {sexe: _omitSexe, ...withoutSexe} = validEmp.data;
      insertRes = await supabase
        .from('employes')
        .insert({...withoutSexe, actif: true})
        .select('id')
        .single();
    }

    if (insertRes.error) return {ok: false, error: insertRes.error.message};
    if (insertRes.data?.id) {
      saveLocalEmpSexe(insertRes.data.id, desiredSexe);
    }
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleUpdateEmployeRole = async (emp: Employe, role: Employe['role']) => {
    const {error} = await supabase.from('employes').update({role}).eq('id', emp.id);
    if (error) return {ok: false, error: error.message};
    if (activeOperator?.id === emp.id) {
      setActiveOperator({id: emp.id, nom: emp.nom, role, sexe: emp.sexe || 'homme'});
    }
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleResetEmployePin = async (emp: Employe, newPin: string) => {
    const cleanPin = newPin.replace(/\D/g, '').slice(0, 4);
    if (!/^\d{4}$/.test(cleanPin)) {
      return {ok: false, error: 'Le code PIN doit comporter 4 chiffres.'};
    }
    const {error} = await supabase.from('employes').update({pin_code: cleanPin}).eq('id', emp.id);
    if (error) return {ok: false, error: error.message};
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleToggleEmployeActif = async (emp: Employe) => {
    const nextActif = !emp.actif;
    const {error} = await supabase.from('employes').update({actif: nextActif}).eq('id', emp.id);
    if (error) return {ok: false, error: error.message};
    if (!nextActif && activeOperator?.id === emp.id && profil) {
      setActiveOperator({id: null, nom: profil.nom, role: profil.role, sexe: profil.sexe || 'homme'});
    }
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleDeleteEmploye = async (emp: Employe) => {
    const {error} = await supabase.from('employes').delete().eq('id', emp.id);
    if (error) return {ok: false, error: error.message};
    if (activeOperator?.id === emp.id && profil) {
      setActiveOperator({id: null, nom: profil.nom, role: profil.role, sexe: profil.sexe || 'homme'});
    }
    if (etab?.id) await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handleUpdateEtabConfig = async (patch: Partial<Etablissement>) => {
    if (!etab) return {ok: false, error: 'Établissement manquant'};
    const {error} = await supabase.from('etablissements').update(patch).eq('id', etab.id);
    if (error) return {ok: false, error: error.message};
    const nextEtab: Etablissement = {...etab, ...patch};
    setEtab(nextEtab);
    const cached = loadCachedWorkspace<CachedWorkspace>(etab.id);
    if (cached) {
      saveCachedWorkspace<CachedWorkspace>(etab.id, {...cached, etab: nextEtab});
    }
    await loadWorkspace(etab.id);
    return {ok: true};
  };

  const handlePinSwitch = (e: React.FormEvent) => {
    e.preventDefault();
    const rl = checkRateLimit('pin_switch', 5, 300_000);
    if (!rl.allowed) {
      setPinError(`Trop d’essais PIN. Patientez ${rl.retryAfterSec}s.`);
      return;
    }
    const emp = activeEmployes.find((x) => x.id === selectedEmpId);
    if (!emp || !emp.actif) {
      setPinError('Employé inactif, bloqué ou supprimé.');
      return;
    }
    if (emp.pin_code !== pinInput.trim()) {
      setPinError('Code PIN incorrect.');
      return;
    }
    resetRateLimit('pin_switch');
    setActiveOperator({id: emp.id, nom: emp.nom, role: emp.role, sexe: emp.sexe || 'homme'});
    setShowPinSwitch(false);
    setPinInput('');
    setPinError(null);
  };

  const handleSignOut = async () => {
    if (employeeSession?.sessionToken?.startsWith('tok:') && isOnline) {
      try {
        await supabase.rpc('employee_logout', {p_token: employeeSession.sessionToken});
      } catch {
        // Ignore server logout failure on network errors
      }
    }
    if (session) {
      await supabase.auth.signOut();
    }
    setProfil(null);
    clearEmployeeSession();
    clearAllSensitiveClientStorage();
  };

  // Hidden Super-Admin Sign-in (No confirmation, verified via VITE_SUPER_ADMIN_EMAIL)
  const handleSuperAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaError(null);
    const rl = checkRateLimit('sa_login', 5, 300_000);
    if (!rl.allowed) {
      setSaError(`Trop de tentatives. Patientez ${rl.retryAfterSec}s.`);
      return;
    }
    const validLogin = validateWithSchema(PatronLoginSchema, {
      email: saEmail.trim(),
      password: saPassword,
    });
    if (!validLogin.ok) {
      setSaError(validLogin.error);
      return;
    }
    if (!SUPER_ADMIN_EMAIL_ENV) {
      setSaError('Configuration Super-Admin manquante (VITE_SUPER_ADMIN_EMAIL).');
      return;
    }
    if (validLogin.data.email.toLowerCase() !== SUPER_ADMIN_EMAIL_ENV) {
      setSaError('Accès refusé : e-mail non autorisé.');
      return;
    }
    setSaLoading(true);
    try {
      const {data, error} = await supabase.auth.signInWithPassword({
        email: validLogin.data.email,
        password: validLogin.data.password,
      });
      if (error) throw error;
      if (!isAuthorizedSuperAdminEmail(data.user?.email)) {
        await supabase.auth.signOut();
        setSaError('Accès refusé.');
        return;
      }
      resetRateLimit('sa_login');
      await loadProfilAndData();
    } catch (err: unknown) {
      setSaError(err instanceof Error ? err.message : 'Identifiants invalides');
    } finally {
      setSaLoading(false);
    }
  };

  // --------------------------------------------------------------------------
  // RENDER GATES
  // --------------------------------------------------------------------------
  if (dbReady === null || authLoading || bootSplash) {
    return <SplashScreen />;
  }

  // No SQL exposed to clients if server connection fails
  if (dbReady === false) {
    return (
      <div className="min-h-screen bg-[#FAF9F6] flex items-center justify-center p-4">
        <div className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-7 text-center space-y-4 shadow-sm">
          <img
            src="/pwa-192x192.png"
            alt="EFA RESTO-LIVRO"
            className="w-36 h-auto mx-auto object-contain"
          />
          <h1 className="font-display text-lg font-bold text-[#161614]">
            Connexion au serveur en cours
          </h1>
          <p className="text-xs text-stone-600 leading-relaxed">
            Impossible de joindre le serveur EFA RESTO-LIVRO pour le moment. Vérifiez votre connexion internet et réessayez.
          </p>
          <button
            type="button"
            onClick={async () => {
              await verifyDatabase();
              await loadFormules();
            }}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
          >
            <RefreshCw className="w-4 h-4" />
            Réessayer
          </button>
        </div>
      </div>
    );
  }

  // SECRET SUPER-ADMIN ROUTE: /#/super-admin ONLY
  if (isSuperAdminRoute) {
    const isVerifiedSa =
      Boolean(session?.user) &&
      isAuthorizedSuperAdminEmail(session?.user?.email) &&
      profil?.role === 'super_admin';

    if (!isVerifiedSa) {
      return (
        <div className="min-h-screen bg-[#FAF9F6] text-[#161614] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 sm:p-8 shadow-sm space-y-5">
            <div className="flex flex-col items-center text-center space-y-2 border-b border-stone-100 pb-5">
              <img
                src="/pwa-192x192.png"
                alt="EFA RESTO-LIVRO"
                className="w-36 h-auto object-contain"
              />
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 uppercase tracking-wider pt-2">
                <ShieldCheck className="w-4 h-4" />
                Espace Privé Super-Admin
              </div>
            </div>

            {session?.user && !isAuthorizedSuperAdminEmail(session.user.email) && (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 space-y-2">
                <p className="font-semibold">Ce compte n’est pas autorisé pour l’espace Super-Admin.</p>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="underline font-bold"
                >
                  Changer de compte
                </button>
              </div>
            )}

            {saError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
                {saError}
              </div>
            )}

            <form onSubmit={handleSuperAdminLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">E-mail Super-Admin</label>
                <input
                  type="email"
                  required
                  value={saEmail}
                  onChange={(e) => setSaEmail(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-3 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Mot de passe</label>
                <input
                  type="password"
                  required
                  value={saPassword}
                  onChange={(e) => setSaPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-stone-300 px-3.5 py-3 text-sm focus:border-emerald-700 focus:outline-none min-h-[48px]"
                />
              </div>
              <button
                type="submit"
                disabled={saLoading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#161614] py-3.5 text-sm font-bold text-white hover:bg-stone-800 disabled:opacity-60 min-h-[52px]"
              >
                <KeyRound className="w-4 h-4" />
                {saLoading ? 'Connexion...' : 'Accéder à la console'}
              </button>
            </form>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-[#FAF9F6] text-[#161614] flex flex-col overflow-x-hidden">
        <PWAInstallBanner />
        <header className="border-b border-stone-200 bg-white">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src="/pwa-192x192.png"
                alt="Logo EFA RESTO-LIVRO"
                className="w-9 h-9 rounded-full object-contain shrink-0 border border-stone-100"
              />
              <span className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[#161614] truncate">
                EFA RESTO-LIVRO · Super-Admin
              </span>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <PWAInstallButton />
              <span className="hidden md:inline text-xs font-medium text-stone-500">{profil.nom}</span>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[48px]"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">Déconnexion</span>
              </button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-7xl w-full flex-1 px-4 sm:px-6 py-6">
          <SuperAdminDashboard formules={formules} onRefreshFormules={loadFormules} />
        </main>
      </div>
    );
  }

  // PUBLIC / ESTABLISHMENT GATE (Patron Auth OR Employee PIN Auth)
  const hasPatronSession = Boolean(session && profil && profil.role !== 'super_admin');
  const hasEmployeeSession = Boolean(employeeSession);

  if (!hasPatronSession && !hasEmployeeSession) {
    return (
      <>
        {employeeBlockedNotice && (
          <div className="bg-red-700 text-white px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-2">
            <span>{employeeBlockedNotice}</span>
            <button
              type="button"
              onClick={() => setEmployeeBlockedNotice(null)}
              className="underline shrink-0"
            >
              Fermer
            </button>
          </div>
        )}
        <AuthScreen
          formules={formules}
          pendingUserEmail={profil?.role === 'super_admin' ? null : session?.user?.email}
          pendingUserId={profil?.role === 'super_admin' ? null : session?.user?.id}
          onAuthComplete={loadProfilAndData}
          onEmployeePinLogin={handleEmployeePinLogin}
          onSignOut={session ? handleSignOut : undefined}
        />
      </>
    );
  }

  if (!etab) {
    const targetEtabId = employeeSession?.etabId || profil?.etablissement_id;
    return (
      <div className="min-h-screen bg-[#FAF9F6] flex items-center justify-center p-4">
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-center space-y-4 max-w-sm w-full shadow-sm">
          {workspaceError ? (
            <>
              <ShieldAlert className="w-7 h-7 text-red-600 mx-auto" />
              <p className="text-sm font-bold text-[#161614]">Chargement impossible</p>
              <p className="text-xs text-red-700">{workspaceError}</p>
              {targetEtabId && (
                <button
                  type="button"
                  onClick={() => void loadWorkspace(targetEtabId)}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-2.5 text-xs font-bold text-white min-h-[44px]"
                >
                  <RefreshCw className="w-4 h-4" />
                  Réessayer
                </button>
              )}
            </>
          ) : (
            <>
              <RefreshCw className="w-6 h-6 text-[#0E8A55] animate-spin mx-auto" />
              <p className="text-sm font-semibold">Chargement de votre établissement...</p>
            </>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="text-xs text-stone-500 underline min-h-[36px]"
          >
            Se déconnecter
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-[#161614] flex flex-col overflow-x-hidden">
      <PWAInstallBanner />
      <OfflineSyncBar
        isOnline={isOnline}
        pendingCount={pendingOps}
        syncing={syncing}
        onSyncNow={handleSyncNow}
      />

      {readOnlyState.readOnly && (
        <div className="bg-red-700 text-white px-4 py-2.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{t('readOnlyMode')} · {readOnlyState.reason}</span>
          </div>
          {isPatron && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className="rounded-lg bg-white text-red-800 px-3 py-2 text-xs font-bold whitespace-nowrap min-h-[44px]"
            >
              {t('regularizeNow')}
            </button>
          )}
        </div>
      )}

      {/* Workspace Layout: Sidebar on Tablet (md+) & Desktop, Bottom nav on Smartphone (< md) */}
      <div className="flex-1 flex flex-col md:flex-row min-w-0">
        {/* Tablet & Desktop Left Sidebar */}
        <aside className="hidden md:flex md:w-56 lg:w-64 md:flex-col border-r border-stone-200 bg-white p-4 justify-between shrink-0">
          <div className="space-y-6">
            <div className="px-1 flex items-center gap-2.5">
              <img
                src="/pwa-192x192.png"
                alt="Logo EFA RESTO-LIVRO"
                className="w-10 h-10 rounded-full object-contain shrink-0 border border-stone-100"
              />
              <div className="min-w-0">
                <span className="font-display text-sm font-extrabold tracking-tight text-[#161614] block truncate">
                  EFA RESTO-LIVRO
                </span>
                <p className="text-xs font-semibold text-emerald-800 truncate">{etab.nom}</p>
                <p className="text-[11px] font-mono text-stone-500 truncate">
                  {etab.formule.toUpperCase()} · {etab.code_etablissement}
                </p>
              </div>
            </div>

            <nav className="space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-colors min-h-[48px] ${
                    activeTab === item.id
                      ? 'bg-[#0E8A55] text-white'
                      : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </nav>
          </div>

          <div className="space-y-2 border-t border-stone-100 pt-4">
            <div className="px-2 py-1">
              <p className="text-xs font-bold text-[#161614] truncate">{operatorName}</p>
              <p className="text-[11px] text-stone-500">{roleLabel(operatorRole, operatorSexe)}</p>
            </div>
            {hasPatronSession && activeEmployes.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedEmpId(activeEmployes[0]?.id || '');
                  setPinInput('');
                  setPinError(null);
                  setShowPinSwitch(true);
                }}
                className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50 min-h-[48px]"
              >
                <UserCheck className="w-3.5 h-3.5" />
                {t('switchPin')}
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-stone-200 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50 min-h-[48px]"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t('signOut')}
            </button>
          </div>
        </aside>

        {/* Main Viewport */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Top Bar with Small Logo on Left + Name */}
          <header className="border-b border-stone-200 bg-white px-3 sm:px-6 py-2.5 flex items-center justify-between gap-2 sm:gap-3">
            <div className="min-w-0 flex items-center gap-2.5">
              <div className="md:hidden flex items-center gap-2 min-w-0">
                <img
                  src="/pwa-192x192.png"
                  alt="Logo EFA RESTO-LIVRO"
                  className="w-8 h-8 rounded-full object-contain shrink-0 border border-stone-100"
                />
                <div className="min-w-0">
                  <span className="font-display text-xs font-extrabold text-[#161614] block leading-tight truncate">
                    EFA RESTO-LIVRO
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-800 block leading-tight truncate">
                    {etab.nom}
                  </span>
                </div>
              </div>
              <span className="hidden md:inline text-xs text-stone-500 truncate">
                {etab.ville || 'Afrique'} ·{' '}
                {etab.statut_abonnement === 'essai'
                  ? `${t('trialUntil')} ${new Date(etab.essai_fin).toLocaleDateString(
                      lang === 'en' ? 'en-GB' : lang === 'ar' ? 'ar-EG' : 'fr-FR'
                    )}`
                  : t('planActive', {formule: etab.formule.toUpperCase()})}
              </span>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <LanguageSwitcher />
              {isPatron && (
                <button
                  type="button"
                  onClick={() => setActiveTab('config')}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 sm:px-3 py-2 text-xs font-bold transition-colors min-h-[44px] ${
                    activeTab === 'config'
                      ? 'bg-[#0E8A55] text-white'
                      : 'border border-emerald-700 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                  }`}
                >
                  <Settings className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{t('configTeamBtn')}</span>
                  <span className="sm:hidden">{t('configTeamShort')}</span>
                </button>
              )}
              <PWAInstallButton />
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshWorkspace()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-200 px-2.5 sm:px-3 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-60 min-h-[44px]"
                title={t('refresh')}
                aria-label={t('refresh')}
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-[#0E8A55]' : ''}`} />
                <span className="hidden sm:inline">{refreshing ? t('refreshing') : t('refresh')}</span>
              </button>
              {hasPatronSession && activeEmployes.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedEmpId(activeEmployes[0]?.id || '');
                    setPinInput('');
                    setPinError(null);
                    setShowPinSwitch(true);
                  }}
                  className="md:hidden inline-flex items-center justify-center gap-1 rounded-xl border border-stone-200 px-2.5 py-2 text-xs font-semibold text-stone-700 min-h-[44px]"
                >
                  <UserCheck className="w-4 h-4" />
                  PIN
                </button>
              )}
              <button
                type="button"
                onClick={handleSignOut}
                className="md:hidden inline-flex items-center justify-center px-2.5 py-2 rounded-xl border border-stone-200 text-stone-600 min-h-[44px]"
                aria-label={t('signOut')}
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </header>

          {refreshFeedback && (
            <div
              className={`px-4 py-2 text-xs font-semibold flex items-center justify-between gap-2 border-b ${
                refreshFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span>{refreshFeedback.text}</span>
              <button type="button" onClick={() => setRefreshFeedback(null)} className="underline shrink-0">
                Fermer
              </button>
            </div>
          )}

          {etab.formule === 'premium' && (() => {
            const overtimeRooms = sejours
              .filter((s) => s.statut === 'EN_COURS')
              .map((s) => {
                const c = chambres.find((r) => r.id === s.chambre_id);
                if (!c || c.statut !== 'OCCUPEE') return null;
                const ov = computeRoomOvertime(s, c, appNowMs);
                return ov.isLate ? {sejour: s, chambre: c, ov} : null;
              })
              .filter(Boolean) as Array<{
              sejour: Sejour;
              chambre: Chambre;
              ov: ReturnType<typeof computeRoomOvertime>;
            }>;
            const cleanRooms = chambres.filter(
              (c) =>
                c.statut === 'EN_NETTOYAGE' ||
                menageTasks.some((m) => m.chambre_id === c.id && m.statut !== 'NETTOYEE')
            );
            const canSeeOvertime =
              isPatron || operatorRole === 'gerant' || operatorRole === 'receptionniste';
            const canSeeCleanBanner =
              activeTab !== 'hotel' &&
              (operatorRole === 'menage' ||
                operatorRole === 'receptionniste' ||
                isPatron ||
                operatorRole === 'gerant');

            return (
              <>
                {canSeeOvertime && overtimeRooms.length > 0 && (
                  <div className="px-4 py-2 bg-red-600 text-white text-xs font-bold flex flex-wrap items-center justify-between gap-2 border-b border-red-700 animate-room-overtime">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Bell className="w-4 h-4 shrink-0" />
                      <span>
                        DÉPASSÉ :{' '}
                        {overtimeRooms
                          .map(
                            (o) =>
                              `Ch. ${o.chambre.numero} (-${o.ov.lateLabel} · +${formatFCFA(
                                o.ov.supplement
                              )})`
                          )
                          .join(' | ')}
                      </span>
                    </div>
                    {activeTab !== 'hotel' && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('hotel')}
                        className="rounded-lg bg-white text-red-700 px-3 py-1 text-xs font-extrabold shrink-0"
                      >
                        Voir Hôtel
                      </button>
                    )}
                  </div>
                )}
                {canSeeCleanBanner && cleanRooms.length > 0 && (
                  <div className="px-4 py-2 bg-red-700 text-white text-xs font-bold flex flex-wrap items-center justify-between gap-2 border-b border-red-800">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Bell className="w-4 h-4 shrink-0" />
                      <span>
                        {cleanRooms.map((c) => `Chambre ${c.numero} à nettoyer`).join(' · ')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('hotel')}
                      className="rounded-lg bg-white text-red-800 px-3 py-1 text-xs font-extrabold shrink-0"
                    >
                      {operatorRole === 'menage' ? 'Ouvrir Ménage' : 'Voir Hôtel'}
                    </button>
                  </div>
                )}
              </>
            );
          })()}

          <main className="flex-1 p-4 sm:p-6 pb-24 md:pb-8 max-w-7xl w-full mx-auto">
            {activeTab === 'serveur' && (
              <ProtectedRoute allowed={canAccessTab('serveur', operatorRole, etab.formule)}>
                <ServeurView
                  etab={etab}
                  menus={menus}
                  chambres={chambres}
                  sejoursActifs={sejours.filter((s) => s.statut === 'EN_COURS')}
                  commandes={commandes}
                  reservationsTables={reservationsTables}
                  operatorName={operatorName}
                  operatorId={activeOperator?.id || null}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  readOnly={readOnlyState.readOnly}
                  onCreateCommande={handleCreateCommande}
                  onUpdateKitchenStatus={handleUpdateKitchenStatus}
                  onOpenTableReservations={() => setActiveTab('reservations_tables')}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'reservations_tables' && (
              <ProtectedRoute allowed={canAccessTab('reservations_tables', operatorRole, etab.formule)}>
                <TableReservationsView
                  etab={etab}
                  reservationsTables={reservationsTables}
                  operatorName={operatorName}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  readOnly={readOnlyState.readOnly}
                  onCreateTableReservation={handleCreateTableReservation}
                  onUpdateTableReservationStatut={handleUpdateTableReservationStatut}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'caissier' && (
              <ProtectedRoute allowed={canAccessTab('caissier', operatorRole, etab.formule)}>
                <CaissierView
                  etab={etab}
                  commandes={commandes}
                  paiements={paiements}
                  livraisons={livraisons}
                  chambres={chambres}
                  sejoursActifs={sejours.filter((s) => s.statut === 'EN_COURS')}
                  operatorName={operatorName}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  readOnly={readOnlyState.readOnly}
                  onValidateCommande={handleValidateCommande}
                  onEncaisserCommande={handleEncaisserCommande}
                  onSettleCredit={handleSettleCredit}
                  onUpsertClientWhatsApp={handleUpsertClientWhatsApp}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'cuisine' && (
              <ProtectedRoute allowed={canAccessTab('cuisine', operatorRole, etab.formule)}>
                <CuisineBarView
                  commandes={commandes}
                  operatorName={operatorName}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  readOnly={readOnlyState.readOnly}
                  onUpdateKitchenStatus={handleUpdateKitchenStatus}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'livraison' && (
              <ProtectedRoute allowed={canAccessTab('livraison', operatorRole, etab.formule)}>
                <LivraisonView
                  etab={etab}
                  menus={menus}
                  livraisons={livraisons}
                  commandes={commandes}
                  employes={activeEmployes}
                  operatorName={operatorName}
                  operatorId={activeOperator?.id || null}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  isLivreurOnly={operatorRole === 'livreur'}
                  readOnly={readOnlyState.readOnly}
                  onCreateDeliveryOrder={handleCreateDeliveryOrder}
                  onUpdateDeliveryStatus={handleUpdateDeliveryStatus}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'hotel' && (
              <ProtectedRoute allowed={canAccessTab('hotel', operatorRole, etab.formule)}>
                <HotelView
                  etab={etab}
                  formuleObj={currentFormule}
                  chambres={chambres}
                  sejours={sejours}
                  reservations={reservations}
                  menageTasks={menageTasks}
                  commandes={commandes}
                  paiements={paiements}
                  menus={menus}
                  operatorName={operatorName}
                  operatorId={activeOperator?.id || null}
                  operatorRole={operatorRole}
                  operatorSexe={operatorSexe}
                  isPatron={isPatron}
                  isMenageOnly={operatorRole === 'menage'}
                  readOnly={readOnlyState.readOnly}
                  onCreateChambre={handleCreateChambre}
                  onUpdateChambreStatut={handleUpdateChambreStatut}
                  onCheckIn={handleCheckIn}
                  onCheckOut={handleCheckOut}
                  onCreateReservation={handleCreateReservation}
                  onUpdateReservationStatut={handleUpdateReservationStatut}
                  onCleanRoom={handleCleanRoom}
                  onCreateExtraOrder={handleCreateCommande}
                  onUpsertClientWhatsApp={handleUpsertClientWhatsApp}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'config' && (
              <ProtectedRoute allowed={canAccessTab('config', operatorRole, etab.formule)}>
                <EquipeConfigView
                  etab={etab}
                  formuleObj={currentFormule}
                  employes={employes}
                  readOnly={readOnlyState.readOnly}
                  onCreateEmploye={handleCreateEmploye}
                  onUpdateEmployeRole={handleUpdateEmployeRole}
                  onResetEmployePin={handleResetEmployePin}
                  onToggleEmployeActif={handleToggleEmployeActif}
                  onDeleteEmploye={handleDeleteEmploye}
                  onUpdateEtabConfig={handleUpdateEtabConfig}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'admin' && (
              <ProtectedRoute allowed={canAccessTab('admin', operatorRole, etab.formule)}>
                <MenuStockView
                  etab={etab}
                  formuleObj={currentFormule}
                  formules={formules}
                  menus={menus}
                  stock={stock}
                  approvisionnements={approvisionnements}
                  clientsWhatsApp={clientsWhatsApp}
                  commandes={commandes}
                  livraisons={livraisons}
                  paiements={paiements}
                  sejours={sejours}
                  reservations={reservations}
                  operatorName={operatorName}
                  isPatron={isPatron}
                  readOnly={readOnlyState.readOnly}
                  onCreateMenu={handleCreateMenu}
                  onToggleMenuFlag={handleToggleMenuFlag}
                  onDeleteMenu={handleDeleteMenu}
                  onCreateStock={handleCreateStock}
                  onDeleteStock={handleDeleteStock}
                  onApprovisionner={handleApprovisionner}
                  onUpsertClientWhatsApp={handleUpsertClientWhatsApp}
                  onDeleteClientWhatsApp={handleDeleteClientWhatsApp}
                />
              </ProtectedRoute>
            )}

            {activeTab === 'stats' && (
              <ProtectedRoute allowed={canAccessTab('stats', operatorRole, etab.formule)}>
                <StatistiquesView
                  etab={etab}
                  commandes={commandes}
                  paiements={paiements}
                  chambres={chambres}
                  sejours={sejours}
                  reservations={reservations}
                  livraisons={livraisons}
                  menageTasks={menageTasks}
                  clientsWhatsApp={clientsWhatsApp}
                  operatorRole={operatorRole}
                  onUpsertClientWhatsApp={handleUpsertClientWhatsApp}
                  onDeleteClientWhatsApp={handleDeleteClientWhatsApp}
                />
              </ProtectedRoute>
            )}
          </main>
        </div>
      </div>

      {/* Smartphone Bottom Navigation Bar (< md) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-stone-200 bg-white/95 backdrop-blur-md">
        <div className="flex items-center justify-around h-16 px-1 overflow-x-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center min-w-[56px] min-h-[48px] px-2 py-1 text-[10px] font-semibold transition-colors ${
                activeTab === item.id ? 'text-[#0E8A55]' : 'text-stone-500'
              }`}
            >
              {item.icon}
              <span className="mt-1 truncate max-w-[64px]">{item.label}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* PIN Switcher Modal (Patron shared device only, active employees only) */}
      {showPinSwitch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handlePinSwitch}
            className="w-full max-w-xs rounded-2xl border border-stone-200 bg-white p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Changer d’opérateur</h3>
              <button type="button" onClick={() => setShowPinSwitch(false)}>
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            {pinError && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
                {pinError}
              </p>
            )}
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Employé</label>
              <select
                value={selectedEmpId}
                onChange={(e) => setSelectedEmpId(e.target.value)}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm min-h-[48px]"
              >
                {activeEmployes.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.nom} ({getRoleLabel(emp.role, emp.sexe)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Code PIN (4 chiffres)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                required
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-full rounded-xl border border-stone-300 px-3 py-2.5 text-center font-mono text-lg tracking-widest min-h-[48px]"
              />
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white min-h-[48px]"
            >
              <CreditCard className="w-4 h-4" />
              Valider le PIN
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
