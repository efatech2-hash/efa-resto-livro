import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  BedDouble,
  Bell,
  CalendarClock,
  Camera,
  CheckCircle2,
  Download,
  History,
  ImagePlus,
  MessageCircle,
  Minus,
  Plus,
  Printer,
  Receipt,
  Sparkles,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  CHAMBRE_STATUS_UI,
  formatDateTime,
  formatFCFA,
  formatPaymentMode,
  TOGO_PAYMENT_MODES,
  type Chambre,
  type ChambreStatut,
  type Commande,
  type CommandeItem,
  type Etablissement,
  type Formule,
  type MenageTask,
  type MenuItem,
  type ModePaiement,
  type Paiement,
  type Reservation,
  type RoleType,
  type Sejour,
  type SexeType,
} from '../types/efa';
import {useI18n} from '../i18n/I18nContext';
import {
  downloadCheckInTicketPdf,
  downloadHotelInvoicePdf,
  isHotelPaiement,
  playSoftNotificationTone,
  printTicketElementOnly,
} from '../utils/ticketPdf';
import {
  buildCheckInWhatsAppText,
  buildHotelInvoiceWhatsAppText,
  buildMenuDuJourWhatsAppText,
  buildWhatsAppDirectUrl,
  openWhatsAppUrl,
} from '../utils/whatsappClients';
import {
  ChambreSchema,
  CheckInSchema,
  checkRateLimit,
  ReservationSchema,
  sanitizeImageUrl,
  sanitizeText,
  validateImageUploadFile,
  validateWithSchema,
} from '../lib/security';

export const ROOM_TYPE_DEFAULT_HOURLY_RATE: Record<Chambre['type_chambre'], number> = {
  Ventilateur: 3000,
  Standard: 4000,
  Climatisé: 5000,
  Deluxe: 7500,
  Suite: 10000,
};

export function computeRoomOvertime(
  s: Pick<Sejour, 'heure_depart_prevue'>,
  c: Pick<Chambre, 'prix_heure'>,
  nowMs: number = Date.now()
): {
  isLate: boolean;
  extraHours: number;
  supplement: number;
  lateMinutes: number;
  lateLabel: string;
} {
  const expected = new Date(s.heure_depart_prevue).getTime();
  if (!Number.isFinite(expected) || nowMs <= expected) {
    return {isLate: false, extraHours: 0, supplement: 0, lateMinutes: 0, lateLabel: ''};
  }
  const diffMs = nowMs - expected;
  const lateMinutes = Math.max(1, Math.floor(diffMs / 60000));
  const hrs = Math.floor(lateMinutes / 60);
  const mins = lateMinutes % 60;
  const lateLabel = hrs > 0 ? `${hrs}h ${String(mins).padStart(2, '0')}min` : `${mins}min`;
  const extraHours = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60)));
  const tarifHeure = c.prix_heure || 5000;
  const supplement = extraHours * tarifHeure;
  return {isLate: true, extraHours, supplement, lateMinutes, lateLabel};
}

export interface CheckInPayload
  extends Omit<
    Sejour,
    'id' | 'created_at' | 'heure_depart_reelle' | 'statut' | 'supplement_prolongation'
  > {
  reservation_id?: string | null;
  paiement_immediat_mode?: Exclude<ModePaiement, 'credit'> | null;
}

export interface CreateReservationPayload
  extends Omit<Reservation, 'id' | 'created_at' | 'statut'> {
  mode_paiement?: Exclude<ModePaiement, 'credit'>;
}

interface HotelViewProps {
  etab: Etablissement;
  formuleObj: Formule;
  chambres: Chambre[];
  sejours: Sejour[];
  reservations: Reservation[];
  menageTasks: MenageTask[];
  commandes: Commande[];
  paiements?: Paiement[];
  menus?: MenuItem[];
  operatorName: string;
  operatorId?: string | null;
  operatorRole?: RoleType;
  operatorSexe?: SexeType | null;
  isPatron: boolean;
  isMenageOnly?: boolean;
  readOnly: boolean;
  onCreateChambre: (c: Omit<Chambre, 'id' | 'created_at'>) => Promise<{ok: boolean; error?: string}>;
  onUpdateChambreStatut: (chambreId: string, statut: ChambreStatut) => Promise<{ok: boolean; error?: string}>;
  onCheckIn: (payload: CheckInPayload) => Promise<{ok: boolean; error?: string}>;
  onCheckOut: (params: {
    sejour: Sejour;
    supplementProlongation: number;
    montantTotalFacture: number;
    modePaiement: Exclude<ModePaiement, 'credit'>;
    caissierNom: string;
  }) => Promise<{ok: boolean; error?: string}>;
  onCreateReservation: (payload: CreateReservationPayload) => Promise<{ok: boolean; error?: string}>;
  onUpdateReservationStatut: (resId: string, chambreId: string, statut: 'HONOREE' | 'ANNULEE') => Promise<void>;
  onCleanRoom: (task: MenageTask, agentNom: string) => Promise<{ok: boolean; error?: string}>;
  onCreateExtraOrder?: (
    payload: Omit<Commande, 'id' | 'created_at' | 'paid_at'>
  ) => Promise<{ok: boolean; error?: string; numeroBon?: string}>;
  onUpsertClientWhatsApp?: (params: {
    nom?: string | null;
    numero: string;
    type: 'resto' | 'hotel' | 'livraison' | 'manuel';
    dernierBon?: string | null;
    dernierMontant?: number | null;
    pieceType?: string | null;
    pieceNumero?: string | null;
  }) => Promise<{ok: boolean; error?: string}>;
}

