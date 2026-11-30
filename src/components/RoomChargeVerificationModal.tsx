import React, {useEffect, useMemo, useState} from 'react';
import {AlertTriangle, BedDouble, CheckCircle2, ShieldAlert, ShieldCheck, X} from 'lucide-react';
import {CHAMBRE_STATUS_UI, formatFCFA, type Chambre, type Sejour} from '../types/efa';

export function normalizeIdentityName(val: string): string {
  return (val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function normalizePieceNumero(val: string): string {
  return (val || '')
    .trim()
    .toUpperCase()
    .replace(/[\s\-_./]+/g, '');
}

export function extractRegisteredPiece(sejour: Sejour): {pieceType: string; pieceNumero: string} {
  if (sejour.piece_numero && sejour.piece_numero.trim()) {
    return {
      pieceType: sejour.piece_type?.trim() || 'Pièce',
      pieceNumero: sejour.piece_numero.trim(),
    };
  }
  const raw = (sejour.piece_identite || '').trim();
  const match = raw.match(/^(CENI|Passeport|CNI|Permis)\s*[:\-]?\s*(.+)$/i);
  if (match) {
    return {
      pieceType: sejour.piece_type?.trim() || match[1],
      pieceNumero: match[2].trim(),
    };
  }
  return {
    pieceType: sejour.piece_type?.trim() || 'Pièce',
    pieceNumero: raw,
  };
}

export function verifyRoomChargeIdentity(params: {
  chambre: Chambre | null | undefined;
  sejour: Sejour | null | undefined;
  presentedName: string;
  presentedPieceNumero: string;
  confirmedCheckbox: boolean;
}): {
  valid: boolean;
  hasMismatch: boolean;
  reason: string | null;
} {
  const {chambre, sejour, presentedName, presentedPieceNumero, confirmedCheckbox} = params;

  if (!chambre) {
    return {valid: false, hasMismatch: false, reason: 'Entrez un numéro de chambre valide.'};
  }
  if (chambre.statut !== 'OCCUPEE' || !sejour || sejour.statut !== 'EN_COURS') {
    return {
      valid: false,
      hasMismatch: true,
      reason: `Vérification échouée : la Chambre ${chambre.numero} n’est pas OCCUPÉE actuellement.`,
    };
  }

  const {pieceNumero} = extractRegisteredPiece(sejour);
  const regNameNorm = normalizeIdentityName(sejour.client_nom);
  const presNameNorm = normalizeIdentityName(presentedName);

  const regNumNorm = normalizePieceNumero(pieceNumero);
  const presNumNorm = normalizePieceNumero(presentedPieceNumero);

  const nameTyped = presNameNorm.length > 0;
  const numTyped = presNumNorm.length > 0;

  const nameMatches = nameTyped && regNameNorm.length > 0 && presNameNorm === regNameNorm;
  const numMatches = numTyped && regNumNorm.length > 0 && presNumNorm === regNumNorm;

  if ((nameTyped && !nameMatches) || (numTyped && !numMatches)) {
    return {
      valid: false,
      hasMismatch: true,
      reason:
        'Vérification échouée : le nom ou le numéro de pièce présenté ne correspond pas au client enregistré.',
    };
  }

  if (!nameMatches || !numMatches || !confirmedCheckbox) {
    return {
      valid: false,
      hasMismatch: false,
      reason: null,
    };
  }

  return {
    valid: true,
    hasMismatch: false,
    reason: null,
  };
}

interface RoomChargeVerificationModalProps {
  isOpen: boolean;
  title?: string;
  montant: number;
  chambres: Chambre[];
  sejoursActifs: Sejour[];
  initialChambreNumero?: string;
  onClose: () => void;
  onVerified: (result: {chambre: Chambre; sejour: Sejour}) => void | Promise<void>;
}

export const RoomChargeVerificationModal: React.FC<RoomChargeVerificationModalProps> = ({
  isOpen,
  title = 'Ajouter à Facture Chambre · Contrôle Identité',
  montant,
  chambres,
  sejoursActifs,
  initialChambreNumero = '',
  onClose,
  onVerified,
}) => {
  const [roomQuery, setRoomQuery] = useState(initialChambreNumero);
  const [presentedName, setPresentedName] = useState('');
  const [presentedPieceNumero, setPresentedPieceNumero] = useState('');
  const [confirmedCheckbox, setConfirmedCheckbox] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setRoomQuery(initialChambreNumero);
      setPresentedName('');
      setPresentedPieceNumero('');
      setConfirmedCheckbox(false);
      setSubmitting(false);
    }
  }, [isOpen, initialChambreNumero]);

  const matchedChambre = useMemo(() => {
    const clean = roomQuery.trim().toLowerCase().replace(/^chambre\s+/i, '');
    if (!clean) return null;
    return chambres.find((c) => c.numero.trim().toLowerCase() === clean) || null;
  }, [chambres, roomQuery]);

  const matchedSejour = useMemo(() => {
    if (!matchedChambre) return null;
    return (
      sejoursActifs.find(
        (s) => s.chambre_id === matchedChambre.id && s.statut === 'EN_COURS'
      ) || null
    );
  }, [matchedChambre, sejoursActifs]);

  const verification = useMemo(
    () =>
      verifyRoomChargeIdentity({
        chambre: matchedChambre,
        sejour: matchedSejour,
        presentedName,
        presentedPieceNumero,
        confirmedCheckbox,
      }),
    [matchedChambre, matchedSejour, presentedName, presentedPieceNumero, confirmedCheckbox]
  );

  if (!isOpen) return null;

  const registeredPiece = matchedSejour ? extractRegisteredPiece(matchedSejour) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verification.valid || !matchedChambre || !matchedSejour) return;
    setSubmitting(true);
    try {
      await onVerified({chambre: matchedChambre, sejour: matchedSejour});
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3 sm:p-4 overflow-y-auto">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[95vw] sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
              <BedDouble className="w-5 h-5 text-blue-700" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display text-base sm:text-lg font-bold text-[#161614] leading-tight">
                {title}
              </h3>
              <p className="text-[11px] text-stone-500">
                Vérification physique obligatoire avant imputation sur chambre
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-stone-400 hover:text-stone-700"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-xl bg-[#FAF9F6] border border-stone-200 px-3.5 py-2.5 flex items-center justify-between">
          <span className="text-xs font-semibold text-stone-600">Montant à imputer</span>
          <span className="font-mono text-xl font-extrabold text-blue-800 tabular-nums">
            {formatFCFA(montant)}
          </span>
        </div>

        {/* Step 1: Room Number Lookup */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-[#161614]">
            1. Numéro de Chambre *
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              required
              value={roomQuery}
              onChange={(e) => setRoomQuery(e.target.value)}
              placeholder="Ex : 101 ou 5"
              className="flex-1 rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm font-mono font-bold min-h-[46px]"
            />
            {chambres.some((c) => c.statut === 'OCCUPEE') && (
              <select
                value={matchedChambre?.numero || ''}
                onChange={(e) => setRoomQuery(e.target.value)}
                className="rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-xs font-semibold min-h-[46px]"
              >
                <option value="">-- Chambres occupées --</option>
                {chambres
                  .filter((c) => c.statut === 'OCCUPEE')
                  .map((c) => (
                    <option key={c.id} value={c.numero}>
                      Chambre {c.numero}
                    </option>
                  ))}
              </select>
            )}
          </div>
        </div>

        {/* Registered Guest Summary */}
        {roomQuery.trim().length > 0 && !matchedChambre && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-semibold text-red-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Aucune chambre trouvée avec le numéro « {roomQuery.trim()} ».</span>
          </div>
        )}

        {matchedChambre && (
          <div
            className={`rounded-xl border p-3.5 space-y-2 text-xs ${
              matchedChambre.statut === 'OCCUPEE' && matchedSejour
                ? 'border-blue-200 bg-blue-50/70'
                : 'border-red-300 bg-red-50'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-sm font-extrabold text-[#161614]">
                Chambre {matchedChambre.numero} ({matchedChambre.type_chambre})
              </span>
              <span
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-bold ${
                  CHAMBRE_STATUS_UI[matchedChambre.statut].bg
                } ${CHAMBRE_STATUS_UI[matchedChambre.statut].border} ${
                  CHAMBRE_STATUS_UI[matchedChambre.statut].text
                }`}
              >
                {CHAMBRE_STATUS_UI[matchedChambre.statut].label}
              </span>
            </div>

            {matchedSejour && matchedChambre.statut === 'OCCUPEE' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-blue-200/70">
                <div>
                  <span className="block text-[11px] text-stone-500">Client enregistré</span>
                  <strong className="text-sm text-[#161614]">{matchedSejour.client_nom}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-stone-500">Numéro WhatsApp</span>
                  <strong className="font-mono text-emerald-800" dir="ltr">
                    {matchedSejour.client_tel || '—'}
                  </strong>
                </div>
                <div>
                  <span className="block text-[11px] text-stone-500">Type de pièce</span>
                  <strong className="text-[#161614]">{registeredPiece?.pieceType || '—'}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-stone-500">Numéro pièce enregistré</span>
                  <strong className="font-mono text-[#161614]" dir="ltr">
                    {registeredPiece?.pieceNumero || '—'}
                  </strong>
                </div>
              </div>
            ) : (
              <p className="font-bold text-red-800">
                Impossible d’ajouter à la facture : cette chambre n’est pas OCCUPÉE en ce moment.
              </p>
            )}
          </div>
        )}

        {/* Step 2: Physical ID Check */}
        {matchedChambre?.statut === 'OCCUPEE' && matchedSejour && (
          <div className="space-y-3 rounded-xl border border-stone-200 bg-[#FAF9F6] p-3.5">
            <p className="text-xs font-bold text-[#161614] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0E8A55]" />
              2. Contrôle de la pièce d’identité présentée par le client
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                  Nom sur pièce présentée *
                </label>
                <input
                  type="text"
                  required
                  value={presentedName}
                  onChange={(e) => setPresentedName(e.target.value)}
                  placeholder="Saisir le nom exact"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                  Numéro pièce présenté *
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={presentedPieceNumero}
                  onChange={(e) => setPresentedPieceNumero(e.target.value)}
                  placeholder="Ex : TG-123456"
                  className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm font-mono min-h-[44px]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-white p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmedCheckbox}
                onChange={(e) => setConfirmedCheckbox(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-stone-300 text-[#0E8A55] focus:ring-[#0E8A55]"
              />
              <span className="text-xs font-bold text-[#161614]">
                Pièce vérifiée, c’est bien lui (le titulaire de la Chambre {matchedChambre.numero})
              </span>
            </label>
          </div>
        )}

        {verification.hasMismatch && verification.reason && (
          <div className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-3 text-xs font-bold text-red-800 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{verification.reason}</span>
          </div>
        )}

        {verification.valid && (
          <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs font-bold text-emerald-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#0E8A55]" />
            <span>Identité vérifiée avec succès. Vous pouvez imputer sur la chambre.</span>
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold text-stone-700 min-h-[46px]"
          >
            Annuler
          </button>
          <button
            type="submit"
            disabled={!verification.valid || submitting}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-45 disabled:cursor-not-allowed min-h-[46px]"
          >
            <BedDouble className="w-4 h-4 shrink-0" />
            <span>{submitting ? 'Validation...' : 'Confirmer & Ajouter à Facture Chambre'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