export const HotelView: React.FC<HotelViewProps> = ({
  etab,
  formuleObj,
  chambres,
  sejours,
  reservations,
  menageTasks,
  commandes,
  paiements = [],
  menus = [],
  operatorName,
  operatorId = null,
  operatorRole,
  operatorSexe,
  isPatron,
  isMenageOnly = false,
  readOnly,
  onCreateChambre,
  onUpdateChambreStatut,
  onCheckIn,
  onCheckOut,
  onCreateReservation,
  onUpdateReservationStatut,
  onCleanRoom,
  onCreateExtraOrder,
  onUpsertClientWhatsApp,
}) => {
  const {t, lang, roleLabel} = useI18n();
  const [subTab, setSubTab] = useState<'chambres' | 'reservations' | 'caisse' | 'menage' | 'historique'>(
    isMenageOnly ? 'menage' : 'chambres'
  );
  const effectiveTab = isMenageOnly ? (subTab === 'historique' ? 'historique' : 'menage') : subTab;
  const resolvedRole: RoleType = operatorRole || (isMenageOnly ? 'menage' : isPatron ? 'patron' : 'receptionniste');
  const [feedback, setFeedback] = useState<string | null>(null);

  // New Room modal (Patron) — Caméra ou Importer
  const [showNewRoom, setShowNewRoom] = useState(false);
  const [roomNum, setRoomNum] = useState('');
  const [roomType, setRoomType] = useState<Chambre['type_chambre']>('Climatisé');
  const [prixHeure, setPrixHeure] = useState(5000);
  const [prixNuit, setPrixNuit] = useState(20000);
  const [prixJournee, setPrixJournee] = useState(15000);
  const [roomPhoto, setRoomPhoto] = useState('');
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  // Check-in modal
  const [checkInRoom, setCheckInRoom] = useState<Chambre | null>(null);
  const [linkedReservation, setLinkedReservation] = useState<Reservation | null>(null);
  const [clientNom, setClientNom] = useState('');
  const [clientTel, setClientTel] = useState('');
  const [pieceType, setPieceType] = useState<'CENI' | 'Passeport' | 'CNI' | 'Permis'>('CENI');
  const [pieceNumero, setPieceNumero] = useState('');
  const [nbPers, setNbPers] = useState(1);
  const [typeSejour, setTypeSejour] = useState<'Heure' | 'Nuit' | 'Journée'>('Nuit');
  const [duree, setDuree] = useState(1);
  const [checkInPayNow, setCheckInPayNow] = useState(false);
  const [checkInPayMode, setCheckInPayMode] = useState<Exclude<ModePaiement, 'credit'>>('espèces');

  // Check-out modal
  const [checkOutTarget, setCheckOutTarget] = useState<{sejour: Sejour; chambre: Chambre} | null>(null);
  const [checkoutMode, setCheckoutMode] = useState<Exclude<ModePaiement, 'credit'>>('espèces');

  // Extra Resto/Bar modal on occupied room
  const [extraTarget, setExtraTarget] = useState<{sejour: Sejour; chambre: Chambre} | null>(null);
  const [extraCart, setExtraCart] = useState<CommandeItem[]>([]);
  const [extraSearch, setExtraSearch] = useState('');
  const [extraNote, setExtraNote] = useState('');
  const [extraSending, setExtraSending] = useState(false);

  // Check-in printable / WhatsApp receipt modal
  const [checkInReceipt, setCheckInReceipt] = useState<{
    sejour: Sejour;
    chambre: Chambre;
  } | null>(null);

  // Live 15s clock tick for instant overtime detection & red blink
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  // Reservation modal (Acompte obligatoire -> Caisse Hôtel)
  const [showNewRes, setShowNewRes] = useState(false);
  const [resRoomId, setResRoomId] = useState('');
  const [resNom, setResNom] = useState('');
  const [resTel, setResTel] = useState('');
  const [resArrivee, setResArrivee] = useState('');
  const [resDepart, setResDepart] = useState('');
  const [resType, setResType] = useState<'Heure' | 'Nuit' | 'Journée'>('Nuit');
  const [resAcompte, setResAcompte] = useState(5000);
  const [resPayMode, setResPayMode] = useState<Exclude<ModePaiement, 'credit'>>('espèces');

  const activeSejoursByRoom = useMemo(() => {
    const map = new Map<string, Sejour>();
    for (const s of sejours) {
      if (s.statut === 'EN_COURS') map.set(s.chambre_id, s);
    }
    return map;
  }, [sejours]);

  const computeOvertime = (s: Sejour, c: Chambre) => computeRoomOvertime(s, c, nowMs);

  const overtimeAlerts = useMemo(() => {
    const alerts: {
      sejour: Sejour;
      chambre: Chambre;
      extraHours: number;
      supplement: number;
      lateLabel: string;
    }[] = [];
    for (const s of sejours.filter((x) => x.statut === 'EN_COURS')) {
      const c = chambres.find((r) => r.id === s.chambre_id);
      if (!c) continue;
      const ot = computeRoomOvertime(s, c, nowMs);
      if (ot.isLate) {
        alerts.push({
          sejour: s,
          chambre: c,
          extraHours: ot.extraHours,
          supplement: ot.supplement,
          lateLabel: ot.lateLabel,
        });
      }
    }
    return alerts;
  }, [sejours, chambres, nowMs]);

  const effectiveCleaningTasks = useMemo(() => {
    const byRoom = new Map<string, MenageTask>();
    for (const task of menageTasks) {
      if (task.statut === 'NETTOYEE') continue;
      const room = chambres.find((c) => c.id === task.chambre_id);
      if (room && room.statut !== 'EN_NETTOYAGE') continue;
      if (!byRoom.has(task.chambre_id)) {
        byRoom.set(task.chambre_id, task);
      }
    }
    for (const ch of chambres) {
      if (ch.statut === 'EN_NETTOYAGE' && !byRoom.has(ch.id)) {
        byRoom.set(ch.id, {
          id: `virtual-${ch.id}`,
          etablissement_id: etab.id,
          chambre_id: ch.id,
          chambre_numero: ch.numero,
          sejour_id: null,
          statut: 'A_NETTOYER',
          agent_nom: null,
          notes: null,
          created_at: new Date().toISOString(),
          completed_at: null,
        });
      }
    }
    return Array.from(byRoom.values());
  }, [menageTasks, chambres, etab.id]);

  // Sound notification when new room needs cleaning or enters overtime
  const prevCleaningKeysRef = useRef<string>('');
  const prevOvertimeKeysRef = useRef<string>('');
  useEffect(() => {
    const keys = effectiveCleaningTasks.map((tItem) => tItem.chambre_id).sort().join(',');
    if (prevCleaningKeysRef.current && keys && keys !== prevCleaningKeysRef.current) {
      const prevSet = new Set(prevCleaningKeysRef.current.split(',').filter(Boolean));
      if (effectiveCleaningTasks.some((tItem) => !prevSet.has(tItem.chambre_id))) {
        playSoftNotificationTone();
      }
    } else if (!prevCleaningKeysRef.current && effectiveCleaningTasks.length > 0 && isMenageOnly) {
      playSoftNotificationTone();
    }
    prevCleaningKeysRef.current = keys;
  }, [effectiveCleaningTasks, isMenageOnly]);

  useEffect(() => {
    const keys = overtimeAlerts.map((a) => `${a.sejour.id}:${a.extraHours}`).sort().join(',');
    if (prevOvertimeKeysRef.current && keys && keys !== prevOvertimeKeysRef.current) {
      playSoftNotificationTone();
    }
    prevOvertimeKeysRef.current = keys;
  }, [overtimeAlerts]);

  const roomOrders = (sejourId: string) => {
    return commandes.filter(
      (c) => c.sejour_id === sejourId && c.statut_caisse !== 'ANNULEE' && c.statut_caisse !== 'ENCAISSEE'
    );
  };

  const roomOrdersTotal = (sejourId: string) => {
    return roomOrders(sejourId).reduce((s, c) => s + c.montant_total, 0);
  };

  const hotelPaiements = useMemo(() => {
    const cmdById = new Map(commandes.map((c) => [c.id, c]));
    return paiements.filter(
      (p) => p.mode_paiement.toLowerCase() !== 'credit' && p.est_regle !== false && isHotelPaiement(p, cmdById)
    );
  }, [paiements, commandes]);

  const hotelCaisseStats = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const todayTotal = hotelPaiements
      .filter((p) => p.created_at.slice(0, 10) === todayStr)
      .reduce((s, p) => s + (p.montant || 0), 0);
    const allTimeTotal = hotelPaiements.reduce((s, p) => s + (p.montant || 0), 0);
    return {todayTotal, allTimeTotal};
  }, [hotelPaiements]);

  const handleRoomPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const rl = checkRateLimit('upload_room_photo', 20, 60_000);
    if (!rl.allowed) {
      setFeedback(`Trop d’imports d’images. Patientez ${rl.retryAfterSec}s.`);
      return;
    }

    const check = await validateImageUploadFile(file);
    if (!check.ok) {
      setFeedback(check.error);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
      const safeRaw = sanitizeImageUrl(rawDataUrl);
      if (!safeRaw) {
        setFeedback('Format image non autorisé.');
        return;
      }
      const img = new Image();
      img.onerror = () => setFeedback('Impossible de décoder cette image.');
      img.onload = () => {
        try {
          const maxDim = 720;
          let {width, height} = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            setRoomPhoto(safeRaw);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', 0.8);
          setRoomPhoto(sanitizeImageUrl(compressed) || safeRaw);
        } catch {
          setRoomPhoto(safeRaw);
        }
      };
      img.src = safeRaw;
    };
    reader.readAsDataURL(file);
  };

  const openCheckInModal = (ch: Chambre) => {
    const activeRes = reservations.find(
      (r) => r.chambre_id === ch.id && r.statut === 'CONFIRMEE'
    ) || null;
    setCheckInRoom(ch);
    setLinkedReservation(activeRes);
    setClientNom(activeRes?.client_nom || '');
    setClientTel(activeRes?.client_tel || '');
    setTypeSejour(activeRes?.type_sejour || 'Nuit');
    setPieceType('CENI');
    setPieceNumero('');
    setNbPers(1);
    setDuree(1);
    setCheckInPayNow(false);
    setCheckInPayMode('espèces');
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const candidate = {
      etablissement_id: etab.id,
      numero: sanitizeText(roomNum, 20),
      type_chambre: roomType,
      prix_heure: Math.round(Number(prixHeure)),
      prix_nuit: Math.round(Number(prixNuit)),
      prix_journee: Math.round(Number(prixJournee)),
      statut: 'LIBRE' as const,
      photo_url: sanitizeImageUrl(roomPhoto),
    };
    const valid = validateWithSchema(ChambreSchema, candidate);
    if (!valid.ok) {
      setFeedback(valid.error);
      return;
    }
    const res = await onCreateChambre({
      ...valid.data,
      photo_url: valid.data.photo_url ?? null,
    });
    if (!res.ok) {
      setFeedback(res.error || 'Erreur création chambre');
      return;
    }
    setShowNewRoom(false);
    setRoomNum('');
    setRoomPhoto('');
    setFeedback(`Chambre ${valid.data.numero} créée.`);
  };

  const computeCheckInPrice = () => {
    if (!checkInRoom) return 0;
    const unit =
      typeSejour === 'Heure'
        ? checkInRoom.prix_heure
        : typeSejour === 'Nuit'
        ? checkInRoom.prix_nuit
        : checkInRoom.prix_journee;
    return unit * Math.max(1, duree);
  };

  const handleConfirmCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkInRoom || readOnly) return;
    if (!pieceNumero.trim()) {
      setFeedback('Veuillez saisir le numéro de pièce d’identité du client.');
      return;
    }

    const now = new Date();
    const depart = new Date(now);
    if (typeSejour === 'Heure') depart.setHours(depart.getHours() + Math.max(1, duree));
    else if (typeSejour === 'Journée') depart.setHours(depart.getHours() + 10 * Math.max(1, duree));
    else depart.setDate(depart.getDate() + Math.max(1, duree));

    const unit =
      typeSejour === 'Heure'
        ? checkInRoom.prix_heure
        : typeSejour === 'Nuit'
        ? checkInRoom.prix_nuit
        : checkInRoom.prix_journee;
    const montantChambre = unit * Math.max(1, duree);

    const effectiveAcompte = linkedReservation
      ? linkedReservation.acompte || 0
      : checkInPayNow
      ? montantChambre
      : 0;

    const cleanPieceNum = sanitizeText(pieceNumero, 60);
    const cleanClientNom = sanitizeText(clientNom, 120);
    const cleanClientTel = sanitizeText(clientTel, 30);
    const payload = {
      etablissement_id: etab.id,
      chambre_id: checkInRoom.id,
      chambre_numero: checkInRoom.numero,
      client_nom: cleanClientNom,
      client_tel: cleanClientTel,
      piece_identite: `${pieceType} ${cleanPieceNum}`,
      piece_type: pieceType,
      piece_numero: cleanPieceNum,
      nb_personnes: Math.round(Number(nbPers)),
      type_sejour: typeSejour,
      duree_prevue: Math.round(Number(duree)),
      prix_unitaire: unit,
      montant_chambre: montantChambre,
      acompte_verse: effectiveAcompte,
      heure_arrivee: now.toISOString(),
      heure_depart_prevue: depart.toISOString(),
      receptionniste_nom: operatorName,
    };
    const valid = validateWithSchema(CheckInSchema, payload);
    if (!valid.ok) {
      setFeedback(valid.error);
      return;
    }
    const res = await onCheckIn({
      ...payload,
      reservation_id: linkedReservation?.id || null,
      paiement_immediat_mode: !linkedReservation && checkInPayNow ? checkInPayMode : null,
    });

    if (!res.ok) {
      setFeedback(res.error || 'Erreur Check-in');
      return;
    }
    const checkedInRoom = checkInRoom;
    const arriveeIso = now.toISOString();
    const departIso = depart.toISOString();
    const savedSejour: Sejour = {
      id: `checkin-${Date.now()}`,
      etablissement_id: etab.id,
      chambre_id: checkedInRoom.id,
      chambre_numero: checkedInRoom.numero,
      client_nom: clientNom.trim(),
      client_tel: clientTel.trim(),
      piece_identite: `${pieceType} ${cleanPieceNum}`,
      piece_type: pieceType,
      piece_numero: cleanPieceNum,
      nb_personnes: nbPers,
      type_sejour: typeSejour,
      duree_prevue: duree,
      prix_unitaire: unit,
      montant_chambre: montantChambre,
      acompte_verse: effectiveAcompte,
      supplement_prolongation: 0,
      heure_arrivee: arriveeIso,
      heure_depart_prevue: departIso,
      heure_depart_reelle: null,
      receptionniste_nom: operatorName,
      statut: 'EN_COURS',
      created_at: arriveeIso,
    };

    setCheckInRoom(null);
    setLinkedReservation(null);
    setClientNom('');
    setClientTel('');
    setPieceNumero('');
    setCheckInPayNow(false);
    setCheckInReceipt({sejour: savedSejour, chambre: checkedInRoom});
    setFeedback(
      !linkedReservation && checkInPayNow
        ? `Check-in Chambre ${checkedInRoom.numero} validé et payé (${formatFCFA(montantChambre)} en Caisse Hôtel).`
        : `Check-in Chambre ${checkedInRoom.numero} validé. Bon prêt à imprimer ou envoyer.`
    );
  };

  const handleConfirmCheckOut = async () => {
    if (!checkOutTarget || readOnly) return;
    const {sejour, chambre} = checkOutTarget;
    const ot = computeOvertime(sejour, chambre);
    const extras = roomOrders(sejour.id);
    const restoTotal = extras.reduce((s, c) => s + c.montant_total, 0);
    const grandTotal = Math.max(
      0,
      sejour.montant_chambre + ot.supplement + restoTotal - (sejour.acompte_verse || 0)
    );

    const res = await onCheckOut({
      sejour,
      supplementProlongation: ot.supplement,
      montantTotalFacture: grandTotal,
      modePaiement: checkoutMode,
      caissierNom: operatorName,
    });

    if (!res.ok) {
      setFeedback(res.error || 'Erreur Check-out');
      return;
    }

    downloadHotelInvoicePdf({
      etab,
      chambreNumero: chambre.numero,
      chambreType: chambre.type_chambre,
      clientNom: sejour.client_nom,
      clientTel: sejour.client_tel,
      pieceType: sejour.piece_type,
      pieceNumero: sejour.piece_numero || sejour.piece_identite,
      typeSejour: sejour.type_sejour,
      dureePrevue: sejour.duree_prevue,
      montantChambre: sejour.montant_chambre,
      supplementProlongation: ot.supplement,
      overtimeHours: ot.extraHours,
      tarifHeure: chambre.prix_heure || 5000,
      extrasCommandes: extras,
      acompteVerse: sejour.acompte_verse || 0,
      netAPayer: grandTotal,
      modePaiement: checkoutMode,
      receptionnisteNom: operatorName,
    });

    setCheckOutTarget(null);
    setFeedback(
      `Check-out Chambre ${chambre.numero} encaissé (${formatFCFA(grandTotal)}) + Facture PDF téléchargée. Chambre passée À NETTOYER.`
    );
  };

  const handleCreateRes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    if (!resAcompte || resAcompte <= 0) {
      setFeedback('L’acompte est obligatoire pour enregistrer une réservation à l’avance.');
      return;
    }
    const resPayload = {
      etablissement_id: etab.id,
      chambre_id: resRoomId,
      client_nom: sanitizeText(resNom, 120),
      client_tel: sanitizeText(resTel, 30),
      date_arrivee: new Date(resArrivee).toISOString(),
      date_depart: new Date(resDepart).toISOString(),
      type_sejour: resType,
      acompte: Math.round(Number(resAcompte)),
      notes: null,
      mode_paiement: resPayMode,
    };
    const validRes = validateWithSchema(ReservationSchema, resPayload);
    if (!validRes.ok) {
      setFeedback(validRes.error);
      return;
    }
    const res = await onCreateReservation(resPayload);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur réservation');
      return;
    }
    setShowNewRes(false);
    setResNom('');
    setResTel('');
    setResAcompte(5000);
    setFeedback(`Réservation enregistrée et acompte (${formatFCFA(resAcompte)}) versé en Caisse Hôtel.`);
  };

  const handleSendExtraToKitchen = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extraTarget || !onCreateExtraOrder || extraCart.length === 0 || readOnly) return;
    setExtraSending(true);
    const total = extraCart.reduce((s, it) => s + it.prix * it.quantite, 0);
    const numeroBon = `HOT-${new Date().getHours().toString().padStart(2, '0')}${new Date()
      .getMinutes()
      .toString()
      .padStart(2, '0')}-${Math.floor(100 + Math.random() * 900)}`;

    const res = await onCreateExtraOrder({
      etablissement_id: etab.id,
      numero_bon: numeroBon,
      type_service: 'Chambre',
      cible: `Chambre ${extraTarget.chambre.numero}`,
      chambre_id: extraTarget.chambre.id,
      sejour_id: extraTarget.sejour.id,
      serveur_id: operatorId,
      serveur_nom: operatorName,
      items: extraCart,
      montant_items: total,
      frais_livraison: 0,
      montant_total: total,
      statut_caisse: 'SUR_CHAMBRE',
      statut_cuisine: 'EN_ATTENTE',
      stock_deduit: false,
      caissier_nom: operatorName,
      client_nom: extraTarget.sejour.client_nom,
      client_tel: extraTarget.sejour.client_tel || null,
      note: extraNote.trim() || null,
      validated_at: new Date().toISOString(),
    });
    setExtraSending(false);
    if (!res.ok) {
      setFeedback(res.error || 'Erreur envoi commande Extra en cuisine');
      return;
    }
    const chNum = extraTarget.chambre.numero;
    setExtraTarget(null);
    setExtraCart([]);
    setExtraNote('');
    setExtraSearch('');
    setFeedback(`Extra envoyé en Cuisine/Bar pour Chambre ${chNum} (${formatFCFA(total)} ajouté à la facture).`);
  };

  const handleSendRoomInvoiceWhatsApp = (sejour: Sejour, chambre: Chambre) => {
    if (!sejour.client_tel) return;
    const ot = computeOvertime(sejour, chambre);
    const restoTotal = roomOrdersTotal(sejour.id);
    const grandTotal = Math.max(
      0,
      sejour.montant_chambre + ot.supplement + restoTotal - (sejour.acompte_verse || 0)
    );
    if (onUpsertClientWhatsApp) {
      void onUpsertClientWhatsApp({
        nom: sejour.client_nom,
        numero: sejour.client_tel,
        type: 'hotel',
        dernierBon: `CH-${chambre.numero}`,
        dernierMontant: grandTotal,
      });
    }
    const text = buildHotelInvoiceWhatsAppText({
      etab,
      clientNom: sejour.client_nom,
      chambreNumero: chambre.numero,
      typeSejour: sejour.type_sejour,
      duree: sejour.duree_prevue,
      montantChambre: sejour.montant_chambre,
      supplement: ot.supplement,
      restoTotal,
      acompte: sejour.acompte_verse || 0,
      netTotal: grandTotal,
      lang,
    });
    openWhatsAppUrl(buildWhatsAppDirectUrl(sejour.client_tel, text));
  };

  const handleSendMenuDuJourToGuest = (sejour: Sejour) => {
    if (!sejour.client_tel) return;
    if (onUpsertClientWhatsApp) {
      void onUpsertClientWhatsApp({
        nom: sejour.client_nom,
        numero: sejour.client_tel,
        type: 'hotel',
        dernierBon: `CH-${sejour.chambre_numero}`,
      });
    }
    const menuText = buildMenuDuJourWhatsAppText(etab, menus, lang);
    const greeting = sejour.client_nom ? `Bonjour ${sejour.client_nom} (Chambre ${sejour.chambre_numero}),\n` : '';
    openWhatsAppUrl(buildWhatsAppDirectUrl(sejour.client_tel, `${greeting}${menuText}`));
  };

  const handleSendReservationWhatsApp = (r: Reservation, chambreNumero?: string) => {
    if (!r.client_tel) return;
    if (onUpsertClientWhatsApp) {
      void onUpsertClientWhatsApp({
        nom: r.client_nom,
        numero: r.client_tel,
        type: 'hotel',
        dernierBon: chambreNumero ? `RES-CH-${chambreNumero}` : 'RES',
        dernierMontant: r.acompte || null,
      });
    }
    const text =
      lang === 'en'
        ? `Hello ${r.client_nom}, your reservation${chambreNumero ? ` (Room ${chambreNumero})` : ''} at ${etab.nom} is confirmed from ${formatDateTime(r.date_arrivee)} to ${formatDateTime(r.date_depart)}.`
        : lang === 'ar'
        ? `مرحباً ${r.client_nom}، تم تأكيد حجزكم${chambreNumero ? ` (غرفة ${chambreNumero})` : ''} في ${etab.nom} من ${formatDateTime(r.date_arrivee)} إلى ${formatDateTime(r.date_depart)}.`
        : `Bonjour ${r.client_nom}, confirmation de votre réservation${chambreNumero ? ` Chambre ${chambreNumero}` : ''} chez ${etab.nom} du ${formatDateTime(r.date_arrivee)} au ${formatDateTime(r.date_depart)}.`;
    openWhatsAppUrl(buildWhatsAppDirectUrl(r.client_tel, text));
  };

  const pendingCleaning = effectiveCleaningTasks;

  const menageHistory24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return menageTasks.filter((m) => {
      if (m.statut !== 'NETTOYEE') return false;
      const refTime = new Date(m.completed_at || m.created_at).getTime();
      if (refTime < cutoff) return false;
      if (isMenageOnly && m.agent_nom && m.agent_nom !== operatorName) return false;
      return true;
    });
  }, [menageTasks, isMenageOnly, operatorName]);

  const receptionHistory24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const isManagerOrPatron = resolvedRole === 'patron' || resolvedRole === 'gerant';
    const items: Array<{
      id: string;
      date: string;
      action: string;
      detail: string;
      operateur: string;
      montant?: number;
    }> = [];

    for (const s of sejours) {
      const arrTime = new Date(s.heure_arrivee).getTime();
      if (arrTime >= cutoff) {
        if (isManagerOrPatron || !s.receptionniste_nom || s.receptionniste_nom === operatorName) {
          items.push({
            id: `checkin-${s.id}`,
            date: s.heure_arrivee,
            action: `Check-in · Chambre ${s.chambre_numero}`,
            detail: `${s.client_nom} · ${s.type_sejour} (${s.duree_prevue})`,
            operateur: s.receptionniste_nom || 'Réception',
            montant: s.montant_chambre,
          });
        }
      }
      if (s.heure_depart_reelle && new Date(s.heure_depart_reelle).getTime() >= cutoff) {
        items.push({
          id: `checkout-${s.id}`,
          date: s.heure_depart_reelle,
          action: `Check-out · Chambre ${s.chambre_numero}`,
          detail: `${s.client_nom} · Séjour terminé`,
          operateur: s.receptionniste_nom || 'Réception',
          montant: (s.montant_chambre || 0) + (s.supplement_prolongation || 0),
        });
      }
    }

    for (const r of reservations) {
      if (new Date(r.created_at).getTime() >= cutoff) {
        const ch = chambres.find((c) => c.id === r.chambre_id);
        items.push({
          id: `res-${r.id}`,
          date: r.created_at,
          action: `Réservation ${r.statut} · Ch. ${ch?.numero || '—'}`,
          detail: `${r.client_nom} · ${r.type_sejour}`,
          operateur: 'Réception',
          montant: r.acompte || undefined,
        });
      }
    }

    return items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [sejours, reservations, chambres, resolvedRole, operatorName]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#161614]">
            {isMenageOnly ? t('cleaningTasksTitle') : t('hotelTitle')}
          </h1>
          <p className="text-xs text-stone-500">
            {roleLabel(resolvedRole, operatorSexe)} : <strong className="text-[#161614]">{operatorName}</strong> ·{' '}
            {isMenageOnly
              ? `${pendingCleaning.length} chambre(s) à nettoyer actuellement`
              : `${chambres.length} / ${formuleObj.max_chambres} chambres · ${
                  chambres.filter((c) => c.statut === 'LIBRE').length
                } libre(s) · ${chambres.filter((c) => c.statut === 'OCCUPEE').length} occupée(s)`}
          </p>
        </div>

        {isMenageOnly ? (
          <div className="flex items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setSubTab('menage')}
              className={`flex-1 sm:flex-initial rounded-lg px-3.5 py-2 text-xs font-semibold whitespace-nowrap min-h-[44px] ${
                effectiveTab === 'menage' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              {t('tabToClean')} ({pendingCleaning.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('historique')}
              className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold whitespace-nowrap min-h-[44px] ${
                effectiveTab === 'historique' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              {t('tabHistory24h')} ({menageHistory24h.length})
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-stone-100 p-1 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setSubTab('chambres')}
                className={`flex-1 sm:flex-initial rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap min-h-[48px] ${
                  effectiveTab === 'chambres' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {t('tabRooms')} ({chambres.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab('reservations')}
                className={`flex-1 sm:flex-initial rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap min-h-[48px] ${
                  effectiveTab === 'reservations' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {t('tabReservations')} ({reservations.filter((r) => r.statut === 'CONFIRMEE').length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab('caisse')}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap min-h-[48px] ${
                  effectiveTab === 'caisse' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                <Wallet className="w-3.5 h-3.5" />
                Caisse Hôtel
              </button>
              <button
                type="button"
                onClick={() => setSubTab('menage')}
                className={`flex-1 sm:flex-initial rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap min-h-[48px] ${
                  effectiveTab === 'menage' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                {t('tabCleaning')} ({pendingCleaning.length})
              </button>
              <button
                type="button"
                onClick={() => setSubTab('historique')}
                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold whitespace-nowrap min-h-[48px] ${
                  effectiveTab === 'historique' ? 'bg-white text-[#161614] shadow-sm' : 'text-stone-600'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                {t('tabHistory24h')} ({receptionHistory24h.length})
              </button>
            </div>
            {isPatron && !readOnly && (
              <button
                type="button"
                disabled={chambres.length >= formuleObj.max_chambres}
                onClick={() => setShowNewRoom(true)}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0E8A55] px-4 py-2 text-xs font-bold text-white hover:bg-[#0B7145] disabled:opacity-50 min-h-[48px]"
              >
                <Plus className="w-4 h-4" />
                Ajouter Chambre
              </button>
            )}
          </div>
        )}
      </div>

      {/* Notification Rouge Ménage en Temps Réel */}
      {pendingCleaning.length > 0 && (isMenageOnly || effectiveTab === 'menage') && (
        <div className="rounded-xl border-2 border-red-600 bg-red-600 text-white p-4 space-y-2 shadow-md">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold">
              <Bell className="w-5 h-5 shrink-0 animate-bounce" />
              <span>
                Notification Ménage : {pendingCleaning.length} chambre{pendingCleaning.length > 1 ? 's' : ''} à nettoyer !
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {pendingCleaning.map((task) => (
              <span
                key={task.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white text-red-700 px-3 py-1.5 text-xs font-extrabold shadow-sm"
              >
                <span className="w-2 h-2 rounded-full bg-red-600 animate-ping" />
                Chambre {task.chambre_numero} à nettoyer
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Prolongation Alerts (hidden for menage-only) */}
      {!isMenageOnly && overtimeAlerts.length > 0 && (
        <div className="rounded-xl border-2 border-red-600 bg-red-50 p-4 space-y-2 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-extrabold text-red-900">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600 animate-pulse" />
            <span>Alerte Dépassement détecté ({overtimeAlerts.length} chambre{overtimeAlerts.length > 1 ? 's' : ''})</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {overtimeAlerts.map((a) => (
              <div
                key={a.sejour.id}
                className="rounded-lg bg-white border border-red-300 px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <strong className="text-red-700">Chambre {a.chambre.numero}</strong> · {a.sejour.client_nom}
                  <span className="ml-1.5 inline-block rounded bg-red-600 text-white px-1.5 py-0.5 text-[10px] font-extrabold">
                    DÉPASSÉ - {a.lateLabel}
                  </span>
                </div>
                <span className="font-mono font-bold text-red-700 tabular-nums shrink-0">
                  {a.extraHours}h × {formatFCFA(a.chambre.prix_heure || 5000)} = +{formatFCFA(a.supplement)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Fermer
          </button>
        </div>
      )}

      {effectiveTab === 'chambres' && (
        <>
          {chambres.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center">
              <BedDouble className="w-8 h-8 text-stone-400 mx-auto" />
              <p className="mt-3 font-display text-base font-bold text-[#161614]">
                Aucune chambre configurée
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Le Patron peut créer jusqu’à 50 chambres (Standard, Deluxe, Suite, Ventilateur, Climatisé).
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {chambres.map((ch) => {
                const ui = CHAMBRE_STATUS_UI[ch.statut];
                const sejour = activeSejoursByRoom.get(ch.id);
                const ot = sejour ? computeOvertime(sejour, ch) : null;
                const roomResto = sejour ? roomOrdersTotal(sejour.id) : 0;

                return (
                  <div
                    key={ch.id}
                    className={`rounded-2xl border ${
                      ot?.isLate ? 'border-2 border-red-600 animate-room-overtime' : ui.border
                    } bg-white overflow-hidden flex flex-col justify-between`}
                  >
                    <div>
                      <div className="aspect-[16/9] w-full bg-stone-100 relative">
                        {sanitizeImageUrl(ch.photo_url) ? (
                          <img
                            src={sanitizeImageUrl(ch.photo_url) || ''}
                            alt={`Chambre ${ch.numero}`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-stone-400">
                            <BedDouble className="w-8 h-8" />
                          </div>
                        )}
                        <div className={`absolute top-2.5 left-2.5 rounded-lg border ${ui.border} ${ui.bg} px-2.5 py-1 text-[11px] font-bold ${ui.text} flex items-center gap-1.5`}>
                          <span className={`w-2 h-2 rounded-full ${ui.dot}`} />
                          {ui.label}
                        </div>
                        {ot?.isLate && (
                          <div className="absolute top-2.5 right-2.5 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-extrabold text-white shadow-md animate-pulse">
                            DÉPASSÉ - {ot.lateLabel}
                          </div>
                        )}
                      </div>

                      <div className="p-4 space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="font-display text-lg font-extrabold text-[#161614]">
                            Chambre {ch.numero}
                          </h3>
                          <span className="text-xs font-medium text-stone-500">{ch.type_chambre}</span>
                        </div>

                        <div className="grid grid-cols-3 gap-1 text-[11px] font-mono text-stone-600 bg-[#FAF9F6] rounded-lg p-2 tabular-nums">
                          <div>
                            <span className="block text-stone-400">H. / Supp.</span>
                            <strong>{formatFCFA(ch.prix_heure)}</strong>
                          </div>
                          <div>
                            <span className="block text-stone-400">Journée</span>
                            <strong>{formatFCFA(ch.prix_journee)}</strong>
                          </div>
                          <div>
                            <span className="block text-stone-400">Nuit</span>
                            <strong>{formatFCFA(ch.prix_nuit)}</strong>
                          </div>
                        </div>

                        {sejour && (
                          <div className={`rounded-xl border p-3 text-xs space-y-1 ${ot?.isLate ? 'border-red-400 bg-red-50/90' : 'border-red-200 bg-red-50/70'}`}>
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-bold text-[#161614]">{sejour.client_nom}</p>
                              {(sejour.piece_type || sejour.piece_numero || sejour.piece_identite) && (
                                <span className="text-[10px] font-mono bg-white border border-stone-200 px-1.5 py-0.5 rounded">
                                  {sejour.piece_type ? `${sejour.piece_type} ` : ''}
                                  {sejour.piece_numero || sejour.piece_identite}
                                </span>
                              )}
                            </div>
                            {sejour.client_tel && (
                              <p className="font-mono text-[11px] text-emerald-800 font-semibold" dir="ltr">
                                WhatsApp : {sejour.client_tel}
                              </p>
                            )}
                            <p className="text-stone-600">
                              {sejour.type_sejour} × {sejour.duree_prevue}
                            </p>
                            <div className="text-[11px] font-mono space-y-0.5 text-stone-700">
                              <div>Entrée : {formatDateTime(sejour.heure_arrivee)}</div>
                              <div className={ot?.isLate ? 'font-extrabold text-red-700' : ''}>
                                Limite libération : {formatDateTime(sejour.heure_depart_prevue)}
                              </div>
                            </div>
                            <div className="pt-1 border-t border-red-200/60 space-y-0.5 font-mono tabular-nums">
                              <div className="flex justify-between text-stone-700">
                                <span>Prix séjour :</span>
                                <span>{formatFCFA(sejour.montant_chambre)}</span>
                              </div>
                              {roomResto > 0 && (
                                <div className="flex justify-between font-semibold text-blue-800">
                                  <span>Extras Resto/Bar :</span>
                                  <span>+{formatFCFA(roomResto)}</span>
                                </div>
                              )}
                              {ot?.isLate && (
                                <div className="flex justify-between gap-1 font-extrabold text-red-700 bg-white/80 rounded px-1.5 py-1 border border-red-200">
                                  <span>
                                    Dépassement : {ot.extraHours} h × {formatFCFA(ch.prix_heure || 5000)}/h =
                                  </span>
                                  <span>+{formatFCFA(ot.supplement)}</span>
                                </div>
                              )}
                              {(sejour.acompte_verse || 0) > 0 && (
                                <div className="flex justify-between text-emerald-800">
                                  <span>Déjà payé / Acompte :</span>
                                  <span>-{formatFCFA(sejour.acompte_verse)}</span>
                                </div>
                              )}
                              <div className="flex justify-between font-extrabold text-sm text-[#161614] pt-0.5 border-t border-red-200/60">
                                <span>Reste à payer :</span>
                                <span className="text-red-700">
                                  {formatFCFA(
                                    Math.max(
                                      0,
                                      sejour.montant_chambre +
                                        (ot?.supplement || 0) +
                                        roomResto -
                                        (sejour.acompte_verse || 0)
                                    )
                                  )}
                                </span>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="p-4 pt-0 space-y-2">
                      {ch.statut === 'LIBRE' && (
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => openCheckInModal(ch)}
                          className="w-full rounded-xl bg-[#0E8A55] py-2.5 text-xs font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
                        >
                          CHECK-IN CLIENT
                        </button>
                      )}
                      {ch.statut === 'OCCUPEE' && sejour && (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-1.5">
                            {onCreateExtraOrder && menus.length > 0 && (
                              <button
                                type="button"
                                disabled={readOnly}
                                onClick={() => {
                                  setExtraTarget({sejour, chambre: ch});
                                  setExtraCart([]);
                                  setExtraNote('');
                                  setExtraSearch('');
                                }}
                                className="inline-flex items-center justify-center gap-1 rounded-xl border border-blue-700 bg-blue-50 py-2.5 px-2 text-xs font-bold text-blue-900 hover:bg-blue-100 min-h-[48px]"
                              >
                                <Plus className="w-3.5 h-3.5 shrink-0" />
                                Ajouter Extra
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={readOnly}
                              onClick={() => setCheckOutTarget({sejour, chambre: ch})}
                              className={`${
                                onCreateExtraOrder && menus.length > 0 ? '' : 'col-span-2'
                              } rounded-xl bg-red-600 py-2.5 px-2 text-xs font-bold text-white hover:bg-red-700 min-h-[48px]`}
                            >
                              CHECK-OUT & FACTURE
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => setCheckInReceipt({sejour, chambre: ch})}
                              className="inline-flex items-center justify-center gap-1 rounded-xl border border-stone-300 bg-white px-2 py-2 text-[11px] font-bold text-stone-700 hover:bg-stone-50 min-h-[42px]"
                            >
                              <Printer className="w-3.5 h-3.5 shrink-0" />
                              Bon Check-in
                            </button>
                            {sejour.client_tel && (
                              <button
                                type="button"
                                onClick={() => handleSendRoomInvoiceWhatsApp(sejour, ch)}
                                className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#25D366] px-2 py-2 text-[11px] font-bold text-white hover:bg-[#1EBE5A] min-h-[42px]"
                              >
                                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                                Facture WA
                              </button>
                            )}
                          </div>
                          {sejour.client_tel && menus.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleSendMenuDuJourToGuest(sejour)}
                              className="w-full inline-flex items-center justify-center gap-1 rounded-xl border border-emerald-600 bg-emerald-50 px-2 py-2 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 min-h-[40px]"
                            >
                              <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                              {t('filterMenuDuJour')}
                            </button>
                          )}
                        </div>
                      )}
                      {ch.statut === 'EN_NETTOYAGE' && (
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            const task = pendingCleaning.find((t) => t.chambre_id === ch.id);
                            if (task) onCleanRoom(task, operatorName);
                            else onUpdateChambreStatut(ch.id, 'LIBRE');
                          }}
                          className="w-full rounded-xl bg-amber-600 py-2.5 text-xs font-bold text-white hover:bg-amber-700 min-h-[48px]"
                        >
                          CHAMBRE NETTOYÉE
                        </button>
                      )}
                      {ch.statut === 'RESERVEE' && (
                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => openCheckInModal(ch)}
                          className="w-full rounded-xl bg-blue-700 py-2.5 text-xs font-bold text-white hover:bg-blue-800 min-h-[48px]"
                        >
                          ARRIVÉE CLIENT (CHECK-IN)
                        </button>
                      )}
                      {isPatron && ch.statut !== 'OCCUPEE' && (
                        <select
                          value={ch.statut}
                          disabled={readOnly}
                          onChange={(e) => onUpdateChambreStatut(ch.id, e.target.value as ChambreStatut)}
                          className="w-full rounded-lg border border-stone-200 bg-[#FAF9F6] px-2.5 py-2 text-xs text-stone-700 min-h-[48px]"
                        >
                          <option value="LIBRE">Statut : LIBRE</option>
                          <option value="EN_NETTOYAGE">Statut : À NETTOYER</option>
                          <option value="RESERVEE">Statut : RÉSERVÉE</option>
                          <option value="HORS_SERVICE">Statut : HORS SERVICE</option>
                        </select>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {effectiveTab === 'reservations' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            {!readOnly && chambres.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setResRoomId(chambres[0].id);
                  setShowNewRes(true);
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#161614] px-4 py-2.5 text-xs font-bold text-white min-h-[48px]"
              >
                <CalendarClock className="w-4 h-4" />
                Nouvelle réservation
              </button>
            )}
          </div>

          {/* Mobile Cards for Reservations (< md) */}
          <div className="md:hidden space-y-3">
            {reservations.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-xs text-stone-500">
                Aucune réservation enregistrée.
              </div>
            ) : (
              reservations.map((r) => {
                const ch = chambres.find((c) => c.id === r.chambre_id);
                return (
                  <div key={r.id} className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-display text-base font-extrabold text-[#161614]">
                          Chambre {ch?.numero || '—'}
                        </span>
                        <p className="text-sm font-semibold text-[#161614]">{r.client_nom}</p>
                        <p className="text-xs font-mono text-stone-500">{r.client_tel}</p>
                      </div>
                      <span className="text-xs font-bold text-stone-700">{r.statut}</span>
                    </div>
                    <div className="rounded-xl bg-[#FAF9F6] border border-stone-100 p-2.5 text-xs space-y-1">
                      <p className="font-mono text-stone-700">
                        {formatDateTime(r.date_arrivee)} → {formatDateTime(r.date_depart)}
                      </p>
                      <div className="flex justify-between">
                        <span className="text-stone-500">Séjour : {r.type_sejour}</span>
                        <span className="font-mono font-bold text-[#0E8A55] tabular-nums">
                          Acompte : {formatFCFA(r.acompte)}
                        </span>
                      </div>
                    </div>
                    {r.client_tel && (
                      <button
                        type="button"
                        onClick={() => handleSendReservationWhatsApp(r, ch?.numero)}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] px-3 py-2 text-xs font-bold text-white hover:bg-[#1EBE5A] min-h-[44px]"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        {t('sendWhatsAppBtn')}
                      </button>
                    )}
                    {r.statut === 'CONFIRMEE' && !readOnly && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => onUpdateReservationStatut(r.id, r.chambre_id, 'HONOREE')}
                          className="rounded-xl bg-emerald-700 px-3 py-2 text-xs font-bold text-white min-h-[48px]"
                        >
                          Honorée
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateReservationStatut(r.id, r.chambre_id, 'ANNULEE')}
                          className="rounded-xl border border-stone-300 px-3 py-2 text-xs font-bold text-stone-700 min-h-[48px]"
                        >
                          Annuler
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Tablet/Desktop Table (md+) */}
          <div className="hidden md:block rounded-2xl border border-stone-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#FAF9F6] border-b border-stone-200 text-xs font-semibold text-stone-600">
                  <tr>
                    <th className="px-4 py-3">Chambre</th>
                    <th className="px-4 py-3">Client</th>
                    <th className="px-4 py-3">Arrivée → Départ</th>
                    <th className="px-4 py-3">Séjour</th>
                    <th className="px-4 py-3 text-right">Acompte</th>
                    <th className="px-4 py-3">Statut</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {reservations.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-xs text-stone-500">
                        Aucune réservation enregistrée.
                      </td>
                    </tr>
                  ) : (
                    reservations.map((r) => {
                      const ch = chambres.find((c) => c.id === r.chambre_id);
                      return (
                        <tr key={r.id}>
                          <td className="px-4 py-3 font-bold">Ch. {ch?.numero || '—'}</td>
                          <td className="px-4 py-3">
                            <div className="font-semibold">{r.client_nom}</div>
                            <div className="text-xs text-stone-500 font-mono">{r.client_tel}</div>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums">
                            {formatDateTime(r.date_arrivee)} → {formatDateTime(r.date_depart)}
                          </td>
                          <td className="px-4 py-3 text-xs">{r.type_sejour}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">
                            {formatFCFA(r.acompte)}
                          </td>
                          <td className="px-4 py-3 text-xs font-bold">{r.statut}</td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-2">
                              {r.client_tel && (
                                <button
                                  type="button"
                                  onClick={() => handleSendReservationWhatsApp(r, ch?.numero)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#25D366] px-2.5 py-2 text-xs font-bold text-white hover:bg-[#1EBE5A] min-h-[44px]"
                                >
                                  <MessageCircle className="w-3.5 h-3.5" />
                                  WhatsApp
                                </button>
                              )}
                              {r.statut === 'CONFIRMEE' && !readOnly && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => onUpdateReservationStatut(r.id, r.chambre_id, 'HONOREE')}
                                    className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white min-h-[44px]"
                                  >
                                    Honorée
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onUpdateReservationStatut(r.id, r.chambre_id, 'ANNULEE')}
                                    className="rounded-lg border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-600 min-h-[44px]"
                                  >
                                    Annuler
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {effectiveTab === 'caisse' && !isMenageOnly && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs text-stone-500">Caisse Hôtel · Aujourd’hui</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#0E8A55] tabular-nums">
                {formatFCFA(hotelCaisseStats.todayTotal)}
              </p>
            </div>
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs text-stone-500">Total encaissé Hôtel (global)</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#161614] tabular-nums">
                {formatFCFA(hotelCaisseStats.allTimeTotal)}
              </p>
            </div>
            <div className="rounded-2xl border border-stone-200 bg-white p-4">
              <span className="text-xs text-stone-500">Chambres occupées à solder</span>
              <p className="mt-1 font-mono text-2xl font-extrabold text-blue-800 tabular-nums">
                {sejours.filter((s) => s.statut === 'EN_COURS').length}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-stone-200 flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base sm:text-lg font-bold text-[#161614] flex items-center gap-2">
                  <Receipt className="w-5 h-5 text-[#0E8A55]" />
                  Encaissements Caisse Hôtel (Acomptes, Check-in, Check-out)
                </h2>
                <p className="text-xs text-stone-500">
                  Caisse gérée par la Réception, séparée de la caisse Bar-Resto.
                </p>
              </div>
              <span className="font-mono text-xs font-bold text-stone-600">
                {hotelPaiements.length} opération(s)
              </span>
            </div>

            {hotelPaiements.length === 0 ? (
              <p className="p-10 text-center text-xs text-stone-500">
                Aucun encaissement Hôtel enregistré pour le moment.
              </p>
            ) : (
              <div className="divide-y divide-stone-100 max-h-96 overflow-y-auto">
                {hotelPaiements.map((p) => (
                  <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-[#161614]">
                        {p.reference || 'Séjour Hôtel'} · {p.client_nom || 'Client'}
                      </p>
                      <p className="text-stone-500">
                        {p.type_paiement === 'acompte_reservation'
                          ? 'Acompte Réservation'
                          : p.type_paiement === 'sejour_checkout'
                          ? 'Séjour Hôtel'
                          : 'Extra Hôtel'}{' '}
                        · {formatPaymentMode(p.mode_paiement)} · {p.caissier_nom}
                      </p>
                      <p className="font-mono text-[11px] text-stone-400 mt-0.5">
                        {formatDateTime(p.created_at)}
                      </p>
                    </div>
                    <span className="font-mono font-bold text-base text-emerald-800 tabular-nums shrink-0">
                      {formatFCFA(p.montant)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {effectiveTab === 'menage' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {pendingCleaning.length === 0 ? (
            <div className="sm:col-span-2 lg:col-span-3 rounded-2xl border border-stone-200 bg-white p-12 text-center">
              <Sparkles className="w-8 h-8 text-emerald-700 mx-auto" />
              <p className="mt-3 font-display text-base font-bold text-[#161614]">
                Toutes les chambres sont propres
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Lors d’un Check-out, la chambre passe automatiquement en « À NETTOYER » ici.
              </p>
            </div>
          ) : (
            pendingCleaning.map((task) => (
              <div
                key={task.id}
                className="rounded-2xl border border-amber-300 bg-white p-5 flex flex-col justify-between space-y-4"
              >
                <div>
                  <span className="text-xs font-bold text-amber-700">À NETTOYER</span>
                  <h3 className="font-display text-xl font-extrabold text-[#161614] mt-1">
                    Chambre {task.chambre_numero}
                  </h3>
                  <p className="text-xs text-stone-500 mt-1">
                    Libérée le {formatDateTime(task.created_at)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => onCleanRoom(task, operatorName)}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  CHAMBRE NETTOYÉE
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {effectiveTab === 'historique' && (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-stone-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-[#161614]">
                {isMenageOnly ? 'Mes nettoyages · 24 dernières heures' : 'Historique Réception · 24 dernières heures'}
              </h2>
              <p className="text-xs text-stone-500">
                {isMenageOnly
                  ? 'Chambres marquées propres au cours des dernières 24h.'
                  : 'Check-ins, Check-outs et réservations des dernières 24h.'}
              </p>
            </div>
          </div>

          {isMenageOnly ? (
            menageHistory24h.length === 0 ? (
              <p className="p-10 text-center text-xs text-stone-500">
                Aucune chambre nettoyée enregistrée sur les dernières 24h.
              </p>
            ) : (
              <div className="divide-y divide-stone-100">
                {menageHistory24h.map((m) => (
                  <div key={m.id} className="p-4 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-bold text-sm text-[#161614]">Chambre {m.chambre_numero}</p>
                      <p className="text-xs text-stone-500">
                        Agent : {m.agent_nom || operatorName} · {formatDateTime(m.completed_at || m.created_at)}
                      </p>
                    </div>
                    <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                      Nettoyée
                    </span>
                  </div>
                ))}
              </div>
            )
          ) : receptionHistory24h.length === 0 ? (
            <p className="p-10 text-center text-xs text-stone-500">
              Aucune activité réception sur les dernières 24h.
            </p>
          ) : (
            <div className="divide-y divide-stone-100">
              {receptionHistory24h.map((item) => (
                <div key={item.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-[#161614]">{item.action}</p>
                    <p className="text-xs text-stone-500 truncate">
                      {item.detail} · {item.operateur}
                    </p>
                    <p className="font-mono text-[11px] text-stone-400 mt-0.5">{formatDateTime(item.date)}</p>
                  </div>
                  {typeof item.montant === 'number' && (
                    <span className="font-mono font-bold text-sm text-emerald-800 tabular-nums shrink-0">
                      {formatFCFA(item.montant)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Modal Ajouter Chambre (Caméra ou Importer, sans URL aléatoire) */}
      {showNewRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateRoom}
            className="w-full max-w-[95vw] sm:max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Nouvelle Chambre</h3>
              <button
                type="button"
                onClick={() => setShowNewRoom(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Numéro *</label>
                <input
                  type="text"
                  required
                  value={roomNum}
                  onChange={(e) => setRoomNum(e.target.value)}
                  placeholder="Ex : 101"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Type</label>
                <select
                  value={roomType}
                  onChange={(e) => {
                    const nextType = e.target.value as Chambre['type_chambre'];
                    setRoomType(nextType);
                    setPrixHeure(ROOM_TYPE_DEFAULT_HOURLY_RATE[nextType] || 5000);
                  }}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                >
                  <option value="Standard">Standard</option>
                  <option value="Deluxe">Deluxe</option>
                  <option value="Suite">Suite</option>
                  <option value="Ventilateur">Ventilateur</option>
                  <option value="Climatisé">Climatisé</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                  Tarif Heure / H. supp.
                </label>
                <input
                  type="number"
                  required
                  value={prixHeure}
                  onChange={(e) => setPrixHeure(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-stone-700 mb-1">Prix Journée</label>
                <input
                  type="number"
                  required
                  value={prixJournee}
                  onChange={(e) => setPrixJournee(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-stone-700 mb-1">Prix Nuit</label>
                <input
                  type="number"
                  required
                  value={prixNuit}
                  onChange={(e) => setPrixNuit(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-stone-700">Photo de la chambre</label>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={(e) => void handleRoomPhotoSelect(e)}
                className="hidden"
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleRoomPhotoSelect(e)}
                className="hidden"
              />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-700 bg-emerald-50 px-3 py-2.5 text-xs font-bold text-emerald-900 hover:bg-emerald-100 min-h-[46px]"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  Caméra
                </button>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-bold text-stone-700 hover:bg-stone-50 min-h-[46px]"
                >
                  <ImagePlus className="w-4 h-4 shrink-0" />
                  Importer
                </button>
              </div>
              {sanitizeImageUrl(roomPhoto) && (
                <div className="relative rounded-xl overflow-hidden border border-stone-200 aspect-[16/9] bg-stone-100">
                  <img
                    src={sanitizeImageUrl(roomPhoto) || ''}
                    alt="Aperçu chambre"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => setRoomPhoto('')}
                    className="absolute top-2 right-2 rounded-lg bg-black/60 text-white px-2.5 py-1 text-[11px] font-bold"
                  >
                    Retirer
                  </button>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewRoom(false)}
                className="rounded-lg border border-stone-300 px-4 py-2 text-xs font-semibold min-h-[44px]"
              >
                Annuler
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#0E8A55] px-5 py-2 text-xs font-bold text-white min-h-[44px]"
              >
                Enregistrer Chambre
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Check-in (Sans acompte si direct : payer tout de suite ou à la sortie ; avec Type + Numéro Pièce) */}
      {checkInRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleConfirmCheckIn}
            className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">
                Check-in · Chambre {checkInRoom.numero}
              </h3>
              <button
                type="button"
                onClick={() => setCheckInRoom(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            {linkedReservation && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-900 space-y-0.5">
                <p className="font-bold">Réservation associée : {linkedReservation.client_nom}</p>
                <p className="font-mono font-bold text-emerald-800">
                  Acompte réservation déjà payé en Caisse Hôtel : {formatFCFA(linkedReservation.acompte)}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom client *</label>
                <input
                  type="text"
                  required
                  value={clientNom}
                  onChange={(e) => setClientNom(e.target.value)}
                  placeholder="Ex : Kodjo Mensah"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Numéro WhatsApp client *</label>
                <input
                  type="tel"
                  dir="ltr"
                  required
                  value={clientTel}
                  onChange={(e) => setClientTel(e.target.value)}
                  placeholder="+228 90 00 00 00"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Type de pièce *</label>
                <select
                  value={pieceType}
                  onChange={(e) => setPieceType(e.target.value as typeof pieceType)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                >
                  <option value="CENI">CENI (Carte Électeur)</option>
                  <option value="Passeport">Passeport</option>
                  <option value="CNI">CNI</option>
                  <option value="Permis">Permis de conduire</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Numéro de pièce *</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={pieceNumero}
                  onChange={(e) => setPieceNumero(e.target.value)}
                  placeholder="Ex : TG-908412"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Type séjour</label>
                <select
                  value={typeSejour}
                  onChange={(e) => setTypeSejour(e.target.value as typeof typeSejour)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                >
                  <option value="Heure">À l’heure ({formatFCFA(checkInRoom.prix_heure)})</option>
                  <option value="Journée">Journée ({formatFCFA(checkInRoom.prix_journee)})</option>
                  <option value="Nuit">Nuit ({formatFCFA(checkInRoom.prix_nuit)})</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">Durée ({typeSejour}s)</label>
                  <input
                    type="number"
                    min={1}
                    value={duree}
                    onChange={(e) => setDuree(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">Pers.</label>
                  <input
                    type="number"
                    min={1}
                    value={nbPers}
                    onChange={(e) => setNbPers(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm min-h-[44px]"
                  />
                </div>
              </div>
            </div>

            {!linkedReservation && (
              <div className="space-y-2 rounded-xl border border-stone-200 bg-[#FAF9F6] p-3">
                <label className="block text-xs font-bold text-stone-700">
                  Règlement (Check-in direct sans acompte)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCheckInPayNow(false)}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold min-h-[44px] ${
                      !checkInPayNow
                        ? 'border-[#0E8A55] bg-emerald-50 text-emerald-900'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    Payer à la sortie
                  </button>
                  <button
                    type="button"
                    onClick={() => setCheckInPayNow(true)}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold min-h-[44px] ${
                      checkInPayNow
                        ? 'border-[#0E8A55] bg-emerald-50 text-emerald-900'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    Payer tout de suite
                  </button>
                </div>
                {checkInPayNow && (
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    {TOGO_PAYMENT_MODES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setCheckInPayMode(m)}
                        className={`rounded-lg border px-2.5 py-2 text-[11px] font-semibold min-h-[40px] ${
                          checkInPayMode === m
                            ? 'border-emerald-700 bg-emerald-100 text-emerald-950'
                            : 'border-stone-200 bg-white'
                        }`}
                      >
                        {formatPaymentMode(m)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3 space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <span>Montant séjour :</span>
                <span className="font-mono text-xl font-extrabold text-[#0E8A55] tabular-nums">
                  {formatFCFA(computeCheckInPrice())}
                </span>
              </div>
              {linkedReservation && (
                <div className="flex items-center justify-between text-xs text-stone-600">
                  <span>Reste après acompte réservation :</span>
                  <span className="font-mono font-bold tabular-nums">
                    {formatFCFA(Math.max(0, computeCheckInPrice() - (linkedReservation.acompte || 0)))}
                  </span>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
            >
              {!linkedReservation && checkInPayNow
                ? `Encaisser ${formatFCFA(computeCheckInPrice())} & Confirmer Check-in`
                : 'Confirmer Check-in'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Ajouter Extra Resto/Bar sur Chambre Occupée -> Envoi direct Cuisine/Bar */}
      {extraTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleSendExtraToKitchen}
            className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-lg font-bold text-[#161614]">
                  Ajouter Extra · Chambre {extraTarget.chambre.numero}
                </h3>
                <p className="text-xs text-stone-500">
                  Client : {extraTarget.sejour.client_nom} · Part directement en Cuisine / Bar
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExtraTarget(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            <input
              type="text"
              value={extraSearch}
              onChange={(e) => setExtraSearch(e.target.value)}
              placeholder="Rechercher un plat, grillade ou boisson..."
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm min-h-[44px]"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
              {menus
                .filter(
                  (m) =>
                    m.actif &&
                    !m.est_epuise &&
                    (!extraSearch.trim() ||
                      m.nom.toLowerCase().includes(extraSearch.trim().toLowerCase()))
                )
                .map((item) => {
                  const qty = extraCart.find((c) => c.menu_id === item.id)?.quantite || 0;
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${
                        qty > 0 ? 'border-blue-600 bg-blue-50/50' : 'border-stone-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#161614] truncate">{item.nom}</p>
                        <p className="font-mono text-xs font-bold text-[#0E8A55]">
                          {formatFCFA(item.prix)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {qty > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExtraCart((prev) =>
                                prev
                                  .map((c) =>
                                    c.menu_id === item.id ? {...c, quantite: c.quantite - 1} : c
                                  )
                                  .filter((c) => c.quantite > 0)
                              )
                            }
                            className="w-8 h-8 rounded-lg border border-stone-300 bg-white flex items-center justify-center"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {qty > 0 && (
                          <span className="w-5 text-center font-mono text-xs font-bold">{qty}</span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExtraCart((prev) => {
                              const existing = prev.find((c) => c.menu_id === item.id);
                              if (existing) {
                                return prev.map((c) =>
                                  c.menu_id === item.id ? {...c, quantite: c.quantite + 1} : c
                                );
                              }
                              return [
                                ...prev,
                                {
                                  menu_id: item.id,
                                  nom: item.nom,
                                  categorie: item.categorie,
                                  prix: item.prix,
                                  cout_revient: item.cout_revient || 0,
                                  quantite: 1,
                                  recette: item.recette || [],
                                },
                              ];
                            })
                          }
                          className="w-8 h-8 rounded-lg bg-[#0E8A55] text-white flex items-center justify-center"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>

            <input
              type="text"
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder="Note cuisine / bar (optionnel)..."
              className="w-full rounded-xl border border-stone-200 bg-[#FAF9F6] px-3 py-2 text-xs min-h-[42px]"
            />

            <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 p-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-600">Total Extra ajouté à la chambre</span>
              <span className="font-mono text-lg font-extrabold text-blue-800 tabular-nums">
                {formatFCFA(extraCart.reduce((s, it) => s + it.prix * it.quantite, 0))}
              </span>
            </div>

            <button
              type="submit"
              disabled={extraSending || extraCart.length === 0}
              className="w-full rounded-xl bg-blue-700 py-3 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50 min-h-[48px]"
            >
              {extraSending ? 'Envoi en cuisine...' : 'Envoyer en Cuisine & Ajouter à Facture Chambre'}
            </button>
          </form>
        </div>
      )}

      {/* Modal Check-out unifié (Chambre + Prolongation + Resto + Bar - Acompte) */}
      {checkOutTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="EFA RESTO-LIVRO"
                  className="h-10 w-auto object-contain shrink-0"
                />
                <h3 className="font-display text-base sm:text-lg font-bold">
                  Facture Check-out · Ch. {checkOutTarget.chambre.numero}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCheckOutTarget(null)}
                className="p-1 min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            {(() => {
              const {sejour, chambre} = checkOutTarget;
              const ot = computeOvertime(sejour, chambre);
              const extras = roomOrders(sejour.id);
              const restoTotal = extras.reduce((s, c) => s + c.montant_total, 0);
              const total = Math.max(
                0,
                sejour.montant_chambre + ot.supplement + restoTotal - (sejour.acompte_verse || 0)
              );
              return (
                <>
                  <div className="rounded-xl border border-stone-200 bg-[#FAF9F6] p-4 space-y-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-[#161614]">Client : {sejour.client_nom}</p>
                      {sejour.client_tel && (
                        <span className="font-mono text-xs text-emerald-800" dir="ltr">
                          {sejour.client_tel}
                        </span>
                      )}
                    </div>
                    <div className="flex justify-between">
                      <span>Séjour chambre ({sejour.type_sejour} × {sejour.duree_prevue})</span>
                      <span className="font-mono tabular-nums">{formatFCFA(sejour.montant_chambre)}</span>
                    </div>
                    {ot.isLate && (
                      <div className="flex justify-between gap-2 text-red-700 font-bold bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                        <span>
                          Dépassement : {ot.extraHours} heure{ot.extraHours > 1 ? 's' : ''} × {formatFCFA(chambre.prix_heure || 5000)}/h
                        </span>
                        <span className="font-mono tabular-nums shrink-0">+{formatFCFA(ot.supplement)}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Extras Resto & Bar ({extras.length} bon(s))</span>
                      <span className="font-mono tabular-nums">{formatFCFA(restoTotal)}</span>
                    </div>
                    {extras.length > 0 && (
                      <div className="pl-2 border-l-2 border-blue-200 space-y-1 text-xs text-stone-600">
                        {extras.map((ex) => (
                          <div key={ex.id} className="flex justify-between gap-2">
                            <span className="truncate">
                              {ex.numero_bon} : {ex.items.map((i) => `${i.quantite}× ${i.nom}`).join(', ')}
                            </span>
                            <span className="font-mono shrink-0">{formatFCFA(ex.montant_total)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {sejour.acompte_verse > 0 && (
                      <div className="flex justify-between text-emerald-800">
                        <span>Acompte / Déjà payé</span>
                        <span className="font-mono tabular-nums">-{formatFCFA(sejour.acompte_verse)}</span>
                      </div>
                    )}
                    <div className="border-t border-stone-200 pt-2 flex justify-between text-base font-extrabold">
                      <span>Reste à encaisser (Caisse Hôtel)</span>
                      <span className="font-mono text-[#0E8A55] tabular-nums">{formatFCFA(total)}</span>
                    </div>
                  </div>
                  {total > 0 && (
                    <div className="grid grid-cols-2 gap-2">
                      {TOGO_PAYMENT_MODES.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setCheckoutMode(m)}
                          className={`rounded-xl border px-3 py-2 text-xs font-semibold min-h-[48px] ${
                            checkoutMode === m
                              ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                              : 'border-stone-200'
                          }`}
                        >
                          {formatPaymentMode(m)}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadHotelInvoicePdf({
                          etab,
                          chambreNumero: chambre.numero,
                          chambreType: chambre.type_chambre,
                          clientNom: sejour.client_nom,
                          clientTel: sejour.client_tel,
                          pieceType: sejour.piece_type,
                          pieceNumero: sejour.piece_numero || sejour.piece_identite,
                          typeSejour: sejour.type_sejour,
                          dureePrevue: sejour.duree_prevue,
                          montantChambre: sejour.montant_chambre,
                          supplementProlongation: ot.supplement,
                          overtimeHours: ot.extraHours,
                          tarifHeure: chambre.prix_heure || 5000,
                          extrasCommandes: extras,
                          acompteVerse: sejour.acompte_verse || 0,
                          netAPayer: total,
                          modePaiement: checkoutMode,
                          receptionnisteNom: operatorName,
                        })
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 py-2.5 text-xs font-bold text-stone-700 hover:bg-stone-50 min-h-[46px]"
                    >
                      <Download className="w-4 h-4" />
                      Aperçu Facture PDF
                    </button>
                    {sejour.client_tel && (
                      <button
                        type="button"
                        onClick={() => handleSendRoomInvoiceWhatsApp(sejour, chambre)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#25D366] py-2.5 text-xs font-bold text-white hover:bg-[#1EBE5A] min-h-[46px]"
                      >
                        <MessageCircle className="w-4 h-4" />
                        {t('sendWhatsAppBtn')}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleConfirmCheckOut}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#0E8A55] py-3.5 text-sm font-bold text-white hover:bg-[#0B7145] min-h-[48px]"
                  >
                    <UserCheck className="w-4 h-4" />
                    Encaisser, Générer PDF & Libérer (→ À NETTOYER)
                  </button>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* Modal Nouvelle Réservation (Acompte OBLIGATOIRE -> Caisse Hôtel) */}
      {showNewRes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateRes}
            className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Nouvelle Réservation</h3>
              <button
                type="button"
                onClick={() => setShowNewRes(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">Chambre</label>
              <select
                value={resRoomId}
                onChange={(e) => setResRoomId(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
              >
                {chambres.map((c) => (
                  <option key={c.id} value={c.id}>
                    Chambre {c.numero} ({c.type_chambre})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Nom client *</label>
                <input
                  type="text"
                  required
                  value={resNom}
                  onChange={(e) => setResNom(e.target.value)}
                  placeholder="Ex : Afiwa T."
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Numéro WhatsApp client *</label>
                <input
                  type="tel"
                  dir="ltr"
                  required
                  value={resTel}
                  onChange={(e) => setResTel(e.target.value)}
                  placeholder="+228 90 00 00 00"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Arrivée *</label>
                <input
                  type="datetime-local"
                  required
                  value={resArrivee}
                  onChange={(e) => setResArrivee(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-xs min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Départ *</label>
                <input
                  type="datetime-local"
                  required
                  value={resDepart}
                  onChange={(e) => setResDepart(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-2.5 py-2 text-xs min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">Type séjour</label>
                <select
                  value={resType}
                  onChange={(e) => setResType(e.target.value as typeof resType)}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                >
                  <option value="Nuit">Nuit</option>
                  <option value="Journée">Journée</option>
                  <option value="Heure">Heure</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">
                  Acompte obligatoire (F) *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={resAcompte}
                  onChange={(e) => setResAcompte(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1.5">
                Mode encaissement acompte (Caisse Hôtel)
              </label>
              <div className="grid grid-cols-2 gap-2">
                {TOGO_PAYMENT_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setResPayMode(m)}
                    className={`rounded-xl border px-2.5 py-2 text-xs font-semibold min-h-[42px] ${
                      resPayMode === m
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                        : 'border-stone-200'
                    }`}
                  >
                    {formatPaymentMode(m)}
                  </button>
                ))}
              </div>
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-[#0E8A55] py-3 text-sm font-bold text-white min-h-[48px]"
            >
              Encaisser Acompte & Enregistrer Réservation
            </button>
          </form>
        </div>
      )}

      {/* Modal Bon de Check-in (Format petit ticket à imprimer / PDF / Envoyer WhatsApp) */}
      {checkInReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-[95vw] sm:max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-lg font-bold text-[#161614]">
                Bon de Check-in · Chambre {checkInReceipt.chambre.numero}
              </h3>
              <button
                type="button"
                onClick={() => setCheckInReceipt(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-stone-100"
              >
                <X className="w-5 h-5 text-stone-400" />
              </button>
            </div>

            {(() => {
              const {sejour, chambre} = checkInReceipt;
              const resteAPayer = Math.max(0, sejour.montant_chambre - (sejour.acompte_verse || 0));
              const tarifHeure = chambre.prix_heure || 5000;
              const downloadThisCheckInPdf = () =>
                downloadCheckInTicketPdf({
                  etab,
                  chambreNumero: chambre.numero,
                  chambreType: chambre.type_chambre,
                  clientNom: sejour.client_nom,
                  clientTel: sejour.client_tel,
                  pieceType: sejour.piece_type,
                  pieceNumero: sejour.piece_numero || sejour.piece_identite,
                  typeSejour: sejour.type_sejour,
                  dureePrevue: sejour.duree_prevue,
                  heureArrivee: sejour.heure_arrivee,
                  heureDepartPrevue: sejour.heure_depart_prevue,
                  montantChambre: sejour.montant_chambre,
                  acompteVerse: sejour.acompte_verse || 0,
                  tarifHeure,
                  receptionnisteNom: sejour.receptionniste_nom || operatorName,
                });

              return (
                <>
                  {/* Ticket 72mm imprimable */}
                  <div
                    id="checkin-ticket-print"
                    className="printable-ticket-area mx-auto w-full max-w-[300px] rounded-xl border border-dashed border-stone-300 bg-[#FAF9F6] p-4 font-mono text-xs text-[#161614] space-y-2.5"
                  >
                    <div className="text-center border-b border-dashed border-stone-300 pb-2">
                      <p className="font-extrabold text-sm uppercase">{etab.nom}</p>
                      {(etab.ville || etab.telephone) && (
                        <p className="text-[10px] text-stone-500">
                          {[etab.ville, etab.telephone].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      <p className="mt-1 font-bold text-xs tracking-wide">BON DE CHECK-IN</p>
                      <p className="font-extrabold text-sm text-[#0E8A55]">
                        Chambre N° {chambre.numero} ({chambre.type_chambre})
                      </p>
                    </div>

                    <div className="space-y-1 text-[11px]">
                      <div className="flex justify-between gap-2">
                        <span className="text-stone-500">Client :</span>
                        <strong className="text-right">{sejour.client_nom}</strong>
                      </div>
                      {sejour.client_tel && (
                        <div className="flex justify-between gap-2">
                          <span className="text-stone-500">WhatsApp :</span>
                          <span dir="ltr">{sejour.client_tel}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2">
                        <span className="text-stone-500">Séjour :</span>
                        <span>{sejour.type_sejour} × {sejour.duree_prevue}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-stone-500">Entrée :</span>
                        <strong>{formatDateTime(sejour.heure_arrivee)}</strong>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-stone-500">Limite libération :</span>
                        <strong className="text-red-700">{formatDateTime(sejour.heure_depart_prevue)}</strong>
                      </div>
                    </div>

                    <div className="border-t border-dashed border-stone-300 pt-2 space-y-1 text-[11px] tabular-nums">
                      <div className="flex justify-between">
                        <span>Prix Total :</span>
                        <strong>{formatFCFA(sejour.montant_chambre)}</strong>
                      </div>
                      <div className="flex justify-between text-emerald-800">
                        <span>Acompte payé :</span>
                        <strong>{formatFCFA(sejour.acompte_verse || 0)}</strong>
                      </div>
                      <div className="flex justify-between text-sm font-extrabold border-t border-dashed border-stone-300 pt-1">
                        <span>Reste à payer :</span>
                        <span className="text-red-700">{formatFCFA(resteAPayer)}</span>
                      </div>
                    </div>

                    <div className="border-t border-dashed border-stone-300 pt-2 text-center">
                      <p className="font-bold text-[10.5px] text-red-800">
                        Règle : Dépassement = facturé par heure ({formatFCFA(tarifHeure)}/heure)
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => printTicketElementOnly(downloadThisCheckInPdf)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#161614] py-3 px-3 text-xs font-bold text-white hover:bg-stone-800 min-h-[46px]"
                    >
                      <Printer className="w-4 h-4 shrink-0" />
                      Imprimer Bon
                    </button>
                    <button
                      type="button"
                      onClick={downloadThisCheckInPdf}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 bg-white py-3 px-3 text-xs font-bold text-stone-700 hover:bg-stone-50 min-h-[46px]"
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      Télécharger PDF
                    </button>
                  </div>

                  {sejour.client_tel && (
                    <button
                      type="button"
                      onClick={() => {
                        const text = buildCheckInWhatsAppText({
                          etab,
                          clientNom: sejour.client_nom,
                          chambreNumero: chambre.numero,
                          typeSejour: sejour.type_sejour,
                          duree: sejour.duree_prevue,
                          heureArrivee: sejour.heure_arrivee,
                          heureDepartPrevue: sejour.heure_depart_prevue,
                          montantChambre: sejour.montant_chambre,
                          acompteVerse: sejour.acompte_verse || 0,
                          tarifHeure,
                          lang,
                        });
                        openWhatsAppUrl(buildWhatsAppDirectUrl(sejour.client_tel, text));
                      }}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-xs font-bold text-white hover:bg-[#1EBE5A] min-h-[48px]"
                    >
                      <MessageCircle className="w-4 h-4 shrink-0" />
                      Envoyer WhatsApp ({sejour.client_tel})
                    </button>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
